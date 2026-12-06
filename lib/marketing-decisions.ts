// Decisiones pendientes del Resumen (rediseño del reporte, parte 1) y base de
// la vista Acciones (parte 2): qué campañas escalar, bajar o apagar y qué
// anuncios pasar a COST CAP, con las reglas acordadas con el equipo.
//
// - Ventana: los últimos 3 días completos (hoy − 3 … ayer), con el CPA real de
//   Kairo (gasto ÷ pedidos reales de iComfly, sin anulados) estimado igual que
//   la tabla de acciones (`row.days3` de buildCampaignActionRows: UTM + reparto
//   por producto asignado). El píxel nunca decide.
// - "Hoy" solo levanta una alerta; nunca cambia la acción.
// - Nunca se escala ni se pasa a COST CAP un producto agotado o con stock
//   para menos de 3 días (con inventario vigente).
// - No se escala lo que se tocó (presupuesto, puja, lanzamiento o una edición
//   sin detalle) en las últimas 72 h: "En aprendizaje".
// - Se evalúa por campaña: las fuentes no traen métricas por conjunto de
//   anuncios, así que una ABO también se evalúa entera (se anota).
// - No se baja ni se apaga con poco gasto ni contra los 7 días (06/12/2026):
//   con menos de 3 × el CPA objetivo de gasto en la ventana (USD 25,50) todavía
//   no hay muestra, y si el CPA real de los últimos 7 días completos está
//   dentro de la meta, los 3 días son una racha: se mantiene. Antes una
//   campaña con USD 12 y un pedido (CPA 12) salía para apagar.
// - Nunca se decide con promedios de desgloses (ubicaciones, edad, género):
//   solo con el total de la campaña o del anuncio.
// - "Pasar a COST CAP" (25/11/2026) es la única decisión que NO usa pedidos
//   reales: el dueño la lee en la pestaña Publicidad, así que la regla usa las
//   compras que reporta Meta ("Compras" y "Costo por compra" de Publicidad):
//   3 o más compras y costo por compra menor a USD 7 en la ventana.
// Puro.
import type { CampaignActionRow } from "./marketing-actions";
import { campaignActive } from "./marketing-actions";
import type { CampaignChange } from "./marketing-source-types";
import type { CharlieReport, UsdRate } from "./marketing-charlie-types";
import { campaignKey } from "./marketing-settings-types";
import { charlieAdSpendRows } from "./marketing-subtraction-real";
import { MARKETING_TARGETS } from "./marketing-targets";
import { marketingDate, shiftDate } from "./marketing-dates";
import { countText, decimalText, moneyText } from "./marketing-copy";

