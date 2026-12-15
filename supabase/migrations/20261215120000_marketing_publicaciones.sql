-- Publicador de Marketing (15/12/2026): un renglón por anuncio que Kairo crea
-- en Meta a partir de un archivo de Drive.
--
-- Es a la vez la cola (en qué paso va cada anuncio: subiendo el video,
-- esperando que Meta lo procese, creado en pausa, activo, con error) y el
-- registro (quién lo publicó, desde qué archivo, en qué conjunto, quién lo
-- activó). También sirve para avisar si un archivo ya se publicó antes.
--
-- Solo el servidor la lee y escribe (service role): RLS sin políticas.

create table if not exists public.marketing_publicaciones (
  id bigint generated always as identity primary key,
  store_id bigint not null references public.stores(id),
  -- Los anuncios que se mandaron juntos.
  lote uuid not null,
  account_id text not null check (account_id ~ '^[0-9]{1,40}$'),

  -- Destino en Meta.
  campaign_id text not null check (campaign_id ~ '^[0-9]{1,40}$'),
  campaign_name text not null default '' check (length(campaign_name) <= 300),
  adset_id text not null check (adset_id ~ '^[0-9]{1,40}$'),
  adset_name text not null default '' check (length(adset_name) <= 300),
  -- true = el conjunto lo creó este lote, copiado de adset_origen.
  adset_nuevo boolean not null default false,
  adset_origen text check (adset_origen is null or adset_origen ~ '^[0-9]{1,40}$'),

  -- Origen en Drive.
  drive_file_id text not null check (length(drive_file_id) between 10 and 100),
  drive_file_name text not null check (length(drive_file_name) between 1 and 300),
  drive_md5 text check (drive_md5 is null or length(drive_md5) <= 64),
  drive_size bigint check (drive_size is null or drive_size >= 0),
  tipo text not null check (tipo in ('video','imagen')),

  -- De qué anuncio se copian textos, botón, enlace, página e Instagram.
  plantilla_ad_id text not null check (plantilla_ad_id ~ '^[0-9]{1,40}$'),
  ad_name text not null check (length(ad_name) between 1 and 300),
  -- Textos que la persona cambió respecto de la plantilla (vacío = los de la plantilla).
  textos jsonb not null default '{}'::jsonb,

  -- Avance.
  estado text not null default 'pendiente'
    check (estado in ('pendiente','subiendo','procesando','creado','activo','error','cancelado')),
  -- Sesión de subida por partes y por dónde va (para retomar).
  avance jsonb not null default '{}'::jsonb,
  -- Mientras un servidor trabaja en este renglón, nadie más lo toma.
  tomado_hasta timestamptz,
  video_id text check (video_id is null or video_id ~ '^[0-9]{1,40}$'),
  image_hash text check (image_hash is null or length(image_hash) <= 100),
  creative_id text check (creative_id is null or creative_id ~ '^[0-9]{1,40}$'),
  ad_id text check (ad_id is null or ad_id ~ '^[0-9]{1,40}$'),
  -- Motivo corto para la persona. Nunca el token.
  error text check (error is null or length(error) <= 500),

  created_by text not null check (length(created_by) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  activated_by text check (activated_by is null or length(activated_by) <= 200),
  activated_at timestamptz,

  unique (lote, drive_file_id)
);

create index if not exists marketing_publicaciones_recientes
  on public.marketing_publicaciones (store_id, created_at desc);
-- ¿Este archivo ya se publicó? (por contenido, no por nombre)
create index if not exists marketing_publicaciones_md5
  on public.marketing_publicaciones (store_id, drive_md5)
  where drive_md5 is not null;

alter table public.marketing_publicaciones enable row level security;
revoke all on public.marketing_publicaciones from public, anon, authenticated;
grant select, insert, update on public.marketing_publicaciones to service_role;

comment on table public.marketing_publicaciones is
  'Anuncios creados en Meta desde Drive por el Publicador de Marketing: cola y registro; acceso solo servidor con sesión Kairo y permiso marketing_publicar.';
