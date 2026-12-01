// Historial de pedidos de un cliente por TELEFONO, con el estado en vivo del
// courier. Lo usan el drawer de Leads (via /api/leads/[leadId]/orders) y el
// drawer de gestion de pedidos: los dos hacen la misma pregunta ("que le paso
// antes a este cliente"), asi que la consulta vive una sola vez.
//
// El match es por sufijo de 8 digitos del telefono, el mismo criterio de
// normalizacion que el RPC match_leads_to_shopify_orders (migracion 0025).

import { getDB } from "./db";
import {
  COLUMNAS_PEDIDO_ICOMFLY,
  corteIcomflyDe,
  direccionIcomfly,
  pedidosDeIcomfly,
  type PedidoIcomflyCrudo,
} from "./icomfly-pedidos";
import {
  buildCustomerSummary,
  resolveOrderState,
  resolveOrderStateLabel,
  type CustomerOrder,
  type CustomerOrderItem,
  type CustomerOrderState,
  type CustomerSummary,
} from "./customer-history";
import type { ClienteHistorial } from "./cliente-historial";
import { historialDeTelefono, pedidosDelCliente } from "./cliente-historial-telefono";
import { listIcomflyOrdersByIds, listLogisticsRowsByOrderNames, listTrackingForGuides } from "./finance";
import { normalizeMatchKey } from "./order-matching";
import { getFinanceStoreById } from "./store-config";

const MAX_ORDERS = 20;
/**
 * Pedidos que se leen para el historial de entrega: la tasa tiene que contar
 * TODOS los del cliente, no solo los 20 que lista la ficha.
 */
const MAX_ORDERS_HISTORIAL = 60;

// Columnas de shopify_orders: las que muestra la ficha y las que necesita
// persistedOrderToSummary para armar el pedido como lo arma Gestion.
const SHOPIFY_COLUMNS =
  "id,shopify_order_id,order_number,name,customer_name,last_name,phone,financial_status,shopify_created_at,total_price,currency,fulfillment_status,cancelled_at,tracking_number,tracking_company,note,note_attributes,line_items,raw_order";

interface OrderRow {
  name: string;
  shopify_created_at: string | null;
  total_price: string | number | null;
  currency: string | null;
  fulfillment_status: string | null;
  cancelled_at: string | null;
  tracking_number: string | null;
  line_items: unknown;
  raw_order: unknown;
  /** Ya resuelta (pedidos de iComfly): no hay raw_order de Shopify. */
  address?: string;
}

interface MoovinRow {
  id_package: string;
  latest_status: string | null;
  latest_group: string | null;
  latest_at: string | null;
  has_incident: boolean | null;
  incident_reason: string | null;
}

export interface CustomerOrdersResult {
  orders: CustomerOrder[];
  summary: CustomerSummary;
  /** Direccion del pedido mas reciente que tenga una. */
  last_address: string;
  /**
   * Historial de entrega con la regla del chip de Gestion (lib/cliente-historial.ts):
   * entregados, devueltos, tasa, riesgo y por transportadora. Solo si se pidio
   * (`historialEntregas`); null si no se pudo calcular.
   */
  historial?: ClienteHistorial | null;
}

// line_items es JSONB con la forma de Shopify; solo necesitamos titulo+cantidad
// y toleramos formas viejas/incompletas.
function summarizeItems(raw: unknown): CustomerOrderItem[] {
  if (!Array.isArray(raw)) return [];
  const items: CustomerOrderItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const o = entry as Record<string, unknown>;
    const title = String(o.title ?? o.name ?? "").trim();
    if (!title) continue;
    items.push({ title, quantity: Number(o.quantity ?? 1) || 1 });
  }
  return items;
}

/** Direccion de entrega en una linea, como la dicta la asesora por telefono. */
function formatAddress(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const order = raw as Record<string, unknown>;
  const ship = (order.shipping_address ?? order.billing_address) as
    | Record<string, unknown>
    | undefined;
  if (!ship) return "";
  const parts = [ship.address1, ship.address2, ship.city, ship.province]
    .map((p) => String(p ?? "").trim())
    .filter(Boolean);
  return parts.join(", ");
}

