-- Conector MCP: permiso para operar pauta en vivo, tope de presupuesto por clave
-- y auditoría de cada escritura (30/12/2026).
--
-- Hasta ahora una clave podía leer Marketing y, si se le daba, crear anuncios EN
-- PAUSA. Operar en vivo (activar, pausar, duplicar campañas y cambiar
-- presupuestos) es un permiso aparte, por tienda. NINGUNA clave que ya existe lo
-- recibe, y la de la variable KAIRO_MCP_TOKEN tampoco lo tiene nunca.
--
-- Sirve con el código anterior y con el nuevo: solo agrega columnas con valor por
-- omisión y una tabla. Sin ella, las claves siguen como hoy y ninguna opera.
--
-- Solo service role (RLS sin políticas). Re-ejecutable.

-- ------------------------------------------------------------- Permiso y tope
alter table public.kairo_mcp_keys
  add column if not exists tiendas_operar text[] not null default '{}';
alter table public.kairo_mcp_keys
  add column if not exists presupuesto_max_diario_usd numeric(10,2);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'kairo_mcp_keys_operar_en_sus_tiendas') then
    alter table public.kairo_mcp_keys
      add constraint kairo_mcp_keys_operar_en_sus_tiendas check (tiendas_operar <@ tiendas);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'kairo_mcp_keys_tope_valido') then
    alter table public.kairo_mcp_keys
      add constraint kairo_mcp_keys_tope_valido
      check (presupuesto_max_diario_usd is null or presupuesto_max_diario_usd between 1 and 10000);
  end if;
end $$;

comment on column public.kairo_mcp_keys.tiendas_operar is
  'Tiendas donde la clave puede activar, pausar, duplicar campañas y cambiar presupuestos EN VIVO. Vacío = no opera.';
comment on column public.kairo_mcp_keys.presupuesto_max_diario_usd is
  'Presupuesto diario máximo, en USD, que la clave puede poner o encender en una campaña o un conjunto. null = el del servidor (MCP_TOPE_DIARIO_USD).';

-- ------------------------------------------------------------------ Auditoría
-- Un renglón por escritura en Meta. Se guarda ANTES de escribir (ok = null) y se
-- completa con el resultado: si no se puede guardar, no se escribe en Meta. Un
-- renglón que se quedó con ok = null es una escritura de la que no se supo el
-- final. Nunca lleva tokens, ni la clave, ni datos de clientes.
create table if not exists public.kairo_mcp_audit_log (
  id bigint generated always as identity primary key,
  key_id bigint not null references public.kairo_mcp_keys(id),
  autor text not null check (length(autor) between 1 and 200),
  store_id bigint not null references public.stores(id),
  tool_name text not null check (length(tool_name) between 1 and 80),
  meta_account_id text not null check (meta_account_id ~ '^[0-9]{1,40}$'),
  resource_type text not null check (resource_type in ('campaign','adset','ad')),
  -- En una campaña duplicada: la original hasta que Meta devuelve la copia.
  resource_id text not null check (resource_id ~ '^[0-9]{1,40}$'),
  before_json jsonb not null default '{}'::jsonb check (length(before_json::text) <= 4000),
  after_json jsonb not null default '{}'::jsonb check (length(after_json::text) <= 4000),
  ok boolean,
  error_text text check (error_text is null or length(error_text) <= 700),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists kairo_mcp_audit_log_tienda
  on public.kairo_mcp_audit_log (store_id, created_at desc);
create index if not exists kairo_mcp_audit_log_clave
  on public.kairo_mcp_audit_log (key_id, created_at desc);
create index if not exists kairo_mcp_audit_log_recurso
  on public.kairo_mcp_audit_log (resource_id, created_at desc);

alter table public.kairo_mcp_audit_log enable row level security;
revoke all on public.kairo_mcp_audit_log from public, anon, authenticated, service_role;
-- Sin delete: un renglón de la auditoría no se borra desde Kairo.
grant select, insert, update on public.kairo_mcp_audit_log to service_role;

comment on table public.kairo_mcp_audit_log is
  'Cada escritura en vivo en Meta hecha por una clave del conector MCP. ok = null: no se supo el resultado.';
