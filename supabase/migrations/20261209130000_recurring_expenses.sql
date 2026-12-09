-- Gastos recurrentes (09/12/2026).
--
-- iComfly (USD 45 al mes), Shopify, Zadarma, la API de WhatsApp, Make… se
-- cargaban a mano en Gastos › Varios cada mes, y se olvidaban (iComfly de
-- Costa Rica faltaba de agosto a noviembre). Cada fila es una plantilla: el
-- cron `gastos-recurrentes` crea el gasto del mes en business_expenses el día
-- indicado, en la moneda de la tienda (lib/gastos-recurrentes.ts).
--
-- Solo service role (RLS activa sin políticas). Re-ejecutable. Sin la tabla, la
-- pantalla avisa que falta y el cron responde ok sin hacer nada.
create table if not exists public.recurring_expenses (
  id           bigserial   primary key,
  store_id     bigint      not null references public.stores(id),
  platform     text        not null default '',
  category     text        not null default '',
  description  text        not null default '',
  amount       numeric(14,2) not null check (amount > 0),
  -- Moneda en que cobra el proveedor.
  currency     text        not null check (currency in ('USD', 'PEN', 'CRC', 'HNL')),
  -- Unidades de la moneda de la tienda por 1 de `currency`. Null = automático:
  -- misma moneda (1) o USD→CRC con el tipo de cambio de Hacienda del día.
  rate         numeric(14,4) check (rate is null or rate > 0),
  -- Día del cobro; 31 = el último día del mes (30, 29 o 28).
  day_of_month smallint    not null check (day_of_month between 1 and 31),
  active       boolean     not null default true,
  -- 'YYYY-MM' del último gasto creado: el cron no lo repite.
  last_month   text,
  created_by   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists recurring_expenses_store_idx on public.recurring_expenses (store_id);

alter table public.recurring_expenses enable row level security;
