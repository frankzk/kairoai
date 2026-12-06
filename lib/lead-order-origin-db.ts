// Origen del lead de cada pedido creado desde Leads (06/12/2026): el paso del
// cron que llena `lead_order_origins` y la lectura de Marketing. Solo servidor.
// Las reglas puras están en lib/lead-order-origin.ts.
//
// EL PASO DEL CRON (dentro de `icomfly-whatsapp-ads`, cada 10 min), por tienda:
//   1. Lee los recibos de pedidos creados desde Leads de los últimos 45 días,
//      del más nuevo al más viejo (lead_icomfly_receipts).
//   2. Deja los que tocan: nunca revisados, o con error hasta 3 intentos.
//   3. De cada uno lee el lead (contacto del chat, carrito, primer mensaje) y
//      pregunta al conector de la tienda por el anuncio del contacto
//      (`producto_del_anuncio_de_contacto`): ≤ 30 por tienda, de a 3.
//   4. Guarda el anuncio (enlace, título, fecha) y las señales del lead. Del
//      primer mensaje se guarda solo su clase, nunca el texto.
// Reanuda solo y nunca lanza: los errores se cuentan en el resumen.
import { getDB } from "./db";
import { llamarHerramientaIcomfly } from "./icomfly-mcp";
import {
  firstMessageKind,
  leadOrderOriginOf,
  LEAD_ORDER_ORIGIN_COLUMNS,
  parseContactReferral,
  type LeadOrderOrigin,
} from "./lead-order-origin";
import type { FinanceStoreCode } from "./store-config";

export const LEAD_ORIGIN_TABLE = "lead_order_origins";

export const LEAD_ORIGIN_LIMITS = {
  /** Consultas al conector por tienda y corrida. */
  requests: 30,
  concurrency: 3,
  timeoutMs: 7000,
  lookbackDays: 45,
  /** Recibos leídos por corrida. */
  receipts: 2000,
  maxAttempts: 3,
};

type Db = ReturnType<typeof getDB>;
type Row = Record<string, unknown>;

const isMissingRelation = (error: { code?: string; message?: string } | null | undefined) =>
  ["42P01", "PGRST205"].includes(String(error?.code)) ||
  /relation .* does not exist|schema cache/i.test(String(error?.message ?? ""));

const chunks = <T,>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

// ─── Lecturas de Marketing ───────────────────────────────────────────────────

/**
 * ¿iComfly entrega el anuncio por contacto en esta tienda? Se comprobó el
 * 06/12/2026 que en Honduras no: contactos cuyo pedido del bot SÍ tiene anuncio
 * confirmado responden "sin anuncio" (0 de 60 pedidos de Leads, y 3 de 3
 * controles). Ahí un "no trae anuncio" no significa nada.
 *
 * La regla: mientras la tienda no tenga NI UN contacto con anuncio guardado, sus
 * "sin anuncio" no se usan (quedan sin dato). La señal de la página web sí vale:
 * sale de Kairo (carrito y primer mensaje), no de iComfly.
 */
async function storeGivesReferrals(storeId: number): Promise<boolean> {
  const { data, error } = await getDB()
    .from(LEAD_ORIGIN_TABLE)
    .select("icomfly_order_id")
    .eq("store_id", storeId)
    .eq("has_referral", true)
    .limit(1);
  return !error && (data?.length ?? 0) > 0;
}

/** Deja fuera los "sin anuncio" de una tienda cuyo conector no entrega anuncios. */
async function trusted(storeId: number, origins: Map<string, LeadOrderOrigin>): Promise<Map<string, LeadOrderOrigin>> {
  if (!Array.from(origins.values()).includes("sin_anuncio")) return origins;
  if (await storeGivesReferrals(storeId)) return origins;
  return new Map(Array.from(origins).filter(([, origin]) => origin !== "sin_anuncio"));
}

/**
 * Origen del lead de los pedidos creados en [from, to). Solo los ya revisados:
 * uno sin revisar (o con error) no está en el mapa, ni los "sin anuncio" de una
 * tienda cuyo conector no entrega anuncios (`storeGivesReferrals`). Fail-soft:
 * sin la tabla o con un error, mapa vacío y esos pedidos se ven "Leads · sin
 * dato de anuncio".
 */
