-- Publicador de Marketing: cola en el servidor, ritmo por cuenta publicitaria y
-- permiso de publicar en las claves del conector MCP (30/12/2026).
--
-- Antes la pestaña del navegador avanzaba cada anuncio. Ahora los renglones con
-- `en_cola` los avanza el cron /api/cron/marketing-publicador (cada minuto;
-- lib/marketing-publicador-cola.ts) aunque nadie tenga Kairo abierto.
--
-- Sirve con el código anterior y con el nuevo: solo agrega columnas con valor
-- por omisión y afloja `adset_id` (un renglón de la cola todavía puede no tener
-- conjunto). Los renglones que ya existían quedan con en_cola = false: el cron
-- NO retoma solo lo que quedó a medias antes de hoy.
--
-- Solo service role (RLS sin políticas). Re-ejecutable.

-- ---------------------------------------------------------------- Conjuntos
-- Un renglón por conjunto nuevo que pide un lote. El cron lo crea en Meta (EN
-- PAUSA) antes que sus anuncios. Con más de 50 archivos hay varios por lote.
create table if not exists public.marketing_publicador_conjuntos (
  id bigint generated always as identity primary key,
  store_id bigint not null references public.stores(id),
  lote uuid not null,
  account_id text not null check (account_id ~ '^[0-9]{1,40}$'),
  campaign_id text not null check (campaign_id ~ '^[0-9]{1,40}$'),
  adset_origen text not null check (adset_origen ~ '^[0-9]{1,40}$'),
  adset_origen_nombre text not null default '' check (length(adset_origen_nombre) <= 400),
  nombre text not null check (length(nombre) between 1 and 300),
  -- Presupuesto diario en la unidad mínima de la moneda de la cuenta. Solo ABO:
  -- null = campaña CBO, el presupuesto es de la campaña.
  daily_budget bigint check (daily_budget is null or daily_budget > 0),
  -- 'WHATSAPP' se crea desde cero; los demás, con /copies.
  destino text not null default '' check (length(destino) <= 60),
  whatsapp text check (whatsapp is null or whatsapp ~ '^[1-9][0-9]{7,14}$'),
  adset_id text check (adset_id is null or adset_id ~ '^[0-9]{1,40}$'),
  -- pendiente → copiado (existe, falta nombre y presupuesto) → listo; o error.
  estado text not null default 'pendiente' check (estado in ('pendiente','copiado','listo','error')),
  -- Cuándo se pidió a Meta sin saber aún el resultado: antes de volver a pedirlo
  -- se busca si ya lo creó.
  intentado_en timestamptz,
  error text check (error is null or length(error) <= 500),
  aviso text check (aviso is null or length(aviso) <= 700),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists marketing_publicador_conjuntos_lote
  on public.marketing_publicador_conjuntos (store_id, lote);

-- ------------------------------------------------------------------ Anuncios
alter table public.marketing_publicaciones alter column adset_id drop not null;
alter table public.marketing_publicaciones
  add column if not exists conjunto_id bigint references public.marketing_publicador_conjuntos(id),
  -- true = lo avanza el cron.
  add column if not exists en_cola boolean not null default false,
  -- Un solo texto y sin mejoras de Advantage+ («Reintentar con un solo texto»).
  add column if not exists simple boolean not null default false,
  -- Fallos pasajeros seguidos (red, Meta o Drive caídos). El límite de Meta no suma.
  add column if not exists intentos integer not null default 0,
  add column if not exists siguiente_intento timestamptz;

create index if not exists marketing_publicaciones_cola
  on public.marketing_publicaciones (account_id, id)
  where en_cola and estado in ('pendiente','subiendo','procesando');
create index if not exists marketing_publicaciones_lote
  on public.marketing_publicaciones (store_id, lote);

-- ------------------------------------------------------- Turno y pausa por cuenta
create table if not exists public.marketing_publicador_cuentas (
  account_id text primary key check (account_id ~ '^[0-9]{1,40}$'),
  -- Una sola corrida trabaja la cuenta a la vez.
  turno_de uuid,
  turno_hasta timestamptz,
  -- Meta pidió parar: 'limite' (solicitudes) o 'autenticar' (31 / 3858385).
  pausa_hasta timestamptz,
  pausa_motivo text check (pausa_motivo is null or pausa_motivo in ('limite','autenticar')),
  -- Retenciones seguidas: cada una alarga la pausa.
  retenciones integer not null default 0,
  retenida_en timestamptz,
  updated_at timestamptz not null default now()
);

-- Cada conjunto, creativo o anuncio pedido a Meta: la ventana de 5 minutos.
create table if not exists public.marketing_publicador_creaciones (
  id bigint generated always as identity primary key,
  account_id text not null check (account_id ~ '^[0-9]{1,40}$'),
  tipo text not null check (tipo in ('conjunto','creativo','anuncio')),
  creado_en timestamptz not null default clock_timestamp()
);
create index if not exists marketing_publicador_creaciones_ventana
  on public.marketing_publicador_creaciones (account_id, creado_en);

-- ------------------------------------------------------------------- Funciones

-- Toma el turno de la cuenta (o lo renueva si ya es de p_quien). false = otra
-- corrida la trabaja, o Meta pidió una pausa.
create or replace function public.publicador_tomar_cuenta(p_cuenta text, p_quien uuid, p_segundos integer)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into public.marketing_publicador_cuentas (account_id) values (p_cuenta) on conflict (account_id) do nothing;
  update public.marketing_publicador_cuentas c
     set turno_de = p_quien,
         turno_hasta = clock_timestamp() + make_interval(secs => greatest(1, least(p_segundos, 900))),
         updated_at = now()
   where c.account_id = p_cuenta
     and (c.turno_de is null or c.turno_de = p_quien or c.turno_hasta is null or c.turno_hasta < clock_timestamp())
     and (c.pausa_hasta is null or c.pausa_hasta <= clock_timestamp());
  return found;
end $$;

create or replace function public.publicador_soltar_cuenta(p_cuenta text, p_quien uuid)
returns void language sql security definer set search_path = '' as $$
  update public.marketing_publicador_cuentas
     set turno_de = null, turno_hasta = null, updated_at = now()
   where account_id = p_cuenta and turno_de = p_quien;
$$;

-- Reserva UNA creación dentro de la ventana móvil. 0 = adelante; si no, los
-- segundos que faltan para que haya lugar (y no reserva nada).
create or replace function public.publicador_reservar_creacion(p_cuenta text, p_tipo text, p_max integer, p_ventana integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_ahora timestamptz;
  v_desde timestamptz;
  v_hechas integer;
  v_libera timestamptz;
begin
  insert into public.marketing_publicador_cuentas (account_id) values (p_cuenta) on conflict (account_id) do nothing;
  -- La fila de la cuenta ordena a quienes reservan a la vez.
  perform 1 from public.marketing_publicador_cuentas where account_id = p_cuenta for update;
  v_ahora := clock_timestamp();
  v_desde := v_ahora - make_interval(secs => p_ventana);
  select count(*) into v_hechas
    from public.marketing_publicador_creaciones where account_id = p_cuenta and creado_en > v_desde;
  if v_hechas >= p_max then
    -- Hay lugar cuando sale de la ventana la que deja p_max - 1.
    select creado_en into v_libera
      from public.marketing_publicador_creaciones
     where account_id = p_cuenta and creado_en > v_desde
     order by creado_en desc, id desc offset greatest(p_max - 1, 0) limit 1;
    return greatest(1, ceil(extract(epoch from (v_libera + make_interval(secs => p_ventana) - v_ahora)))::integer);
  end if;
  insert into public.marketing_publicador_creaciones (account_id, tipo, creado_en) values (p_cuenta, p_tipo, v_ahora);
  delete from public.marketing_publicador_creaciones
   where account_id = p_cuenta and creado_en < v_ahora - interval '2 days';
  return 0;
end $$;

-- Pausa la cuenta. Con 'autenticar' la espera se duplica en cada retención
-- seguida (tope 4 horas); 24 horas sin retenciones la devuelven al principio.
-- Devuelve hasta cuándo queda en pausa (nunca acorta una más larga).
create or replace function public.publicador_pausar_cuenta(p_cuenta text, p_motivo text, p_segundos integer)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  c public.marketing_publicador_cuentas%rowtype;
  v_seguidas integer := 0;
  v_segundos integer := greatest(1, least(p_segundos, 86400));
  v_hasta timestamptz;
begin
  insert into public.marketing_publicador_cuentas (account_id) values (p_cuenta) on conflict (account_id) do nothing;
  select * into c from public.marketing_publicador_cuentas where account_id = p_cuenta for update;
  if p_motivo = 'autenticar' then
    v_seguidas := case when c.retenida_en > clock_timestamp() - interval '24 hours' then c.retenciones + 1 else 1 end;
    v_segundos := greatest(v_segundos, least(14400, v_segundos * power(2, least(v_seguidas - 1, 6))::integer));
  end if;
  v_hasta := clock_timestamp() + make_interval(secs => v_segundos);
  if c.pausa_hasta > v_hasta and c.pausa_motivo = 'autenticar' then
    return c.pausa_hasta;
  end if;
  update public.marketing_publicador_cuentas
     set pausa_hasta = greatest(v_hasta, coalesce(c.pausa_hasta, v_hasta)),
         pausa_motivo = p_motivo,
         retenciones = case when p_motivo = 'autenticar' then v_seguidas else c.retenciones end,
         retenida_en = case when p_motivo = 'autenticar' then clock_timestamp() else c.retenida_en end,
         updated_at = now()
   where account_id = p_cuenta
   returning pausa_hasta into v_hasta;
  return v_hasta;
end $$;

-- Las cuentas con anuncios de la cola que ya toca trabajar.
create or replace function public.publicador_cuentas_con_trabajo()
returns table (store_id bigint, account_id text) language sql stable security definer set search_path = '' as $$
  select p.store_id, p.account_id
    from public.marketing_publicaciones p
    left join public.marketing_publicador_cuentas c on c.account_id = p.account_id
   where p.en_cola and p.estado in ('pendiente','subiendo','procesando')
     and (p.siguiente_intento is null or p.siguiente_intento <= clock_timestamp())
     and (c.pausa_hasta is null or c.pausa_hasta <= clock_timestamp())
   group by p.store_id, p.account_id
   order by min(p.id);
$$;

-- Guarda un lote entero (conjuntos por crear y anuncios) o nada. Dos pedidos
-- iguales a la vez no duplican: el segundo espera al primero y ve sus archivos.
-- Devuelve {"en_curso": [...]}, {"creados": [...]} o {"ids": [...]}.
create or replace function public.publicador_crear_lote(p_conjuntos jsonb, p_filas jsonb, p_repetir boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_store bigint := (p_filas->0->>'store_id')::bigint;
  v_campana text := p_filas->0->>'campaign_id';
  v_nombres jsonb;
  v_conjuntos bigint[] := '{}';
  v_id bigint;
  c jsonb;
  v_ids jsonb;
begin
  if v_store is null or v_campana is null or jsonb_array_length(p_filas) = 0 then
    raise exception 'lote vacío';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('publicador:' || v_store || ':' || v_campana, 0));

  -- El mismo lote otra vez (se perdió la respuesta): es el que ya está guardado.
  select jsonb_agg(p.id order by p.id) into v_ids
    from public.marketing_publicaciones p
   where p.store_id = v_store and p.lote = (p_filas->0->>'lote')::uuid;
  if v_ids is not null then return jsonb_build_object('ids', v_ids); end if;

  select jsonb_agg(distinct p.drive_file_name) into v_nombres
    from public.marketing_publicaciones p
    join jsonb_array_elements(p_filas) f on f->>'drive_file_id' = p.drive_file_id
   where p.store_id = v_store and p.campaign_id = v_campana and p.estado in ('pendiente','subiendo','procesando');
  if v_nombres is not null then return jsonb_build_object('en_curso', v_nombres); end if;

  if not p_repetir then
    select jsonb_agg(distinct p.drive_file_name) into v_nombres
      from public.marketing_publicaciones p
      join jsonb_array_elements(p_filas) f on f->>'drive_file_id' = p.drive_file_id
     where p.store_id = v_store and p.campaign_id = v_campana and p.estado in ('creado','activo');
    if v_nombres is not null then return jsonb_build_object('creados', v_nombres); end if;
  end if;

  for c in select e.v from jsonb_array_elements(p_conjuntos) with ordinality e(v, n) order by e.n loop
    insert into public.marketing_publicador_conjuntos
      (store_id, lote, account_id, campaign_id, adset_origen, adset_origen_nombre, nombre, daily_budget, destino, whatsapp)
    values (v_store, (c->>'lote')::uuid, c->>'account_id', c->>'campaign_id', c->>'adset_origen',
            coalesce(c->>'adset_origen_nombre', ''), c->>'nombre', (c->>'daily_budget')::bigint,
            coalesce(c->>'destino', ''), c->>'whatsapp')
    returning id into v_id;
    v_conjuntos := v_conjuntos || v_id;
  end loop;

  with nuevas as (
    insert into public.marketing_publicaciones
      (store_id, lote, account_id, campaign_id, campaign_name, adset_id, adset_name, adset_nuevo, adset_origen,
       drive_file_id, drive_file_name, drive_md5, drive_size, tipo, plantilla_ad_id, ad_name, textos, created_by,
       conjunto_id, en_cola)
    select v_store, (f->>'lote')::uuid, f->>'account_id', f->>'campaign_id', coalesce(f->>'campaign_name', ''),
           f->>'adset_id', coalesce(f->>'adset_name', ''), coalesce((f->>'adset_nuevo')::boolean, false), f->>'adset_origen',
           f->>'drive_file_id', f->>'drive_file_name', f->>'drive_md5', (f->>'drive_size')::bigint, f->>'tipo',
           f->>'plantilla_ad_id', f->>'ad_name', coalesce(f->'textos', '{}'::jsonb), f->>'created_by',
           -- `conjunto`: la posición (desde 0) en p_conjuntos.
           case when f->>'conjunto' is null then null else v_conjuntos[(f->>'conjunto')::integer + 1] end, true
      from jsonb_array_elements(p_filas) with ordinality x(f, n)
     order by x.n
    returning id
  )
  select jsonb_agg(id order by id) into v_ids from nuevas;
  return jsonb_build_object('ids', v_ids);
end $$;

-- ------------------------------------------------ Claves del conector MCP
-- Tiendas donde la clave además puede crear anuncios en pausa. Vacío = solo
-- lectura: así quedan todas las claves que ya existían.
alter table public.kairo_mcp_keys
  add column if not exists tiendas_publicar text[] not null default '{}';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'kairo_mcp_keys_publicar_en_sus_tiendas') then
    alter table public.kairo_mcp_keys
      add constraint kairo_mcp_keys_publicar_en_sus_tiendas check (tiendas_publicar <@ tiendas);
  end if;
end $$;

-- ------------------------------------------------------------------- Permisos
alter table public.marketing_publicador_conjuntos enable row level security;
alter table public.marketing_publicador_cuentas enable row level security;
alter table public.marketing_publicador_creaciones enable row level security;
revoke all on public.marketing_publicador_conjuntos, public.marketing_publicador_cuentas,
  public.marketing_publicador_creaciones from public, anon, authenticated;
grant select, insert, update on public.marketing_publicador_conjuntos, public.marketing_publicador_cuentas to service_role;
grant select, insert, delete on public.marketing_publicador_creaciones to service_role;

revoke all on function public.publicador_tomar_cuenta(text, uuid, integer),
  public.publicador_soltar_cuenta(text, uuid),
  public.publicador_reservar_creacion(text, text, integer, integer),
  public.publicador_pausar_cuenta(text, text, integer),
  public.publicador_cuentas_con_trabajo(),
  public.publicador_crear_lote(jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.publicador_tomar_cuenta(text, uuid, integer),
  public.publicador_soltar_cuenta(text, uuid),
  public.publicador_reservar_creacion(text, text, integer, integer),
  public.publicador_pausar_cuenta(text, text, integer),
  public.publicador_cuentas_con_trabajo(),
  public.publicador_crear_lote(jsonb, jsonb, boolean) to service_role;

comment on column public.marketing_publicaciones.en_cola is
  'true = lo avanza el cron marketing-publicador. false en los anteriores al 30/12/2026.';
comment on column public.kairo_mcp_keys.tiendas_publicar is
  'Tiendas donde la clave puede crear anuncios EN PAUSA (permiso marketing_publicar). Vacío = solo lectura.';
