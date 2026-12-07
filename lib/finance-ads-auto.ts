// Gasto de Ads automático en el cierre mensual (06/12/2026).
//
// POR QUE EXISTE: la línea "Ads" del cierre solo sumaba los gastos de tipo
// "ads" cargados a mano en Gastos. Honduras nunca cargó ninguno y en Costa Rica
// el último es de julio de 2026: el cierre de noviembre de Honduras decía L 0
// de Ads y la utilidad neta salía inflada.
//
// Regla:
// - Si el mes tiene gastos de Ads cargados a mano, mandan ellos (no se suma lo
//   automático encima: sería contar dos veces).
// - Si no, el mes toma el gasto real de Meta (todas las cuentas de la tienda)
//   y de TikTok (lo que manda Make a tiktok_ads_diario).
// - Todo pasa a la moneda de la tienda con el tipo de cambio de Marketing de
//   hoy (no histórico: los meses viejos quedan reexpresados a la tasa actual).
//   Lo que no se puede convertir no se inventa: queda fuera y se dice.
//
// Puro: se prueba en tests/finance-ads-auto.test.ts.
import type { UsdRate } from "./marketing-charlie-types";
import { localPerUsd } from "./marketing-cpa-target";
import { asUsd } from "./marketing-usd-rate";
import type { MonthlyCloseRow } from "./finance-orders";

export interface AdsSpendLine {
  /** "YYYY-MM". */
  month: string;
  platform: "meta" | "tiktok";
  amount: number;
  currency: string;
}

export interface AutoAdsMonth {
  month: string;
  /** En la moneda de la tienda. */
  meta: number;
  tiktok: number;
  total: number;
  /** Importes que no se pudieron convertir, p. ej. "USD 120.50 (Meta)". */
  unconverted: string[];
}

export interface AutoAdsResult {
  months: Record<string, AutoAdsMonth>;
  /** Fuentes que no se pudieron leer (sin detalles del proveedor). */
  errors: string[];
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** El importe en la moneda de la tienda; null si falta el tipo de cambio. */
export function toStoreCurrency(
  amount: number,
  currency: string,
  storeCurrency: string,
  fx: UsdRate | null,
): number | null {
  const from = currency.toUpperCase();
  const to = storeCurrency.toUpperCase();
  if (!Number.isFinite(amount)) return null;
  if (from === to) return amount;
  const usd = asUsd(amount, from, fx);
  const rate = localPerUsd(to, fx);
  return usd == null || rate == null ? null : usd * rate;
}

/** Suma por mes, ya en la moneda de la tienda. */
export function sumAdsByMonth(
  lines: AdsSpendLine[],
  storeCurrency: string,
  fx: UsdRate | null,
): Record<string, AutoAdsMonth> {
  const months: Record<string, AutoAdsMonth> = {};
  const pending = new Map<string, number>();
  for (const line of lines) {
    if (!(line.amount > 0)) continue;
    const month = (months[line.month] ??= {
      month: line.month,
      meta: 0,
      tiktok: 0,
      total: 0,
      unconverted: [],
    });
    const local = toStoreCurrency(line.amount, line.currency, storeCurrency, fx);
    if (local == null) {
      const key = `${line.month}|${line.currency.toUpperCase()}|${line.platform}`;
      pending.set(key, (pending.get(key) ?? 0) + line.amount);
      continue;
    }
    month[line.platform] += local;
  }
  for (const [key, amount] of Array.from(pending)) {
    const [month, currency, platform] = key.split("|");
    months[month].unconverted.push(
      `${currency} ${amount.toFixed(2)} (${platform === "meta" ? "Meta" : "TikTok"})`,
    );
  }
  for (const month of Object.values(months)) {
    month.meta = round2(month.meta);
    month.tiktok = round2(month.tiktok);
    month.total = round2(month.meta + month.tiktok);
  }
  return months;
}

/**
 * Mete el gasto automático en los meses sin Ads cargados a mano. `manualMonths`
 * son los meses con al menos un gasto de tipo "ads".
 */
export function applyAutoAds(
  rows: MonthlyCloseRow[],
  auto: AutoAdsResult | null,
  manualMonths: Set<string>,
  errors: string[] = auto?.errors ?? [],
): MonthlyCloseRow[] {
  return rows.map((row) => {
    if (manualMonths.has(row.month)) return { ...row, ads_source: "manual" as const };
    const notice = errors.length ? { ads_errors: errors } : {};
    const month = auto?.months[row.month];
    if (!month || (month.total <= 0 && !month.unconverted.length)) return { ...row, ...notice };
    return {
      ...row,
      ...notice,
      ads: round2(row.ads + month.total),
      net_profit: round2(row.net_profit - month.total),
      ads_source: "auto" as const,
      ads_meta: month.meta,
      ads_tiktok: month.tiktok,
      ads_unconverted: month.unconverted,
    };
  });
}

/** Meses ("YYYY-MM") de la lista de gastos que tienen Ads cargados a mano. */
export function manualAdsMonths(
  expenses: Array<{ type: string; month?: string | null; expense_date?: string | null }>,
): Set<string> {
  const months = new Set<string>();
  for (const expense of expenses) {
    if (expense.type !== "ads") continue;
    const month = (expense.month || expense.expense_date || "").slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(month)) months.add(month);
  }
  return months;
}
