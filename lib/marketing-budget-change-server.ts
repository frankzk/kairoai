// "Cambiar presupuesto" desde Publicidad (28/11/2026): lectura y ESCRITURA en
// Meta. Solo servidor: el token se lee aquí y nunca sale.
//
// Es la segunda escritura de Kairo en Meta (la primera es "Pasar a COST CAP",
// lib/marketing-cost-cap-move-server.ts). Lo único que puede escribir es:
//   POST /<campaña o conjunto>  daily_budget=<centavos>
//        → el presupuesto DIARIO de UNA campaña (CBO) o de UN conjunto (ABO)
//          que ya existe, con un clic confirmado.
// Nada de presupuestos totales, pujas, estados, nombres ni fechas; nada se
// crea ni se borra; nada es automático (no hay cron: solo la ruta).
//
// Lecturas, siempre por los bordes de la cuenta (NUNCA `?ids=`: Meta rechazó
// esa consulta en estas cuentas, ver lib/marketing-publicidad-server.ts):
//   /act_X?fields=id,name,account_status,currency,min_daily_budget
//        (moneda y mínimo diario; sin min_daily_budget si Meta lo rechaza)
//   /act_X/campaigns?filtering=[campaign.id IN …]   (o `id`, si Meta lo pide)
//   /act_X/adsets?filtering=[adset.id IN …]         (o `id`, si Meta lo pide)
//   /me/permissions                                  (¿el token tiene ads_management?)
//
// Antes de escribir se relee TODO (nunca se confía en el navegador): dónde
// está el presupuesto, su valor actual (si no es el que vio la persona, no se
// escribe) y los topes. Después se anota una reserva en el registro manual de
// cambios (la tabla de «Registrar cambio»): si Meta rechaza el cambio, la
// reserva se borra; si lo acepta, pasa a ser la línea definitiva
// ("presupuesto", de cuánto a cuánto); si no se supo (tiempo de espera,
// 5xx), se relee una vez y, si sigue sin saberse, la reserva queda como
// rastro y frena reintentos unos minutos.
//
// Nunca se reenvía el mensaje de Meta (puede traer datos de la cuenta): se
// traduce a un motivo corto y el detalle técnico va a console.warn sin token.
// Lo que decide es puro y está en lib/marketing-budget-change.ts.
// Pruebas: tests/marketing-budget-change-route.test.ts.
import { getDB } from "./db";
import {
  budgetClaimDetail,
  budgetDoneDetail,
  budgetMarker,
  budgetTransition,
  budgetWriteFailure,
  buildBudgetPreview,
  BUDGET_FAILURE_TEXT,
  BUDGET_TEXT,
  isBudgetClaim,
  metaBudgetEntity,
  parseMinor,
  tokenPermission,
  validateBudgetRequest,
  type BudgetAccount,
  type BudgetEntity,
  type BudgetFailure,
  type BudgetLevel,
  type BudgetPermission,
  type BudgetPreview,
  type BudgetTarget,
} from "./marketing-budget-change";
import { displayUploader, isMissingRelation } from "./marketing-inventory-db";
import {
  metaAuthHeaders,
  metaConfigAccountIds,
  metaConfigFor,
  metaVersionValid,
} from "./marketing-meta-config";
import { marketingStoreInfo } from "./marketing-stores";
import type { ManualCampaignChange } from "./marketing-source-types";
import { metaAccountFailure, metaPages } from "./marketing-sources";
import type { FinanceStoreCode } from "./store-config";

type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};

const READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 20_000;
const FIELDS: Record<BudgetLevel, string> = {
  campaign: "id,name,effective_status,daily_budget,lifetime_budget",
  adset: "id,name,campaign_id,effective_status,daily_budget,lifetime_budget",
};
const EDGE: Record<BudgetLevel, { path: string; field: string }> = {
  campaign: { path: "campaigns", field: "campaign.id" },
  adset: { path: "adsets", field: "adset.id" },
};
/** Todos los estados: sin la lista, Meta no devuelve lo pausado por arriba ni lo archivado. */
const ALL_STATUSES = JSON.stringify([
  "ACTIVE",
  "PAUSED",
  "CAMPAIGN_PAUSED",
  "ADSET_PAUSED",
  "ARCHIVED",
  "DELETED",
  "IN_PROCESS",
  "WITH_ISSUES",
  "PENDING_REVIEW",
  "DISAPPROVED",
  "PREAPPROVED",
  "PENDING_BILLING_INFO",
]);

