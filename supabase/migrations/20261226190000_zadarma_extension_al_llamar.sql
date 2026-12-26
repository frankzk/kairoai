-- Extensiones de Zadarma: la tiene quien llama, no quien tiene Kairo abierto.
--
-- POR QUÉ: cada persona con Kairo abierto se quedaba con una extensión aunque
-- no llamara. El 26/12 había 5 ocupadas y como mucho 2 llamadas a la vez, y la
-- sexta persona no podía llamar.
--
-- QUÉ CAMBIA:
--   - zadarma_prestar_extension reemplaza a zadarma_prestar. Al abrir Kairo solo
--     presta una LIBRE. Al pulsar «Llamar» (p_llamar), si no hay libres, toma la
--     de quien lleva más tiempo sin llamar. Nunca la de alguien en llamada.
--   - zadarma_prestamos guarda el último uso, hasta cuándo está protegida por
--     una llamada, y si esa página sabe recuperar una extensión al llamar
--     (dinamica). A una página abierta antes de este cambio solo se le quita
--     tras 20 minutos sin llamar: no avisa cuándo está en llamada.
--   - zadarma_usar: justo antes de marcar, confirma que la extensión sigue
--     siendo de esa persona y la protege.
--   - zadarma_fin_llamada: al colgar deja de estar protegida.
--   - zadarma_devolver ya no suelta una extensión en plena llamada (pasaba al
--     cerrar otra pestaña de la misma persona).
--
-- zadarma_prestar se conserva para la versión anterior de la app.
-- Solo service role. Re-ejecutable.

alter table public.zadarma_prestamos
  add column if not exists uso timestamptz,
  add column if not exists llamada_hasta timestamptz,
  add column if not exists dinamica boolean not null default false;

-- Los préstamos abiertos ahora mismo cuentan como recién usados: no se sabe si
-- están en una llamada.
update public.zadarma_prestamos set uso = now() where hasta is null and uso is null and not dinamica;

