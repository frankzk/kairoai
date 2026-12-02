// Pedidos de Drop en la base (02/12/2026): el cron que llena `drop_orders` y
// las lecturas de Gestión, Novedades y el historial del cliente. Solo
// servidor. La API vive en lib/drop.ts; el cruce con iComfly en
// lib/drop-pedidos.ts.
//
// EL CRON (`drop`, cada 15 min: :14/:29/:44/:59), por tienda con Drop:
//   1. Lee `drop_sync_state`. Sin ventana a medio leer, abre una nueva desde
//      la última lectura completa menos 15 min de solape (la primera vez, los
//      últimos 45 días).
//   2. Pide GET /orders?updatedSince=… de a 100, hasta 10 páginas o el tope
//      de tiempo, y guarda cada página (upsert por (store_id, drop_id)).
//   3. Si leyó todo, la ventana se cierra: la próxima arranca desde que
//      empezó esta (lo que cambió mientras se leía entra de nuevo). Si no,
//      anota la página que sigue y la próxima corrida continúa ahí.
// Nunca lanza: sin la tabla responde `pendiente`; un error de Drop queda en
// `last_error` como estado HTTP y código, sin el cuerpo de la respuesta.

import { getDB } from "./db";
import {
  DROP_MAX_LIMIT,
  DropApiError,
  dropConfig,
  listDropOrdersPage,
  tieneDrop,
  type DropConfig,
  type DropDeps,
  type DropOrder,
  type DropPage,
} from "./drop";
import {
  DROP_ORDER_COLUMNS,
  claveExternaDrop,
  claveGuiaDrop,
  resumenDrop,
  type DropOrderRow,
  type DropResumen,
} from "./drop-pedidos";
import type { FinanceStoreCode } from "./store-config";

export const DROP_ORDERS_TABLE = "drop_orders";
const STATE_TABLE = "drop_sync_state";

export const DROP_SYNC = {
  /** Primera lectura: cuántos días atrás. */
  lookbackDays: 45,
  /** Solape de cada ventana nueva con la anterior. */
  overlapMs: 15 * 60_000,
  /** Páginas de 100 por corrida y tienda. */
  maxPages: 10,
  limit: DROP_MAX_LIMIT,
  timeoutMs: 10_000,
  /** `raw` más grande que esto no se guarda (las columnas sí). */
  maxRawChars: 32_000,
};

type Db = ReturnType<typeof getDB>;
type DbError = { code?: string; message?: string } | null | undefined;

export const isMissingRelation = (error: DbError) =>
  ["42P01", "PGRST205"].includes(String(error?.code)) ||
  /relation .* does not exist|schema cache/i.test(String(error?.message ?? ""));

export class DropTablaFaltante extends Error {
  constructor() {
    super("Falta aplicar la migración 20261202120000_drop_orders.sql");
    this.name = "DropTablaFaltante";
  }
}

function fallo(error: DbError, que: string): never {
  if (isMissingRelation(error)) throw new DropTablaFaltante();
  throw new Error(`No se pudo ${que}.`);
}

// ─── Lecturas (fail-soft) ────────────────────────────────────────────────────

/**
 * Todos los pedidos de Drop de una tienda (sin `raw`). Sin la tabla o ante un
 * error, ninguno: Gestión se arma igual, como antes de Drop.
 */
export async function listDropOrders(storeId: number, db: () => Db = getDB): Promise<DropOrderRow[]> {
  const all: DropOrderRow[] = [];
  try {
    for (let from = 0; from < 100_000; from += 1000) {
      const { data, error } = await db()
        .from(DROP_ORDERS_TABLE)
        .select(DROP_ORDER_COLUMNS)
        .eq("store_id", storeId)
        .order("drop_id", { ascending: true })
        .range(from, from + 999);
      if (error) {
        if (!isMissingRelation(error)) console.warn("[drop] leer drop_orders:", error.message);
        return all;
      }
      const page = (data ?? []) as unknown as DropOrderRow[];
      all.push(...page);
      if (page.length < 1000) break;
    }
  } catch (err) {
    console.warn("[drop] leer drop_orders:", err instanceof Error ? err.message : err);
  }
  return all;
}

/** Guía tal cual, en mayúsculas y con y sin el "FD" de Forza. */
function variantesGuia(guide: string): string[] {
  const g = String(guide ?? "").trim();
  if (!g) return [];
  const base = claveGuiaDrop(g);
  return Array.from(new Set([g, g.toUpperCase(), base, `FD${base}`].filter(Boolean)));
}