/** Lo que no deja ni mostrar la vista previa (config, cuenta o fila ilegibles). */
export class BudgetReadError extends Error {
  constructor(
    public readonly reason: string,
    public readonly status: number,
  ) {
    super("Budget change read failed");
  }
}

export interface BudgetDeps {
  /** Store whose Meta configuration is used (Costa Rica by default). */
  store?: FinanceStoreCode;
  env?: Env;
  fetcher?: typeof fetch;
  now?: () => Date;
}

interface Graph {
  version: string;
  token: string;
  headers: Record<string, string>;
  fetcher: typeof fetch;
  ids: string[];
}

function graphOf(deps: BudgetDeps): Graph {
  // The selected store's own Meta configuration (lib/marketing-meta-config.ts).
  const config = metaConfigFor(deps.store ?? "mireva-cr", deps.env ?? process.env);
  const pending = () =>
    new BudgetReadError("Meta Ads: pendiente de configurar el acceso.", 503);
  if (!config.configured || !metaVersionValid(config)) throw pending();
  let ids: string[];
  try {
    ids = metaConfigAccountIds(config);
  } catch {
    throw pending();
  }
  return {
    version: config.version,
    token: config.token,
    headers: metaAuthHeaders(config),
    fetcher: deps.fetcher ?? fetch,
    ids,
  };
}

const root = (graph: Graph) => `https://graph.facebook.com/${graph.version}`;
const accountBase = (graph: Graph, account: string) =>
  `${root(graph)}/act_${account}`;

/** Detalle técnico al registro del servidor, sin el token. */
function warn(graph: Pick<Graph, "token">, step: string, detail: Json) {
  const text = JSON.stringify(detail).slice(0, 600);
  console.warn(
    "[budget-change]",
    step,
    graph.token ? text.split(graph.token).join("[token]") : text,
  );
}

