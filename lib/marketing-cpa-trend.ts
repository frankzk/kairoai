// Tendencia del CPA real por día (04/12/2026). Pedido del dueño: ver el CPA
// real día a día junto al gasto, "para ver si el CPA sube porque escalaste o
// porque el anuncio se cansó", y no decidir antes de tiempo: un día o un
// producto con pocos pedidos y poco gasto se marca "todavía sin datos
// suficientes". Además, ir a "donde está el dinero": los pocos productos que
// concentran el gasto por encima de la meta.
//
// Mismo CPA que el titular del Resumen (gasto en pauta ÷ pedidos reales, sin
// anulados, lib/marketing-real-cpa.ts), calculado por día con lo que el
// Resumen ya carga: los pedidos reales de hoy y los 13 días anteriores
// (/api/marketing/control) y el gasto diario por campaña del mismo rango.
// Puro: se prueba en tests/marketing-cpa-trend.test.ts.
import type { UsdRate } from "./marketing-charlie-types";
import type { RealOrderDay } from "./marketing-real-orders";
import type { ProductHighlight } from "./marketing-resumen";
import type { MarketingSources } from "./marketing-source-types";
import { moneyText } from "./marketing-copy";
import { shiftDate } from "./marketing-dates";
import { MARKETING_TARGETS, type MarketingTargets } from "./marketing-targets";
import { asUsd } from "./marketing-usd-rate";

export type TrendPlatform = "meta" | "tiktok";
export const TREND_PLATFORM_LABEL: Record<TrendPlatform, string> = {
  meta: "Meta",
  tiktok: "TikTok",
};

const usd = (value: number | null) => moneyText(value, "USD");
const pct = (value: number) =>
  new Intl.NumberFormat("es-CR", { style: "percent", maximumFractionDigits: 0 }).format(Math.abs(value));
const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Gasto en USD de una plataforma en un día. null = no se sabe (no se asume
 * cero): la fuente no respondió, una campaña vino sin detalle diario, la
 * moneda no se pudo convertir, o TikTok todavía no mandó ese día (llega con un
 * día de atraso). Una tienda sin esa plataforma suma 0.
 */
export function platformDaySpend(
  sources: MarketingSources | null,
  platform: TrendPlatform,
  date: string,
  fx: UsdRate | null,
): number | null {
  const source = sources?.[platform];
  if (!source || source.status !== "ready") return null;
  if (source.notConnected) return 0;
  const accounts = source.data?.accounts ?? [];
  if (!accounts.length) return null;
  let total = 0;
  for (const account of accounts) {
    if (platform === "tiktok") {
      const through =
        account.campaigns
          .flatMap((c) => c.daily?.map((d) => d.date) ?? [])
          .sort()
          .at(-1) ?? null;
      if (through == null || date > through) return null;
    }
    let native = 0;
    for (const campaign of account.campaigns) {
      // Una campaña con gasto pero sin su detalle por día deja el día sin
      // dato; una sin gasto en todo el rango no aporta nada.
      if (!campaign.daily) {
        if (campaign.spend > 0) return null;
        continue;
      }
      for (const day of campaign.daily) if (day.date === date) native += day.spend;
    }
    const converted = asUsd(native, account.currency, fx);
    if (converted == null) return null;
    total += converted;
  }
  return round2(total);
}

export interface CpaTrendDay {
  date: string;
  created: number;
  real: number;
  meta: number | null;
  tiktok: number | null;
  /** Meta + TikTok; null si falta alguna. */
  spendUsd: number | null;
  /** Gasto del día ÷ pedidos reales creados ese día. null sin gasto completo o sin pedidos. */
  cpa: number | null;
  /** Gasto del día ÷ todos los pedidos creados ese día, anulados incluidos (el «CPA con todos los pedidos» del Resumen). */
  cpaAll: number | null;
  /** Hoy: el día sigue en curso. */
  today: boolean;
  /** Hoy y los últimos días: todavía pueden anularse pedidos y el CPA puede subir. */
  open: boolean;
  /** Suficientes pedidos reales o gasto para leer el CPA de ese día. */
  enough: boolean;
  /** Plataformas sin gasto conocido ese día. */
  missing: TrendPlatform[];
}