// Desde el 28/10/2026 los pedidos nuevos existen solo en iComfly
// (lib/icomfly-pedidos.ts): tambien son historia del cliente, con las mismas
// reglas para no contar dos veces lo que ya esta en Shopify.
//
// Con el historial de entrega, la consulta trae tambien los pedidos de iComfly
// anteriores al corte (los de Shopify trabajados en iComfly): no se listan
// (pedidosDeIcomfly los descarta por fecha), pero dan el id con el que se lee
// su estado de hoy en icomfly_orders. El filtro de fecha no usa indice, asi
// que quitarlo no encarece la consulta.
async function leerPedidosIcomflyDelTelefono(
  storeId: number,
  tail: string,
  opts: { limite: number; conAnteriores: boolean }
): Promise<PedidoIcomflyCrudo[]> {
  let query = getDB().from("icomfly_order_payloads").select(COLUMNAS_PEDIDO_ICOMFLY).eq("store_id", storeId);
  if (!opts.conAnteriores) query = query.gte("payload->>created_at", corteIcomflyDe(storeId));
  const { data, error } = await query
    // `tail` son solo digitos: no puede romper el filtro.
    .or(`payload->customer->>phone.ilike.*${tail},payload->>shipping_phone.ilike.*${tail}`)
    .limit(opts.limite);
  if (error) throw new Error(`pedidosIcomflyDelTelefono: ${error.message}`);
  return (data ?? []) as unknown as PedidoIcomflyCrudo[];
}

function pedidosIcomflyDelTelefono(
  storeId: number,
  crudos: PedidoIcomflyCrudo[],
  deShopify: OrderRow[],
  currency: string
): OrderRow[] {
  const direccion = new Map(crudos.map((c) => [`icomfly-${String(c.id ?? "")}`, direccionIcomfly(c)]));
  return pedidosDeIcomfly(
    crudos,
    deShopify.map((r) => ({ name: r.name, order_number: 0, tracking_number: r.tracking_number ?? "" })),
    { currency, corte: corteIcomflyDe(storeId) }
  ).map((p) => ({
    name: p.name,
    shopify_created_at: p.created_at,
    total_price: p.total_price,
    currency: p.currency,
    fulfillment_status: p.fulfillment_status,
    cancelled_at: p.cancelled_at,
    tracking_number: p.tracking_number ?? "",
    line_items: p.line_items,
    raw_order: null,
    address: direccion.get(p.id) ?? "",
  }));
}

/**
 * Historial de entrega del cliente con la regla de Gestion. Lee, por llave,
 * lo que el dataset de Gestion lee entero: icomfly_orders de sus pedidos, sus
 * filas logisticas y el rastreo de sus guias (lib/finance.ts).
 */
async function historialEntregasDelTelefono(opts: {
  storeId: number;
  phone: string;
  shopify: Record<string, unknown>[];
  crudos: PedidoIcomflyCrudo[];
}) {
  const store = getFinanceStoreById(opts.storeId);
  if (!store) return null;
  const [icomflyOrders, logisticsRows] = await Promise.all([
    listIcomflyOrdersByIds(store.id, opts.crudos.map((c) => String(c.id ?? ""))),
    listLogisticsRowsByOrderNames(store.id, opts.shopify.map((r) => String(r.name ?? ""))).catch((err) => {
      console.warn("[customer-orders] filas logisticas:", err instanceof Error ? err.message : err);
      return [];
    }),
  ]);
  // Las guias salen de los pedidos YA completados con iComfly (un pedido de
  // Shopify puede tener la guia solo en iComfly) y de las filas logisticas.
  const { deShopify, soloIcomfly } = pedidosDelCliente(store, opts.shopify, opts.crudos, icomflyOrders);
  const guias = [
    ...deShopify.map((o) => o.tracking_number ?? ""),
    ...soloIcomfly.map((o) => o.tracking_number ?? ""),
    ...logisticsRows.map((r) => r.guide_number ?? ""),
  ];
  const tracking = await listTrackingForGuides(store.id, guias);
  return historialDeTelefono({
    store,
    phone: opts.phone,
    shopify: opts.shopify,
    icomflyCrudos: opts.crudos,
    icomflyOrders,
    logisticsRows,
    tracking,
  });
}

const ESTADO_FINAL: Partial<Record<string, CustomerOrderState>> = {
  entregado: "delivered",
  devuelto: "returned",
};

export function emptyCustomerOrders(currency: string): CustomerOrdersResult {
  return { orders: [], summary: buildCustomerSummary([], currency), last_address: "" };
}

