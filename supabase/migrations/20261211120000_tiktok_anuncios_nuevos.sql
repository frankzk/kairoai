-- Anuncios nuevos de TikTok por día (11/12/2026).
--
-- Make manda a `tiktok_anuncios_diario` una fila por anuncio y por día con
-- entrega. TikTok no manda la fecha de creación, así que un anuncio es "nuevo"
-- el primer día en que aparece. Esa cuenta necesita mirar TODA la historia de
-- cada anuncio (54 000 filas en Costa Rica): se hace aquí, en la base, y no
-- bajando las filas a la app. La usa la gráfica de Marketing › Tendencia del
-- CPA (lib/tiktok-anuncios-nuevos.ts).
--
-- Solo lectura. El primer día de datos de la tienda no cuenta: ese día todos
-- los anuncios "aparecen" a la vez. Re-ejecutable. Sin la función, la gráfica
-- avisa que falta y sigue mostrando Meta.
create or replace function public.tiktok_anuncios_nuevos(p_store_id bigint, p_from date, p_to date)
returns table (
  ad_id           text,
  ad_name         text,
  campaign_name   text,
  advertiser_id   text,
  advertiser_name text,
  primer_dia      date,
  spend           numeric,
  currency        text
)
language sql
stable
set search_path = public
as $$
  with primero as (
    select t.advertiser_id, t.ad_id, min(t.fecha) as primer_dia
    from tiktok_anuncios_diario t
    where t.store_id = p_store_id
    group by 1, 2
  ),
  inicio as (
    select min(fecha) as desde from tiktok_anuncios_diario where store_id = p_store_id
  ),
  nuevos as (
    select p.advertiser_id, p.ad_id, p.primer_dia
    from primero p, inicio i
    where p.primer_dia between p_from and p_to and p.primer_dia > i.desde
  )
  select
    n.ad_id,
    (array_agg(t.ad_name order by t.fecha desc))[1],
    (array_agg(t.campaign_name order by t.fecha desc))[1],
    n.advertiser_id,
    (array_agg(t.advertiser_name order by t.fecha desc))[1],
    n.primer_dia,
    sum(t.spend),
    max(t.currency)
  from nuevos n
  join tiktok_anuncios_diario t
    on t.store_id = p_store_id
   and t.advertiser_id = n.advertiser_id
   and t.ad_id = n.ad_id
   and t.fecha <= p_to
  group by n.ad_id, n.advertiser_id, n.primer_dia
$$;

revoke all on function public.tiktok_anuncios_nuevos(bigint, date, date) from public, anon, authenticated;
grant execute on function public.tiktok_anuncios_nuevos(bigint, date, date) to service_role;