/** ¿Hay muestra para evaluar? Pedidos reales suficientes, o ya se gastó varias veces el CPA meta. */
export function enoughToJudge(
  realOrders: number,
  spendUsd: number | null,
  t: MarketingTargets = MARKETING_TARGETS,
): boolean {
  return realOrders >= t.evalMinRealOrders || (spendUsd ?? 0) >= t.evalSpendMultiple * t.cpaUsd;
}

/** Lo que falta para evaluar (para decirlo en la interfaz). */
export function missingToJudge(
  realOrders: number,
  spendUsd: number | null,
  t: MarketingTargets = MARKETING_TARGETS,
): { orders: number; spendUsd: number } {
  return {
    orders: Math.max(0, t.evalMinRealOrders - realOrders),
    spendUsd: round2(Math.max(0, t.evalSpendMultiple * t.cpaUsd - (spendUsd ?? 0))),
  };
}

export function buildCpaTrend(input: {
  days: Array<Pick<RealOrderDay, "date" | "created" | "real">>;
  sources: MarketingSources | null;
  fx: UsdRate | null;
  today: string;
  t?: MarketingTargets;
}): CpaTrendDay[] {
  const t = input.t ?? MARKETING_TARGETS;
  const openFrom = shiftDate(input.today, -(t.cancelOpenDays - 1));
  return [...input.days]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((day) => {
      const meta = platformDaySpend(input.sources, "meta", day.date, input.fx);
      const tiktok = platformDaySpend(input.sources, "tiktok", day.date, input.fx);
      const spendUsd = meta != null && tiktok != null ? round2(meta + tiktok) : null;
      const missing: TrendPlatform[] = [];
      if (meta == null) missing.push("meta");
      if (tiktok == null) missing.push("tiktok");
      return {
        date: day.date,
        created: day.created,
        real: day.real,
        meta,
        tiktok,
        spendUsd,
        cpa: spendUsd != null && day.real > 0 ? spendUsd / day.real : null,
        cpaAll: spendUsd != null && day.created > 0 ? spendUsd / day.created : null,
        today: day.date === input.today,
        open: day.date >= openFrom,
        enough: enoughToJudge(day.real, spendUsd, t),
        missing,
      };
    });
}

/** Días que sirven para comparar: cerrados (no hoy), con gasto completo y muestra suficiente. */
export const comparableDays = (days: CpaTrendDay[]) =>
  days.filter((d) => !d.today && d.cpa != null && d.enough);

export type CpaTrendKind =
  | "pocos_dias"
  | "estable"
  | "sube_con_gasto"
  | "sube_sin_gasto"
  | "baja_con_gasto"
  | "baja";

export interface CpaTrendReading {
  kind: CpaTrendKind;
  /** Días comparables que hay. */
  available: number;
  /** Días de cada lado de la comparación (0 si no alcanza). */
  window: number;
  recentCpa: number | null;
  previousCpa: number | null;
  /** Cambio del CPA real, reciente contra anterior (0,12 = +12 %). */
  cpaChange: number | null;
  /** Lo mismo con todos los pedidos creados (anulados incluidos). */
  recentCpaAll: number | null;
  previousCpaAll: number | null;
  cpaAllChange: number | null;
  /** Cambio del gasto diario promedio. */
  spendChange: number | null;
  /** Días comparables seguidos, desde el último, por encima de la meta. */
  streakOver: number;
}

/**
 * ¿El CPA real sube o baja, y viene con más gasto o no? Compara los últimos
 * días comparables contra los anteriores (CPA de cada tramo = su gasto ÷ sus
 * pedidos reales, no el promedio de los CPA diarios). Con menos de
 * `trendMinDays` días no se lee nada: es mejor decir "faltan días" que
 * decidir con dos puntos.
 */