create or replace function public.zadarma_prestar_extension(
  p_user bigint, p_staff bigint, p_store bigint, p_vence_seg int default 120,
  p_llamar boolean default false, p_en_llamada boolean default false, p_dinamica boolean default false
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_id bigint;
  v_sip text;
  v_ahora timestamptz := now();
  -- Señal de vida cada 60 s: en llamada queda protegida hasta la siguiente, con
  -- margen. Para llamar, lo que tarda en conectar y marcar.
  v_protegida timestamptz := case when p_en_llamada then v_ahora + interval '130 seconds'
                                  when p_llamar then v_ahora + interval '45 seconds' end;
begin
  perform pg_advisory_xact_lock(hashtext('zadarma_prestar'));

  update zadarma_prestamos set hasta = latido
   where hasta is null and latido < v_ahora - make_interval(secs => p_vence_seg);

  -- Ya tiene una abierta (otra pestaña, o la señal de vida): se renueva.
  select p.id, p.sip into v_id, v_sip from zadarma_prestamos p
    join zadarma_extensiones e on e.sip = p.sip and e.activa
   where p.hasta is null and p.kairo_user_id = p_user
     and coalesce(p.staff_id, -1) = coalesce(p_staff, -1)
     and (e.store_id is null or e.store_id = p_store)
   order by p.desde desc limit 1;
  if v_sip is not null then
    update zadarma_prestamos
       set latido = v_ahora,
           dinamica = dinamica or p_dinamica,
           uso = case when v_protegida is not null then v_ahora else uso end,
           llamada_hasta = greatest(llamada_hasta, v_protegida)
     where id = v_id;
    return v_sip;
  end if;

  -- Una libre: primero la de su tienda, después la que esa asesora usó la
  -- última vez (o tiene fija en la planilla), después cualquiera.
  select e.sip into v_sip from zadarma_extensiones e
   where e.activa and (e.store_id is null or e.store_id = p_store)
     and not exists (select 1 from zadarma_prestamos p where p.sip = e.sip and p.hasta is null)
   order by (e.store_id is not distinct from p_store) desc,
            (e.sip = (select ps.zadarma_sip from payroll_staff ps where ps.id = p_staff)) desc,
            (select max(p.desde) from zadarma_prestamos p
              where p.sip = e.sip and p.staff_id is not distinct from p_staff and p_staff is not null) desc nulls last,
            e.sip
   limit 1;

  -- Ninguna libre y va a llamar: primero la de quien no ha llamado, después la
  -- de quien lleva más tiempo sin hacerlo.
  if v_sip is null and p_llamar then
    select p.id, p.sip into v_id, v_sip from zadarma_prestamos p
      join zadarma_extensiones e on e.sip = p.sip and e.activa
     where p.hasta is null
       and (e.store_id is null or e.store_id = p_store)
       and (p.llamada_hasta is null or p.llamada_hasta <= v_ahora)
       and (p.uso is null or p.uso < v_ahora - interval '10 seconds')
       and (p.dinamica or coalesce(p.uso, p.desde) < v_ahora - interval '20 minutes')
     order by (p.uso is null) desc, coalesce(p.uso, p.desde), p.id
     limit 1;
    if v_sip is not null then
      update zadarma_prestamos set hasta = v_ahora where sip = v_sip and hasta is null;
    end if;
  end if;

  if v_sip is null then
    return null;
  end if;
  insert into zadarma_prestamos (sip, kairo_user_id, staff_id, store_id, desde, latido, uso, llamada_hasta, dinamica)
  values (v_sip, p_user, p_staff, p_store, v_ahora, v_ahora,
          case when v_protegida is not null then v_ahora end, v_protegida, p_dinamica);
  return v_sip;
end $$;

-- La versión anterior de la app: igual que antes, solo presta libres.
create or replace function public.zadarma_prestar(
  p_user bigint, p_staff bigint, p_store bigint, p_vence_seg int default 120
) returns text
language sql security definer set search_path = public as $$
  select public.zadarma_prestar_extension(p_user, p_staff, p_store, p_vence_seg);
$$;

-- Antes de marcar. false = la extensión ya es de otra persona. Sin p_sip (página
-- anterior a este cambio) solo anota el uso.
create or replace function public.zadarma_usar(p_user bigint, p_sip text default null)
returns boolean
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  perform pg_advisory_xact_lock(hashtext('zadarma_prestar'));
  update zadarma_prestamos
     set uso = now(),
         llamada_hasta = case when p_sip is null then llamada_hasta
                              else greatest(llamada_hasta, now() + interval '45 seconds') end
   where hasta is null and kairo_user_id = p_user and (p_sip is null or sip = p_sip);
  get diagnostics v_n = row_count;
  return p_sip is null or v_n > 0;
end $$;

create or replace function public.zadarma_fin_llamada(p_user bigint, p_sip text)
returns void
language sql security definer set search_path = public as $$
  update zadarma_prestamos set llamada_hasta = null, uso = now()
   where hasta is null and kairo_user_id = p_user and sip = p_sip;
$$;

create or replace function public.zadarma_devolver(p_user bigint, p_sip text)
returns void
language sql security definer set search_path = public as $$
  update zadarma_prestamos set hasta = now()
   where hasta is null and kairo_user_id = p_user and sip = p_sip
     and (llamada_hasta is null or llamada_hasta <= now());
$$;

revoke all on function public.zadarma_prestar_extension(bigint, bigint, bigint, int, boolean, boolean, boolean) from public, anon, authenticated;
revoke all on function public.zadarma_prestar(bigint, bigint, bigint, int) from public, anon, authenticated;
revoke all on function public.zadarma_usar(bigint, text) from public, anon, authenticated;
revoke all on function public.zadarma_fin_llamada(bigint, text) from public, anon, authenticated;
revoke all on function public.zadarma_devolver(bigint, text) from public, anon, authenticated;
grant execute on function public.zadarma_prestar_extension(bigint, bigint, bigint, int, boolean, boolean, boolean) to service_role;
grant execute on function public.zadarma_prestar(bigint, bigint, bigint, int) to service_role;
grant execute on function public.zadarma_usar(bigint, text) to service_role;
grant execute on function public.zadarma_fin_llamada(bigint, text) to service_role;
grant execute on function public.zadarma_devolver(bigint, text) to service_role;
