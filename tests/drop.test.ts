// Drop (app.soydrop.com) para Mireva El Salvador (02/12/2026): la firma HMAC
// de la API de integraciones, el cliente de solo lectura, el estado de Drop en
// las filas de Gestión, el cron que llena drop_orders y el stock del catálogo.
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DROP_API_URL,
  EMPTY_BODY_SHA256,
  canonicalQuery,
  canonicalString,
  dropAuthHeaders,
  dropConfig,
  dropConfigurado,
  dropGet,
  faltanEnvDrop,
  itemsDeDrop,
  listDropOrdersPage,
  normalizeDropOrder,
  normalizeDropProduct,
  percentEncode,
  readPage,
  sha256Hex,
  signCanonical,
  tiendasConDrop,
  DropApiError,
  type DropOrder,
} from "../lib/drop";
import {
  aplicarDropAFilas,
  buildDropIndex,
  claveExternaDrop,
  claveGuiaDrop,
  dropEtiqueta,
  dropGroupToStatus,
  dropStatusConocido,
  dropStatusGroup,
  findDropOrder,
  type DropOrderRow,
} from "../lib/drop-pedidos";
import {
  DropTablaFaltante,
  syncDropOrders,
  ventanaDrop,
  type DropSyncState,
  type DropSyncStorage,
} from "../lib/drop-db";
import { getEffectiveTrackingStatus, type TrackableOrderRow } from "../lib/finance-orders";
import { tiendaActual, tiendasDe, menuDe } from "../lib/navegacion";

const ENV = { DROP_SV_KEY_ID: "pk_live_prueba", DROP_SV_SECRET: "secreto-de-prueba" };
const CONFIG = { keyId: "pk_live_prueba", secret: "secreto-de-prueba", baseUrl: DROP_API_URL };

