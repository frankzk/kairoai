-- Surf scaling: métricas de Meta por hora, estado de las campañas, pedidos con
-- valor, presupuesto base y topes nuevos de las claves del conector (02/01/2027).
--
-- Un asistente revisa cada hora las campañas y sube o baja su presupuesto según
-- el CPA. Para eso Kairo guarda aquí lo que hasta ahora leía de Meta y olvidaba.
-- Lo llena el cron /api/cron/marketing-meta (cada 15 minutos). Kairo NO cambia
-- presupuestos solo: los cambia quien opera, con las herramientas del conector.
--
-- Sirve con el código anterior y con el nuevo: solo agrega tablas y columnas que
-- pueden ir vacías. Sin ella, el cron responde «pendiente» y el conector sigue
-- como hoy, con los campos nuevos en null.
--
-- null = sin dato, nunca 0. Meta no da por hora el alcance, la frecuencia ni los
-- videos (límite del desglose por hora): esas columnas solo existen en el diario.
-- Nada de aquí lleva nombres, teléfonos ni direcciones de clientes.
--
-- Solo service role (RLS sin políticas). Re-ejecutable.

-- ------------------------------------------------------- Métricas por hora
create table if not exists public.meta_insights_hourly (
  store_id bigint not null references public.stores(id),
  account_id text not null check (account_id ~ '^[0-9]{1,40}$'),
  level text not null check (level in ('campaign','adset','ad')),
  object_id text not null check (object_id ~ '^[0-9]{1,40}$'),
  campaign_id text not null,
  adset_id text,
  -- Día y hora en la zona de la cuenta publicitaria, como Meta.
  date date not null,
  hour smallint not null check (hour between 0 and 23),
  -- Dinero en la moneda de la cuenta (meta_sync_cuentas.moneda).
  spend numeric(14,4) not null default 0,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  inline_link_clicks bigint not null default 0,
  outbound_clicks bigint,
  landing_page_view numeric(12,2),
  add_to_cart numeric(12,2),
  initiate_checkout numeric(12,2),
  purchase numeric(12,2),
  purchase_value numeric(16,4),
  messaging_started numeric(12,2),
  video_3s_views numeric(14,2),
  cpm numeric generated always as (case when impressions > 0 then round(spend * 1000 / impressions, 4) end) stored,
  ctr numeric generated always as (case when impressions > 0 then round(clicks * 100.0 / impressions, 4) end) stored,
  cpc numeric generated always as (case when clicks > 0 then round(spend / clicks, 4) end) stored,
  inline_link_click_ctr numeric generated always as (case when impressions > 0 then round(inline_link_clicks * 100.0 / impressions, 4) end) stored,
  cost_per_inline_link_click numeric generated always as (case when inline_link_clicks > 0 then round(spend / inline_link_clicks, 4) end) stored,
  synced_at timestamptz not null default now(),
  primary key (level, object_id, date, hour)
);
create index if not exists meta_insights_hourly_cuenta
  on public.meta_insights_hourly (account_id, date, level);
comment on table public.meta_insights_hourly is
  'Métricas de Meta por hora (hourly_stats_aggregated_by_advertiser_time_zone). Solo horas con entrega. Meta no da alcance, frecuencia ni video_* por hora.';

-- ------------------------------------- Métricas por día y por ventana de días
-- dias = 1: un día. dias = 3, 7 o 30: la ventana que TERMINA en `date`, pedida a
-- Meta entera, porque el alcance y la frecuencia no se pueden sumar.
create table if not exists public.meta_insights_daily (
  store_id bigint not null references public.stores(id),
  account_id text not null check (account_id ~ '^[0-9]{1,40}$'),
  level text not null check (level in ('campaign','adset','ad')),
  object_id text not null check (object_id ~ '^[0-9]{1,40}$'),
  campaign_id text not null,
  adset_id text,
  date date not null,
  dias smallint not null default 1 check (dias in (1,3,7,30)),
  spend numeric(14,4) not null default 0,
  impressions bigint not null default 0,
  reach bigint,
  frequency numeric(12,4),
  clicks bigint not null default 0,
  inline_link_clicks bigint not null default 0,
  outbound_clicks bigint,
  landing_page_view numeric(12,2),
  add_to_cart numeric(12,2),
  initiate_checkout numeric(12,2),
  purchase numeric(12,2),
  purchase_value numeric(16,4),
  messaging_started numeric(12,2),
  video_3s_views numeric(14,2),
  video_play numeric(14,2),
  video_p25 numeric(14,2),
  video_p50 numeric(14,2),
  video_p75 numeric(14,2),
  video_p100 numeric(14,2),
  video_thruplay numeric(14,2),
  cpm numeric generated always as (case when impressions > 0 then round(spend * 1000 / impressions, 4) end) stored,
  ctr numeric generated always as (case when impressions > 0 then round(clicks * 100.0 / impressions, 4) end) stored,
  cpc numeric generated always as (case when clicks > 0 then round(spend / clicks, 4) end) stored,
  inline_link_click_ctr numeric generated always as (case when impressions > 0 then round(inline_link_clicks * 100.0 / impressions, 4) end) stored,
  cost_per_inline_link_click numeric generated always as (case when inline_link_clicks > 0 then round(spend / inline_link_clicks, 4) end) stored,
  synced_at timestamptz not null default now(),
  primary key (level, object_id, date, dias)
);
create index if not exists meta_insights_daily_cuenta
  on public.meta_insights_daily (account_id, date, level, dias);

