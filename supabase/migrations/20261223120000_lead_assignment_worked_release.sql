-- Reparto automático de leads (23/12/2026): lo que una asesora trabajó también
-- se libera si ella no vuelve.
--
-- POR QUÉ: hasta acá un lead trabajado quedaba a nombre de su dueña para
-- siempre, aunque ella ya no entrara a Leads. Al 23/12 había 90 así en Costa
-- Rica y 325 en Honduras: recontactos prometidos que nadie iba a hacer.
--
-- QUÉ CAMBIA (dos funciones, ninguna tabla ni ningún dato):
--   - lead_assignment_activity devuelve además recent_work: los leads que
--     alguien trabajó en los últimos p_recent_minutes. Con eso el reparto
--     distingue "lo trabajó y no volvió" de "lo están trabajando ahora".
--   - lead_assignment_apply acepta worked = true en un cambio: deja pasar un
--     lead que su dueña anterior trabajó, salvo que lo haya tocado en los
--     últimos 30 minutos. Los cambios sin worked se validan igual que antes.
--
-- Los plazos (24 h y 72 h) viven en lib/leads-assignment.ts. Sin esta migración
-- la app funciona igual, pero no libera lo trabajado. Re-ejecutable.

create or replace function public.lead_assignment_activity(p_store bigint, p_recent_minutes integer, p_lead_ids bigint[])
returns jsonb language sql stable security invoker set search_path = public as $$
  with params as (
    select now() - make_interval(mins => greatest(coalesce(p_recent_minutes, 30), 0)) as recent_since
  ),
  protegidos as (
    select l.id
      from public.leads l
      left join public.kairo_users u on u.id = l.claimed_by
      cross join params p
     where l.store_id = p_store
       and l.id = any(coalesce(p_lead_ids, '{}'::bigint[]))
       and l.claimed_by is not null
       and (
         exists (
           select 1 from public.lead_calls c
            where c.lead_id = l.id
              and (l.claimed_at is null or c.occurred_at >= l.claimed_at)
              and (c.kairo_user_id = l.claimed_by or (u.staff_id is not null and c.vendedora = u.staff_id))
         )
         or exists (
           select 1 from public.zadarma_calls z
            where z.lead_id = l.id
              and u.staff_id is not null and z.vendedora = u.staff_id
              and (l.claimed_at is null or z.started_at >= l.claimed_at)
         )
         or exists (
           select 1 from public.lead_calls c
            where c.lead_id = l.id
              and c.occurred_at >= p.recent_since
              and (c.kairo_user_id is not null or c.vendedora is not null)
         )
         or exists (
           select 1 from public.zadarma_calls z
            where z.lead_id = l.id
              and z.started_at >= p.recent_since
         )
       )
  ),
  trabajo_reciente as (
    select l.id
      from public.leads l
      cross join params p
     where l.store_id = p_store
       and l.id = any(coalesce(p_lead_ids, '{}'::bigint[]))
       and (
         exists (
           select 1 from public.lead_calls c
            where c.lead_id = l.id
              and c.occurred_at >= p.recent_since
              and (c.kairo_user_id is not null or c.vendedora is not null)
         )
         or exists (
           select 1 from public.zadarma_calls z
            where z.lead_id = l.id
              and z.started_at >= p.recent_since
         )
       )
  ),
  recientes as (
    select distinct on (c.lead_id) c.lead_id, c.kairo_user_id
      from public.lead_calls c
      join public.leads l on l.id = c.lead_id
      cross join params p
     where c.store_id = p_store
       and c.occurred_at >= p.recent_since
       and c.kairo_user_id is not null
       and l.claimed_by is null
     order by c.lead_id, c.occurred_at desc
  )
  select jsonb_build_object(
    'protected', coalesce((select jsonb_agg(id) from protegidos), '[]'::jsonb),
    'recent_work', coalesce((select jsonb_agg(id) from trabajo_reciente), '[]'::jsonb),
    'recent', coalesce(
      (select jsonb_agg(jsonb_build_object('lead_id', lead_id, 'user_id', kairo_user_id)) from recientes),
      '[]'::jsonb
    )
  );
$$;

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
  update public.leads l
     set claimed_by = c.to_user, claimed_at = now()
    from jsonb_to_recordset(coalesce(p_changes, '[]'::jsonb)) as c(lead_id bigint, from_user bigint, to_user bigint, worked boolean)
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
     );
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function public.lead_assignment_activity(bigint, integer, bigint[]) from public, anon, authenticated;
revoke all on function public.lead_assignment_apply(bigint, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.lead_assignment_activity(bigint, integer, bigint[]) to service_role;
grant execute on function public.lead_assignment_apply(bigint, uuid, jsonb) to service_role;