/** Pedidos de Drop de unas guías (historial de un cliente). Fail-soft. */
export async function listDropOrdersByGuides(
  storeId: number,
  guides: string[],
  db: () => Db = getDB,
): Promise<DropOrderRow[]> {
  const llaves = Array.from(new Set(guides.flatMap(variantesGuia)));
  if (!llaves.length) return [];
  try {
    const { data, error } = await db()
      .from(DROP_ORDERS_TABLE)
      .select(DROP_ORDER_COLUMNS)
      .eq("store_id", storeId)
      .in("shipment_number", llaves.slice(0, 300));
    if (error) {
      if (!isMissingRelation(error)) console.warn("[drop] guías:", error.message);
      return [];
    }
    return (data ?? []) as unknown as DropOrderRow[];
  } catch {
    return [];
  }
}

/**
 * El pedido de Drop de una novedad: por la guía y, si no, por el pedido
 * ("IC-208965" -> external_order_id "208965"). null si no hay o sin la tabla.
 */
export async function dropDeNovedad(
  store: { id: number; code: string },
  ref: { guide?: string | null; orderName?: string | null },
  db: () => Db = getDB,
): Promise<DropResumen | null> {
  if (!tieneDrop(store.code)) return null;
  try {
    const guias = variantesGuia(String(ref.guide ?? ""));
    if (guias.length) {
      const { data, error } = await db()
        .from(DROP_ORDERS_TABLE)
        .select(DROP_ORDER_COLUMNS)
        .eq("store_id", store.id)
        .in("shipment_number", guias)
        .order("updated_at_drop", { ascending: false })
        .limit(1);
      if (error) return null;
      const row = ((data ?? []) as unknown as DropOrderRow[])[0];
      if (row) return resumenDrop(row);
    }
    const pedido = String(ref.orderName ?? "").trim();
    const externos = Array.from(new Set([pedido, pedido.replace(/^#/, ""), pedido.replace(/^#?IC-/i, "")].filter(Boolean)));
    if (!externos.length || !claveExternaDrop(pedido)) return null;
    const { data, error } = await db()
      .from(DROP_ORDERS_TABLE)
      .select(DROP_ORDER_COLUMNS)
      .eq("store_id", store.id)
      .in("external_order_id", externos)
      .order("updated_at_drop", { ascending: false })
      .limit(1);
    if (error) return null;
    const row = ((data ?? []) as unknown as DropOrderRow[])[0];
    return row ? resumenDrop(row) : null;
  } catch {
    return null;
  }
}

// ─── El cron ─────────────────────────────────────────────────────────────────

export interface DropSyncState {
  cursor_at: string | null;
  window_since: string | null;
  next_page: number | null;
  window_started_at: string | null;
}

export interface DropSyncStorage {
  /** null = la tienda todavía no tiene estado. Lanza DropTablaFaltante sin la migración. */
  readState(storeId: number): Promise<DropSyncState | null>;
  saveState(storeId: number, patch: Record<string, unknown>): Promise<void>;
  upsertOrders(rows: Record<string, unknown>[]): Promise<void>;
}

export function supabaseDropStorage(db: () => Db = getDB): DropSyncStorage {
  return {
    async readState(storeId) {
      const { data, error } = await db()
        .from(STATE_TABLE)
        .select("cursor_at,window_since,next_page,window_started_at")
        .eq("store_id", storeId)
        .maybeSingle();
      if (error) fallo(error, "leer el estado de Drop");
      return (data as DropSyncState | null) ?? null;
    },
    async saveState(storeId, patch) {
      const { error } = await db().from(STATE_TABLE).upsert({ store_id: storeId, ...patch }, { onConflict: "store_id" });
      if (error) fallo(error, "guardar el estado de Drop");
    },
    async upsertOrders(rows) {
      if (!rows.length) return;
      const { error } = await db().from(DROP_ORDERS_TABLE).upsert(rows, { onConflict: "store_id,drop_id" });
      if (error) fallo(error, "guardar los pedidos de Drop");
    },
  };
}

/** Qué ventana leer y desde qué página. */
export function ventanaDrop(
  state: DropSyncState | null,
  nowMs: number,
  limits: Pick<typeof DROP_SYNC, "lookbackDays" | "overlapMs"> = DROP_SYNC,
): { since: string; page: number; startedAt: string; continua: boolean } {
  if (state?.window_since && state.next_page && state.next_page > 1) {
    return {
      since: state.window_since,
      page: state.next_page,
      startedAt: state.window_started_at ?? new Date(nowMs).toISOString(),
      continua: true,
    };
  }
  const cursor = state?.cursor_at ? Date.parse(state.cursor_at) : NaN;
  const sinceMs = Number.isFinite(cursor) ? cursor - limits.overlapMs : nowMs - limits.lookbackDays * 86_400_000;
  return { since: new Date(sinceMs).toISOString(), page: 1, startedAt: new Date(nowMs).toISOString(), continua: false };
}

/** La fila de `drop_orders` de un pedido de la API. */
export function filaDropOrder(
  storeId: number,
  order: DropOrder,
  syncedAt: string,
  maxRawChars = DROP_SYNC.maxRawChars,
): Record<string, unknown> {
  let raw: Record<string, unknown> | null = order.raw;
  try {
    if (JSON.stringify(raw).length > maxRawChars) raw = null;
  } catch {
    raw = null;
  }
  return {
    store_id: storeId,
    drop_id: order.id,
    order_number: order.orderNumber,
    external_order_id: order.externalOrderId,
    status: order.status,
    status_label: order.statusLabel,
    shipment_number: order.shipmentNumber,
    tracking_url: order.trackingUrl,
    courier_name: order.courierName,
    cod: order.cod,
    cod_amount: order.codAmount,
    shipping_cost: order.shippingCost,
    cod_commission_amount: order.codCommissionAmount,
    cod_commission_percentage: order.codCommissionPercentage,
    created_at_drop: order.createdAt,
    updated_at_drop: order.updatedAt,
    raw,
    synced_at: syncedAt,
  };
}

export interface DropSyncSummary {
  store: string;
  /** Las variables de la tienda no están: no se llamó a Drop. */
  sinConfigurar?: true;
  /** Falta la migración: no se llamó a Drop. */
  pendiente?: string;
  desde?: string;
  paginas: number;
  pedidos: number;
  /** Leyó la ventana entera (si no, la próxima corrida sigue). */
  completo: boolean;
  error?: string;
}

export interface DropSyncDeps {
  storage?: DropSyncStorage;
  config?: DropConfig | null;
  fetchPage?: (
    config: DropConfig,
    opts: { page: number; limit: number; updatedSince: string },
    deps: DropDeps,
  ) => Promise<DropPage<DropOrder>>;
  now?: () => number;
  limits?: Partial<typeof DROP_SYNC>;
}

function mensajeDeError(err: unknown): string {
  if (err instanceof DropApiError) return err.message;
  if (err instanceof Error) return err.message.slice(0, 200);
  return "Error";
}

/** Una corrida para una tienda. Nunca lanza. */
export async function syncDropOrders(
  store: { id: number; code: FinanceStoreCode },
  deadline: number,
  deps: DropSyncDeps = {},
): Promise<DropSyncSummary> {
  const summary: DropSyncSummary = { store: store.code, paginas: 0, pedidos: 0, completo: false };
  const config = deps.config !== undefined ? deps.config : dropConfig(store.code);
  if (!config) return { ...summary, sinConfigurar: true };
  const storage = deps.storage ?? supabaseDropStorage();
  const now = deps.now ?? Date.now;
  const limits = { ...DROP_SYNC, ...deps.limits };
  const fetchPage = deps.fetchPage ?? listDropOrdersPage;

  let state: DropSyncState | null;
  try {
    state = await storage.readState(store.id);
  } catch (err) {
    if (err instanceof DropTablaFaltante) return { ...summary, pendiente: err.message };
    return { ...summary, error: mensajeDeError(err) };
  }

  const inicio = now();
  const ventana = ventanaDrop(state, inicio, limits);
  summary.desde = ventana.since;
  let page = ventana.page;
  try {
    for (let leidas = 0; leidas < limits.maxPages; leidas += 1) {
      if (now() >= deadline) break;
      const res = await fetchPage(
        config,
        { page, limit: limits.limit, updatedSince: ventana.since },
        { timeoutMs: limits.timeoutMs },
      );
      const syncedAt = new Date(now()).toISOString();
      await storage.upsertOrders(res.data.map((o) => filaDropOrder(store.id, o, syncedAt, limits.maxRawChars)));
      summary.paginas += 1;
      summary.pedidos += res.data.length;
      if (!res.hasMore) {
        summary.completo = true;
        break;
      }
      page += 1;
    }
  } catch (err) {
    if (err instanceof DropTablaFaltante) return { ...summary, pendiente: err.message };
    summary.error = mensajeDeError(err);
  }

  const ahora = new Date(now()).toISOString();
  const patch: Record<string, unknown> = { last_run_at: ahora, last_summary: { ...summary } };
  if (summary.completo) {
    // Ventana cerrada: lo cambiado desde que empezó a leerse entra en la próxima.
    Object.assign(patch, { cursor_at: ventana.startedAt, window_since: null, next_page: null, window_started_at: null });
  } else if (summary.paginas > 0 || ventana.continua) {
    // A medio leer (tope de páginas, de tiempo o un error): sigue donde quedó.
    Object.assign(patch, { window_since: ventana.since, next_page: page, window_started_at: ventana.startedAt });
  }
  if (summary.error) Object.assign(patch, { last_error: summary.error.slice(0, 300) });
  else Object.assign(patch, { last_ok_at: ahora, last_error: null });
  try {
    await storage.saveState(store.id, patch);
  } catch (err) {
    if (err instanceof DropTablaFaltante) return { ...summary, pendiente: err.message };
    summary.error = summary.error ?? mensajeDeError(err);
  }
  return summary;
}