-- Cada hora se vuelven a leer los 3 días anteriores y casi nada cambió. Una fila
-- igual no se reescribe: reescribir miles cada hora ya tumbó la base una vez
-- (finance_order_index, 12/2026). Por eso synced_at es el último CAMBIO de la
-- fila; la última lectura de la cuenta está en meta_sync_cuentas.
-- (En un trigger BEFORE las columnas generadas todavía no tienen valor.)
create or replace function public.meta_insights_sin_cambios()
returns trigger language plpgsql set search_path = '' as $$
declare fuera text[] := array['synced_at','cpm','ctr','cpc','inline_link_click_ctr','cost_per_inline_link_click'];
begin
  if to_jsonb(new) - fuera = to_jsonb(old) - fuera then return null; end if;
  return new;
end $$;
drop trigger if exists meta_insights_hourly_sin_cambios on public.meta_insights_hourly;
create trigger meta_insights_hourly_sin_cambios before update on public.meta_insights_hourly
  for each row execute function public.meta_insights_sin_cambios();
drop trigger if exists meta_insights_daily_sin_cambios on public.meta_insights_daily;
create trigger meta_insights_daily_sin_cambios before update on public.meta_insights_daily
  for each row execute function public.meta_insights_sin_cambios();

-- --------------------------------------------- Estado de cada objeto en Meta
create table if not exists public.meta_objetos (
  level text not null check (level in ('campaign','adset','ad')),
  object_id text not null check (object_id ~ '^[0-9]{1,40}$'),
  store_id bigint not null references public.stores(id),
  account_id text not null check (account_id ~ '^[0-9]{1,40}$'),
  campaign_id text not null,
  adset_id text,
  nombre text not null default '',
  configured_status text,
  effective_status text,
  -- Presupuesto en la unidad mínima de la moneda de la cuenta (centavos).
  daily_budget bigint,
  lifetime_budget bigint,
  tipo_presupuesto text check (tipo_presupuesto in ('CBO','ABO')),
  bid_strategy text,
  -- Solo en un conjunto: LEARNING, FAIL (aprendizaje limitado) o SUCCESS.
  learning_stage text,
  -- Solo en un anuncio.
  estado_revision text,
  motivo_rechazo text,
  creado_en timestamptz,
  synced_at timestamptz not null default now(),
  primary key (level, object_id)
);
create index if not exists meta_objetos_cuenta on public.meta_objetos (account_id, level);
create index if not exists meta_objetos_campana on public.meta_objetos (campaign_id, level);

-- La foto de cada hora: lo que estaba activo, o cambió desde la foto anterior.
create table if not exists public.meta_objetos_hora (
  level text not null check (level in ('campaign','adset','ad')),
  object_id text not null,
  fecha date not null,
  hora smallint not null check (hora between 0 and 23),
  store_id bigint not null references public.stores(id),
  account_id text not null,
  configured_status text,
  effective_status text,
  daily_budget bigint,
  learning_stage text,
  estado_revision text,
  tomado_en timestamptz not null default now(),
  primary key (level, object_id, fecha, hora)
);
create index if not exists meta_objetos_hora_cuenta on public.meta_objetos_hora (account_id, fecha);

-- ------------------------------------------------ Cambios que registra Meta
create table if not exists public.meta_cambios (
  id bigint generated always as identity primary key,
  store_id bigint not null references public.stores(id),
  account_id text not null check (account_id ~ '^[0-9]{1,40}$'),
  level text not null check (level in ('campaign','adset','ad')),
  object_id text not null check (object_id ~ '^[0-9]{1,40}$'),
  nombre text not null default '',
  tipo text not null check (tipo in ('presupuesto','estado')),
  -- Presupuesto: unidad mínima de la moneda. Estado: el texto de Meta. '' = Meta no lo dijo.
  antes text not null default '',
  despues text not null default '',
  moneda text,
  cambiado_en timestamptz not null,
  actor_id text not null default '',
  actor_nombre text not null default '',
  evento text not null,
  synced_at timestamptz not null default now()
);
create unique index if not exists meta_cambios_unico
  on public.meta_cambios (object_id, cambiado_en, evento, antes, despues);