async function getJson(graph: Graph, url: URL, signal: AbortSignal) {
  const response = await graph.fetcher(url, {
    headers: graph.headers,
    signal,
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Provider HTTP error ${response.status}`);
  return obj(await response.json().catch(() => null));
}

/** Moneda, estado y mínimo diario de la cuenta. Lanza si no se puede leer. */
async function readAccount(
  graph: Graph,
  id: string,
  signal: AbortSignal,
): Promise<BudgetAccount> {
  const read = (fields: string) => {
    const url = new URL(accountBase(graph, id));
    url.searchParams.set("fields", fields);
    return getJson(graph, url, signal);
  };
  const base = "id,name,account_status,currency";
  // El mínimo es un extra: si Meta rechaza el campo, sin él (el error de Meta
  // al escribir lo dirá con un motivo amable).
  const body = await read(`${base},min_daily_budget`).catch((err) => {
    if (signal.aborted) throw err;
    return read(base);
  });
  if (body.error || body.id !== `act_${id}`)
    throw new Error("Invalid Meta account");
  const status = Number(body.account_status);
  return {
    id,
    name: typeof body.name === "string" && body.name ? body.name : id,
    currency:
      typeof body.currency === "string" && /^[A-Z]{3}$/.test(body.currency)
        ? body.currency
        : "",
    status: Number.isInteger(status) ? status : null,
    minDailyMinor: parseMinor(body.min_daily_budget),
  };
}

/**
 * Una campaña o un conjunto por su id (`GET /{id}`), solo si es de `account`.
 * null = existe pero es de otra cuenta; lanza si Meta no lo deja leer.
 */
async function readEntityById(
  graph: Graph,
  account: string,
  level: BudgetLevel,
  id: string,
  signal: AbortSignal,
): Promise<BudgetEntity | null> {
  const url = new URL(`${root(graph)}/${id}`);
  url.searchParams.set("fields", `${FIELDS[level]},account_id`);
  const response = await graph.fetcher(url, {
    headers: graph.headers,
    signal,
    cache: "no-store",
    redirect: "error",
  });
  const body = obj(await response.json().catch(() => null));
  if (!response.ok || body.error) {
    // Solo el código y subcódigo de Meta (sin su texto) para diagnosticar.
    const error = obj(body.error);
    warn(graph, "leer por id (Meta)", {
      status: response.status,
      code: error.code ?? null,
      subcode: error.error_subcode ?? null,
      type: typeof error.type === "string" ? error.type : null,
    });
    throw new Error(`Provider HTTP error ${response.ok ? 400 : response.status}`);
  }
  if (String(body.account_id ?? "").replace(/^act_/, "") !== account) return null;
  const entity = metaBudgetEntity(body, level);
  return entity?.id === id ? entity : null;
}

/** Una campaña o un conjunto, por el borde de su cuenta. */
async function readEntity(
  graph: Graph,
  account: string,
  level: BudgetLevel,
  id: string,
  signal: AbortSignal,
): Promise<BudgetEntity | null> {
  // Primero, el objeto por su id (28/11/2026): la búsqueda por el borde de la
  // cuenta con `filtering` + `effective_status` Meta la rechazó con 400 en
  // producción (Honduras). Se valida que sea de la cuenta pedida.
  const direct = await readEntityById(graph, account, level, id, signal).catch(
    (error) => {
      if (signal.aborted) throw error;
      warn(graph, "leer por id", { reason: metaAccountFailure(error) });
      return undefined;
    },
  );
  if (direct !== undefined) return direct;
  const edge = EDGE[level];
  const read = (field: string) =>
    metaPages(
      graph.fetcher,
      (after) => {
        const url = new URL(`${accountBase(graph, account)}/${edge.path}`);
        url.searchParams.set("fields", FIELDS[level]);
        url.searchParams.set(
          "filtering",
          JSON.stringify([{ field, operator: "IN", value: [id] }]),
        );
        url.searchParams.set("effective_status", ALL_STATUSES);
        url.searchParams.set("limit", "50");
        if (after) url.searchParams.set("after", after);
        return url;
      },
      graph.headers,
      signal,
    );
  const rows = await read(edge.field).catch((err) => {
    // En el borde el filtro puede ser el `id` a secas.
    if (signal.aborted) throw err;
    return read("id");
  });
  for (const row of rows) {
    const entity = metaBudgetEntity(row, level);
    if (entity?.id === id) return entity;
  }
  return null;
}

/** ¿El token tiene ads_management? "unknown" si Meta no lo dice (no bloquea). */
async function readPermission(
  graph: Graph,
  signal: AbortSignal,
): Promise<BudgetPermission> {
  try {
    return tokenPermission(
      await getJson(graph, new URL(`${root(graph)}/me/permissions`), signal),
    );
  } catch {
    return "unknown";
  }
}

export interface BudgetQuery {
  account: string;
  level: BudgetLevel;
  id: string;
}

/**
 * Todo lo que hace falta para la vista previa y para validar el POST, leído
 * en vivo. Lanza BudgetReadError solo cuando no se puede decir nada (config,
 * cuenta o fila ilegibles); lo demás sale como `blocked`.
 */
async function readBudget(
  query: BudgetQuery,
  deps: BudgetDeps,
  graph: Graph = graphOf(deps),
): Promise<BudgetPreview> {
  if (!graph.ids.includes(query.account))
    throw new BudgetReadError(
      `Cuenta no autorizada para ${marketingStoreInfo(deps.store).country}.`,
      400,
    );
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  const unreadable = (what: string) => (error: unknown) => {
    warn(graph, `leer ${what}`, { reason: metaAccountFailure(error) });
    throw new BudgetReadError(
      `No se pudo leer ${what} en Meta. Vuelve a intentarlo.`,
      502,
    );
  };
  const [account, permission, requested] = await Promise.all([
    readAccount(graph, query.account, signal).catch(unreadable("la cuenta")),
    readPermission(graph, signal),
    readEntity(graph, query.account, query.level, query.id, signal).catch(
      unreadable(query.level === "campaign" ? "la campaña" : "el conjunto"),
    ),
  ]);
  let campaign: BudgetEntity | null | undefined =
    query.level === "campaign" ? requested : undefined;
  if (query.level === "adset" && requested)
    // La campaña del conjunto: su nombre y, en CBO, su presupuesto.
    campaign = await readEntity(
      graph,
      query.account,
      "campaign",
      requested.campaignId,
      signal,
    ).catch((error) => {
      warn(graph, "leer campaña del conjunto", {
        reason: metaAccountFailure(error),
      });
      return undefined;
    });
  return buildBudgetPreview({
    readAt: (deps.now ?? (() => new Date()))().toISOString(),
    account,
    requested: { level: query.level, id: query.id },
    campaign,
    adset: query.level === "adset" ? requested : undefined,
    permission,
  });
}

/** GET: la vista previa (solo lecturas). */
export function previewBudgetChange(
  query: BudgetQuery,
  deps: BudgetDeps,
): Promise<BudgetPreview> {
  return readBudget(query, deps);
}

/* ------------------------------------------- Registro de cambios (auditoría) */

const TABLE = "marketing_campaign_changes";
const COLUMNS =
  "id,platform,account_id,campaign_id,campaign_name,product_key,kind,detail,changed_at,created_by";
/** Una reserva más vieja que esto quedó huérfana (el servidor murió a medias): ya no bloquea. */
export const BUDGET_CLAIM_TTL_MS = 3 * 60_000;
/** El mismo cambio (de X a Y) aplicado hace menos de esto se trata como doble envío. */
export const BUDGET_DONE_GUARD_MS = 2 * 60_000;

type ChangeRow = {
  id: number | string;
  platform: "meta" | "tiktok";
  account_id: string;
  campaign_id: string;
  campaign_name: string;
  product_key: string | null;
  kind: ManualCampaignChange["kind"];
  detail: string;
  changed_at: string;
  created_by: string;
};
const toChange = (row: ChangeRow): ManualCampaignChange => ({
  platform: row.platform,
  accountId: row.account_id,
  campaignId: row.campaign_id,
  at: new Date(row.changed_at).toISOString(),
  kind: row.kind,
  detail: row.detail,
  source: "manual",
  id: String(row.id),
  by: displayUploader(row.created_by),
  campaignName: row.campaign_name,
  productKey: row.product_key,
});

export interface BudgetLedger {
  /**
   * Anota la reserva; si ya hay otra en curso para la misma campaña o
   * conjunto, o el mismo cambio se acaba de aplicar, no deja seguir.
   */
  claim(entry: {
    accountId: string;
    campaignId: string;
    campaignName: string;
    detail: string;
    marker: string;
    transition: string;
  }): Promise<
    { ok: true; id: string } | { ok: false; status: number; reason: string }
  >;
  /** La reserva pasa a ser la línea definitiva. null = no se pudo anotar. */
  confirm(id: string, detail: string): Promise<ManualCampaignChange | null>;
  /** Borra la reserva (Meta no cambió nada). */
  release(id: string): Promise<void>;
}

const NO_LEDGER =
  "No se pudo anotar el cambio en el historial, así que no se cambió nada en Meta. Vuelve a intentarlo.";

/** El registro manual de cambios de Marketing (la tabla de «Registrar cambio» y de «Hecho»). */
export function dbBudgetLedger(
  storeId: number,
  author: string,
  now: () => number = Date.now,
): BudgetLedger {
  const release = async (id: string) => {
    try {
      const { error } = await getDB()
        .from(TABLE)
        .delete()
        .eq("store_id", storeId)
        .eq("id", id);
      if (error) console.warn("[budget-change] reserva sin borrar", id);
    } catch {
      console.warn("[budget-change] reserva sin borrar", id);
    }
  };
  return {
    async claim(entry) {
      const at = now();
      const inserted = await Promise.resolve(
        getDB()
          .from(TABLE)
          .insert({
            store_id: storeId,
            platform: "meta",
            account_id: entry.accountId,
            campaign_id: entry.campaignId,
            campaign_name: entry.campaignName.slice(0, 300),
            product_key: null,
            // Cambiar el presupuesto reinicia el aprendizaje: Acciones lo
            // lee como cualquier "presupuesto" anotado a mano.
            kind: "presupuesto",
            detail: entry.detail,
            changed_at: new Date(at).toISOString(),
            created_by: author,
          })
          .select("id")
          .single(),
      ).catch(() => ({
        data: null,
        error: { code: "", message: "insert failed" },
      }));
      const id =
        inserted.data && !inserted.error
          ? String((inserted.data as { id: number | string }).id)
          : "";
      if (!id)
        return {
          ok: false,
          status: 503,
          reason: isMissingRelation(inserted.error)
            ? "Pendiente: aplicar migración del registro de cambios. No se cambió nada en Meta."
            : NO_LEDGER,
        };
      // ¿Hay otra reserva en curso, o el mismo cambio recién hecho?
      const others = await Promise.resolve(
        getDB()
          .from(TABLE)
          .select("id,detail,changed_at")
          .eq("store_id", storeId)
          .eq("platform", "meta")
          .like("detail", `%${entry.marker}%`)
          .gte(
            "changed_at",
            new Date(
              at - Math.max(BUDGET_CLAIM_TTL_MS, BUDGET_DONE_GUARD_MS),
            ).toISOString(),
          )
          .order("id", { ascending: true })
          .limit(50),
      ).catch(() => ({ data: null, error: { message: "select failed" } }));
      if (others.error || !Array.isArray(others.data)) {
        await release(id);
        return { ok: false, status: 503, reason: NO_LEDGER };
      }
      // "presupuesto camp 12" no es "presupuesto camp 123".
      const sameEntity = new RegExp(
        `${entry.marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`,
      );
      for (const row of others.data as unknown as Array<{
        id: number | string;
        detail: string;
        changed_at: string;
      }>) {
        const detail = String(row.detail);
        if (String(row.id) === id || !sameEntity.test(detail)) continue;
        const age = at - Date.parse(row.changed_at);
        if (isBudgetClaim(detail)) {
          if (Number(row.id) < Number(id) && age < BUDGET_CLAIM_TTL_MS) {
            await release(id);
            return { ok: false, status: 409, reason: BUDGET_TEXT.inProgress };
          }
        } else if (
          detail.includes(entry.transition) &&
          age < BUDGET_DONE_GUARD_MS
        ) {
          await release(id);
          return { ok: false, status: 409, reason: BUDGET_TEXT.duplicate };
        }
      }
      return { ok: true, id };
    },
    async confirm(id, detail) {
      try {
        const { data, error } = await getDB()
          .from(TABLE)
          .update({ detail, changed_at: new Date(now()).toISOString() })
          .eq("store_id", storeId)
          .eq("id", id)
          .select(COLUMNS)
          .single();
        return error || !data ? null : toChange(data as unknown as ChangeRow);
      } catch {
        return null;
      }
    },
    release,
  };
}

/* ---------------------------------------------------------- Escritura */

type Written = { ok: true } | { ok: false; failure: BudgetFailure };

/** EL POST: solo `daily_budget` de una campaña o conjunto. Nunca el texto de Meta. */
async function postDailyBudget(
  graph: Graph,
  id: string,
  minor: number,
): Promise<Written> {
  try {
    const response = await graph.fetcher(`${root(graph)}/${id}`, {
      method: "POST",
      headers: {
        ...graph.headers,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ daily_budget: String(minor) }).toString(),
      signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
    const body = obj(await response.json().catch(() => null));
    if (response.ok && !body.error && body.success === true) return { ok: true };
    const error = obj(body.error);
    const code = Number.isInteger(Number(error.code))
      ? Number(error.code)
      : null;
    warn(graph, "POST daily_budget", {
      id,
      http: response.status,
      code,
      subcode: error.error_subcode ?? null,
      type: error.type ?? null,
      trace: error.fbtrace_id ?? null,
      message: typeof error.message === "string" ? error.message : null,
    });
    return {
      ok: false,
      failure: budgetWriteFailure({
        // Un 200 sin `success` es una respuesta que no se entiende: no se sabe si cambió.
        http: response.ok ? 0 : response.status,
        code,
        transient: error.is_transient === true,
      }),
    };
  } catch (error) {
    warn(graph, "POST daily_budget", {
      id,
      error: error instanceof Error ? error.name : "error",
    });
    return { ok: false, failure: budgetWriteFailure({ http: 0 }) };
  }
}

export type BudgetOutcome =
  | {
      ok: true;
      target: BudgetTarget;
      via: BudgetPreview["via"];
      account: { id: string; name: string; currency: string };
      previousMinor: number;
      budgetMinor: number;
      /** Meta ya devuelve el valor nuevo al releerlo. */
      confirmed: boolean;
      /** La línea del historial (null si no se pudo anotar). */
      change: ManualCampaignChange | null;
    }
  | { ok: false; status: number; reason: string; kind?: string };

const STATUS_OF: Record<BudgetFailure["kind"], number> = {
  token: 502,
  permission: 502,
  limit: 429,
  temporary: 502,
  rejected: 422,
};

/** Solicitudes en curso en este servidor por campaña o conjunto (el doble clic). */
const inFlight = new Set<string>();

/** Test hook. */
export function clearBudgetCaches() {
  inFlight.clear();
}

export interface BudgetRequest extends BudgetQuery {
  targetLevel: BudgetLevel;
  targetId: string;
  /** Presupuesto actual en centavos, el que la persona vio en la vista previa. */
  currentMinor: number;
  /** Presupuesto nuevo en centavos. */
  nextMinor: number;
  confirmLarge: boolean;
  note: string;
}

/**
 * POST: relee y valida todo, reserva en el registro, cambia el presupuesto
 * diario y deja la línea del historial. Lanza BudgetReadError si ni siquiera
 * se pudo leer.
 */
export async function applyBudgetChange(
  input: BudgetRequest,
  deps: BudgetDeps & { ledger: BudgetLedger },
): Promise<BudgetOutcome> {
  const key = [deps.store ?? "mireva-cr", input.targetLevel, input.targetId].join(
    ":",
  );
  if (inFlight.has(key))
    return { ok: false, status: 409, reason: BUDGET_TEXT.inProgress };
  inFlight.add(key);
  try {
    return await apply(input, deps);
  } finally {
    inFlight.delete(key);
  }
}

async function apply(
  input: BudgetRequest,
  deps: BudgetDeps & { ledger: BudgetLedger },
): Promise<BudgetOutcome> {
  const graph = graphOf(deps);
  const preview = await readBudget(input, deps, graph);
  const check = validateBudgetRequest(preview, input);
  if (!check.ok)
    return {
      ok: false,
      status: check.status,
      reason: check.reason,
      kind: check.kind,
    };
  const { target, currentMinor, nextMinor } = check;
  const currency = preview.account.currency;
  const transition = budgetTransition(currentMinor, nextMinor, currency);
  const claim = await deps.ledger.claim({
    accountId: preview.account.id,
    campaignId: target.campaignId,
    campaignName: target.campaignName || target.name,
    detail: budgetClaimDetail({ target, currentMinor, nextMinor, currency }),
    marker: budgetMarker(target),
    transition,
  });
  if (!claim.ok)
    return { ok: false, status: claim.status, reason: claim.reason };

  const reread = async (): Promise<number | null | undefined> => {
    try {
      const now = await readEntity(
        graph,
        preview.account.id,
        target.level,
        target.id,
        AbortSignal.timeout(READ_TIMEOUT_MS),
      );
      return now?.dailyMinor ?? null;
    } catch {
      return undefined;
    }
  };
  const done = async (confirmed: boolean): Promise<BudgetOutcome> => ({
    ok: true,
    target,
    via: preview.via,
    account: {
      id: preview.account.id,
      name: preview.account.name,
      currency,
    },
    previousMinor: currentMinor,
    budgetMinor: nextMinor,
    confirmed,
    change: await deps.ledger.confirm(
      claim.id,
      budgetDoneDetail({
        target,
        currentMinor,
        nextMinor,
        currency,
        note: input.note,
      }),
    ),
  });

  const written = await postDailyBudget(graph, target.id, nextMinor);
  if (written.ok) return done((await reread()) === nextMinor);
  if (written.failure.kind === "temporary") {
    // ¿Meta lo cambió de todos modos? Una sola lectura.
    const now = await reread();
    if (now === nextMinor) return done(true);
    // Sin saberlo: la reserva queda como rastro y frena reintentos.
    return {
      ok: false,
      status: STATUS_OF.temporary,
      reason: BUDGET_FAILURE_TEXT.temporary,
      kind: "temporary",
    };
  }
  await deps.ledger.release(claim.id);
  return {
    ok: false,
    status: STATUS_OF[written.failure.kind],
    reason: written.failure.reason,
    kind: written.failure.kind,
  };
}