/** Umbrales acordados. Un solo lugar: la interfaz y las pruebas los leen de aquí. */
export const DECISION_RULES = {
  /** Días completos de la ventana (hoy − 3 … ayer). */
  windowDays: 3,
  /** CPA real objetivo: hasta aquí se escala. */
  targetCpaUsd: MARKETING_TARGETS.cpaUsd,
  /** Pedidos reales mínimos en la ventana para escalar. */
  scaleMinRealOrders: 5,
  scaleStep: MARKETING_TARGETS.scaleStep,
  /** Bajar: −20 % del presupuesto diario (confirmado por el dueño). */
  reduceStep: 0.2,
  /** Sobre la meta y hasta aquí: bajar. Por encima: apagar. */
  lowerMaxCpaUsd: 11,
  /**
   * Gasto mínimo de la ventana para bajar o apagar (3 × CPA objetivo): con
   * menos, uno o dos pedidos cambian el CPA de "apagar" a "escalar".
   */
  cutMinSpendUsd: MARKETING_TARGETS.evalSpendMultiple * MARKETING_TARGETS.cpaUsd,
  /** Días completos de la ventana larga que puede frenar un corte (hoy − 7 … ayer). */
  confirmWindowDays: 7,
  /** Gasto sin ningún pedido real que apaga: el mismo mínimo para cortar. */
  killNoOrdersSpendUsd: MARKETING_TARGETS.evalSpendMultiple * MARKETING_TARGETS.cpaUsd,
  /** Gasto de HOY sin pedidos reales que levanta el aviso (2 × CPA objetivo; solo avisa). */
  todayNoOrdersSpendUsd: 2 * MARKETING_TARGETS.cpaUsd,
  /** COST CAP: desde estas compras reportadas por Meta del anuncio en la ventana… */
  costCapMinPurchases: 3,
  /** …y costo por compra (gasto ÷ compras de Meta) por debajo de esto. */
  costCapMaxCostPerPurchaseUsd: 7,
  /** Horas tras un cambio en las que no se escala. */
  learningHours: 72,
  /** Cambios que reinician el aprendizaje ("otro" = edición de Meta sin detalle, puede ser presupuesto). */
  learningKinds: ["presupuesto", "puja", "lanzamiento", "otro"] as ReadonlyArray<
    CampaignChange["kind"]
  >,
} as const;
export type DecisionRules = {
  -readonly [K in keyof typeof DECISION_RULES]: (typeof DECISION_RULES)[K] extends number
    ? number
    : (typeof DECISION_RULES)[K];
};

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Las reglas con la meta de CPA de la tienda (lib/marketing-cpa-target.ts).
 * Lo que depende de la meta se mueve en la misma proporción: el tope para
 * bajar (11 con la meta de 8,50), el gasto mínimo para cortar (3 × la meta) y
 * el aviso de hoy (2 × la meta). El COST CAP (compras de Meta y costo por
 * compra menor a 7) y la puja por defecto no cambian.
 */
export function decisionRulesFor(cpaUsd: number): DecisionRules {
  const base = MARKETING_TARGETS.cpaUsd;
  if (!Number.isFinite(cpaUsd) || cpaUsd <= 0 || cpaUsd === base) return DECISION_RULES;
  const cut = round2(MARKETING_TARGETS.evalSpendMultiple * cpaUsd);
  return {
    ...DECISION_RULES,
    targetCpaUsd: cpaUsd,
    lowerMaxCpaUsd: round2((DECISION_RULES.lowerMaxCpaUsd * cpaUsd) / base),
    cutMinSpendUsd: cut,
    killNoOrdersSpendUsd: cut,
    todayNoOrdersSpendUsd: round2(2 * cpaUsd),
  };
}

export type DecisionAction =
  | "escalar"
  | "bajar"
  | "apagar"
  | "aprendizaje"
  | "mantener"
  | "sin_datos";

export const DECISION_LABEL: Record<DecisionAction, string> = {
  escalar: `Escalar +${Math.round(DECISION_RULES.scaleStep * 100)} %`,
  bajar: `Bajar −${Math.round(DECISION_RULES.reduceStep * 100)} %`,
  apagar: "Apagar",
  aprendizaje: "En aprendizaje",
  mantener: "Mantener",
  sin_datos: "Sin datos suficientes",
};

export interface DecisionWindow {
  spendUsd: number | null;
  /** Pedidos reales estimados (UTM + reparto por producto). */
  real: number | null;
  /** Pedidos reales con UTM de la campaña (el resto es reparto). */
  utm: number;
  /** null sin pedidos reales; ver `noOrders`. */
  cpaReal: number | null;
  /** El píxel, solo como referencia. */
  cpaPixel: number | null;
  partial: boolean;
  /** CPA con todos los pedidos creados (anulados incluidos); sin dato si no se pudo repartir. */
  cpaAll?: number | null;
  /**
   * CPA real de los últimos 7 días completos, cuando frenó un corte: los 3
   * días decían bajar o apagar y los 7 están dentro de la meta.
   */
  cpaReal7?: number | null;
}

/**
 * "Hecho" de la vista Acciones: una línea del registro manual de cambios
 * (marketing_campaign_changes) cuyo detalle empieza con DONE_PREFIX y la
 * acción entre paréntesis. Así la marca alimenta la guarda de aprendizaje
 * como cualquier otro cambio a mano (presupuesto, estado, creativo).
 */