describe("firma HMAC de Drop", () => {
  it("arma la canónica del ejemplo documentado de GET /integrations/v1/ping", () => {
    const canonical = canonicalString({
      method: "get",
      path: "/integrations/v1/ping",
      timestamp: 1786462395,
      nonce: "6a2fb63b-d2f4-4789-a2e7-854b7d6c46e2",
    });
    expect(canonical).toBe(
      "GET\n/integrations/v1/ping\n1786462395\n6a2fb63b-d2f4-4789-a2e7-854b7d6c46e2\ne3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    // Cinco campos, sin "?" cuando no hay query.
    expect(canonical.split("\n")).toHaveLength(5);
    expect(canonical).not.toContain("?");
  });

  it("firma con HMAC-SHA256 en hex minúsculas (igual que node:crypto)", () => {
    const canonical = canonicalString({ method: "GET", path: "/integrations/v1/ping", timestamp: 1786462395, nonce: "n-123456" });
    const esperada = createHmac("sha256", "otro-secreto").update(canonical).digest("hex");
    expect(signCanonical("otro-secreto", canonical)).toBe(esperada);
    expect(esperada).toMatch(/^[0-9a-f]{64}$/);
  });

  it("el cuerpo vacío es el sha256 de nada; uno con cuerpo, su sha256", () => {
    expect(sha256Hex("")).toBe(EMPTY_BODY_SHA256);
    const c = canonicalString({ method: "POST", path: "/x", timestamp: 1, nonce: "abcdefgh", body: '{"a":1}' });
    expect(c.split("\n")[4]).toBe(sha256Hex('{"a":1}'));
  });

  it("query canónica: codifica, ordena por clave y valor codificados, repite las listas", () => {
    expect(canonicalQuery({})).toBe("");
    expect(canonicalQuery({ page: 2, limit: 100 })).toBe("limit=100&page=2");
    expect(canonicalQuery({ ids: ["b", "a"] })).toBe("ids=a&ids=b");
    expect(canonicalQuery({ search: "crema facial", active: true, vendorId: undefined, origin: null })).toBe(
      "active=true&search=crema%20facial",
    );
    // RFC 3986: también ! ' ( ) * van codificados; los dos puntos de la fecha, también.
    expect(percentEncode("a!b*c'(d)")).toBe("a%21b%2Ac%27%28d%29");
    expect(canonicalQuery({ updatedSince: "2026-12-01T00:00:00.000Z" })).toBe("updatedSince=2026-12-01T00%3A00%3A00.000Z");
    // Orden de bytes de lo codificado (mayúsculas antes que minúsculas), no de idioma.
    expect(canonicalQuery({ b: 1, B: 1, a: 1 })).toBe("B=1&a=1&b=1");
  });

  it("la ruta con query lleva '?' y la canónica la firma tal cual", () => {
    const c = canonicalString({ method: "GET", path: "/integrations/v1/orders", query: "limit=1&page=1", timestamp: 5, nonce: "nonce-123" });
    expect(c.split("\n")[1]).toBe("/integrations/v1/orders?limit=1&page=1");
  });

  it("las cabeceras traen clave, timestamp, nonce y firma; nunca el secreto", () => {
    const h = dropAuthHeaders({ keyId: "pk_live_x", secret: "s3cr3t", method: "GET", path: "/integrations/v1/ping", timestamp: 10, nonce: "abcdefgh-1" });
    expect(Object.keys(h).sort()).toEqual(["X-Drop-Key", "X-Drop-Nonce", "X-Drop-Signature", "X-Drop-Timestamp"]);
    expect(h["X-Drop-Key"]).toBe("pk_live_x");
    expect(h["X-Drop-Timestamp"]).toBe("10");
    expect(JSON.stringify(h)).not.toContain("s3cr3t");
    expect(h["X-Drop-Signature"]).toBe(
      createHmac("sha256", "s3cr3t").update(`GET\n/integrations/v1/ping\n10\nabcdefgh-1\n${EMPTY_BODY_SHA256}`).digest("hex"),
    );
  });
});

describe("cliente de Drop (solo GET)", () => {
  it("manda exactamente la query que firma", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ data: [], meta: { page: 1, totalPages: 1 } }), { status: 200 }));
    await listDropOrdersPage(CONFIG, { page: 3, limit: 50, updatedSince: "2026-12-01T00:00:00.000Z" }, {
      fetcher: fetcher as unknown as typeof fetch,
      now: () => 1786462395,
      nonce: () => "nonce-fijo-1",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.origin).toBe("https://api.soydrop.com");
    expect(u.pathname).toBe("/integrations/v1/orders");
    expect(u.search).toBe("?limit=50&page=3&updatedSince=2026-12-01T00%3A00%3A00.000Z");
    expect(init.method).toBe("GET");
    const headers = init.headers as Record<string, string>;
    const canonical = `GET\n${u.pathname}${u.search}\n1786462395\nnonce-fijo-1\n${EMPTY_BODY_SHA256}`;
    expect(headers["X-Drop-Signature"]).toBe(createHmac("sha256", CONFIG.secret).update(canonical).digest("hex"));
  });

  it("el límite nunca pasa de 100", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    await listDropOrdersPage(CONFIG, { page: 1, limit: 500 }, { fetcher: fetcher as unknown as typeof fetch });
    const [url] = fetcher.mock.calls[0] as unknown as [string];
    expect(new URL(url).searchParams.get("limit")).toBe("100");
  });

  it("un 401 se lee como DropApiError con el código, sin el cuerpo", async () => {
    const fetcher = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: "INVALID_SIGNATURE", message: "x", customer: "Ana" } }), { status: 401 }),
    );
    const err = (await dropGet(CONFIG, "/ping", {}, { fetcher: fetcher as unknown as typeof fetch }).catch((e: unknown) => e)) as DropApiError;
    expect(err).toBeInstanceOf(DropApiError);
    expect(err.status).toBe(401);
    expect(err.code).toBe("INVALID_SIGNATURE");
    expect(err.message).not.toContain("Ana");
  });

  it("un fallo de red no filtra nada y dice que no conectó", async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const err = (await dropGet(CONFIG, "/ping", {}, { fetcher: fetcher as unknown as typeof fetch }).catch((e: unknown) => e)) as DropApiError;
    expect(err).toBeInstanceOf(DropApiError);
    expect(err.status).toBe(0);
  });
});