create index if not exists meta_cambios_tienda on public.meta_cambios (store_id, cambiado_en desc);

-- --------------------------------------------------------- Presupuesto base
create table if not exists public.meta_presupuesto_base (
  level text not null check (level in ('campaign','adset')),
  object_id text not null check (object_id ~ '^[0-9]{1,40}$'),
  store_id bigint not null references public.stores(id),
  account_id text not null check (account_id ~ '^[0-9]{1,40}$'),
  daily_budget bigint not null check (daily_budget > 0),
  moneda text not null check (moneda ~ '^[A-Z]{3}$'),
  -- manual: lo fijó alguien y el cierre no lo toca. cierre: el presupuesto con el
  -- que empezó el día. primera_subida: el de antes de la primera subida.
  origen text not null check (origen in ('manual','cierre','primera_subida')),
  por text not null default '',
  motivo text check (motivo is null or length(motivo) <= 300),
  updated_at timestamptz not null default now(),
  primary key (level, object_id)
);
create index if not exists meta_presupuesto_base_cuenta on public.meta_presupuesto_base (account_id);

-- ------------------------------------------------------ Reglas por tienda
-- Sin fila, o con una columna en null, valen las de fábrica (lib/marketing-surf.ts).
create table if not exists public.marketing_surf_reglas (
  store_id bigint primary key references public.stores(id),
  reglas jsonb not null default '{}'::jsonb check (jsonb_typeof(reglas) = 'object' and length(reglas::text) <= 2000),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------- Pedidos con valor y hora
-- Anónimos: ni nombre, ni teléfono, ni dirección.
create table if not exists public.marketing_pedidos (
  store_id bigint not null references public.stores(id),
  order_key text not null,
  creado_en timestamptz not null,
  zona_horaria text not null,
  estado text not null check (estado in ('creado','confirmado','anulado','entregado','devuelto')),
  total_local numeric(14,2),
  moneda text not null,
  total_usd numeric(14,2),
  tipo_cambio numeric(14,6),
  tipo_cambio_fuente text,
  unidades numeric(10,2) not null default 0,
  -- [{"clave","nombre","cantidad","precio"}]
  productos jsonb not null default '[]'::jsonb,
  oferta text,
  plataforma text,
  utm_source text,
  campaign_id text,
  adset_id text,
  ad_id text,
  canal text check (canal in ('web','whatsapp')),
  -- utm: el origen dice la campaña. reparto: sin campaña; se reparte por producto.
  atribucion text not null check (atribucion in ('utm','reparto')),
  huella text not null,
  synced_at timestamptz not null default now(),
  primary key (store_id, order_key)
);
create index if not exists marketing_pedidos_fecha on public.marketing_pedidos (store_id, creado_en desc);
create index if not exists marketing_pedidos_campana on public.marketing_pedidos (campaign_id) where campaign_id is not null;

-- ------------------------------------------- Rentabilidad (guardar, usar después)
-- Una foto por día con los últimos 30 días. tasa = entregados ÷ reales.
create table if not exists public.marketing_rentabilidad_diaria (
  store_id bigint not null references public.stores(id),
  fecha date not null,
  tipo text not null check (tipo in ('producto','campana')),
  clave text not null,
  nombre text not null default '',
  moneda text not null,
  costo_unitario numeric(14,2),
  envio_promedio numeric(14,2),
  comision_cod_promedio numeric(14,2),
  fulfillment_promedio numeric(14,2),
  pedidos_reales integer not null default 0,
  pedidos_entregados integer not null default 0,
  pedidos_abiertos integer not null default 0,
  tasa_entrega numeric(6,4),
  synced_at timestamptz not null default now(),
  primary key (store_id, fecha, tipo, clave)
);

-- ------------------------------------------------------- Lecturas por cuenta
create table if not exists public.meta_sync_cuentas (
  account_id text primary key check (account_id ~ '^[0-9]{1,40}$'),
  store_id bigint not null references public.stores(id),
  nombre text not null default '',
  moneda text,
  zona_horaria text,
  -- Última lectura buena de cada cosa.
  horas_at timestamptz,
  diario_at timestamptz,
  estado_at timestamptz,
  -- Última hora completa (resincroniza 3 días, ventanas, foto e historial).
  completa_at timestamptz,
  cambios_at timestamptz,
  -- Primer día con métricas diarias guardadas.
  diario_desde date,
  -- Último día al que se le hizo el cierre del presupuesto base.
  cierre_fecha date,
  -- Gasto por hora contra gasto del día: {"AAAA-MM-DD": {"horas","diario","dif_pct"}}
  cuadre jsonb not null default '{}'::jsonb,
  error text check (error is null or length(error) <= 500),
  error_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists meta_sync_cuentas_tienda on public.meta_sync_cuentas (store_id);

-- Última vez que se guardaron los pedidos y la rentabilidad de cada tienda.
create table if not exists public.marketing_sync_tiendas (
  store_id bigint primary key references public.stores(id),
  pedidos_at timestamptz,
  rentabilidad_fecha date,
  error text check (error is null or length(error) <= 500),
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------ Topes nuevos de cada clave
-- null = sin ese tope, como hasta hoy.
alter table public.kairo_mcp_keys add column if not exists tope_cuenta_diario_usd numeric(10,2);
alter table public.kairo_mcp_keys add column if not exists max_subidas_dia smallint;
alter table public.kairo_mcp_keys add column if not exists max_porcentaje_subida numeric(6,2);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'kairo_mcp_keys_topes_validos') then
    alter table public.kairo_mcp_keys
      add constraint kairo_mcp_keys_topes_validos check (
        (tope_cuenta_diario_usd is null or tope_cuenta_diario_usd between 1 and 99999)
        and (max_subidas_dia is null or max_subidas_dia between 1 and 24)
        and (max_porcentaje_subida is null or max_porcentaje_subida between 1 and 500)
      );
  end if;
end $$;
comment on column public.kairo_mcp_keys.tope_cuenta_diario_usd is
  'Lo más que pueden sumar los presupuestos diarios activos de una cuenta cuando esta clave sube uno o enciende algo. null = sin tope.';
comment on column public.kairo_mcp_keys.max_subidas_dia is
  'Subidas de presupuesto de un mismo objeto en un día (zona de la cuenta). null = sin tope.';
comment on column public.kairo_mcp_keys.max_porcentaje_subida is
  'Lo más que puede crecer un presupuesto en un cambio, en %. null = sin tope.';

alter table public.kairo_mcp_audit_log add column if not exists motivo text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'kairo_mcp_audit_log_motivo_corto') then
    alter table public.kairo_mcp_audit_log
      add constraint kairo_mcp_audit_log_motivo_corto check (motivo is null or length(motivo) <= 300);
  end if;
end $$;

-- ---------------------------------------------- Un cambio a la vez por cuenta
-- Dos subidas a la vez podrían caber cada una en el tope de la cuenta y juntas
-- no. Quien sube o enciende toma el turno de la cuenta, comprueba, escribe y lo
-- suelta. Vence solo si la función muere.
create table if not exists public.kairo_mcp_turnos (
  account_id text primary key check (account_id ~ '^[0-9]{1,40}$'),
  turno_de uuid,
  turno_hasta timestamptz
);
create or replace function public.mcp_tomar_turno(p_cuenta text, p_quien uuid, p_segundos integer)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into public.kairo_mcp_turnos (account_id) values (p_cuenta) on conflict (account_id) do nothing;
  update public.kairo_mcp_turnos t
     set turno_de = p_quien,
         turno_hasta = clock_timestamp() + make_interval(secs => greatest(1, least(p_segundos, 300)))
   where t.account_id = p_cuenta
     and (t.turno_de is null or t.turno_de = p_quien or t.turno_hasta is null or t.turno_hasta < clock_timestamp());
  return found;
end $$;
create or replace function public.mcp_soltar_turno(p_cuenta text, p_quien uuid)
returns void language sql security definer set search_path = '' as $$
  update public.kairo_mcp_turnos set turno_de = null, turno_hasta = null
   where account_id = p_cuenta and turno_de = p_quien;
$$;
revoke all on function public.mcp_tomar_turno(text, uuid, integer), public.mcp_soltar_turno(text, uuid) from public, anon, authenticated;
grant execute on function public.mcp_tomar_turno(text, uuid, integer), public.mcp_soltar_turno(text, uuid) to service_role;

-- ------------------------------------------------------------------ Permisos
do $$
declare t text;
begin
  foreach t in array array[
    'meta_insights_hourly','meta_insights_daily','meta_objetos','meta_objetos_hora','meta_cambios',
    'meta_presupuesto_base','marketing_surf_reglas','marketing_pedidos','marketing_rentabilidad_diaria',
    'meta_sync_cuentas','marketing_sync_tiendas','kairo_mcp_turnos'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select, insert, update on public.%I to service_role', t);
  end loop;
end $$;
-- Un pedido que sale de Kairo (un testeo, uno unido a otro) sale también de aquí.
grant delete on public.marketing_pedidos to service_role;