export type DoneAction = "escalar" | "bajar" | "apagar" | "costcap";
export interface DoneMark {
  action: DoneAction;
  at: string;
  by: string | null;
  /** id del registro (para deshacer); null si vino sin id. */
  id: string | null;
  /** Anuncio marcado (solo COST CAP). */
  adId: string | null;
  /**
   * Anuncio nuevo que Kairo creó en Meta (solo COST CAP hecho con el botón;
   * null si alguien lo marcó a mano). Ver lib/marketing-cost-cap-move.ts.
   */
  newAdId: string | null;
}

export interface CampaignDecision {
  key: string;
  platform: "meta" | "tiktok";
  accountId: string;
  campaignId: string;
  accountLabel: string;
  name: string;
  type: CampaignActionRow["type"];
  product: string | null;
  productKey: string | null;
  /** Moneda de la cuenta (la del presupuesto). */
  currency: string;
  /** Presupuesto diario actual en la moneda de la cuenta (null = sin dato, p. ej. TikTok). */
  dailyBudget: number | null;
  /** Presupuesto sugerido al escalar o bajar (null sin presupuesto actual u otra acción). */
  suggestedBudget: number | null;
  action: DecisionAction;
  label: string;
  detail: string;
  window: DecisionWindow;
  /** Pedidos reales repartidos por producto (no todos con UTM): la cifra es ≈. */
  approximate: boolean;
  /** Las fuentes solo traen la campaña: siempre "campaign" por ahora. */
  level: "campaign";
  levelNote: string | null;
  /** Hoy va mal: aviso, no cambia la acción. */
  todayAlert: string | null;
  /** Cambio que puso la campaña en aprendizaje (solo con acción "aprendizaje"). */
  learning: { at: string; kind: CampaignChange["kind"] | "nueva" } | null;
  /**
   * Ya se marcó "Hecho" para esta acción en las últimas `learningHours`
   * (un escalado hecho deja la campaña "En aprendizaje": sigue siendo esa marca).
   */
  done: DoneMark | null;
}

/** Paso de redondeo del presupuesto por moneda (USD y soles a la unidad, colones de 500 en 500). */
export const BUDGET_UNIT: Record<string, number> = {
  USD: 1,
  PEN: 1,
  CRC: 500,
  COP: 1000,
  MXN: 10,
};

/**
 * Presupuesto diario tras subir (`step` > 0) o bajar (`step` < 0) un
 * porcentaje, redondeado al paso de la moneda (USD 50 → USD 60; USD 37 →
 * USD 44). Si el redondeo deja el mismo monto o va en contra del cambio
 * (presupuestos muy chicos), se redondea a 2 decimales. Nunca negativo.
 */
export function suggestedBudget(
  current: number,
  step: number,
  currency: string,
): number {
  const raw = current * (1 + step);
  const unit = BUDGET_UNIT[currency.toUpperCase()] ?? 1;
  const rounded = Math.round(raw / unit) * unit;
  const ok = step > 0 ? rounded > current : step < 0 ? rounded < current && rounded > 0 : true;
  return Math.max(0, ok ? rounded : Math.round(raw * 100) / 100);
}

/** "USD 50" para montos enteros, "USD 44,40" con decimales. */
export function budgetText(value: number | null, currency: string): string {
  if (value == null || !Number.isFinite(value)) return "Sin datos";
  return Number.isInteger(value)
    ? new Intl.NumberFormat("es-CR", {
        style: "currency",
        currency,
        currencyDisplay: "code",
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }).format(value)
    : moneyText(value, currency);
}

export const DONE_PREFIX = "Hecho en Acciones";
const DONE_PATTERN =
  /^Hecho en Acciones \((escalar|bajar|apagar|costcap)(?::([0-9A-Za-z_-]{1,40}))?\)/;

/** Detalle guardado en el registro de cambios para un "Hecho" (máximo 200 caracteres). */
export function doneDetail(
  action: DoneAction,
  text: string,
  adId: string | null = null,
): string {
  const tag = `${DONE_PREFIX} (${action}${action === "costcap" && adId ? `:${adId}` : ""})`;
  return `${tag}: ${text}`.slice(0, 200).trim();
}