export async function readLeadOrderOriginsByRange(storeId: number, from: string, to: string): Promise<Map<string, LeadOrderOrigin>> {
  const out = new Map<string, LeadOrderOrigin>();
  try {
    for (let start = 0; start < 20_000; start += 1000) {
      const { data, error } = await getDB()
        .from(LEAD_ORIGIN_TABLE)
        .select(LEAD_ORDER_ORIGIN_COLUMNS)
        .eq("store_id", storeId)
        .gte("order_created_at", from)
        .lt("order_created_at", to)
        .order("icomfly_order_id")
        .range(start, start + 999);
      if (error || !data) return out;
      for (const row of data as unknown as Row[]) {
        const origin = leadOrderOriginOf(row);
        if (origin) out.set(String(row.icomfly_order_id), origin);
      }
      if (data.length < 1000) break;
    }
    return await trusted(storeId, out);
  } catch {
    // Sin la tabla: todo queda sin dato.
  }
  return out;
}

/** Lo mismo por clave primaria (originales de un upsell, más viejos que el período). */
export async function readLeadOrderOriginsByIds(storeId: number, ids: string[]): Promise<Map<string, LeadOrderOrigin>> {
  const out = new Map<string, LeadOrderOrigin>();
  const unique = Array.from(new Set(ids.filter((id) => /^[1-9]\d*$/.test(id))));
  try {
    for (const part of chunks(unique, 100)) {
      const { data, error } = await getDB()
        .from(LEAD_ORIGIN_TABLE)
        .select(LEAD_ORDER_ORIGIN_COLUMNS)
        .eq("store_id", storeId)
        .in("icomfly_order_id", part);
      if (error || !data) return out;
      for (const row of data as unknown as Row[]) {
        const origin = leadOrderOriginOf(row);
        if (origin) out.set(String(row.icomfly_order_id), origin);
      }
    }
    return await trusted(storeId, out);
  } catch {
    // idem
  }
  return out;
}

// ─── El paso del cron ────────────────────────────────────────────────────────

export interface LeadOriginRunSummary {
  store: string;
  consultados: number;
  conAnuncio: number;
  sinAnuncio: number;
  errores: number;
  /** Quedan pedidos por revisar para la próxima corrida. */
  quedan: boolean;
  pendiente?: string;
  error?: string;
}

export interface LeadOriginDeps {
  db?: () => Db;
  now?: () => number;
  llamar?: typeof llamarHerramientaIcomfly;
  limits?: Partial<typeof LEAD_ORIGIN_LIMITS>;
}

class MissingTable extends Error {}

function fail(error: { code?: string; message?: string } | null, what: string): never {
  if (isMissingRelation(error)) throw new MissingTable();
  throw new Error(`No se pudo ${what}.`);
}

interface Candidate {
  orderId: string;
  leadId: number;
  createdAt: string | null;
  attempts: number;
}

/**
 * Una corrida para una tienda. Nunca lanza: sin la tabla responde `pendiente`;
 * cualquier otro fallo, `error` (texto genérico, sin datos del pedido).
 */