export async function loadCustomerOrdersByPhone(opts: {
  storeId: number;
  phone: string;
  currency: string;
  /** Decide la etiqueta del courier cuando el pedido tiene guia. */
  logisticsProvider: string;
  /**
   * Calcular tambien el historial de entrega con la regla de Gestion (Leads).
   * Suma consultas por llave (icomfly_orders, filas logisticas, rastreo); por
   * eso es opcional y la ficha de Gestion, que ya lo trae del dataset, no lo pide.
   */
  historialEntregas?: boolean;
}): Promise<CustomerOrdersResult> {
  const empty = emptyCustomerOrders(opts.currency);

  const digits = String(opts.phone ?? "").replace(/\D/g, "");
  const tail = digits.slice(-8);
  if (tail.length < 7) return opts.historialEntregas ? { ...empty, historial: null } : empty;
  const limite = opts.historialEntregas ? MAX_ORDERS_HISTORIAL : MAX_ORDERS;

  const db = getDB();
  const [{ data, error }, crudos] = await Promise.all([
    db
      .from("shopify_orders")
      .select(SHOPIFY_COLUMNS)
      .eq("store_id", opts.storeId)
      .ilike("phone", `%${tail}`)
      .order("shopify_created_at", { ascending: false })
      .limit(limite),
    // Best-effort: si iComfly falla, el historial de Shopify sale igual.
    leerPedidosIcomflyDelTelefono(opts.storeId, tail, { limite, conAnteriores: Boolean(opts.historialEntregas) }).catch((err) => {
      console.warn("[customer-orders] pedidos de iComfly:", err instanceof Error ? err.message : err);
      return [] as PedidoIcomflyCrudo[];
    }),
  ]);
  if (error) throw new Error(`loadCustomerOrdersByPhone: ${error.message}`);

  const shopifyRaw = (data ?? []) as unknown as Array<OrderRow & Record<string, unknown>>;
  const deShopify = shopifyRaw.slice(0, MAX_ORDERS) as OrderRow[];
  const deIcomfly = pedidosIcomflyDelTelefono(opts.storeId, crudos, deShopify, opts.currency);

  // Historial de entrega (regla de Gestion). Best-effort: si falla, la ficha
  // sale igual con su lista de pedidos y sin el chip.
  const entregas = opts.historialEntregas
    ? await historialEntregasDelTelefono({ storeId: opts.storeId, phone: opts.phone, shopify: shopifyRaw, crudos }).catch(
        (err) => {
          console.warn("[customer-orders] historial de entrega:", err instanceof Error ? err.message : err);
          return null;
        }
      )
    : null;
  const historial = opts.historialEntregas ? { historial: entregas?.historial ?? null } : {};

  const rows = [...deShopify, ...deIcomfly]
    .sort((a, b) => String(b.shopify_created_at ?? "").localeCompare(String(a.shopify_created_at ?? "")))
    .slice(0, MAX_ORDERS);
  if (rows.length === 0) return { ...empty, ...historial };

  // Tracking en vivo en UNA consulta para todos los pedidos con guia.
  const guides = rows.map((r) => (r.tracking_number ?? "").trim()).filter((g) => g.length > 0);
  const trackingByGuide = new Map<string, MoovinRow>();
  if (guides.length > 0) {
    const { data: tracking } = await db
      .from("moovin_tracking")
      .select("id_package,latest_status,latest_group,latest_at,has_incident,incident_reason")
      .in("id_package", guides);
    for (const t of (tracking ?? []) as MoovinRow[]) {
      trackingByGuide.set(String(t.id_package), t);
    }
  }

  const orders: CustomerOrder[] = rows.map((row) => {
    const guide = (row.tracking_number ?? "").trim();
    const live = guide ? trackingByGuide.get(guide) : undefined;
    const cancelled = row.cancelled_at != null;
    const hasIncident = Boolean(live?.has_incident);
    const enVivo = resolveOrderState({
      cancelled,
      moovinGroup: live?.latest_group,
      hasIncident,
      fulfillmentStatus: row.fulfillment_status,
      guide,
    });
    // Si Gestion ya sabe que el pedido se entrego o se devolvio (rastreo de
    // Forza/WYN, filas logisticas o estado de iComfly), la lista dice lo mismo
    // que el chip: si no, en Honduras un devuelto salia "en camino" debajo de
    // un chip que lo contaba como devuelto.
    const final = ESTADO_FINAL[entregas?.estadoPorPedido.get(normalizeMatchKey(row.name)) ?? ""];
    const state = final ?? enVivo;
    const corregido = final != null && final !== enVivo;
    return {
      name: row.name,
      created_at: row.shopify_created_at,
      total: Number(row.total_price ?? 0),
      currency: row.currency ?? opts.currency,
      items: summarizeItems(row.line_items),
      address: row.address ?? formatAddress(row.raw_order),
      guide,
      courier: guide ? (opts.logisticsProvider === "forza" ? "Forza" : "Moovin") : "",
      state,
      state_label: corregido
        ? state === "delivered"
          ? "Entregado"
          : "Devuelto"
        : resolveOrderStateLabel({
            state,
            moovinStatus: live?.latest_status,
            hasIncident,
            incidentReason: live?.incident_reason,
          }),
      state_at: live?.latest_at ?? null,
      has_incident: hasIncident,
      incident_reason: live?.incident_reason ?? "",
    };
  });

  return {
    orders,
    summary: buildCustomerSummary(orders, opts.currency),
    last_address: orders.find((o) => o.address)?.address ?? "",
    ...historial,
  };
}
