// Gastos recurrentes: la plantilla y el gasto de cada mes (09/12/2026).
//
// POR QUE EXISTE: iComfly (USD 45 al mes), Shopify, Zadarma, la API de
// WhatsApp, Make… se cargaban a mano en Gastos › Varios y se olvidaban
// (iComfly de Costa Rica faltó de agosto a noviembre de 2026). Además el
// formulario convertía siempre "a colones", también en Honduras, que cuenta en
// lempiras. Aquí el gasto queda en la moneda de la TIENDA.
//
// Puro (sin DB ni red): se prueba en tests/gastos-recurrentes.test.ts.

export const MONEDAS_RECURRENTE = ["USD", "PEN", "CRC", "HNL"] as const;
export type MonedaRecurrente = (typeof MONEDAS_RECURRENTE)[number];

export interface GastoRecurrente {
  id: number;
  store_id: number;
  platform: string;
  category: string;
  description: string;
  amount: number;
  currency: string;
  /** Unidades de la moneda de la tienda por 1 de `currency`; null = automático. */
  rate: number | null;
  day_of_month: number;
  active: boolean;
  last_month: string | null;
}

export const esMonedaRecurrente = (v: unknown): v is MonedaRecurrente =>
  (MONEDAS_RECURRENTE as readonly string[]).includes(String(v));

/** "2026-02" y 31 → "2026-02-28": el día del cobro en ese mes. */
export function fechaDelMes(month: string, day: number): string {
  const [y, m] = month.split("-").map(Number);
  const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const d = Math.min(Math.max(1, Math.trunc(day)), ultimo);
  return `${month}-${String(d).padStart(2, "0")}`;
}

/**
 * El gasto que toca crear hoy, o null. Solo el del mes en curso (no rellena
 * meses viejos: esos se cargan a mano) y solo una vez.
 */
export function gastoQueToca(rec: Pick<GastoRecurrente, "active" | "day_of_month" | "last_month">, hoy: string): { month: string; fecha: string } | null {
  if (!rec.active) return null;
  const month = hoy.slice(0, 7);
  if (rec.last_month && rec.last_month >= month) return null;
  const fecha = fechaDelMes(month, rec.day_of_month);
  return hoy >= fecha ? { month, fecha } : null;
}

/** Próxima fecha de cobro (para mostrar), desde hoy. */
export function proximoCobro(rec: Pick<GastoRecurrente, "day_of_month" | "last_month">, hoy: string): string {
  const month = hoy.slice(0, 7);
  // Este mes todavía no se creó: su fecha (si ya pasó, el cron lo crea hoy).
  if (!rec.last_month || rec.last_month < month) return fechaDelMes(month, rec.day_of_month);
  const [y, m] = month.split("-").map(Number);
  const siguiente = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  return fechaDelMes(siguiente, rec.day_of_month);
}

/**
 * El monto en la moneda de la tienda y la tasa usada, o el motivo por el que
 * no se puede convertir. `usdCrcHacienda`: tipo de cambio oficial del día.
 */
export function convertirAMonedaTienda(
  rec: Pick<GastoRecurrente, "amount" | "currency" | "rate">,
  monedaTienda: string,
  usdCrcHacienda: number | null,
): { monto: number; tasa: number } | { error: string } {
  const desde = rec.currency.toUpperCase();
  const hacia = monedaTienda.toUpperCase();
  const redondear = (v: number) => Math.round(v * 100) / 100;
  if (desde === hacia) return { monto: redondear(rec.amount), tasa: 1 };
  if (rec.rate && rec.rate > 0) return { monto: redondear(rec.amount * rec.rate), tasa: rec.rate };
  if (desde === "USD" && hacia === "CRC" && usdCrcHacienda && usdCrcHacienda > 0)
    return { monto: redondear(rec.amount * usdCrcHacienda), tasa: usdCrcHacienda };
  return { error: `Falta el tipo de cambio ${desde}→${hacia}: ponlo en el gasto recurrente.` };
}

/** La nota del gasto creado, con el formato que lee Gastos (monto original y tasa). */
export function notaDelGasto(rec: Pick<GastoRecurrente, "id" | "amount" | "currency">, monedaTienda: string, tasa: number): string {
  const lineas = [];
  if (rec.currency.toUpperCase() !== monedaTienda.toUpperCase()) {
    lineas.push(`Monto original: ${rec.currency.toUpperCase()} ${rec.amount.toFixed(2)}`);
    lineas.push(`Tipo de cambio ${rec.currency.toUpperCase()}->${monedaTienda.toUpperCase()}: ${tasa}`);
  }
  lineas.push(`Nota: gasto recurrente #${rec.id}`);
  return lineas.join("\n");
}
