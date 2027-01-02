-- Cuatro tablas creadas sin RLS quedaban abiertas a la clave pública de Supabase
-- (02/01/2027). Kairo solo entra a la base desde el servidor, con service_role,
-- que no pasa por RLS: nada cambia para la app. Se puede correr dos veces.
set local lock_timeout = '5s';
alter table public.zadarma_calls enable row level security;
alter table public.order_events enable row level security;
alter table public.quick_replies enable row level security;
alter table public.finance_order_index enable row level security;
revoke all on public.zadarma_calls, public.order_events, public.quick_replies, public.finance_order_index from public, anon, authenticated;
grant select, insert, update, delete on public.zadarma_calls, public.order_events, public.quick_replies, public.finance_order_index to service_role;
