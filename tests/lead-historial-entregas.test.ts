// Mejora 7: al abrir un lead, la asesora ve si el cliente recibe sus pedidos
// (tasa de entrega) ANTES de crear uno nuevo.
//
// POR QUE ESTE TEST EXISTE: el chip de Gestion › Pedidos ya responde esa
// pregunta, pero sobre el dataset entero de la tienda. Leads no puede cargar
// eso por cada ficha, asi que arma las filas de Gestion solo con los pedidos
// del telefono. Si las dos cuentas se separan, la asesora veria "recibe sus
// pedidos" en Leads y "devuelve seguido" en Gestion para el mismo cliente.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const tablas: Record<string, { data: unknown[] | null; error: { message: string } | null }> = {};
const filtros: Record<string, string[]> = {};

function cadena(tabla: string) {
  const resultado = () => tablas[tabla] ?? { data: [], error: null };
  const c: Record<string, unknown> = {};
  for (const metodo of ["select", "eq", "ilike", "order", "limit", "gte", "or", "in"]) {
    c[metodo] = (...args: unknown[]) => {
      (filtros[tabla] ??= []).push(`${metodo}:${args.map((a) => (Array.isArray(a) ? a.join(",") : String(a))).join("|")}`);
      return c;
    };
  }
  c.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(resultado()).then(resolve, reject);
  return c;
}

vi.mock("../lib/db", () => ({ getDB: () => ({ from: (tabla: string) => cadena(tabla) }) }));

import { loadCustomerOrdersByPhone } from "../lib/customer-orders-db";
import { historialDeTelefono } from "../lib/cliente-historial-telefono";
import { avisoRiesgoEntrega, historialPorFila, type ClienteHistorial } from "../lib/cliente-historial";
import {
  buildVisibleOrderRows,
  getEffectiveTrackingStatus,
  persistedOrderToSummary,
  type TrackableOrderRow,
} from "../lib/finance-orders";
import { mergeDispatchIntoTracking } from "../lib/dispatch";
import { aplicarIcomflyAFilas } from "../lib/icomfly-filas";
import { completarShopifyConIcomfly, pedidosDeIcomfly } from "../lib/icomfly-pedidos";
import { normalizePhone, phoneConfigForStore } from "../lib/phone-cr";
import { FINANCE_STORES } from "../lib/store-config";
import type { IcomflyOrderRecord, MoovinTrackingRow } from "../lib/finance-types";
import { variantesDeGuia } from "../lib/finance";

const CR = FINANCE_STORES.find((s) => s.code === "mireva-cr")!;

const shopify = (name: string, phone: string, extra: Record<string, unknown> = {}) => ({
  id: Number(name.replace(/\D/g, "")),
  shopify_order_id: `gid-${name}`,
  order_number: Number(name.replace(/\D/g, "")),
  name,
  customer_name: "Ana Mora",
  last_name: "",
  phone,
  financial_status: "pending",
  shopify_created_at: "2026-09-01T10:00:00Z",
  total_price: "19900",
  currency: "CRC",
  fulfillment_status: "fulfilled",
  cancelled_at: null,
  tracking_number: "",
  tracking_company: "",
  note: "",
  note_attributes: [],
  line_items: [{ title: "Autogrip", quantity: 1, price: 19900, sku: "AG" }],
  raw_order: null,
  ...extra,
});

const moovin = (id_package: string, latest_group: string): MoovinTrackingRow => ({
  id_package,
  last_name: "",
  tracking_number: id_package,
  latest_status: latest_group === "delivered" ? "Entregado" : "Devuelto",
  latest_code: "",
  latest_group,
  latest_at: "2026-09-05T10:00:00Z",
  has_incident: false,
  incident_reason: "",
  delivery_address: "",
  events: [],
  checked_at: "2026-09-05T10:00:00Z",
});