describe("configuración por tienda", () => {
  it("El Salvador se enciende solo con las dos variables", () => {
    expect(dropConfigurado("mireva-sv", {})).toBe(false);
    expect(faltanEnvDrop("mireva-sv", {})).toEqual(["DROP_SV_KEY_ID", "DROP_SV_SECRET"]);
    expect(dropConfig("mireva-sv", { DROP_SV_KEY_ID: "pk" })).toBeNull();
    expect(dropConfig("mireva-sv", ENV)).toEqual(CONFIG);
    expect(tiendasConDrop(ENV).map((s) => s.code)).toEqual(["mireva-sv"]);
    expect(tiendasConDrop({}).length).toBe(0);
  });

  it("Costa Rica y Honduras no tienen Drop (Honduras se suma con DROP_HN_*)", () => {
    expect(dropConfig("mireva-cr", { DROP_CR_KEY_ID: "a", DROP_CR_SECRET: "b" })).toBeNull();
    expect(dropConfig("mireva-hn", { DROP_HN_KEY_ID: "a", DROP_HN_SECRET: "b" })).toBeNull();
  });

  it("DROP_SV_API_URL solo cambia la URL si es https", () => {
    expect(dropConfig("mireva-sv", { ...ENV, DROP_SV_API_URL: "https://sandbox.soydrop.com/" })?.baseUrl).toBe("https://sandbox.soydrop.com");
    expect(dropConfig("mireva-sv", { ...ENV, DROP_SV_API_URL: "http://evil.example" })?.baseUrl).toBe(DROP_API_URL);
  });
});

describe("lectura tolerante de la API", () => {
  const crudo = {
    id: "ord_1",
    orderNumber: "DRP-10482",
    externalOrderId: "208965",
    status: "inroute",
    statusLabel: "En ruta",
    shipmentNumber: "FD47221183",
    trackingUrl: "https://rastreo.forzadelivery.com/FD47221183",
    courier: { id: "c1", name: "Forza" },
    cod: true,
    codAmount: 29.9,
    shippingCost: "3.50",
    codCommissionAmount: 0.9,
    codCommissionPercentage: 0.03,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-02T08:30:00Z",
    campoNuevo: { lo: "que sea" },
  };

  it("normaliza un pedido e ignora campos desconocidos", () => {
    const o = normalizeDropOrder(crudo)!;
    expect(o).toMatchObject({
      id: "ord_1",
      orderNumber: "DRP-10482",
      externalOrderId: "208965",
      status: "inroute",
      shipmentNumber: "FD47221183",
      courierName: "Forza",
      codAmount: 29.9,
      shippingCost: 3.5,
      codCommissionPercentage: 0.03,
      updatedAt: "2026-12-02T08:30:00.000Z",
    });
    expect(normalizeDropOrder({ status: "x" })).toBeNull();
    expect(normalizeDropOrder({ id: "a", trackingUrl: "javascript:alert(1)" })?.trackingUrl).toBeNull();
  });

  it("pagina con totalPages, hasNextPage, total o por página llena", () => {
    expect(readPage({ data: [crudo], meta: { totalPages: 2 } }, 1, 1, normalizeDropOrder).hasMore).toBe(true);
    expect(readPage({ data: [crudo], meta: { totalPages: 2 } }, 2, 1, normalizeDropOrder).hasMore).toBe(false);
    expect(readPage({ data: [crudo], meta: { hasNextPage: false } }, 1, 1, normalizeDropOrder).hasMore).toBe(false);
    expect(readPage({ data: [crudo], meta: { total: 3 } }, 2, 1, normalizeDropOrder).hasMore).toBe(true);
    expect(readPage({ data: [crudo] }, 1, 1, normalizeDropOrder).hasMore).toBe(true);
    expect(readPage({ data: [crudo] }, 1, 20, normalizeDropOrder).hasMore).toBe(false);
    expect(readPage({ data: [], meta: { hasNextPage: true } }, 1, 20, normalizeDropOrder).hasMore).toBe(false);
  });

  it("productos: stock, costo y precio; sin stock informado es agotado", () => {
    const p = normalizeDropProduct({
      id: "cat_1",
      name: "Crema",
      sku: "CR-1",
      price: 25,
      cost: 9.5,
      currency: { name: "USD", symbol: "$" },
      stock: { quantity: 12, isInStock: true },
      variants: [{}, {}],
    })!;
    expect(p).toMatchObject({ id: "cat_1", sku: "CR-1", stock: 12, cost: 9.5, price: 25, currency: "$", variants: 2 });
    const items = itemsDeDrop([p, normalizeDropProduct({ id: "cat_2", name: "Sin dato" })!]);
    expect(items[0]).toMatchObject({ sku: "CR-1", nombre: "Crema", disponible: 12, costo: 9.5, precio: 25, reservado: 0 });
    expect(items[1]).toMatchObject({ sku: "cat_2", disponible: 0 });
  });
});

