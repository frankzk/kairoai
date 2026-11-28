// "Cambiar presupuesto" desde Publicidad (28/11/2026): la parte PURA.
//
// El equipo cambiaba el presupuesto diario a mano en el administrador de
// anuncios. Ahora Kairo lo cambia con un paso de confirmación y lo anota en
// el historial de cambios, como el botón "Pasar a COST CAP". Es la segunda
// escritura de Kairo en Meta y mueve plata de verdad, así que todo lo que
// decide vive aquí, sin red ni base, y con pruebas
// (tests/marketing-budget-change.test.ts):
//
// - Dónde está el presupuesto: si la campaña tiene `daily_budget` (CBO), se
//   cambia la campaña (también desde la fila de uno de sus conjuntos); si el
//   presupuesto está en los conjuntos (ABO), se cambia el conjunto. Un
//   presupuesto TOTAL (`lifetime_budget`) no se toca: "cámbialo en Meta".
// - Montos: Meta los da y los recibe en centavos (`daily_budget=1200` son
//   USD 12). Solo monedas con tope definido (hoy USD: las cuentas de Costa
//   Rica y Honduras).
// - Topes (constantes con nombre, abajo): más de 0; como mucho ×3 el actual y
//   USD 500 por día por campaña o conjunto; el mínimo diario de la cuenta si
//   Meta lo da. Más de +100 % o menos de −50 % pide una casilla extra.
// - Presupuesto viejo: el POST trae el presupuesto que la persona vio; si en
//   Meta ya es otro, no se escribe ("vuelve a abrir").
// - Auditoría: una reserva en el registro de cambios ANTES de escribir y la
//   línea definitiva ("presupuesto") después: quién, cuándo, qué y de cuánto a
//   cuánto.
//
// La lectura y la escritura en Meta están en
// lib/marketing-budget-change-server.ts; la ruta, en
// app/api/marketing/budget-change/route.ts.
import { metaWriteFailure, type MoveFailureKind } from "./marketing-cost-cap-move";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const str = (value: unknown) => (typeof value === "string" ? value : "");
const digits = (value: unknown) => {
  const text = str(value);
  return /^\d{1,40}$/.test(text) ? text : "";
};

/* ------------------------------------------------------------ Topes */

/** Tope por campaña o conjunto: como mucho este múltiplo del presupuesto actual. */
export const BUDGET_MAX_MULTIPLIER = 3;
/**
 * Tope diario absoluto por campaña o conjunto, en la moneda de la cuenta.
 * Solo estas monedas se pueden cambiar desde Kairo (en las demás no se
 * conoce el tope ni, en algunas, la regla de centavos).
 */
export const BUDGET_MAX_DAILY: Readonly<Record<string, number>> = { USD: 500 };
/** Más de +100 % pide la casilla "Entiendo que…". */
export const BUDGET_LARGE_INCREASE = 1;
/** Menos de −50 % pide la casilla "Entiendo que…". */
export const BUDGET_LARGE_DECREASE = -0.5;
/** Botones rápidos del diálogo (factor sobre el actual). */
export const BUDGET_QUICK: ReadonlyArray<{ label: string; factor: number }> = [
  { label: "+20 %", factor: 1.2 },
  { label: "+50 %", factor: 1.5 },
  { label: "×2", factor: 2 },
];
/** Nota opcional para el historial (caracteres). */
export const BUDGET_NOTE_MAX = 80;

/* ------------------------------------------------------------ Mensajes */

export const BUDGET_TEXT = {
  lifetimeCampaign: "Esta campaña usa presupuesto total; cámbialo en Meta.",
  lifetimeAdset: "Este conjunto usa presupuesto total; cámbialo en Meta.",
  inAdsets:
    "El presupuesto de esta campaña está en sus conjuntos de anuncios: cámbialo desde la pestaña «Conjuntos de anuncios».",
  noBudget: "No tiene un presupuesto diario que se pueda cambiar.",
  notFound: "No se encontró en esa cuenta de Meta.",
  campaignUnread:
    "No se pudo leer la campaña de este conjunto en Meta. Vuelve a intentarlo.",
  gone: "Está eliminada o archivada en Meta: no se le puede cambiar el presupuesto.",
  accountOff:
    "La cuenta publicitaria está desactivada o cerrada en Meta: no se le puede cambiar el presupuesto.",
  permission:
    "El token de Meta de esta tienda no tiene permiso para editar campañas (ads_management).",
  stale:
    "El presupuesto cambió en Meta desde que abriste esta ventana. Ciérrala y vuelve a abrirla para ver el valor actual.",
  targetChanged:
    "En Meta cambió dónde está el presupuesto (campaña o conjunto) desde que abriste esta ventana. Ciérrala y vuelve a abrirla.",
  inProgress:
    "Ya hay un cambio de presupuesto en curso para esta campaña o conjunto. Espera un momento y vuelve a abrir.",
  duplicate:
    "Este mismo cambio se acaba de aplicar. Vuelve a abrir para ver el presupuesto actual.",
  invalid: "Escribe un presupuesto diario mayor a 0.",
  same: "Es el mismo presupuesto que tiene ahora.",
  confirm:
    "Es un cambio grande: marca la casilla para confirmar que Meta puede volver a aprender.",
} as const;

