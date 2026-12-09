-- Planilla: fecha de salida de una persona (09/12/2026).
--
-- Quien deja de trabajar seguía saliendo en cada quincena nueva. Con la fecha
-- de salida, una quincena la incluye solo si empieza en o antes de esa fecha
-- (su último sueldo); las quincenas anteriores conservan su registro.
-- Sin la columna, Kairo funciona como antes (solo `active`).
ALTER TABLE payroll_staff ADD COLUMN IF NOT EXISTS fecha_salida DATE;