const icomflyOrder = (id: string, extra: Partial<IcomflyOrderRecord>): IcomflyOrderRecord => ({
  store_id: 1,
  icomfly_order_id: id,
  order_number: "",
  shopify_display_number: "",
  status: "",
  carrier_name: "",
  tracking_number: "",
  shipped_at: null,
  icomfly_created_at: null,
  dispatch_state: "despachado",
  is_standby: false,
  confirmed_by_user_id: null,
  confirmed_by_name: "",
  confirmed_by_email: "",
  confirmed_at: null,
  confirmed_by_staff_id: null,
  requested_by_user_id: null,
  requested_by_name: "",
  requested_by_email: "",
  requested_at: null,
  requested_by_staff_id: null,
  guide_final_at: null,
  guide_final_source: "",
  raw_attribution: {},
  synced_at: "2026-11-30T10:00:00Z",
  ...extra,
});

// El cliente: 4 pedidos en Costa Rica con tres formas de escribir su telefono,
// y uno de OTRO cliente (Guatemala) que comparte los ultimos 8 digitos.
const SHOPIFY = [
  // Moovin: entregado.
  shopify("#MCRC100", "+506 8888-7777", { tracking_number: "MV1", tracking_company: "Moovin" }),
  // Moovin: devuelto.
  shopify("#MCRC101", "88887777", { tracking_number: "MV2", tracking_company: "Moovin" }),
  // Sin guia en Shopify: la guia y el estado estan en iComfly (Devolucion).
  shopify("#MCRC102", "+50688887777", { fulfillment_status: null }),
  // Otro cliente: +502 (Guatemala) con los mismos 8 digitos. La consulta por
  // sufijo lo trae, pero NO es este cliente.
  shopify("#MCRC103", "+502 8888 7777", { tracking_number: "MV4", tracking_company: "Moovin" }),
];
const PAYLOADS = [
  // El pedido #MCRC102 trabajado en iComfly (anterior al corte).
  { id: "900", order_number: "500", shopify_display_number: "#MCRC102", status: "Devolucion", created_at: "2026-09-10T10:00:00Z", customer: { phone: "+50688887777" }, items: [], tracking_number: "MLCR555" },
  // Pedido nuevo, solo en iComfly, todavia sin despachar.
  { id: "902", order_number: "560", shopify_display_number: null, status: "Pendiente", created_at: "2026-11-20T10:00:00Z", customer: { fullName: "Ana Mora", phone: "+50688887777" }, items: [{ product_name: "Antena", quantity: 1, product_price: 9000 }], total: "9000", tracking_number: null },
];
const ICOMFLY_ORDERS = [
  icomflyOrder("900", { shopify_display_number: "#MCRC102", status: "Devolucion", tracking_number: "MLCR555", carrier_name: "WYN" }),
  icomflyOrder("902", { order_number: "560", status: "Pendiente", dispatch_state: "pendiente" }),
];
const MOOVIN = [moovin("MV1", "delivered"), moovin("MV2", "returned"), moovin("MV4", "delivered")];

function cargarTablas() {
  tablas.shopify_orders = { data: SHOPIFY, error: null };
  tablas.icomfly_order_payloads = { data: PAYLOADS, error: null };
  tablas.icomfly_orders = { data: ICOMFLY_ORDERS, error: null };
  tablas.moovin_tracking = { data: MOOVIN, error: null };
}

beforeEach(() => {
  for (const k of Object.keys(tablas)) delete tablas[k];
  for (const k of Object.keys(filtros)) delete filtros[k];
});