export function currencyBlocked(currency: string): string | null {
  return BUDGET_MAX_DAILY[currency] != null
    ? null
    : `Kairo solo cambia presupuestos de cuentas en ${Object.keys(BUDGET_MAX_DAILY).join(", ")}; esta cuenta está en ${currency || "otra moneda"}: cámbialo en Meta.`;
}

/* ---------------------------------------------------- Centavos y texto */

/** Meta: monto en centavos como texto ("1200") → entero; null si no es un monto. */
export function parseMinor(value: unknown): number | null {
  const text =
    typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : str(value);
  if (!/^\d{1,12}$/.test(text)) return null;
  const minor = Number(text);
  return minor > 0 ? minor : null;
}
/** Monto en la moneda (12,5) → centavos (1250). */
export const toMinor = (amount: number) => Math.round(amount * 100);
/** Centavos (1250) → monto en la moneda (12,5). */
export const fromMinor = (minor: number) => minor / 100;

/**
 * Lo que la persona escribe ("12", "12,5", "12.50", "$ 12") → centavos, o
 * null si no es un monto válido (negativo, más de 2 decimales, separadores de
 * miles, texto).
 */
export function parseBudgetInput(text: string): number | null {
  const clean = text.trim().replace(/^(?:USD|US\$|\$)\s*/i, "").trim();
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(clean);
  if (!match) return null;
  const minor =
    Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || 0);
  return Number.isSafeInteger(minor) ? minor : null;
}

/** "USD 12,00" (texto del historial: sin Intl, siempre igual). */
export function budgetText(minor: number, currency: string): string {
  const whole = Math.floor(minor / 100);
  const cents = String(minor % 100).padStart(2, "0");
  return `${currency} ${whole.toLocaleString("en-US").replace(/,/g, ".")},${cents}`;
}

/** Cambio relativo: 0,5 = +50 %. */
export const budgetChange = (currentMinor: number, nextMinor: number) =>
  (nextMinor - currentMinor) / currentMinor;

/** "+100 %", "−25 %", "+12,5 %". */
export function percentText(change: number): string {
  const value = Math.round(change * 1000) / 10;
  const abs = Math.abs(value).toString().replace(".", ",");
  return value === 0 ? "0 %" : `${value > 0 ? "+" : "−"}${abs} %`;
}

export const isLargeChange = (currentMinor: number, nextMinor: number) => {
  const change = budgetChange(currentMinor, nextMinor);
  return change > BUDGET_LARGE_INCREASE || change < BUDGET_LARGE_DECREASE;
};

/* ------------------------------------------------------ Topes (cálculo) */

export interface BudgetLimits {
  /** Mínimo diario de la cuenta según Meta (null = Meta no lo dio). */
  minMinor: number | null;
  /** El tope que manda: el menor entre ×3 y el diario absoluto. */
  maxMinor: number;
  multiplierMaxMinor: number;
  dailyMaxMinor: number;
}

export function budgetLimits(
  currentMinor: number,
  currency: string,
  minDailyMinor: number | null,
): BudgetLimits {
  const dailyMaxMinor = toMinor(BUDGET_MAX_DAILY[currency] ?? 0);
  const multiplierMaxMinor = currentMinor * BUDGET_MAX_MULTIPLIER;
  return {
    minMinor: minDailyMinor,
    maxMinor: Math.min(dailyMaxMinor, multiplierMaxMinor),
    multiplierMaxMinor,
    dailyMaxMinor,
  };
}

export type BudgetCheckCode =
  | "invalid"
  | "same"
  | "currency"
  | "belowMin"
  | "aboveMultiplier"
  | "aboveDaily"
  | "confirm";

