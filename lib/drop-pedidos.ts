// Pedidos de Drop en las filas de Gestión (02/12/2026): el estado de Drop, su
// guía, el enlace de rastreo y los costos, cruzados con el pedido de iComfly.
//
// Puro y usable en el navegador (sin node:crypto ni base): lo usan el dataset
// de Gestión, el historial del cliente, Novedades y la tabla de pedidos. La
// API de Drop vive en lib/drop.ts y la tabla `drop_orders` en lib/drop-db.ts.
//
// EL CRUCE, de lo más seguro a lo menos:
//   1. La guía: shipment_number de Drop = guía del pedido en iComfly (FD…).
//   2. external_order_id (el id que mandó iComfly al crear el pedido en
//      Drop): contra el id del pedido en iComfly, y si no, contra su número
//      ("IC-208965" -> "208965"). No sabemos todavía cuál de los dos manda
//      iComfly: se prueban los dos (ver /api/drop/diagnostico).
// Si un mismo pedido de iComfly se subió dos veces a Drop (cancelado y vuelto
// a crear), gana el que no está cancelado y, entre iguales, el más reciente.
//
// EL ESTADO: Drop solo decide cuando Forza no cerró. Si Forza ya dice
// entregado o devuelto, manda Forza; si no, un cierre de Drop (entregado,
// devuelto, cancelado) gana; con los dos en curso manda Forza (cuenta los
// intentos fallidos); sin Forza, manda Drop. Ver getEffectiveTrackingStatus.

import { normalizeMatchKey } from "./order-matching";

/**
 * Grupos de Kairo, los mismos que Forza y Moovin (forzaGroupToStatus):
 * delivered / returned / failed (novedad) / in_progress / pending / cancelled.
 */
export type DropGroup = "delivered" | "returned" | "failed" | "in_progress" | "pending" | "cancelled";

const DROP_GROUPS: Record<string, DropGroup> = {
  // Antes de salir: creado en Drop, registrado, guía generada sin recoger.
  created: "pending",
  registered: "pending",
  pending_correction: "pending",
  registered_in_courier: "pending",
  // La transportadora no pasó a recoger: sigue en bodega.
  not_recollected: "pending",
  // En camino o esperando en un punto de retiro.
  recollected: "in_progress",
  inroute: "in_progress",
  in_locker: "in_progress",
  in_agency: "in_progress",
  // "fulfilled" no está documentado como entrega: se trata como en curso
  // hasta confirmarlo con un pedido real (así no cierra nada por error).
  fulfilled: "in_progress",
  delivered: "delivered",
  // Novedad: intento fallido o problema. "not_delivered" todavía puede
  // reintentarse; el cierre es "returned_to_warehouse".
  issue: "failed",
  not_delivered: "failed",
  returned_to_warehouse: "returned",
  cancelled: "cancelled",
  cancelled_in_boxful: "cancelled",
  rejected: "cancelled",
};

/** Un estado desconocido (Drop puede agregar) cuenta como en curso: nunca cierra un pedido. */
export function dropStatusGroup(status: string | null | undefined): DropGroup {
  const key = String(status ?? "").trim().toLowerCase();
  return DROP_GROUPS[key] ?? "in_progress";
}

export function dropStatusConocido(status: string | null | undefined): boolean {
  return Object.prototype.hasOwnProperty.call(DROP_GROUPS, String(status ?? "").trim().toLowerCase());
}

/**
 * Estado de seguimiento de Kairo (el de getEffectiveTrackingStatus) para un
 * grupo de Drop. "pending" no da estado: el pedido todavía no salió y manda
 * el hito de despacho de iComfly ("Subido a Drop, esperando guía").
 */
export function dropGroupToStatus(group: string | null | undefined): string {
  switch (group) {
    case "delivered":
      return "delivered";
    case "returned":
      return "not_delivered";
    case "cancelled":
      return "annulled";
    case "failed":
      return "incident";
    case "in_progress":
      return "en_route";
    default:
      return "";
  }
}

const ETIQUETA_GRUPO: Record<DropGroup, string> = {
  delivered: "Entregado",
  returned: "Devuelto a bodega",
  failed: "Novedad",
  in_progress: "En camino",
  pending: "Por despachar",
  cancelled: "Cancelado",
};

/** Lo que se muestra: el texto de Drop o, si no lo trae, uno por grupo. */
export function dropEtiqueta(status: string | null | undefined, statusLabel?: string | null): string {
  return statusLabel?.trim() || ETIQUETA_GRUPO[dropStatusGroup(status)];
}

/** Una fila de `drop_orders` (sin `raw`). */
export interface DropOrderRow {
  store_id: number;
  drop_id: string;
  order_number: string | null;
  external_order_id: string | null;
  status: string;
  status_label: string | null;
  shipment_number: string | null;
  tracking_url: string | null;
  courier_name: string | null;
  cod: boolean | null;
  cod_amount: number | null;
  shipping_cost: number | null;
  cod_commission_amount: number | null;
  cod_commission_percentage: number | null;
  created_at_drop: string | null;
  updated_at_drop: string | null;
}

export const DROP_ORDER_COLUMNS =
  "store_id,drop_id,order_number,external_order_id,status,status_label,shipment_number,tracking_url,courier_name,cod,cod_amount,shipping_cost,cod_commission_amount,cod_commission_percentage,created_at_drop,updated_at_drop";