describe("estados de Drop", () => {
  it("mapea el vocabulario público a los grupos de Forza", () => {
    expect(dropStatusGroup("delivered")).toBe("delivered");
    expect(dropStatusGroup("returned_to_warehouse")).toBe("returned");
    expect(dropStatusGroup("issue")).toBe("failed");
    expect(dropStatusGroup("not_delivered")).toBe("failed");
    expect(dropStatusGroup("inroute")).toBe("in_progress");
    expect(dropStatusGroup("in_agency")).toBe("in_progress");
    expect(dropStatusGroup("registered_in_courier")).toBe("pending");
    expect(dropStatusGroup("created")).toBe("pending");
    expect(dropStatusGroup("cancelled_in_boxful")).toBe("cancelled");
    expect(dropStatusGroup("rejected")).toBe("cancelled");
  });

  it("un estado desconocido queda en curso y nunca cierra el pedido", () => {
    expect(dropStatusGroup("nuevo_estado_de_drop")).toBe("in_progress");
    expect(dropStatusConocido("nuevo_estado_de_drop")).toBe(false);
    expect(dropStatusConocido("constructor")).toBe(false);
    expect(dropGroupToStatus(dropStatusGroup("lo_que_sea"))).toBe("en_route");
  });

  it("estado de Kairo por grupo; por despachar no decide", () => {
    expect(dropGroupToStatus("delivered")).toBe("delivered");
    expect(dropGroupToStatus("returned")).toBe("not_delivered");
    expect(dropGroupToStatus("cancelled")).toBe("annulled");
    expect(dropGroupToStatus("failed")).toBe("incident");
    expect(dropGroupToStatus("pending")).toBe("");
    expect(dropGroupToStatus(undefined)).toBe("");
  });

  it("muestra el texto de Drop o uno por grupo", () => {
    expect(dropEtiqueta("inroute", "En ruta")).toBe("En ruta");
    expect(dropEtiqueta("inroute", null)).toBe("En camino");
  });
});

function fila(over: Partial<DropOrderRow> = {}): DropOrderRow {
  return {
    store_id: 6,
    drop_id: "ord_1",
    order_number: "DRP-10482",
    external_order_id: "208965",
    status: "inroute",
    status_label: "En ruta",
    shipment_number: "FD47221183",
    tracking_url: "https://drop.example/t/1",
    courier_name: "Forza",
    cod: true,
    cod_amount: 29.9,
    shipping_cost: 3.5,
    cod_commission_amount: 0.9,
    cod_commission_percentage: 0.03,
    created_at_drop: "2026-12-01T10:00:00.000Z",
    updated_at_drop: "2026-12-02T08:30:00.000Z",
    ...over,
  };
}