/** La marca "Hecho" de un cambio del registro manual, o null. */
export function parseDoneMark(change: CampaignChange): DoneMark | null {
  if (change.source !== "manual") return null;
  const match = DONE_PATTERN.exec(change.detail ?? "");
  if (!match || !Number.isFinite(Date.parse(change.at))) return null;
  return {
    action: match[1] as DoneAction,
    at: change.at,
    by: change.by ?? null,
    id: change.id ?? null,
    adId: match[2] ?? null,
    newAdId: /· nuevo (\d{1,40})(?:\b|$)/.exec(change.detail ?? "")?.[1] ?? null,
  };
}

/**
 * Última marca "Hecho" de la campaña (y del anuncio para COST CAP) desde
 * hace `learningHours`. Una marca posterior al corte de los datos también
 * cuenta: se acaba de marcar y los datos se actualizan después.
 */
export function findDoneMark(
  changes: CampaignChange[],
  target: {
    platform: "meta" | "tiktok";
    accountId: string;
    campaignId: string;
    action: DoneAction;
    adId?: string | null;
  },
  now: Date,
  rules: DecisionRules = DECISION_RULES,
): DoneMark | null {
  const since = now.getTime() - rules.learningHours * 3_600_000;
  let best: DoneMark | null = null;
  for (const change of changes) {
    if (
      change.platform !== target.platform ||
      change.accountId !== target.accountId ||
      change.campaignId !== target.campaignId
    )
      continue;
    const mark = parseDoneMark(change);
    if (!mark || mark.action !== target.action) continue;
    if (target.action === "costcap" && mark.adId !== (target.adId ?? null))
      continue;
    const at = Date.parse(mark.at);
    if (at < since) continue;
    if (!best || at > Date.parse(best.at)) best = mark;
  }
  return best;
}

const usd = (value: number | null) => moneyText(value, "USD");
const ordersText = (value: number) =>
  Number.isInteger(value) ? countText(value) : decimalText(value);
const hoursSince = (iso: string, now: Date) =>
  (now.getTime() - Date.parse(iso)) / 3_600_000;

function window3(row: CampaignActionRow): DecisionWindow {
  const w = row.days3;
  return {
    spendUsd: w.spendUsd,
    real: w.real,
    utm: w.utm,
    cpaReal:
      w.spendUsd != null && w.real != null && w.real > 0
        ? w.spendUsd / w.real
        : null,
    cpaPixel: w.cpaPixel,
    partial: w.partial,
    cpaAll: w.cpaAll ?? null,
  };
}

/**
 * CPA real de los 7 días completos, solo si se puede leer entero: con gasto,
 * con pedidos reales y sin días faltantes. Null = los 7 días no dicen nada.
 */
function cpaReal7(row: Pick<CampaignActionRow, "days7">): number | null {
  const w = row.days7;
  if (!w || w.partial || w.spendUsd == null || w.real == null) return null;
  return w.spendUsd > 0 && w.real > 0 ? w.spendUsd / w.real : null;
}

/** Today's window raises a flag when it already looks like "apagar". */
export function todayAlert(
  row: Pick<CampaignActionRow, "today">,
  rules: DecisionRules = DECISION_RULES,
): string | null {
  const { spendUsd, real } = row.today;
  if (spendUsd == null || real == null || spendUsd <= 0) return null;
  if (real === 0)
    return spendUsd >= rules.todayNoOrdersSpendUsd
      ? `Hoy: ${usd(spendUsd)} sin pedidos reales.`
      : null;
  const cpa = spendUsd / real;
  const todos = row.today.cpaAll;
  return cpa > rules.lowerMaxCpaUsd
    ? `Hoy: CPA real ${usd(cpa)}${todos != null ? ` (con todos los pedidos ${usd(todos)})` : ""}.`
    : null;
}