/** Lo que viaja en cada fila de Gestión (chico: el dataset es grande). */
export interface DropResumen {
  /** Número visible en Drop ("DRP-10482"). */
  numero: string | null;
  status: string;
  /** Texto de Drop para mostrar ("En ruta"). */
  etiqueta: string;
  guia: string | null;
  url: string | null;
  courier: string | null;
  costoEnvio: number | null;
  comision: number | null;
  cod: number | null;
  actualizado: string | null;
}

export function resumenDrop(row: DropOrderRow): DropResumen {
  return {
    numero: row.order_number,
    status: row.status,
    etiqueta: dropEtiqueta(row.status, row.status_label),
    guia: row.shipment_number,
    url: row.tracking_url,
    courier: row.courier_name,
    costoEnvio: num(row.shipping_cost),
    comision: num(row.cod_commission_amount),
    cod: num(row.cod_amount),
    actualizado: row.updated_at_drop,
  };
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Guía sin espacios, en mayúsculas y sin el "FD" de Forza (FD47221183 = 47221183). */
export function claveGuiaDrop(guide: string | null | undefined): string {
  return String(guide ?? "").replace(/\s+/g, "").toUpperCase().replace(/^FD/, "");
}

/**
 * Llave de un id o número de pedido: "#208965", "IC-208965" y "208965" son la
 * misma. El prefijo "IC-" lo pone Kairo a los pedidos que solo están en iComfly.
 */
export function claveExternaDrop(value: string | null | undefined): string {
  const t = String(value ?? "").trim().replace(/^#/, "").replace(/^IC-/i, "");
  return normalizeMatchKey(t);
}

export interface DropIndex {
  porGuia: Map<string, DropOrderRow>;
  porExterno: Map<string, DropOrderRow>;
  size: number;
}

/** El mejor de dos pedidos de Drop para el mismo pedido: vivo antes que cancelado; luego el más reciente. */
function mejor(a: DropOrderRow, b: DropOrderRow): DropOrderRow {
  const muertoA = dropStatusGroup(a.status) === "cancelled";
  const muertoB = dropStatusGroup(b.status) === "cancelled";
  if (muertoA !== muertoB) return muertoA ? b : a;
  const fa = String(a.updated_at_drop ?? a.created_at_drop ?? "");
  const fb = String(b.updated_at_drop ?? b.created_at_drop ?? "");
  return fb > fa ? b : a;
}

export function buildDropIndex(rows: readonly DropOrderRow[]): DropIndex {
  const porGuia = new Map<string, DropOrderRow>();
  const porExterno = new Map<string, DropOrderRow>();
  const poner = (map: Map<string, DropOrderRow>, key: string, row: DropOrderRow) => {
    if (!key) return;
    const actual = map.get(key);
    map.set(key, actual ? mejor(actual, row) : row);
  };
  for (const row of rows) {
    poner(porGuia, claveGuiaDrop(row.shipment_number), row);
    poner(porExterno, claveExternaDrop(row.external_order_id), row);
  }
  return { porGuia, porExterno, size: rows.length };
}

export interface FilaParaDrop {
  guide_number?: string | null;
  icomfly_id?: string | null;
  row_key?: string | null;
  order_name?: string | null;
  shopify_order_name?: string | null;
}

/** Id del pedido en iComfly: el que dejó aplicarIcomflyAFilas o el de su row_key ("shopify-icomfly-<id>"). */
function idIcomflyDeFila(row: FilaParaDrop): string {
  if (row.icomfly_id) return String(row.icomfly_id);
  const m = /^shopify-icomfly-(.+)$/.exec(String(row.row_key ?? ""));
  return m ? m[1] : "";
}

/** El pedido de Drop de una fila, por guía y si no por el id o número de iComfly. */
export function findDropOrder(index: DropIndex, row: FilaParaDrop): DropOrderRow | undefined {
  if (!index.size) return undefined;
  const guia = claveGuiaDrop(row.guide_number);
  const porGuia = guia ? index.porGuia.get(guia) : undefined;
  if (porGuia) return porGuia;
  for (const candidato of [idIcomflyDeFila(row), row.order_name, row.shopify_order_name]) {
    const key = claveExternaDrop(candidato);
    const hit = key ? index.porExterno.get(key) : undefined;
    // Por id externo solo si la guía no contradice: una fila con otra guía
    // es otro envío.
    if (hit && (!guia || !hit.shipment_number || claveGuiaDrop(hit.shipment_number) === guia)) return hit;
  }
  return undefined;
}

/** Campos de Drop que se suman a una fila de Gestión. */
export interface CamposDrop {
  /** Un DropGroup (string en las filas, que viajan como JSON). */
  drop_group?: string;
  drop?: DropResumen;
}

/**
 * Completa EN SITIO las filas con su pedido de Drop. Va después de
 * aplicarIcomflyAFilas (que deja el id de iComfly en la fila). Sin pedidos de
 * Drop (otra tienda, migración sin aplicar) no toca nada.
 */
export function aplicarDropAFilas<T extends FilaParaDrop & CamposDrop>(rows: T[], index: DropIndex): number {
  if (!index.size) return 0;
  let cruzados = 0;
  for (const row of rows) {
    const hit = findDropOrder(index, row);
    if (!hit) continue;
    row.drop_group = dropStatusGroup(hit.status);
    row.drop = resumenDrop(hit);
    cruzados += 1;
  }
  return cruzados;
}