describe("cruce de Drop con los pedidos de iComfly", () => {
  it("llaves: la guía con o sin FD, el pedido con o sin IC- y #", () => {
    expect(claveGuiaDrop("fd 4722 1183")).toBe("47221183");
    expect(claveGuiaDrop("47221183")).toBe("47221183");
    expect(claveExternaDrop("IC-208965")).toBe("208965");
    expect(claveExternaDrop("#208965")).toBe("208965");
  });

  it("por guía primero (la de iComfly puede no traer el FD)", () => {
    const index = buildDropIndex([fila()]);
    expect(findDropOrder(index, { guide_number: "47221183" })?.drop_id).toBe("ord_1");
    expect(findDropOrder(index, { guide_number: "FD47221183", order_name: "IC-1" })?.drop_id).toBe("ord_1");
  });

  it("sin guía, por external_order_id = id de iComfly (row_key) o número del pedido", () => {
    const porNumero = buildDropIndex([fila({ shipment_number: null })]);
    expect(findDropOrder(porNumero, { order_name: "IC-208965" })?.drop_id).toBe("ord_1");
    const porId = buildDropIndex([fila({ shipment_number: null, external_order_id: "5512345" })]);
    expect(findDropOrder(porId, { row_key: "shopify-icomfly-5512345", order_name: "IC-208965" })?.drop_id).toBe("ord_1");
    expect(findDropOrder(porId, { icomfly_id: "5512345" })?.drop_id).toBe("ord_1");
    expect(findDropOrder(porId, { order_name: "IC-999" })).toBeUndefined();
  });

  it("no cruza por id si la fila tiene OTRA guía", () => {
    const index = buildDropIndex([fila({ shipment_number: "FD111" })]);
    expect(findDropOrder(index, { guide_number: "FD222", order_name: "IC-208965" })).toBeUndefined();
  });

  it("subido dos veces: gana el vivo, y entre vivos el más reciente", () => {
    const cancelado = fila({ drop_id: "viejo", status: "cancelled", shipment_number: null, updated_at_drop: "2026-12-03T00:00:00.000Z" });
    const vivo = fila({ drop_id: "nuevo", shipment_number: null, updated_at_drop: "2026-12-01T00:00:00.000Z" });
    expect(findDropOrder(buildDropIndex([cancelado, vivo]), { order_name: "IC-208965" })?.drop_id).toBe("nuevo");
    expect(findDropOrder(buildDropIndex([vivo, cancelado]), { order_name: "IC-208965" })?.drop_id).toBe("nuevo");
    const masNuevo = fila({ drop_id: "otro", shipment_number: null, updated_at_drop: "2026-12-02T00:00:00.000Z" });
    expect(findDropOrder(buildDropIndex([vivo, masNuevo]), { order_name: "IC-208965" })?.drop_id).toBe("otro");
  });

  it("aplica el estado y el resumen a las filas; sin pedidos no toca nada", () => {
    const rows: Array<Partial<TrackableOrderRow>> = [
      { row_key: "shopify-icomfly-1", order_name: "IC-208965", guide_number: "FD47221183" },
      { row_key: "shopify-icomfly-2", order_name: "IC-1", guide_number: "" },
    ];
    expect(aplicarDropAFilas(rows, buildDropIndex([]))).toBe(0);
    expect(aplicarDropAFilas(rows, buildDropIndex([fila()]))).toBe(1);
    expect(rows[0].drop_group).toBe("in_progress");
    expect(rows[0].drop).toMatchObject({ numero: "DRP-10482", etiqueta: "En ruta", guia: "FD47221183", costoEnvio: 3.5, comision: 0.9 });
    expect(rows[1].drop).toBeUndefined();
  });
});

