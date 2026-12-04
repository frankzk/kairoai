-- Claves del conector MCP de Kairo (04/12/2026).
--
-- El conector MCP de solo lectura (POST /api/mcp, lib/kairo-mcp.ts) deja que un
-- asistente externo lea los datos de Marketing. Sus claves se crean y se apagan
-- desde Kairo (Usuarios y accesos › Claves para asistentes), una por asistente,
-- para poder cortarle el acceso a uno sin tocar a los demás.
--
-- De cada clave se guarda SOLO su huella (sha256): la clave completa se muestra
-- una vez, al crearla, y no se puede volver a ver. `key_prefix` son sus primeros
-- caracteres, para reconocerla en la lista. `tiendas` son los códigos de tienda
-- que puede leer. `revoked_at` la apaga para siempre (no se reactiva: se crea
-- otra). `last_used_at` se actualiza como mucho cada 5 minutos.
--
-- Solo service role (RLS activa sin políticas). Re-ejecutable. Sin ella, la
-- pantalla dice "pendiente" y el conector sigue funcionando solo con la
-- variable KAIRO_MCP_TOKEN, si existe.

create table if not exists public.kairo_mcp_keys (
  id            bigint generated always as identity primary key,
  nombre        text        not null,
  key_prefix    text        not null,
  key_hash      text        not null unique,
  tiendas       text[]      not null default '{}',
  created_by    text        not null default '',
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  revoked_by    text
);

alter table public.kairo_mcp_keys enable row level security;