export type BudgetCheck =
  | { ok: true; change: number; large: boolean }
  | { ok: false; code: BudgetCheckCode; reason: string; large: boolean };

/**
 * Las reglas del monto nuevo, iguales en el diálogo (en vivo) y en el
 * servidor (la que manda). Todo en centavos.
 */
export function checkBudget(input: {
  currentMinor: number;
  nextMinor: number | null;
  currency: string;
  minDailyMinor: number | null;
  confirmLarge: boolean;
}): BudgetCheck {
  const { currentMinor, nextMinor, currency } = input;
  const fail = (code: BudgetCheckCode, reason: string, large = false) => ({
    ok: false as const,
    code,
    reason,
    large,
  });
  const blocked = currencyBlocked(currency);
  if (blocked) return fail("currency", blocked);
  if (
    nextMinor == null ||
    !Number.isSafeInteger(nextMinor) ||
    nextMinor <= 0 ||
    !(currentMinor > 0)
  )
    return fail("invalid", BUDGET_TEXT.invalid);
  if (nextMinor === currentMinor) return fail("same", BUDGET_TEXT.same);
  const limits = budgetLimits(currentMinor, currency, input.minDailyMinor);
  if (limits.minMinor != null && nextMinor < limits.minMinor)
    return fail(
      "belowMin",
      `El mínimo diario de esta cuenta en Meta es ${budgetText(limits.minMinor, currency)}.`,
    );
  if (nextMinor > limits.dailyMaxMinor)
    return fail(
      "aboveDaily",
      `Desde Kairo el tope es ${budgetText(limits.dailyMaxMinor, currency)} por día por campaña o conjunto. Para más, cámbialo en Meta.`,
    );
  if (nextMinor > limits.multiplierMaxMinor)
    return fail(
      "aboveMultiplier",
      `Desde Kairo se puede subir como mucho ×${BUDGET_MAX_MULTIPLIER} el presupuesto actual (hasta ${budgetText(limits.multiplierMaxMinor, currency)}). Súbelo por pasos o cámbialo en Meta.`,
    );
  const change = budgetChange(currentMinor, nextMinor);
  const large = isLargeChange(currentMinor, nextMinor);
  if (large && !input.confirmLarge)
    return fail("confirm", BUDGET_TEXT.confirm, true);
  return { ok: true, change, large };
}

/** Botones rápidos: el monto (redondeado a centavos) y si se puede usar. */
export function quickBudgets(
  currentMinor: number,
  currency: string,
  minDailyMinor: number | null,
): Array<{ label: string; minor: number; allowed: boolean; reason: string }> {
  return BUDGET_QUICK.map(({ label, factor }) => {
    const minor = Math.round(currentMinor * factor);
    const check = checkBudget({
      currentMinor,
      nextMinor: minor,
      currency,
      minDailyMinor,
      confirmLarge: true,
    });
    return {
      label,
      minor,
      allowed: check.ok,
      reason: check.ok ? "" : check.reason,
    };
  });
}

/* ------------------------------------------------- Lo que se lee de Meta */

export type BudgetLevel = "campaign" | "adset";

export interface BudgetEntity {
  level: BudgetLevel;
  id: string;
  name: string;
  /** La propia campaña, para una campaña. */
  campaignId: string;
  effectiveStatus: string;
  dailyMinor: number | null;
  lifetimeMinor: number | null;
}

export function metaBudgetEntity(
  raw: unknown,
  level: BudgetLevel,
): BudgetEntity | null {
  const row = obj(raw);
  const id = digits(row.id);
  if (!id) return null;
  const campaignId = level === "campaign" ? id : digits(row.campaign_id);
  if (!campaignId) return null;
  return {
    level,
    id,
    name: str(row.name) || id,
    campaignId,
    effectiveStatus: str(row.effective_status),
    dailyMinor: parseMinor(row.daily_budget),
    lifetimeMinor: parseMinor(row.lifetime_budget),
  };
}

export interface BudgetAccount {
  id: string;
  name: string;
  currency: string;
  /** `account_status` (1 = activa); null si no vino. */
  status: number | null;
  /** `min_daily_budget` en centavos (null = Meta no lo dio). */
  minDailyMinor: number | null;
}