describe("estado de seguimiento con Drop", () => {
  const base: Parameters<typeof getEffectiveTrackingStatus>[0] = {
    source: "shopify",
    boxful_status: "",
    internal_status: "pending",
    shopify_cancelled_at: null,
    shopify_financial_status: "pending",
    guide_number: "FD47221183",
  };

  it("sin Forza, manda Drop", () => {
    expect(getEffectiveTrackingStatus({ ...base, drop_group: "delivered" }, [])).toBe("delivered");
    expect(getEffectiveTrackingStatus({ ...base, drop_group: "failed" }, [])).toBe("incident");
    expect(getEffectiveTrackingStatus({ ...base, drop_group: "returned" }, [])).toBe("not_delivered");
    expect(getEffectiveTrackingStatus({ ...base, guide_number: "", drop_group: "cancelled" }, [])).toBe("annulled");
  });

  it("Drop por despachar no decide: queda lo de siempre", () => {
    expect(getEffectiveTrackingStatus({ ...base, guide_number: "", drop_group: "pending" }, [])).toBe("pending");
    expect(getEffectiveTrackingStatus({ ...base, drop_group: "pending" }, [])).toBe("en_route");
  });

  it("Forza cerrado manda sobre Drop", () => {
    expect(getEffectiveTrackingStatus({ ...base, forza_group: "delivered", drop_group: "in_progress" }, [])).toBe("delivered");
    expect(getEffectiveTrackingStatus({ ...base, forza_group: "returned", drop_group: "delivered" }, [])).toBe("not_delivered");
  });

  it("Forza en curso: un cierre de Drop gana; con los dos en curso, Forza (y sus intentos)", () => {
    expect(getEffectiveTrackingStatus({ ...base, forza_group: "in_progress", drop_group: "delivered" }, [])).toBe("delivered");
    expect(getEffectiveTrackingStatus({ ...base, forza_group: "in_progress", drop_group: "returned" }, [])).toBe("not_delivered");
    expect(getEffectiveTrackingStatus({ ...base, forza_group: "in_progress", forza_incidents: 1, drop_group: "in_progress" }, [])).toBe(
      "en_route_retry",
    );
    expect(getEffectiveTrackingStatus({ ...base, forza_group: "failed", drop_group: "failed" }, [])).toBe("incident");
  });

  it("sin Drop, todo igual que antes", () => {
    expect(getEffectiveTrackingStatus({ ...base, forza_group: "in_progress" }, [])).toBe("en_route");
    expect(getEffectiveTrackingStatus({ ...base, guide_number: "" }, [])).toBe("pending");
  });
});

function memoria(inicial: DropSyncState | null = null, opts: { sinTabla?: boolean } = {}) {
  const guardados: Record<string, unknown>[] = [];
  let estado: Record<string, unknown> | null = inicial ? { ...inicial } : null;
  const storage: DropSyncStorage = {
    async readState() {
      if (opts.sinTabla) throw new DropTablaFaltante();
      return estado as DropSyncState | null;
    },
    async saveState(_id, patch) {
      estado = { ...(estado ?? {}), ...patch };
    },
    async upsertOrders(rows) {
      guardados.push(...rows);
    },
  };
  return { storage, guardados, estado: () => estado };
}

function pedido(i: number): DropOrder {
  return normalizeDropOrder({ id: `o${i}`, orderNumber: `DRP-${i}`, externalOrderId: String(1000 + i), status: "inroute", updatedAt: "2026-12-02T00:00:00Z" })!;
}