export function readCpaTrend(
  days: CpaTrendDay[],
  t: MarketingTargets = MARKETING_TARGETS,
): CpaTrendReading {
  const usable = comparableDays(days);
  let streakOver = 0;
  for (let i = usable.length - 1; i >= 0 && (usable[i].cpa as number) > t.cpaUsd; i--) streakOver++;
  const base: CpaTrendReading = {
    kind: "pocos_dias",
    available: usable.length,
    window: 0,
    recentCpa: null,
    previousCpa: null,
    cpaChange: null,
    recentCpaAll: null,
    previousCpaAll: null,
    cpaAllChange: null,
    spendChange: null,
    streakOver,
  };
  if (usable.length < t.trendMinDays) return base;
  const window = Math.min(t.trendWindowDays, Math.floor(usable.length / 2));
  const recent = usable.slice(-window);
  const previous = usable.slice(-2 * window, -window);
  const pooled = (rows: CpaTrendDay[]) => {
    const spend = rows.reduce((n, d) => n + (d.spendUsd as number), 0);
    const real = rows.reduce((n, d) => n + d.real, 0);
    const created = rows.reduce((n, d) => n + d.created, 0);
    return { spend, cpa: real > 0 ? spend / real : null, cpaAll: created > 0 ? spend / created : null };
  };
  const a = pooled(recent),
    b = pooled(previous);
  if (a.cpa == null || b.cpa == null || b.cpa <= 0 || b.spend <= 0) return { ...base, window };
  const cpaChange = a.cpa / b.cpa - 1;
  const spendChange = a.spend / b.spend - 1;
  const spentMore = spendChange >= t.trendSpendShift;
  const kind: CpaTrendKind =
    Math.abs(cpaChange) < t.trendCpaStable
      ? "estable"
      : cpaChange > 0
        ? spentMore
          ? "sube_con_gasto"
          : "sube_sin_gasto"
        : spentMore
          ? "baja_con_gasto"
          : "baja";
  return {
    ...base,
    kind,
    window,
    recentCpa: a.cpa,
    previousCpa: b.cpa,
    cpaChange,
    recentCpaAll: a.cpaAll,
    previousCpaAll: b.cpaAll,
    cpaAllChange: a.cpaAll != null && b.cpaAll != null && b.cpaAll > 0 ? a.cpaAll / b.cpaAll - 1 : null,
    spendChange,
  };
}

/** La lectura en una oración y qué mirar después. Sin jerga. */
export function trendReadingText(
  reading: CpaTrendReading,
  t: MarketingTargets = MARKETING_TARGETS,
): { title: string; detail: string; all: string | null } {
  return { ...realReadingText(reading, t), all: allOrdersText(reading, t) };
}

/** La misma comparación con todos los pedidos creados (anulados incluidos). */
function allOrdersText(reading: CpaTrendReading, t: MarketingTargets): string | null {
  if (reading.recentCpaAll == null || reading.previousCpaAll == null || reading.cpaAllChange == null) return null;
  const dias = `${reading.window} ${reading.window === 1 ? "día" : "días"}`;
  const cambio =
    Math.abs(reading.cpaAllChange) < t.trendCpaStable
      ? "se mantiene"
      : reading.cpaAllChange > 0
        ? `subió ${pct(reading.cpaAllChange)}`
        : `bajó ${pct(reading.cpaAllChange)}`;
  return `CPA con todos los pedidos (anulados incluidos): ${cambio}. ${usd(reading.recentCpaAll)} en los últimos ${dias}, ${usd(reading.previousCpaAll)} en los ${dias} anteriores.`;
}

function realReadingText(reading: CpaTrendReading, t: MarketingTargets): { title: string; detail: string } {
  if (reading.kind === "pocos_dias")
    return {
      title: "Todavía sin días suficientes para leer la tendencia",
      detail: `Hay ${reading.available} de ${t.trendMinDays} días completos con gasto y pedidos suficientes. Con menos, un día raro parecería una tendencia.`,
    };
  const dias = `${reading.window} ${reading.window === 1 ? "día" : "días"}`;
  const tramo = `${usd(reading.recentCpa)} en los últimos ${dias}, ${usd(reading.previousCpa)} en los ${dias} anteriores`;
  const cpa = pct(reading.cpaChange as number);
  const gasto = reading.spendChange as number;
  const gastoTexto =
    Math.abs(gasto) < t.trendSpendShift
      ? "con un gasto diario parecido"
      : gasto > 0
        ? `con ${pct(gasto)} más de gasto diario`
        : `con ${pct(gasto)} menos de gasto diario`;
  switch (reading.kind) {
    case "estable":
      return { title: "El CPA real se mantiene", detail: `${tramo}, ${gastoTexto}.` };
    case "sube_con_gasto":
      return {
        title: `El CPA real subió ${cpa} mientras escalabas`,
        detail: `${tramo}, ${gastoTexto}. Subir con el gasto es el costo de escalar: mira si los pedidos extra lo compensan.`,
      };
    case "sube_sin_gasto":
      return {
        title: `El CPA real subió ${cpa} sin gastar más`,
        detail: `${tramo}, ${gastoTexto}. No es por escalar: revisa anuncios cansados, anulaciones o la conversión.`,
      };
    case "baja_con_gasto":
      return {
        title: `El CPA real bajó ${cpa} gastando más`,
        detail: `${tramo}, ${gastoTexto}. Hay espacio para seguir escalando.`,
      };
    default:
      return { title: `El CPA real bajó ${cpa}`, detail: `${tramo}, ${gastoTexto}.` };
  }
}