/** `GET /me/permissions`: ¿el token tiene ads_management? */
export type BudgetPermission = "granted" | "missing" | "unknown";
export function tokenPermission(raw: unknown): BudgetPermission {
  const data = obj(raw).data;
  if (!Array.isArray(data) || !data.length) return "unknown";
  return data.some(
    (row) =>
      str(obj(row).permission) === "ads_management" &&
      str(obj(row).status) === "granted",
  )
    ? "granted"
    : "missing";
}

/* ------------------------------------------------------ Vista previa */

export interface BudgetTarget {
  level: BudgetLevel;
  id: string;
  name: string;
  campaignId: string;
  campaignName: string;
  effectiveStatus: string;
}

export interface BudgetPreview {
  readAt: string;
  account: {
    id: string;
    name: string;
    currency: string;
    minDailyMinor: number | null;
  };
  requested: { level: BudgetLevel; id: string };
  /** La fila pedida (campaña o conjunto), leída de Meta. */
  entity: BudgetTarget | null;
  /** Dónde vive el presupuesto que se cambiaría (null = no hay qué cambiar). */
  target: BudgetTarget | null;
  /** "campaign": la fila es un conjunto de una campaña CBO; se cambia la campaña. */
  via: "own" | "campaign" | null;
  budget: {
    kind: "daily" | "lifetime" | "none";
    /** Presupuesto diario actual en centavos (solo con kind "daily"). */
    currentMinor: number | null;
  };
  limits: BudgetLimits | null;
  rules: {
    maxMultiplier: number;
    maxDaily: number | null;
    largeIncrease: number;
    largeDecrease: number;
  };
  permission: BudgetPermission;
  /** Por qué no se puede cambiar (null = se puede). */
  blocked: string | null;
}

const GONE = new Set(["DELETED", "ARCHIVED"]);

const asTarget = (
  entity: BudgetEntity,
  campaignName: string,
): BudgetTarget => ({
  level: entity.level,
  id: entity.id,
  name: entity.name,
  campaignId: entity.campaignId,
  campaignName,
  effectiveStatus: entity.effectiveStatus,
});

/**
 * Con la fila pedida y su campaña (leídas en vivo), dónde vive el
 * presupuesto diario o por qué no se puede cambiar desde Kairo.
 */
export function resolveBudgetTarget(input: {
  requested: { level: BudgetLevel; id: string };
  /** La campaña pedida, o la del conjunto pedido. undefined = no se leyó (falló). */
  campaign: BudgetEntity | null | undefined;
  /** El conjunto pedido (solo con level "adset"). */
  adset?: BudgetEntity | null;
}): {
  entity: BudgetTarget | null;
  target: BudgetTarget | null;
  via: BudgetPreview["via"];
  kind: BudgetPreview["budget"]["kind"];
  currentMinor: number | null;
  blocked: string | null;
} {
  const { requested, campaign } = input;
  const campaignName = campaign?.name ?? "";
  const none = (
    blocked: string,
    entity: BudgetTarget | null,
    kind: BudgetPreview["budget"]["kind"] = "none",
  ) => ({ entity, target: null, via: null, kind, currentMinor: null, blocked });
  const daily = (
    entity: BudgetTarget,
    target: BudgetEntity,
    via: "own" | "campaign",
  ) => ({
    entity,
    target: asTarget(target, campaignName),
    via,
    kind: "daily" as const,
    currentMinor: target.dailyMinor,
    blocked: null,
  });

  if (requested.level === "campaign") {
    if (!campaign || campaign.id !== requested.id)
      return none(BUDGET_TEXT.notFound, null);
    const entity = asTarget(campaign, campaign.name);
    if (GONE.has(campaign.effectiveStatus)) return none(BUDGET_TEXT.gone, entity);
    if (campaign.dailyMinor) return daily(entity, campaign, "own");
    if (campaign.lifetimeMinor)
      return none(BUDGET_TEXT.lifetimeCampaign, entity, "lifetime");
    // Sin presupuesto propio: está en los conjuntos (ABO).
    return none(BUDGET_TEXT.inAdsets, entity);
  }

  const adset = input.adset;
  if (!adset || adset.id !== requested.id)
    return none(BUDGET_TEXT.notFound, null);
  const entity = asTarget(adset, campaignName);
  if (GONE.has(adset.effectiveStatus)) return none(BUDGET_TEXT.gone, entity);
  if (adset.dailyMinor) return daily(entity, adset, "own");
  if (adset.lifetimeMinor)
    return none(BUDGET_TEXT.lifetimeAdset, entity, "lifetime");
  // Sin presupuesto propio: el de la campaña (CBO).
  if (campaign === undefined || (campaign && campaign.id !== adset.campaignId))
    return none(BUDGET_TEXT.campaignUnread, entity);
  if (!campaign) return none(BUDGET_TEXT.noBudget, entity);
  if (GONE.has(campaign.effectiveStatus)) return none(BUDGET_TEXT.gone, entity);
  if (campaign.dailyMinor) return daily(entity, campaign, "campaign");
  if (campaign.lifetimeMinor)
    return none(BUDGET_TEXT.lifetimeCampaign, entity, "lifetime");
  return none(BUDGET_TEXT.noBudget, entity);
}