/** Latest change of the campaign that resets learning, inside `learningHours`. */
export function learningChange(
  row: Pick<CampaignActionRow, "platform" | "accountId" | "campaignId" | "launch">,
  changes: CampaignChange[],
  now: Date,
  rules: DecisionRules = DECISION_RULES,
): CampaignDecision["learning"] {
  const recent = changes
    .filter(
      (c) =>
        c.platform === row.platform &&
        c.accountId === row.accountId &&
        c.campaignId === row.campaignId &&
        rules.learningKinds.includes(c.kind) &&
        Number.isFinite(Date.parse(c.at)) &&
        hoursSince(c.at, now) >= 0 &&
        hoursSince(c.at, now) < rules.learningHours,
    )
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (recent) return { at: recent.at, kind: recent.kind };
  // A campaign younger than the window has not completed its 3 days yet.
  if (
    row.launch.date &&
    row.launch.ageDays != null &&
    row.launch.ageDays >= 0 &&
    row.launch.ageDays < rules.windowDays
  )
    return { at: `${row.launch.date}T12:00:00.000Z`, kind: "nueva" };
  return null;
}

export const LEARNING_TEXT: Record<NonNullable<CampaignDecision["learning"]>["kind"], string> = {
  presupuesto: "se cambió el presupuesto",
  puja: "se cambió la puja",
  lanzamiento: "se lanzó",
  otro: "se editó en Meta (sin detalle, puede ser el presupuesto)",
  creativo: "se cambió un creativo",
  estado: "se pausó o activó",
  nueva: "es nueva: todavía no completa 3 días",
};

/** Stock under the red threshold in a current inventory file. */
const lowStock = (row: Pick<CampaignActionRow, "coverage" | "stockStale">) =>
  !row.stockStale && row.coverage?.tone === "red";

function levelNote(row: Pick<CampaignActionRow, "platform" | "type">) {
  if (row.platform !== "meta") return null;
  if (row.type === "ABO")
    return "ABO: se evalúa la campaña completa; no hay datos por conjunto de anuncios.";
  if (row.type === "Sin dato")
    return "Tipo de presupuesto desconocido: se evalúa la campaña completa.";
  return null;
}

/**
 * One campaign against the agreed rules (null when it is paused or not
 * spending: nothing to decide). The order is: data → apagar → bajar →
 * escalar (with the learning guard) → mantener.
 */
