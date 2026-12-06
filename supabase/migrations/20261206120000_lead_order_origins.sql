-- De dónde nació el lead de cada pedido creado desde Leads en Kairo (06/12/2026).
--
-- Marketing separaba las ventas del bot por el anuncio que abrió el chat
-- (icomfly_whatsapp_ad_origins), pero los pedidos creados desde Leads quedaban
-- todos juntos en "Desde Leads en Kairo": iComfly no enlaza el chat con un
-- pedido creado por el conector, así que por pedido siempre responde "sin
-- anuncio". El dato sí existe en el CONTACTO del chat.
--
-- El cron `icomfly-whatsapp-ads` (lib/lead-order-origin-db.ts) llena esta
-- tabla, de a pocos pedidos por corrida: por cada pedido creado desde Leads
-- (lead_icomfly_receipts) pregunta al conector de la tienda por el anuncio del
-- contacto y guarda, junto con eso, las señales del lead en ese momento: si
-- traía un carrito de la página web y qué clase de primer mensaje escribió.
-- Con eso Marketing lo clasifica (lib/lead-order-origin.ts): desde anuncio,
-- desde la página web o sin anuncio registrado.
--
-- Sin datos del cliente: ids y textos del anuncio. Solo service role (RLS
-- activa sin políticas). Re-ejecutable. Sin ella el cron responde ok sin hacer
-- nada y Marketing muestra esos pedidos como "Leads · sin revisar".

create table if not exists public.lead_order_origins (
  store_id              bigint      not null references public.stores(id),
  icomfly_order_id      text        not null,
  lead_id               bigint,
  -- Cuándo se creó el pedido (el recibo de Kairo): Marketing lee por rango.
  order_created_at      timestamptz,
  checked_at            timestamptz not null default now(),
  -- Veces que se intentó: con 3 no se vuelve a pedir uno que dio error.
  attempts              smallint    not null default 1,
  -- true = el contacto trae un anuncio · false = no trae · null = no se pudo
  -- consultar todavía.
  has_referral          boolean,
  referral_source_url   text,
  referral_headline     text,
  referral_received_at  timestamptz,
  -- El lead traía un carrito o formulario de la página web.
  lead_cart             boolean     not null default false,
  -- Clase del primer mensaje del cliente: 'boton_web', 'saludo_anuncio',
  -- 'libre' o 'ninguno' (nunca escribió). El texto no se guarda.
  first_message_kind    text        not null default 'ninguno',
  primary key (store_id, icomfly_order_id)
);

create index if not exists lead_order_origins_created
  on public.lead_order_origins (store_id, order_created_at);

alter table public.lead_order_origins enable row level security;