/* ------------------------------------------------- dónde está el dinero */

export interface OverspendRow {
  key: string;
  name: string;
  realOrders: number;
  /** Todos los pedidos creados del producto, anulados incluidos. */
  created: number;
  spendUsd: number;
  /** null = gasto sin pedidos reales. */
  cpaReal: number | null;
  /** Gasto ÷ todos los pedidos creados; null sin pedidos. */
  cpaAll: number | null;
  /** Gasto por encima de lo que costarían esos pedidos a la meta. */
  excessUsd: number;
  /** Parte del gasto sobre la meta de todos los productos (0–1). */
  share: number;
  approximate: boolean;
}

export interface PendingProduct {
  key: string;
  name: string;
  realOrders: number;
  spendUsd: number;
  missingOrders: number;
  missingSpendUsd: number;
}

export interface OverspendReport {
  /** Productos evaluables sobre la meta, del que más gasta de más al que menos. */
  over: OverspendRow[];
  totalExcessUsd: number;
  /** Cuántos de los primeros concentran `paretoShare` del gasto sobre la meta. */
  cut: number;
  cutShare: number;
  /** Evaluables dentro de la meta. */
  within: number;
  /** Con gasto pero sin muestra: todavía no se evalúan. */
  pending: PendingProduct[];
  /** Con pedidos pero sin campaña asignada (no hay gasto que comparar). */
  unassigned: number;
}

/**
 * "Ir a donde está el dinero": de los productos del período, cuáles gastan
 * por encima de la meta y cuánto. gasto sobre la meta = gasto − meta × pedidos
 * reales. Un producto sin muestra (pocos pedidos y poco gasto) no entra en la
 * lista: va a "todavía sin datos suficientes".
 */
export function buildOverspend(
  products: Array<Pick<ProductHighlight, "key" | "name" | "realOrders" | "created" | "spendUsd" | "approximate">>,
  t: MarketingTargets = MARKETING_TARGETS,
): OverspendReport {
  const over: OverspendRow[] = [];
  const pending: PendingProduct[] = [];
  let within = 0,
    unassigned = 0;
  for (const p of products) {
    if (p.spendUsd == null) {
      unassigned++;
      continue;
    }
    if (p.spendUsd <= 0) continue;
    if (!enoughToJudge(p.realOrders, p.spendUsd, t)) {
      const falta = missingToJudge(p.realOrders, p.spendUsd, t);
      pending.push({
        key: p.key,
        name: p.name,
        realOrders: p.realOrders,
        spendUsd: p.spendUsd,
        missingOrders: falta.orders,
        missingSpendUsd: falta.spendUsd,
      });
      continue;
    }
    const excessUsd = round2(p.spendUsd - t.cpaUsd * p.realOrders);
    if (excessUsd <= 0) {
      within++;
      continue;
    }
    over.push({
      key: p.key,
      name: p.name,
      realOrders: p.realOrders,
      created: Math.max(p.created, p.realOrders),
      spendUsd: p.spendUsd,
      cpaReal: p.realOrders > 0 ? p.spendUsd / p.realOrders : null,
      cpaAll: Math.max(p.created, p.realOrders) > 0 ? p.spendUsd / Math.max(p.created, p.realOrders) : null,
      excessUsd,
      share: 0,
      approximate: p.approximate,
    });
  }
  over.sort((a, b) => b.excessUsd - a.excessUsd || a.name.localeCompare(b.name));
  pending.sort((a, b) => b.spendUsd - a.spendUsd || a.name.localeCompare(b.name));
  const totalExcessUsd = round2(over.reduce((n, r) => n + r.excessUsd, 0));
  let cut = 0,
    acumulado = 0;
  for (const row of over) {
    row.share = totalExcessUsd > 0 ? row.excessUsd / totalExcessUsd : 0;
    if (acumulado < t.paretoShare) {
      acumulado += row.share;
      cut++;
    }
  }
  return { over, totalExcessUsd, cut, cutShare: Math.min(1, acumulado), within, pending, unassigned };
}