describe("cron de Drop", () => {
  const AHORA = Date.parse("2026-12-02T12:00:00Z");
  const STORE = { id: 6, code: "mireva-sv" as const };

  it("la primera vez lee los últimos 45 días; después, desde la última lectura menos 15 min", () => {
    expect(ventanaDrop(null, AHORA)).toMatchObject({ since: "2026-10-18T12:00:00.000Z", page: 1, continua: false });
    expect(ventanaDrop({ cursor_at: "2026-12-02T11:00:00.000Z", window_since: null, next_page: null, window_started_at: null }, AHORA)).toMatchObject({
      since: "2026-12-02T10:45:00.000Z",
      page: 1,
    });
    expect(
      ventanaDrop({ cursor_at: null, window_since: "2026-10-18T12:00:00.000Z", next_page: 4, window_started_at: "2026-12-02T11:45:00.000Z" }, AHORA),
    ).toEqual({ since: "2026-10-18T12:00:00.000Z", page: 4, startedAt: "2026-12-02T11:45:00.000Z", continua: true });
  });

  it("sin variables no llama a Drop", async () => {
    const fetchPage = vi.fn();
    const r = await syncDropOrders(STORE, AHORA + 1000, { config: null, fetchPage, now: () => AHORA });
    expect(r.sinConfigurar).toBe(true);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("sin la migración responde pendiente sin llamar a Drop", async () => {
    const { storage } = memoria(null, { sinTabla: true });
    const fetchPage = vi.fn();
    const r = await syncDropOrders(STORE, AHORA + 1000, { config: CONFIG, storage, fetchPage, now: () => AHORA });
    expect(r.pendiente).toContain("20261202120000_drop_orders.sql");
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("con tope de páginas deja anotada la siguiente y la próxima corrida sigue ahí", async () => {
    const mem = memoria();
    const fetchPage = vi.fn(async (_c: unknown, opts: { page: number }) => ({ data: [pedido(opts.page)], hasMore: opts.page < 3, total: 3 }));
    const r1 = await syncDropOrders(STORE, AHORA + 60_000, { config: CONFIG, storage: mem.storage, fetchPage, now: () => AHORA, limits: { maxPages: 2 } });
    expect(r1).toMatchObject({ paginas: 2, pedidos: 2, completo: false });
    expect(mem.estado()).toMatchObject({ next_page: 3, window_since: "2026-10-18T12:00:00.000Z", window_started_at: "2026-12-02T12:00:00.000Z" });
    expect(mem.guardados.map((g) => g.drop_id)).toEqual(["o1", "o2"]);
    expect(mem.guardados[0]).toMatchObject({ store_id: 6, external_order_id: "1001", order_number: "DRP-1" });

    const luego = AHORA + 15 * 60_000;
    const r2 = await syncDropOrders(STORE, luego + 60_000, { config: CONFIG, storage: mem.storage, fetchPage, now: () => luego, limits: { maxPages: 2 } });
    expect(r2).toMatchObject({ paginas: 1, completo: true, desde: "2026-10-18T12:00:00.000Z" });
    expect(fetchPage.mock.calls.map((c) => (c[1] as { page: number }).page)).toEqual([1, 2, 3]);
    // Cerrada: la próxima ventana arranca desde que empezó ESTA (12:00), no desde ahora.
    expect(mem.estado()).toMatchObject({ cursor_at: "2026-12-02T12:00:00.000Z", next_page: null, window_since: null, last_error: null });
  });

  it("un error de Drop queda anotado (sin cuerpo) y la página se reintenta", async () => {
    const mem = memoria();
    const fetchPage = vi.fn(async (_c: unknown, opts: { page: number }) => {
      if (opts.page === 2) throw new DropApiError("Drop rechazó la firma o la clave (401): INVALID_SIGNATURE.", 401, "INVALID_SIGNATURE");
      return { data: [pedido(opts.page)], hasMore: true, total: null };
    });
    const r = await syncDropOrders(STORE, AHORA + 60_000, { config: CONFIG, storage: mem.storage, fetchPage, now: () => AHORA });
    expect(r.error).toContain("INVALID_SIGNATURE");
    expect(r.paginas).toBe(1);
    expect(mem.estado()).toMatchObject({ next_page: 2, last_error: expect.stringContaining("401") });
  });
});

describe("Inventario: Costa Rica (ShipHero) y El Salvador (Drop)", () => {
  const admin = { id: 0, permisos: ["leads", "pedidos", "finanzas", "marketing", "novedades", "panel", "upsell", "config", "usuarios"] as never[], tiendas: ["mireva-cr", "mireva-hn", "mireva-sv"] };

  it("El Salvador ve su Inventario; Honduras sigue yendo a Costa Rica", () => {
    const tiendas = tiendasDe(admin);
    expect(tiendaActual(tiendas, "/admin/inventario", "mireva-sv")?.code).toBe("mireva-sv");
    expect(tiendaActual(tiendas, "/admin/inventario", "mireva-hn")?.code).toBe("mireva-cr");
    const sv = tiendaActual(tiendas, "/admin/leads", "mireva-sv");
    expect(menuDe(admin, sv).flatMap((g) => g.items.map((i) => i.label))).toContain("Inventario");
  });
});
