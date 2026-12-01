-- Mireva El Salvador (01/12/2026).
--
-- Pedido de la dueña: "Integremos Mireva El Salvador a Kairo: funciona igual
-- que Honduras y Costa Rica, pero sin ShipHero. Los pedidos se suben a Drop
-- (app.soydrop.com)". La tienda vive en lib/store-config.ts (id 6, código
-- mireva-sv, USD, America/El_Salvador, Forza); aquí solo su fila en `stores`,
-- que casi todas las tablas de Kairo referencian por FK (leads, pedidos de
-- iComfly, novedades, Marketing, telefonía…): sin ella, la primera escritura
-- de El Salvador falla.
--
-- Ids fijos como el resto (el código los usa): 1 CR, 2 HN, 3-5 Kenku, 6 SV.
-- No pisa una fila existente (ON CONFLICT DO NOTHING). Re-ejecutable.
--
-- Sin Shopify: shopify_created_at_min queda NULL y no se crea su fila de
-- `store_integrations` (shopify). Courier: Forza, como Honduras (las guías
-- FD… se rastrean igual); Drop es solo la plataforma donde se suben los
-- pedidos, no se integra.

INSERT INTO public.stores
  (id, code, name, short_name, country_code, currency, timezone, locale,
   shopify_created_at_min, default_courier_code, active, metadata)
VALUES
  (6, 'mireva-sv', 'Mireva El Salvador', 'El Salvador', 'SV', 'USD',
   'America/El_Salvador', 'es-SV', NULL, 'forza', true,
   '{"sin_shopify": true, "plataforma_despacho": "Drop"}'::jsonb)
ON CONFLICT DO NOTHING;

-- La secuencia sigue después de los ids fijos.
SELECT setval('public.stores_id_seq', GREATEST((SELECT max(id) FROM public.stores), 1));

-- Cuenta de courier de la tienda (la misma forma que Honduras en 0019): la lee
-- /api/platform/couriers. Solo nombra el courier; no guarda secretos.
INSERT INTO public.courier_accounts (store_id, courier_code, display_name, country_code, mode)
SELECT id, 'forza', 'Forza', country_code, 'both'
FROM public.stores
WHERE code = 'mireva-sv'
ON CONFLICT (store_id, courier_code) DO NOTHING;

NOTIFY pgrst, 'reload schema';
