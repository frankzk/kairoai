-- Pedidos de Drop (app.soydrop.com, de Boxful) de Mireva El Salvador (02/12/2026).
--
-- El Salvador crea sus pedidos en iComfly e iComfly los sube a Drop; Drop los
-- despacha con Forza (guías FD…). Kairo lee de la API oficial de Drop (solo
-- lectura, firmada con DROP_SV_KEY_ID / DROP_SV_SECRET) el estado, la guía,
-- el enlace de rastreo y los costos de cada pedido, y los cruza con el pedido
-- de iComfly por la guía o por external_order_id (lib/drop-pedidos.ts).
--
-- El cron `drop` (cada 15 min: :14/:29/:44/:59, lib/drop-db.ts) llena
-- `drop_orders` con lo que cambió desde la última corrida (`updatedSince`) y
-- guarda en `drop_sync_state` hasta dónde llegó: la primera vez lee los
-- últimos 45 días, de a ≤ 10 páginas de 100 por corrida, y sigue en la
-- siguiente donde quedó.
--
-- `raw` es el pedido tal como lo devuelve Drop (lo que la integración expone;
-- el resto de las columnas sale de ahí). Solo service role (RLS activa sin
-- políticas), como icomfly_order_payloads. Re-ejecutable. Sin ella el cron
-- responde ok con `pendiente` sin llamar a Drop y Gestión se ve como antes.

create table if not exists public.drop_orders (
  store_id                   bigint      not null references public.stores(id),
  -- id del pedido en Drop.
  drop_id                    text        not null,
  -- Número visible en Drop ("DRP-10482").
  order_number               text,
  -- El id que mandó quien creó el pedido (iComfly).
  external_order_id          text,
  -- Vocabulario público de Drop (registered_in_courier, delivered…). Uno
  -- desconocido se guarda tal cual.
  status                     text        not null default '',
  -- Texto para mostrar, en español (puede cambiar).
  status_label               text,
  -- Guía de la transportadora (FD… de Forza); null hasta el despacho.
  shipment_number            text,
  tracking_url               text,
  courier_name               text,
  cod                        boolean,
  cod_amount                 numeric,
  shipping_cost              numeric,
  cod_commission_amount      numeric,
  -- Fracción (0.03 = 3 %).
  cod_commission_percentage  numeric,
  created_at_drop            timestamptz,
  updated_at_drop            timestamptz,
  raw                        jsonb,
  synced_at                  timestamptz not null default now(),
  primary key (store_id, drop_id)
);

-- El cruce con iComfly: por el id que mandó iComfly y por la guía.
create index if not exists drop_orders_external
  on public.drop_orders (store_id, external_order_id);
create index if not exists drop_orders_shipment
  on public.drop_orders (store_id, shipment_number);

alter table public.drop_orders enable row level security;

-- Hasta dónde leyó el cron, por tienda.
create table if not exists public.drop_sync_state (
  store_id        bigint      primary key references public.stores(id),
  -- Lo cambiado desde aquí ya está leído (la próxima ventana arranca un poco antes).
  cursor_at       timestamptz,
  -- Ventana a medio leer: desde cuándo, qué página sigue (null = ninguna) y
  -- cuándo se empezó a leer (al terminarla pasa a cursor_at: lo que cambió
  -- mientras se leía entra en la ventana siguiente).
  window_since    timestamptz,
  next_page       integer,
  window_started_at timestamptz,
  last_run_at     timestamptz,
  last_ok_at      timestamptz,
  -- Sin el texto de Drop ni datos de pedidos: solo estado HTTP y código.
  last_error      text,
  last_summary    jsonb
);

alter table public.drop_sync_state enable row level security;

notify pgrst, 'reload schema';