describe("historial de entrega del lead (regla de Gestion)", () => {
  it("cuenta entregados, devueltos y en camino del telefono normalizado, con riesgo y por transportadora", async () => {
    cargarTablas();
    const r = await loadCustomerOrdersByPhone({ storeId: 1, phone: "50688887777", currency: "CRC", logisticsProvider: "moovin", historialEntregas: true });
    // #MCRC100 entregado, #MCRC101 devuelto, #MCRC102 devuelto (iComfly), IC-560 sin despachar.
    // #MCRC103 (+502) queda fuera aunque comparta los ultimos 8 digitos.
    expect(r.historial).toMatchObject({ total: 4, entregados: 1, devueltos: 2, enCamino: 0, sinDespachar: 1, tasa: 33.3, riesgo: "riesgo" });
    expect(r.historial!.couriers.map((c) => [c.id, c.entregados, c.devueltos])).toEqual([
      ["moovin", 1, 1],
      ["wyn", 0, 1],
    ]);
    expect(avisoRiesgoEntrega(r.historial)).toBe(
      "Este cliente devolvió 2 de 3 pedidos. Confirma con supervisión antes de crear el pedido."
    );
  });

  it("la lista de la ficha dice lo mismo que el chip: el devuelto que solo sabe iComfly sale como devuelto", async () => {
    cargarTablas();
    const r = await loadCustomerOrdersByPhone({ storeId: 1, phone: "50688887777", currency: "CRC", logisticsProvider: "moovin", historialEntregas: true });
    const c102 = r.orders.find((o) => o.name === "#MCRC102");
    expect(c102).toMatchObject({ state: "returned", state_label: "Devuelto" });
    expect(r.summary.returned).toBe(2);
    // Sin pedir el historial (ficha de Gestion), todo sigue como antes.
    const sin = await loadCustomerOrdersByPhone({ storeId: 1, phone: "50688887777", currency: "CRC", logisticsProvider: "moovin" });
    expect(sin).not.toHaveProperty("historial");
    expect(sin.orders.find((o) => o.name === "#MCRC102")?.state).toBe("pending");
  });

  it("solo lee la tienda del lead, y lo demas por llave", async () => {
    cargarTablas();
    await loadCustomerOrdersByPhone({ storeId: 2, phone: "50488887777", currency: "HNL", logisticsProvider: "forza", historialEntregas: true });
    for (const tabla of ["shopify_orders", "icomfly_order_payloads", "icomfly_orders", "logistics_rows", "forza_tracking", "courier_shipments"]) {
      expect(filtros[tabla], tabla).toContain("eq:store_id|2");
    }
    // icomfly_orders por su llave (store_id, icomfly_order_id); rastreo por guia.
    expect(filtros.icomfly_orders).toContain("in:icomfly_order_id|900,902");
    expect(filtros.forza_tracking?.some((f) => f.startsWith("in:guide_number|"))).toBe(true);
    expect(filtros.moovin_tracking?.some((f) => f.startsWith("in:id_package|"))).toBe(true);
  });

  it("es el mismo numero que muestra Gestion para un pedido nuevo de ese cliente", () => {
    // Gestion: dataset de la tienda (este cliente y otro), filas resueltas y
    // historialPorFila sobre una fila nueva con el telefono del cliente.
    const otro = shopify("#MCRC200", "+506 7000-1111", { tracking_number: "MV9", tracking_company: "Moovin" });
    const shopifyTienda = [...SHOPIFY, otro];
    const moovinTienda = [...MOOVIN, moovin("MV9", "returned")];
    const deShopify = completarShopifyConIcomfly(shopifyTienda.map(persistedOrderToSummary), ICOMFLY_ORDERS);
    const soloIcomfly = pedidosDeIcomfly(PAYLOADS, deShopify, { currency: "CRC" });
    const porPaquete = new Map(moovinTienda.map((m) => [m.id_package, m]));
    const filas = buildVisibleOrderRows([], [...deShopify, ...soloIcomfly], CR, porPaquete, new Map());
    aplicarIcomflyAFilas(filas, ICOMFLY_ORDERS, soloIcomfly, porPaquete);
    const resolver = (cands: TrackableOrderRow[]) =>
      cands.map((row) => ({ row, status: mergeDispatchIntoTracking(getEffectiveTrackingStatus(row, []), row.dispatch_view ?? null, row) }));
    const cfg = phoneConfigForStore(CR.code);
    const nuevo = { row_key: "nuevo", phone: "8888 7777", guide_number: "", courier: "" } as TrackableOrderRow;
    const gestion = historialPorFila([nuevo], filas, (p) => normalizePhone(p, cfg), resolver).get("nuevo");

    const lead = historialDeTelefono({
      store: CR,
      phone: "50688887777",
      shopify: SHOPIFY,
      icomflyCrudos: PAYLOADS,
      icomflyOrders: ICOMFLY_ORDERS,
      logisticsRows: [],
      tracking: { moovin: MOOVIN, forza: [], wyn: [], envio: [] },
    });
    expect(lead.historial).toEqual(gestion);
  });

  it("un cliente sin pedidos sale 'nuevo' y sin aviso", async () => {
    const r = await loadCustomerOrdersByPhone({ storeId: 1, phone: "50661234567", currency: "CRC", logisticsProvider: "moovin", historialEntregas: true });
    expect(r.historial).toMatchObject({ total: 0, riesgo: "nuevo", tasa: null });
    expect(avisoRiesgoEntrega(r.historial)).toBeNull();
  });

  it("si una lectura del historial falla, la ficha sale igual sin el chip", async () => {
    cargarTablas();
    tablas.icomfly_orders = { data: null, error: { message: "tabla caida" } };
    const r = await loadCustomerOrdersByPhone({ storeId: 1, phone: "50688887777", currency: "CRC", logisticsProvider: "moovin", historialEntregas: true });
    expect(r.historial).toBeNull();
    expect(r.orders.length).toBeGreaterThan(0);
  });
});