export function decideCampaign(
  row: CampaignActionRow,
  ctx: { now: Date; changes: CampaignChange[]; rules?: DecisionRules },
): CampaignDecision | null {
  const rules = ctx.rules ?? DECISION_RULES;
  if (row.status === "pausada" || !campaignActive(row)) return null;
  const w = window3(row);
  const budget =
    row.dailyBudget != null && row.dailyBudget > 0 ? row.dailyBudget : null;
  const base = {
    key: row.key,
    platform: row.platform,
    accountId: row.accountId,
    campaignId: row.campaignId,
    accountLabel: row.accountLabel,
    name: row.name,
    type: row.type,
    product: row.product?.name ?? null,
    productKey: row.product?.key ?? null,
    currency: row.currency,
    dailyBudget: budget,
    suggestedBudget: null,
    window: w,
    approximate: w.real != null && w.real > w.utm,
    level: "campaign" as const,
    levelNote: levelNote(row),
    todayAlert: todayAlert(row, rules),
    learning: null,
    done: null,
  };
  const budgetMove = (step: number) => {
    if (budget == null) return { text: "", suggested: null };
    const suggested = suggestedBudget(budget, step, row.currency);
    return {
      text: ` Presupuesto ${budgetText(budget, row.currency)} → ${budgetText(suggested, row.currency)}.`,
      suggested,
    };
  };
  const out = (
    action: DecisionAction,
    detail: string,
    patch: Partial<CampaignDecision> = {},
  ): CampaignDecision => ({
    ...base,
    action,
    label: DECISION_LABEL[action],
    detail,
    ...patch,
  });
  if (!row.product)
    return out(
      "sin_datos",
      "Sin producto asignado: no hay pedidos reales para decidir.",
    );
  if (w.spendUsd == null || w.real == null)
    return out(
      "sin_datos",
      row.platform === "tiktok"
        ? "TikTok todavía no envía los últimos 3 días."
        : "Faltan datos de gasto o de pedidos de los últimos 3 días.",
    );
  const spend = w.spendUsd,
    real = w.real,
    cpa = w.cpaReal;
  const target = rules.targetCpaUsd;
  if (spend <= 0) return out("mantener", "Sin gasto en los últimos 3 días.");
  // Antes de bajar o apagar: que haya muestra y que los 7 días no digan lo contrario.
  const wouldCut = (cpa != null && cpa > target) || (real === 0 && spend >= rules.killNoOrdersSpendUsd);
  if (wouldCut && spend < rules.cutMinSpendUsd)
    return out(
      "mantener",
      `${cpa != null ? `CPA real 3 días ${usd(cpa)} con` : "Solo"} ${usd(spend)} de gasto: no se baja ni se apaga con menos de ${usd(rules.cutMinSpendUsd)} en 3 días.`,
    );
  const cpa7 = wouldCut ? cpaReal7(row) : null;
  if (cpa7 != null && cpa7 <= target)
    return out(
      "mantener",
      `${cpa != null ? `CPA real 3 días ${usd(cpa)}` : `${usd(spend)} en 3 días sin pedidos reales`}, pero en 7 días va en ${usd(cpa7)}, dentro de la meta de ${usd(target)}: no se baja ni se apaga.`,
      { window: { ...w, cpaReal7: cpa7 } },
    );
  if (real === 0 && spend >= rules.killNoOrdersSpendUsd)
    return out(
      "apagar",
      `${usd(spend)} en 3 días sin pedidos reales (se apaga desde ${usd(rules.killNoOrdersSpendUsd)}).`,
    );
  if (cpa != null && cpa > rules.lowerMaxCpaUsd)
    return out(
      "apagar",
      `CPA real 3 días ${usd(cpa)}: más de ${usd(rules.lowerMaxCpaUsd)}.`,
    );
  if (cpa != null && cpa > target) {
    const move = budgetMove(-rules.reduceStep);
    return out(
      "bajar",
      `CPA real 3 días ${usd(cpa)}: sobre la meta de ${usd(target)} y hasta ${usd(rules.lowerMaxCpaUsd)}.${move.text}`,
      { suggestedBudget: move.suggested },
    );
  }
  if (cpa != null && cpa <= target) {
    if (real < rules.scaleMinRealOrders)
      return out(
        "mantener",
        `CPA real 3 días ${usd(cpa)} con ${ordersText(real)} pedidos reales; para escalar se piden ${countText(rules.scaleMinRealOrders)}.`,
      );
    if (w.partial)
      return out(
        "mantener",
        `CPA real 3 días ${usd(cpa)}, pero faltan datos de algún día: no se escala todavía.`,
      );
    // Never scale into a stock-out (current inventory only): "Qué está roto"
    // and the actions table already ask to pause it.
    if (lowStock(row))
      return out(
        "mantener",
        `CPA real 3 días ${usd(cpa)}, pero ${row.coverage!.label === "Agotado" ? "el producto está agotado" : `queda stock para ${row.coverage!.label}`}: no se escala.`,
      );
    const learning = learningChange(row, ctx.changes, ctx.now, rules);
    if (learning)
      return out(
        "aprendizaje",
        `CPA real 3 días ${usd(cpa)} con ${ordersText(real)} pedidos reales, pero ${LEARNING_TEXT[learning.kind]}${learning.kind === "nueva" ? "" : ` hace ${Math.floor(hoursSince(learning.at, ctx.now))} h`}. No se escala hasta pasar ${countText(rules.learningHours)} h.`,
        { learning },
      );
    const move = budgetMove(rules.scaleStep);
    return out(
      "escalar",
      `CPA real 3 días ${usd(cpa)} con ${ordersText(real)} pedidos reales.${move.text}`,
      { suggestedBudget: move.suggested },
    );
  }
  return out(
    "mantener",
    `${usd(spend)} en 3 días sin pedidos reales; se apaga desde ${usd(rules.killNoOrdersSpendUsd)}.`,
  );
}