export async function avanzarOrigenDeLeads(
  store: { id: number; code: FinanceStoreCode },
  deadline: number,
  deps: LeadOriginDeps = {},
): Promise<LeadOriginRunSummary> {
  const db = (deps.db ?? getDB)();
  const now = deps.now ?? Date.now;
  const limits = { ...LEAD_ORIGIN_LIMITS, ...deps.limits };
  const llamar = deps.llamar ?? llamarHerramientaIcomfly;
  const summary: LeadOriginRunSummary = { store: store.code, consultados: 0, conAnuncio: 0, sinAnuncio: 0, errores: 0, quedan: false };
  try {
    const since = new Date(now() - limits.lookbackDays * 86_400_000).toISOString();
    const receipts = await db
      .from("lead_icomfly_receipts")
      .select("icomfly_id,lead_id,created_at")
      .eq("store_id", store.id)
      .not("icomfly_id", "is", null)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(limits.receipts);
    if (receipts.error) fail(receipts.error, "leer los pedidos creados desde Leads");
    // Un pedido puede tener más de un recibo (reintento): vale el más nuevo.
    const byOrder = new Map<string, { leadId: number; createdAt: string | null }>();
    for (const r of (receipts.data ?? []) as unknown as Row[]) {
      const orderId = String(r.icomfly_id ?? "");
      const leadId = Number(r.lead_id);
      if (!/^[1-9]\d*$/.test(orderId) || !Number.isFinite(leadId) || leadId <= 0 || byOrder.has(orderId)) continue;
      byOrder.set(orderId, { leadId, createdAt: typeof r.created_at === "string" ? r.created_at : null });
    }

    // Lo ya revisado, por clave primaria.
    const state = new Map<string, { done: boolean; attempts: number }>();
    for (const part of chunks(Array.from(byOrder.keys()), 200)) {
      const { data, error } = await db
        .from(LEAD_ORIGIN_TABLE)
        .select("icomfly_order_id,has_referral,attempts")
        .eq("store_id", store.id)
        .in("icomfly_order_id", part);
      if (error) fail(error, "leer los orígenes ya revisados");
      for (const row of (data ?? []) as unknown as Row[])
        state.set(String(row.icomfly_order_id), { done: typeof row.has_referral === "boolean", attempts: Number(row.attempts) || 0 });
    }
    const due: Candidate[] = [];
    for (const [orderId, r] of Array.from(byOrder)) {
      const prev = state.get(orderId);
      if (prev?.done || (prev && prev.attempts >= limits.maxAttempts)) continue;
      due.push({ orderId, leadId: r.leadId, createdAt: r.createdAt, attempts: prev?.attempts ?? 0 });
    }
    const batch = due.slice(0, limits.requests);
    summary.quedan = due.length > batch.length;
    if (!batch.length) return summary;

    // Señales del lead (contacto del chat, carrito y primer mensaje).
    const leads = new Map<number, Row>();
    for (const part of chunks(Array.from(new Set(batch.map((c) => c.leadId))), 200)) {
      const { data, error } = await db
        .from("leads")
        .select("id,crm_contact_id,has_cart_signal,icomfly_cart_signal,shopify_draft_cart_count,cart_item_count,first_inbound_text,inbound_count")
        .eq("store_id", store.id)
        .in("id", part);
      if (error) fail(error, "leer los leads");
      for (const row of (data ?? []) as unknown as Row[]) leads.set(Number(row.id), row);
    }

    const pending: Row[] = [];
    const flush = async () => {
      if (!pending.length) return;
      const rows = pending.splice(0, pending.length);
      const { error } = await db.from(LEAD_ORIGIN_TABLE).upsert(rows, { onConflict: "store_id,icomfly_order_id" });
      if (error) fail(error, "guardar el origen de los leads");
    };
    let next = 0;
    const worker = async () => {
      while (next < batch.length && now() < deadline) {
        const c = batch[next++];
        const lead = leads.get(c.leadId);
        const contactId = Number(lead?.crm_contact_id);
        let hasReferral: boolean | null = null;
        let referral: ReturnType<typeof parseContactReferral> = null;
        if (!lead || !Number.isFinite(contactId) || contactId <= 0) {
          // Sin contacto de chat no hay a quién preguntarle: no trae anuncio.
          hasReferral = false;
        } else {
          try {
            referral = parseContactReferral(
              await llamar(store.code, "producto_del_anuncio_de_contacto", { contact_id: contactId }, { timeoutMs: limits.timeoutMs }),
            );
            hasReferral = referral != null;
          } catch {
            hasReferral = null;
          }
        }
        summary.consultados++;
        if (hasReferral == null) summary.errores++;
        else if (hasReferral) summary.conAnuncio++;
        else summary.sinAnuncio++;
        pending.push({
          store_id: store.id,
          icomfly_order_id: c.orderId,
          lead_id: c.leadId,
          order_created_at: c.createdAt,
          checked_at: new Date(now()).toISOString(),
          attempts: c.attempts + 1,
          has_referral: hasReferral,
          referral_source_url: referral?.sourceUrl ?? null,
          referral_headline: referral?.headline ?? null,
          referral_received_at: referral?.receivedAt ?? null,
          lead_cart: Boolean(
            lead &&
              (lead.has_cart_signal === true ||
                lead.icomfly_cart_signal === true ||
                Number(lead.shopify_draft_cart_count) > 0 ||
                Number(lead.cart_item_count) > 0),
          ),
          first_message_kind: firstMessageKind(lead?.first_inbound_text, lead?.inbound_count),
        });
        if (pending.length >= 15) await flush();
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, limits.concurrency) }, worker));
    await flush();
    if (next < batch.length) summary.quedan = true;
    // Todas fallaron: el conector de la tienda no está respondiendo.
    if (summary.consultados > 0 && summary.errores === summary.consultados)
      summary.error = "El conector de iComfly no respondió el anuncio de ningún contacto.";
  } catch (err) {
    if (err instanceof MissingTable) summary.pendiente = "Aplicar la migración 20261206120000_lead_order_origins.sql";
    else summary.error = err instanceof Error ? err.message.slice(0, 200) : "Error";
  }
  return summary;
}
