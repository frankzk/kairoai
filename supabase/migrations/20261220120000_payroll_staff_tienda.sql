-- Planilla: la tienda de cada persona (20/12/2026).
--
-- El personal era una sola lista para todas las tiendas: quien cobra en
-- Mireva Honduras salía en la planilla de Costa Rica, y «Aplicar salarios» la
-- volvía a agregar. Con la tienda, cada quincena solo toma a su gente. Leads,
-- llamadas y el resto de Kairo siguen viendo a todo el personal.
--
-- Quien no tenía tienda queda en Costa Rica (las únicas quincenas creadas
-- hasta hoy son de Costa Rica); se cambia en «Personal y salarios».
ALTER TABLE payroll_staff ADD COLUMN IF NOT EXISTS store_id BIGINT REFERENCES stores(id);
UPDATE payroll_staff SET store_id = (SELECT id FROM stores WHERE code = 'mireva-cr') WHERE store_id IS NULL;
-- Por omisión, Costa Rica: así lo que crea personal sin decir la tienda (una
-- versión anterior de Kairo, mientras se publica la nueva) no falla.
DO $$
DECLARE cr BIGINT;
BEGIN
  SELECT id INTO cr FROM stores WHERE code = 'mireva-cr';
  EXECUTE format('ALTER TABLE payroll_staff ALTER COLUMN store_id SET DEFAULT %s', cr);
END $$;
ALTER TABLE payroll_staff ALTER COLUMN store_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS payroll_staff_store_idx ON payroll_staff (store_id);