/** Meta activity changes of the action sources plus the manual log, for the learning guard. */
export function decisionChanges(
  accounts: Array<{ changes?: CampaignChange[] }>,
  manual: CampaignChange[],
): CampaignChange[] {
  return [...accounts.flatMap((a) => a.changes ?? []), ...manual];
}

const ACTION_ORDER: Record<DecisionAction, number> = {
  apagar: 0,
  bajar: 1,
  escalar: 2,
  aprendizaje: 3,
  mantener: 4,
  sin_datos: 5,
};

export function buildCampaignDecisions(input: {
  rows: CampaignActionRow[];
  changes: CampaignChange[];
  now?: Date;
  rules?: DecisionRules;
}): CampaignDecision[] {
  const now = input.now ?? new Date();
  const rules = input.rules ?? DECISION_RULES;
  return input.rows
    .map((row) =>
      decideCampaign(row, { now, changes: input.changes, rules }),
    )
    .filter((d): d is CampaignDecision => d != null)
    .map((d) => {
      // A scale marked "Hecho" puts the campaign in learning: same mark.
      const action: DoneAction | null =
        d.action === "escalar" ||
        d.action === "bajar" ||
        d.action === "apagar"
          ? d.action
          : d.action === "aprendizaje"
            ? "escalar"
            : null;
      if (!action) return d;
      const done = findDoneMark(
        input.changes,
        {
          platform: d.platform,
          accountId: d.accountId,
          campaignId: d.campaignId,
          action,
        },
        now,
        rules,
      );
      return done ? { ...d, done } : d;
    })
    .sort(
      (a, b) =>
        ACTION_ORDER[a.action] - ACTION_ORDER[b.action] ||
        (b.window.spendUsd ?? -1) - (a.window.spendUsd ?? -1) ||
        a.name.localeCompare(b.name),
    );
}

export interface CreativeDecision {
  key: string;
  platform: "meta" | "tiktok";
  accountId: string;
  campaignId: string;
  accountLabel: string;
  campaignName: string;
  adId: string;
  adName: string;
  /** Post de Facebook/Instagram del anuncio (page_post), para duplicarlo en la COST CAP. */
  postId: string | null;
  product: string | null;
  productKey: string | null;
  spendUsd: number;
  /** Compras que reporta Meta del anuncio en la ventana (las de Publicidad). */
  purchases: number;
  /** Gasto ÷ compras de Meta, en USD. */
  costPerPurchase: number;
  /** Ya se marcó "Hecho" (pasado a COST CAP) en las últimas `learningHours`. */
  done: DoneMark | null;
}

/**
 * La regla de "Pasar a COST CAP" sobre los números de un anuncio en la
 * ventana: `costCapMinPurchases` compras de Meta o más y costo por compra
 * (gasto USD ÷ compras) estrictamente menor a `costCapMaxCostPerPurchaseUsd`.
 * La usan Acciones y el marcador de Publicidad.
 */
export function costCapRuleMet(
  ad: { purchases: number | null; spendUsd: number | null },
  rules: DecisionRules = DECISION_RULES,
): boolean {
  const { purchases, spendUsd } = ad;
  if (
    purchases == null ||
    spendUsd == null ||
    !Number.isFinite(purchases) ||
    !Number.isFinite(spendUsd) ||
    spendUsd <= 0 ||
    purchases < rules.costCapMinPurchases
  )
    return false;
  return spendUsd / purchases < rules.costCapMaxCostPerPurchaseUsd;
}

/**
 * Ads ready for a COST CAP: 3 or more Meta-reported purchases and a cost per
 * purchase under USD 7 in the last 3 complete days (the numbers of the
 * Publicidad tab, not Kairo's real orders). Only Meta ads that are delivering
 * (ad ACTIVE, campaign neither paused nor with issues), in a campaign that is
 * not a COST CAP yet and whose product has stock. A day of the window without
 * a row is a day without delivery (0); a spend that cannot be converted to
 * USD leaves the ad out.
 */