/** Toda la vista previa: lo que se puede cambiar, los topes y el motivo si no. */
export function buildBudgetPreview(input: {
  readAt: string;
  account: BudgetAccount;
  requested: { level: BudgetLevel; id: string };
  campaign: BudgetEntity | null | undefined;
  adset?: BudgetEntity | null;
  permission: BudgetPermission;
}): BudgetPreview {
  const { account } = input;
  const resolved = resolveBudgetTarget(input);
  const accountOff =
    account.status != null && [2, 100, 101].includes(account.status);
  const blocked =
    resolved.blocked ??
    (accountOff ? BUDGET_TEXT.accountOff : null) ??
    currencyBlocked(account.currency) ??
    (input.permission === "missing" ? BUDGET_TEXT.permission : null);
  return {
    readAt: input.readAt,
    account: {
      id: account.id,
      name: account.name,
      currency: account.currency,
      minDailyMinor: account.minDailyMinor,
    },
    requested: input.requested,
    entity: resolved.entity,
    target: resolved.target,
    via: resolved.via,
    budget: { kind: resolved.kind, currentMinor: resolved.currentMinor },
    limits:
      resolved.currentMinor != null && !currencyBlocked(account.currency)
        ? budgetLimits(
            resolved.currentMinor,
            account.currency,
            account.minDailyMinor,
          )
        : null,
    rules: {
      maxMultiplier: BUDGET_MAX_MULTIPLIER,
      maxDaily: BUDGET_MAX_DAILY[account.currency] ?? null,
      largeIncrease: BUDGET_LARGE_INCREASE,
      largeDecrease: BUDGET_LARGE_DECREASE,
    },
    permission: input.permission,
    blocked,
  };
}

export type BudgetRequestCheck =
  | {
      ok: true;
      target: BudgetTarget;
      currentMinor: number;
      nextMinor: number;
      change: number;
      large: boolean;
    }
  | {
      ok: false;
      status: number;
      kind: "blocked" | "stale" | "guardrail" | "confirm" | "permission";
      reason: string;
    };

/**
 * El POST contra la vista previa recién leída: el mismo destino, el mismo
 * presupuesto que vio la persona (si no, "vuelve a abrir") y los topes.
 */
export function validateBudgetRequest(
  preview: BudgetPreview,
  request: {
    targetLevel: BudgetLevel;
    targetId: string;
    currentMinor: number;
    nextMinor: number;
    confirmLarge: boolean;
  },
): BudgetRequestCheck {
  if (preview.blocked || !preview.target || preview.budget.currentMinor == null) {
    const permission = preview.blocked === BUDGET_TEXT.permission;
    return {
      ok: false,
      status: permission ? 502 : 422,
      kind: permission ? "permission" : "blocked",
      reason: preview.blocked ?? BUDGET_TEXT.noBudget,
    };
  }
  const target = preview.target;
  if (target.level !== request.targetLevel || target.id !== request.targetId)
    return {
      ok: false,
      status: 409,
      kind: "stale",
      reason: BUDGET_TEXT.targetChanged,
    };
  const currentMinor = preview.budget.currentMinor;
  if (currentMinor !== request.currentMinor)
    return {
      ok: false,
      status: 409,
      kind: "stale",
      reason: `${BUDGET_TEXT.stale} Ahora es ${budgetText(currentMinor, preview.account.currency)}.`,
    };
  const check = checkBudget({
    currentMinor,
    nextMinor: request.nextMinor,
    currency: preview.account.currency,
    minDailyMinor: preview.account.minDailyMinor,
    confirmLarge: request.confirmLarge,
  });
  if (!check.ok)
    return {
      ok: false,
      status: 422,
      kind: check.code === "confirm" ? "confirm" : "guardrail",
      reason: check.reason,
    };
  return {
    ok: true,
    target,
    currentMinor,
    nextMinor: request.nextMinor,
    change: check.change,
    large: check.large,
  };
}

