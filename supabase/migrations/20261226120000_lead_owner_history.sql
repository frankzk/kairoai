-- Historial de quién tuvo cada lead (reparto automático).
--
-- POR QUÉ: leads.claimed_by solo guarda la dueña de ahora. Cuando el reparto
-- pasa un lead a otra asesora se perdía quién lo tenía antes, desde cuándo y
-- por qué se movió.
--
-- QUÉ HACE:
--   - lead_owner_history: una fila por traspaso. from_since guarda desde cuándo
--     lo tenía la dueña anterior, así el primer traspaso de cada lead también
--     dice algo de antes sin copiar los leads actuales.
--   - lead_assignment_apply (la única que escribe claimed_by) anota cada
--     traspaso en la MISMA sentencia que cambia la dueña: o pasan las dos cosas
--     o ninguna. Lee motivo de cada cambio; sin motivo (versión anterior de la
--     app) queda en null. Las validaciones no cambian.
--
-- No toca datos existentes: lo anterior a esta migración no se puede reconstruir.
-- Solo service role (RLS activa sin políticas). Re-ejecutable.

create table if not exists public.lead_owner_history (
  id          bigint generated always as identity primary key,
  store_id    bigint not null references public.stores(id) on delete cascade,
  lead_id     bigint not null references public.leads(id) on delete cascade,
  from_user   bigint references public.kairo_users(id) on delete set null,
  from_since  timestamptz,
  to_user     bigint references public.kairo_users(id) on delete set null,
  motivo      text check (motivo in ('nuevo', 'liberado', 'trabajado', 'rebalanceo')),
  changed_at  timestamptz not null default now()
);

create index if not exists lead_owner_history_lead_idx
  on public.lead_owner_history (lead_id, changed_at desc);

alter table public.lead_owner_history enable row level security;
revoke all on table public.lead_owner_history from public, anon, authenticated;
grant select, insert on table public.lead_owner_history to service_role;

create or replace function public.lead_assignment_apply(p_store bigint, p_token uuid, p_changes jsonb)
returns integer language plpgsql security invoker set search_path = public as $$
declare v_count integer;
begin
  if p_token is null or not exists (
    select 1 from public.lead_assignment_settings s
     where s.store_id = p_store and s.enabled and s.lease_token = p_token and s.lease_until > now()
  ) then
    return -1;
  end if;
  with cambios as (
    update public.leads l
       set claimed_by = c.to_user, claimed_at = now()
      from jsonb_to_recordset(coalesce(p_changes, '[]'::jsonb))
             as c(lead_id bigint, from_user bigint, to_user bigint, worked boolean, motivo text)
      join public.leads antes on antes.id = c.lead_id
     where l.id = c.lead_id
       and l.store_id = p_store
       and c.to_user is not null
       and l.claimed_by is not distinct from c.from_user
       and exists (select 1 from public.kairo_users u where u.id = c.to_user and u.activo)
       and (
         c.from_user is null
         or not exists (
           select 1
             from public.lead_calls lc
             left join public.kairo_users fu on fu.id = c.from_user
            where lc.lead_id = l.id
              -- Lo trabajado por una dueña que no volvió (worked): solo lo frena que
              -- ella lo haya tocado en los últimos 30 minutos.
              and case when coalesce(c.worked, false)
                       then lc.occurred_at >= now() - interval '30 minutes'
                       else l.claimed_at is null or lc.occurred_at >= l.claimed_at end
              and (lc.kairo_user_id = c.from_user or (fu.staff_id is not null and lc.vendedora = fu.staff_id))
         )
       )
    returning l.id, c.from_user, antes.claimed_at as from_since, c.to_user, c.motivo
  ),
  historial as (
    insert into public.lead_owner_history (store_id, lead_id, from_user, from_since, to_user, motivo, changed_at)
    select p_store, id, from_user,
           case when from_user is not null then from_since end,
           to_user,
           case when motivo in ('nuevo', 'liberado', 'trabajado', 'rebalanceo') then motivo end,
           now()
      from cambios
  )
  select count(*) into v_count from cambios;
  return v_count;
end $$;

revoke all on function public.lead_assignment_apply(bigint, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.lead_assignment_apply(bigint, uuid, jsonb) to service_role;