export function buildCreativeDecisions(input: {
  report: CharlieReport | null;
  rows: CampaignActionRow[];
  fx: UsdRate | null;
  /** Registro de cambios (Meta + a mano), para las marcas "Hecho". */
  changes?: CampaignChange[];
  now?: Date;
  rules?: DecisionRules;
}): CreativeDecision[] {
  const rules = input.rules ?? DECISION_RULES;
  if (input.report?.status !== "ready" || !input.report.data) return [];
  const now = input.now ?? new Date();
  const today = marketingDate(now);
  const from = shiftDate(today, -rules.windowDays),
    to = shiftDate(today, -1);
  const rows = new Map(input.rows.map((row) => [row.key, row]));
  const spendOf = new Map<string, number | null>();
  for (const s of charlieAdSpendRows(input.report, input.fx)) {
    if (s.date < from || s.date > to) continue;
    const key = `${s.platform}:${s.accountId}:${s.adId}`;
    const before = spendOf.get(key);
    spendOf.set(
      key,
      before === null || s.spendUsd == null ? null : (before ?? 0) + s.spendUsd,
    );
  }
  const out: CreativeDecision[] = [];
  for (const account of input.report.data.accounts) {
    const platform = account.platform ?? "meta";
    // Compras de Meta y campañas COST CAP de Meta: TikTok no entra.
    if (platform !== "meta") continue;
    for (const ad of account.ads) {
      const row = rows.get(campaignKey(platform, account.id, ad.campaignId));
      // Unknown campaign: it cannot be verified that it is not a COST CAP.
      if (
        !row ||
        row.type === "COST CAP" ||
        row.status === "pausada" ||
        row.status === "otra" ||
        lowStock(row)
      )
        continue;
      if (/COST[ _-]*CAP/i.test(ad.campaignName ?? "")) continue;
      if (ad.effectiveStatus && ad.effectiveStatus !== "ACTIVE") continue;
      const spend = spendOf.get(`${platform}:${account.id}:${ad.id}`);
      const purchases = ad.daily.reduce(
        (sum, day) =>
          day.date >= from && day.date <= to ? sum + day.purchases : sum,
        0,
      );
      if (spend == null || !costCapRuleMet({ purchases, spendUsd: spend }, rules))
        continue;
      out.push({
        key: `${platform}:${account.id}:${ad.id}`,
        platform,
        accountId: account.id,
        campaignId: ad.campaignId,
        accountLabel: row.accountLabel,
        campaignName: row.name,
        adId: ad.id,
        adName: ad.name,
        postId: ad.postId ?? null,
        product: row.product?.name ?? null,
        productKey: row.product?.key ?? null,
        spendUsd: Math.round(spend * 100) / 100,
        purchases,
        costPerPurchase: spend / purchases,
        done: findDoneMark(
          input.changes ?? [],
          {
            platform,
            accountId: account.id,
            campaignId: ad.campaignId,
            action: "costcap",
            adId: ad.id,
          },
          now,
          rules,
        ),
      });
    }
  }
  return out.sort(
    (a, b) => a.costPerPurchase - b.costPerPurchase || b.purchases - a.purchases,
  );
}

/** Decisiones pendientes: lo marcado "Hecho" ya no cuenta (salvo como aprendizaje). */
export interface DecisionCounts {
  escalar: number;
  bajar: number;
  apagar: number;
  aprendizaje: number;
  costCap: number;
  /** Campañas con alerta de hoy. */
  todayAlerts: number;
}

export function decisionCounts(
  campaigns: CampaignDecision[],
  creatives: CreativeDecision[] | null,
): DecisionCounts {
  const n = (action: DecisionAction) =>
    campaigns.filter(
      (c) => c.action === action && (action === "aprendizaje" || !c.done),
    ).length;
  return {
    escalar: n("escalar"),
    bajar: n("bajar"),
    apagar: n("apagar"),
    aprendizaje: n("aprendizaje"),
    costCap: creatives?.filter((c) => !c.done).length ?? 0,
    todayAlerts: campaigns.filter((c) => c.todayAlert).length,
  };
}