/* ---------------------------------------------------------- Auditoría */

/**
 * Lo que identifica "el presupuesto de esta campaña o conjunto" dentro del
 * detalle del registro: lo llevan la reserva y la línea definitiva.
 */
export const budgetMarker = (target: { level: BudgetLevel; id: string }) =>
  `presupuesto ${target.level === "campaign" ? "camp" : "conj"} ${target.id}`;

const CLAIM_PREFIX = "Intento de cambio de presupuesto";
export const isBudgetClaim = (detail: string) =>
  detail.startsWith(CLAIM_PREFIX);

/** "USD 6,00 → USD 12,00": va en la reserva y en la línea definitiva. */
export const budgetTransition = (
  currentMinor: number,
  nextMinor: number,
  currency: string,
) => `${budgetText(currentMinor, currency)} → ${budgetText(nextMinor, currency)}`;

const oneLine = (text: string) =>
  text
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Nota libre de la persona: una línea, sin caracteres de control, ≤ BUDGET_NOTE_MAX. */
export const cleanBudgetNote = (note: unknown) =>
  oneLine(str(note)).slice(0, BUDGET_NOTE_MAX).trim();

/** Reserva que se anota ANTES de escribir en Meta (≤ 200 caracteres). */
export function budgetClaimDetail(change: {
  target: { level: BudgetLevel; id: string };
  currentMinor: number;
  nextMinor: number;
  currency: string;
}): string {
  return `${CLAIM_PREFIX}: ${budgetMarker(change.target)} · ${budgetTransition(change.currentMinor, change.nextMinor, change.currency)}`
    .slice(0, 200)
    .trim();
}

/**
 * La línea definitiva del historial (≤ 200 caracteres, el límite de la
 * tabla): qué, de cuánto a cuánto, el %, la marca y, si cabe, la nota. Quién
 * y cuándo van en sus columnas (created_by, changed_at); la campaña, en
 * campaign_id y campaign_name.
 */
export function budgetDoneDetail(change: {
  target: { level: BudgetLevel; id: string; name: string };
  currentMinor: number;
  nextMinor: number;
  currency: string;
  note?: string;
}): string {
  const what =
    change.target.level === "campaign"
      ? "Presupuesto diario de la campaña"
      : `Presupuesto diario del conjunto «${oneLine(change.target.name).slice(0, 50).trim()}»`;
  const core = `${what}: ${budgetTransition(change.currentMinor, change.nextMinor, change.currency)} (${percentText(budgetChange(change.currentMinor, change.nextMinor))}) desde Kairo · ${budgetMarker(change.target)}`;
  const note = cleanBudgetNote(change.note);
  if (!note) return core.slice(0, 200).trim();
  const room = 200 - core.length - " · Nota: ".length;
  return room >= 8
    ? `${core} · Nota: ${note.slice(0, room).trim()}`
    : core.slice(0, 200).trim();
}

/* ------------------------------------------------- Errores al escribir */

export interface BudgetFailure {
  kind: MoveFailureKind;
  /** Motivo corto en español; nunca el texto del proveedor. */
  reason: string;
}

export const BUDGET_FAILURE_TEXT: Record<MoveFailureKind, string> = {
  token: "El token de Meta de esta tienda venció o no es válido.",
  permission: BUDGET_TEXT.permission,
  limit:
    "Meta alcanzó un límite de la cuenta. Espera unos minutos y reintenta.",
  temporary:
    "Error temporal de Meta. Vuelve a abrir esta ventana para ver si el presupuesto cambió antes de reintentar.",
  rejected:
    "Meta no aceptó el presupuesto nuevo. Puede estar por debajo del mínimo de la cuenta o haberse cambiado hace muy poco; revísalo en Meta.",
};

/**
 * Clasifica una respuesta fallida de Meta por su código (nunca por su texto),
 * con la misma tabla que "Pasar a COST CAP", y le pone el motivo de
 * presupuesto. `http` 0 = no hubo respuesta: puede que Meta sí lo haya
 * cambiado ("temporary" manda a revisar).
 */
export function budgetWriteFailure(error: {
  http: number;
  code?: number | null;
  transient?: boolean;
}): BudgetFailure {
  const { kind } = metaWriteFailure(error);
  return { kind, reason: BUDGET_FAILURE_TEXT[kind] };
}