describe("variantes de guia para buscar el rastreo por llave", () => {
  it("prueba la guia con y sin el FD de Forza", () => {
    expect(variantesDeGuia("fd123")).toEqual(expect.arrayContaining(["fd123", "FD123", "123"]));
    expect(variantesDeGuia("123")).toEqual(expect.arrayContaining(["123", "FD123"]));
    expect(variantesDeGuia("  ")).toEqual([]);
  });
});

describe("aviso de riesgo al crear el pedido", () => {
  const base: ClienteHistorial = { total: 3, entregados: 1, devueltos: 2, enCamino: 0, sinDespachar: 0, cancelados: 0, tasa: 33.3, riesgo: "riesgo", couriers: [] };

  it("solo avisa con riesgo 'riesgo' (no con 'atencion')", () => {
    expect(avisoRiesgoEntrega(base)).toContain("devolvió 2 de 3 pedidos");
    expect(avisoRiesgoEntrega({ ...base, entregados: 3, devueltos: 1, riesgo: "atencion" })).toBeNull();
    expect(avisoRiesgoEntrega({ ...base, entregados: 0, devueltos: 1, riesgo: "riesgo" })).toBe(
      "Este cliente devolvió 1 de 1 pedido. Confirma con supervisión antes de crear el pedido."
    );
    expect(avisoRiesgoEntrega(null)).toBeNull();
  });

  it("el panel Crear pedido muestra el aviso arriba del boton, sin bloquearlo", async () => {
    const { default: CreateOrderPanel } = await import("../components/CreateOrderPanel");
    const props = { lead: { id: 7, name: "Ana", phone: "50688887777" }, store: "mireva-cr", destino: "icomfly" as const, onCreated: () => {} };
    const conRiesgo = renderToStaticMarkup(createElement(CreateOrderPanel, { ...props, historialEntregas: base }));
    expect(conRiesgo).toContain("Este cliente devolvió 2 de 3 pedidos. Confirma con supervisión antes de crear el pedido.");
    expect(conRiesgo).toContain('role="alert"');
    // El aviso va antes del boton de crear.
    expect(conRiesgo.indexOf("Confirma con supervisión")).toBeLessThan(conRiesgo.indexOf("Revisar y crear pedido"));
    // El chip con la tasa va en el encabezado.
    expect(conRiesgo).toContain("1/3 entregados");

    const confiable = renderToStaticMarkup(
      createElement(CreateOrderPanel, { ...props, historialEntregas: { ...base, entregados: 3, devueltos: 0, tasa: 100, riesgo: "confiable" } })
    );
    expect(confiable).not.toContain("Confirma con supervisión");
    const sinHistorial = renderToStaticMarkup(createElement(CreateOrderPanel, props));
    expect(sinHistorial).not.toContain("Confirma con supervisión");
  });
});
