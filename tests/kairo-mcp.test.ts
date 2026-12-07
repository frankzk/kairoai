import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cpaTargetOf, type CpaTarget } from "../lib/marketing-cpa-target";
import { NextRequest } from "next/server";
import {
  handleMcpBody,
  handleMcpMessage,
  mcpTokenFrom,
  mcpTokenOk,
  McpToolError,
  MCP_VERSIONS,
  type McpTool,
} from "../lib/kairo-mcp";
import {
  mcpBaseUrl,
  mcpClaims,
  mcpPuedeLeer,
  mcpStores,
  MCP_READ_ROUTES,
  MCP_USER_ID,
} from "../lib/kairo-mcp-acceso";
import { MARKETING_TOOLS, type McpContext } from "../lib/kairo-mcp-marketing";
import { handleMcpRequest, limpiarCacheMcp, marketingReader } from "../lib/kairo-mcp-server";
import { firmarSesion, leerSesion, SESSION_COOKIE } from "../lib/auth";
import { middleware } from "../middleware";
import { buildMarketingSummary, type MarketingSummary } from "../lib/marketing";
import { buildProductFamilies } from "../lib/marketing-product-groups-server";
import { shiftDate } from "../lib/marketing-dates";
import type { MarketingControl, RealOrderDay } from "../lib/marketing-real-orders";
import type { MarketingSources } from "../lib/marketing-source-types";
import type { OrderProfitabilityRow } from "../lib/finance-orders";

const TOKEN = "k".repeat(40);
const now = new Date("2026-11-05T20:35:00Z"); // 14:35 en Costa Rica, 5 nov
const TODAY = "2026-11-05";
const dates = Array.from({ length: 14 }, (_, i) => shiftDate(TODAY, i - 13));

// ---- Datos de ejemplo: lo que devuelven las rutas de Marketing ----
const orders = Array.from({ length: 14 }, (_, i) => ({
  order_key: `PEDIDO-SECRETO-${i}`,
  customer_name: "Cliente Privado",
  phone: "50688887777",
  created_at: `${shiftDate(TODAY, -1 - (i % 7))}T15:00:00Z`,
  tracking_status: "pending",
  items: [{ sku: "GOMITAS/SHILAJIT", title: "Gomitas", quantity: 1, price: 1 }],
  settlement_count: 0,
  missing_cost_skus: [],
})) as unknown as OrderProfitabilityRow[];

function summaryOf(from: string, to: string): MarketingSummary {
  const summary: MarketingSummary = buildMarketingSummary({ orders, expenses: [], from, to, now });
  summary.productFamilies = buildProductFamilies(summary.catalog, [
    {
      shopify_id: "10390702686524",
      title: "Gomitas de Shilajit 100% Puro del Himalaya (Pack de 60 Gomitas)",
      variants: [{ sku: "GOMITAS/SHILAJIT", title: "Gomitas" }],
    },
  ]);
  return summary;
}
const control: MarketingControl = {
  from: dates[0],
  to: TODAY,
  today: TODAY,
  generatedAt: now.toISOString(),
  origins: "ok",
  pace: null,
  days: dates.map(
    (date): RealOrderDay => ({
      date,
      created: 4,
      real: 3,
      withCampaign: 1,
      byCampaign: { "meta:9": 1 },
      byAd: {},
      unlinkedBySku: { "sku:gomitas/shilajit": 2 },
      unlinkedNoProduct: 0,
      all: { byCampaign: { "meta:9": 2 }, byAd: {}, unlinkedBySku: { "sku:gomitas/shilajit": 2 } },
    }),
  ),
};
const sources: MarketingSources = {
  meta: {
    status: "ready",
    checkedAt: "",
    message: "",
    data: {
      accounts: [
        {
          accountId: "1",
          accountName: "Arqui Nexo DC003 CR4",
          currency: "USD",
          timezone: "America/Costa_Rica",
          changesStatus: "activity",
          changes: [],
          campaigns: [
            {
              id: "9",
              name: "CBO GOMITAS | CR",
              spend: 140,
              purchases: 28,
              impressions: 0,
              clicks: 0,
              budgetKind: "campaign",
              dailyBudget: 50,
              effectiveStatus: "ACTIVE",
              daily: dates.map((date) => ({ date, spend: 10, impressions: 0, clicks: 0, purchases: 2 })),
              lifetime: { spend: 900, purchases: 80, firstDate: "2026-09-01" },
            },
          ],
        },
      ],
    },
  },
  tiktok: {
    status: "ready",
    checkedAt: "",
    message: "",
    data: {
      accounts: [
        {
          accountId: "7",
          currency: "USD",
          timezone: "America/Costa_Rica",
          campaigns: [
            {
              id: "70",
              name: "CBO GOMITAS",
              spend: 28,
              impressions: 0,
              clicks: 0,
              daily: dates.map((date) => ({ date, spend: 2, impressions: 0, clicks: 0, purchases: 1 })),
            },
          ],
        },
      ],
    },
  },
  shiphero: {
    status: "ready",
    checkedAt: "",
    message: "",
    data: {
      stock: [{ sku: "GOMITAS/SHILAJIT", warehouseId: "csv", available: 6, onHand: 6, allocated: 0 }],
      origin: "csv",
      previous: null,
    },
  },
};
const fx = {
  rate: 505,
  date: TODAY,
  source: "hacienda",
  checkedAt: now.toISOString(),
  message: "",
  pen: { rate: 3.5, date: TODAY, source: "bcrp" },
};

// Meta de CPA que devuelve /api/marketing/target; null = la ruta falla (meta fija).
let storeTarget: CpaTarget | null = null;

// Anuncios de /api/marketing/charlie (insights level=ad por día).
const adDay = (date: string, spend: number, purchases: number, frequency: number | null = 1.5) => ({
  date, spend, impressions: 1000, clicks: 20, frequency, purchases, purchaseValue: null, interactions: 0,
});
const charlie = {
  status: "ready",
  checkedAt: now.toISOString(),
  message: "",
  data: {
    from: shiftDate(TODAY, -29),
    to: TODAY,
    trailFrom: shiftDate(TODAY, -29),
    trailTo: TODAY,
    accounts: [
      {
        platform: "meta",
        id: "1",
        name: "Mireva CR4",
        currency: "USD",
        timezone: "America/Costa_Rica",
        adsets: [],
        ads: [
          {
            id: "501", name: "Fat Burn | ángulo energía", adsetId: "71", campaignId: "9",
            adsetName: "Mujeres 30-50", campaignName: "CBO FAT BURN | CR",
            effectiveStatus: "ACTIVE", postId: "111_222", creativeId: null, assets: null,
            daily: [adDay(shiftDate(TODAY, -20), 30, 1), adDay(shiftDate(TODAY, -2), 20, 2), adDay(TODAY, 10, 0, null)],
          },
          {
            id: "502", name: "Cayena | ángulo antojos", adsetId: "72", campaignId: "10",
            adsetName: "Abierto", campaignName: "CBO CAYENNE | CR",
            effectiveStatus: "NO_ACTIVO", postId: null, creativeId: null, assets: null,
            daily: [adDay(shiftDate(TODAY, -25), 15, 0)],
          },
          {
            id: "503", name: "Gomitas | testimonio", adsetId: "73", campaignId: "11",
            effectiveStatus: "ACTIVE", postId: null, creativeId: null, assets: null,
            daily: [],
          },
        ],
      },
    ],
  },
};

function ctxOf(seen: string[] = []): McpContext {
  return {
    now,
    stores: mcpStores("mireva-cr"),
    read: async (path) => {
      seen.push(path);
      const url = new URL(path, "http://kairo.test");
      switch (url.pathname) {
        case "/api/marketing/summary":
          return summaryOf(url.searchParams.get("from")!, url.searchParams.get("to")!);
        case "/api/marketing/sources":
          return sources;
        case "/api/marketing/control":
          return control;
        case "/api/marketing/settings":
          return { mappings: [], plans: [], keywords: [], accountLabels: [] };
        case "/api/marketing/changes":
          return { status: "ok", changes: [] };
        case "/api/marketing/charlie-settings":
          return { fx };
        case "/api/marketing/charlie":
          return charlie;
        case "/api/marketing/target":
          if (!storeTarget) throw new Error("sin meta");
          return { target: storeTarget };
        default:
          throw new Error(`ruta inesperada ${url.pathname}`);
      }
    },
  };
}
const call = async (name: string, args: Record<string, unknown> = {}, ctx = ctxOf()) => {
  const reply = (await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    MARKETING_TOOLS,
    ctx,
  )) as { result: { isError: boolean; content: Array<{ text: string }> } };
  const { isError, content } = reply.result;
  let data: any = null;
  try {
    data = JSON.parse(content[0].text);
  } catch {
    // Un aviso de error es texto, no JSON.
  }
  return { isError, content, data };
};

describe("protocolo MCP", () => {
  const tools: McpTool<null>[] = [
    { name: "ok", title: "Ok", description: "", inputSchema: { type: "object" }, run: async (a) => ({ eco: a }) },
    {
      name: "aviso",
      title: "Aviso",
      description: "",
      inputSchema: { type: "object" },
      run: async () => {
        throw new McpToolError("Indica la tienda.");
      },
    },
    {
      name: "rota",
      title: "Rota",
      description: "",
      inputSchema: { type: "object" },
      run: async () => {
        throw new Error("postgres://usuario:clave@host/db falló");
      },
    },
  ];
  const send = (message: unknown) => handleMcpMessage(message, tools, null) as Promise<any>;

  it("negocia la versión y se presenta como solo lectura", async () => {
    const reply = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    expect(reply.result.protocolVersion).toBe("2025-03-26");
    expect(reply.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(reply.result.instructions).toMatch(/solo lectura/);
    const otra = await send({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
    expect(otra.result.protocolVersion).toBe(MCP_VERSIONS[0]);
  });

  it("lista las herramientas marcadas como de lectura", async () => {
    const reply = await send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(reply.result.tools.map((t: any) => t.name)).toEqual(["ok", "aviso", "rota"]);
    for (const tool of reply.result.tools)
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });

  it("devuelve el resultado como texto JSON", async () => {
    const reply = await send({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ok", arguments: { a: 1 } } });
    expect(reply.id).toBe(7);
    expect(reply.result).toEqual({ content: [{ type: "text", text: '{"eco":{"a":1}}' }], isError: false });
  });

  it("muestra el aviso pensado para el asistente y oculta cualquier otro error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const aviso = await send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "aviso" } });
    expect(aviso.result).toMatchObject({ isError: true, content: [{ text: "Indica la tienda." }] });
    const rota = await send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "rota" } });
    expect(rota.result.isError).toBe(true);
    expect(rota.result.content[0].text).not.toMatch(/postgres|clave/);
    // Al registro va qué herramienta falló, no el texto del error.
    expect(log.mock.calls.flat().join(" ")).toBe("[mcp] rota falló (Error)");
    log.mockRestore();
  });

  it("rechaza lo que no conoce y no contesta las notificaciones", async () => {
    expect((await send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "borrar" } })).error.code).toBe(-32602);
    expect((await send({ jsonrpc: "2.0", id: 1, method: "sampling/createMessage" })).error.code).toBe(-32601);
    expect((await send({ id: 1, method: "ping" })).error.code).toBe(-32600);
    expect(await send({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect((await send({ jsonrpc: "2.0", id: 1, method: "resources/list" })).result).toEqual({ resources: [] });
  });

  it("atiende lotes de hasta 20 mensajes", async () => {
    const lote = (await handleMcpBody(
      [
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ],
      tools,
      null,
    )) as any[];
    expect(lote.map((r) => r.id)).toEqual([1, 2]);
    expect(await handleMcpBody([{ jsonrpc: "2.0", method: "notifications/initialized" }], tools, null)).toBeNull();
    const grande = (await handleMcpBody(
      Array.from({ length: 21 }, (_, id) => ({ jsonrpc: "2.0", id, method: "ping" })),
      tools,
      null,
    )) as any;
    expect(grande.error.code).toBe(-32600);
  });
});

describe("clave del conector", () => {
  it("solo acepta la clave configurada, de 32 caracteres o más", () => {
    expect(mcpTokenOk(TOKEN, TOKEN)).toBe(true);
    expect(mcpTokenOk(` ${TOKEN} `, TOKEN)).toBe(true);
    expect(mcpTokenOk(TOKEN.slice(0, 39), TOKEN)).toBe(false);
    expect(mcpTokenOk("", TOKEN)).toBe(false);
    expect(mcpTokenOk(null, TOKEN)).toBe(false);
    // Sin clave, o con una corta, el conector está apagado aunque "coincida".
    expect(mcpTokenOk("", "")).toBe(false);
    expect(mcpTokenOk("corta", "corta")).toBe(false);
    expect(mcpTokenOk(undefined, undefined)).toBe(false);
  });

  it("lee la clave del encabezado o del final de la URL", () => {
    expect(mcpTokenFrom(new Headers({ authorization: `Bearer ${TOKEN}` }))).toBe(TOKEN);
    expect(mcpTokenFrom(new Headers({ "x-api-key": TOKEN }))).toBe(TOKEN);
    expect(mcpTokenFrom(new Headers(), TOKEN)).toBe(TOKEN);
    expect(mcpTokenFrom(new Headers({ authorization: "Basic abc" }))).toBeNull();
    expect(mcpTokenFrom(new Headers())).toBeNull();
  });
});

describe("acceso de la sesión de servicio", () => {
  it("solo puede hacer GET a las rutas de lectura de Marketing", () => {
    for (const ruta of MCP_READ_ROUTES) {
      expect(mcpPuedeLeer(ruta, "GET")).toBe(true);
      for (const metodo of ["POST", "PATCH", "PUT", "DELETE"]) expect(mcpPuedeLeer(ruta, metodo)).toBe(false);
    }
    for (const ruta of [
      "/api/marketing/budget-change",
      "/api/marketing/cost-cap-move",
      "/api/marketing/summary/otra",
      "/api/marketing",
      "/api/finance/orders",
      "/api/leads",
      "/api/usuarios",
      "/admin/marketing",
      "/",
    ])
      expect(mcpPuedeLeer(ruta, "GET")).toBe(false);
  });

  it("es una sesión de 5 minutos, solo de Marketing y solo de las tiendas del conector", () => {
    const claims = mcpClaims(["mireva-cr"], 1000);
    expect(claims).toEqual({
      u: MCP_USER_ID,
      n: "Conector MCP",
      p: ["marketing"],
      s: ["mireva-cr"],
      st: null,
      sv: 0,
      mc: false,
      exp: 1300,
    });
    expect(MCP_USER_ID).toBeLessThan(0);
  });

  it("expone las tiendas de Marketing, o solo las de KAIRO_MCP_STORES", () => {
    expect(mcpStores(undefined).map((s) => s.code)).toEqual(["mireva-cr", "mireva-hn", "mireva-sv"]);
    expect(mcpStores(" Mireva-HN , kenku-it ,").map((s) => s.code)).toEqual(["mireva-hn"]);
    expect(mcpStores("mireva-cr")[0]).toMatchObject({ label: "Mireva Costa Rica", country: "Costa Rica", currency: "CRC" });
  });

  it("se lee a sí mismo por la dirección del despliegue, nunca por la de la petición", () => {
    const vercel = { VERCEL_PROJECT_PRODUCTION_URL: "kairo.example", VERCEL_URL: "x.vercel.app" };
    // Producción: la dirección pública configurada; sin ella, el dominio de producción.
    expect(mcpBaseUrl({ ...vercel, VERCEL_ENV: "production", NEXT_PUBLIC_APP_URL: "https://app.kairo.example/" })).toBe(
      "https://app.kairo.example",
    );
    expect(mcpBaseUrl({ ...vercel, VERCEL_ENV: "production" })).toBe("https://kairo.example");
    expect(mcpBaseUrl({ ...vercel, VERCEL_ENV: "production", NEXT_PUBLIC_APP_URL: "no es una url" })).toBe(
      "https://kairo.example",
    );
    // Vista previa: el propio despliegue, aunque la dirección pública apunte a producción.
    expect(mcpBaseUrl({ ...vercel, VERCEL_ENV: "preview", NEXT_PUBLIC_APP_URL: "https://app.kairo.example" })).toBe(
      "https://x.vercel.app",
    );
    expect(mcpBaseUrl({})).toBe("http://127.0.0.1:3000");
    expect(mcpBaseUrl({ PORT: "4000", NEXT_PUBLIC_APP_URL: "https://app.kairo.example" })).toBe("http://127.0.0.1:4000");
  });
});

describe("la puerta (middleware) con la sesión de servicio", () => {
  const anterior = { ...process.env };
  beforeEach(() => {
    process.env.AUTH_SECRET = "secreto-de-prueba-para-firmar-sesiones";
  });
  afterEach(() => {
    process.env = { ...anterior };
  });
  const pedir = async (path: string, method = "GET", stores = ["mireva-cr"]) => {
    const cookie = await firmarSesion(mcpClaims(stores));
    return middleware(
      new NextRequest(`http://kairo.test${path}`, { method, headers: { cookie: `${SESSION_COOKIE}=${cookie}` } }),
    );
  };

  it("no gana permisos al leerse: sigue siendo solo Marketing", async () => {
    const claims = await leerSesion(await firmarSesion(mcpClaims(["mireva-cr"])));
    expect(claims?.p).toEqual(["marketing"]);
  });

  it("deja pasar la lectura de Marketing de su tienda", async () => {
    const res = await pedir("/api/marketing/summary?store=mireva-cr&from=2026-11-01&to=2026-11-05");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("cierra todo lo demás: escribir, otras secciones, otras tiendas, páginas y crons", async () => {
    expect((await pedir("/api/marketing/changes?store=mireva-cr", "POST")).status).toBe(403);
    expect((await pedir("/api/marketing/settings?store=mireva-cr", "PATCH")).status).toBe(403);
    expect((await pedir("/api/marketing/budget-change?store=mireva-cr", "POST")).status).toBe(403);
    expect((await pedir("/api/marketing/publicidad?store=mireva-cr")).status).toBe(403);
    expect((await pedir("/api/finance/orders?store=mireva-cr")).status).toBe(403);
    expect((await pedir("/api/leads?store=mireva-cr")).status).toBe(403);
    expect((await pedir("/api/usuarios")).status).toBe(403);
    expect((await pedir("/api/cron/drop")).status).toBe(403);
    expect((await pedir("/api/marketing/summary?store=mireva-hn")).status).toBe(403);
    const pagina = await pedir("/admin/marketing");
    expect(pagina.status).toBe(307);
    expect(pagina.headers.get("location")).toMatch(/\/login$/);
  });
});

describe("lector interno", () => {
  beforeEach(() => {
    limpiarCacheMcp();
    process.env.AUTH_SECRET = "secreto-de-prueba-para-firmar-sesiones";
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const fetchOk = () =>
    vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }));

  it("pide con GET y la sesión de servicio, y guarda la respuesta 2 minutos", async () => {
    const fetchImpl = fetchOk();
    let t = 1_000_000;
    const read = marketingReader(["mireva-cr"], { base: "https://kairo.test", fetchImpl: fetchImpl as never, now: () => t });
    const path = "/api/marketing/control?store=mireva-cr&from=2026-11-01&to=2026-11-05";
    expect(await read(path)).toEqual({ ok: true });
    expect(await read(path)).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe(`https://kairo.test${path}`);
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("error");
    const cookie = (init?.headers as Record<string, string>).cookie.replace(`${SESSION_COOKIE}=`, "");
    expect(await leerSesion(cookie, 1000)).toMatchObject({ u: MCP_USER_ID, p: ["marketing"], s: ["mireva-cr"] });
    t += 121_000;
    await read(path);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("no sale de las rutas, del servidor ni de las tiendas permitidas", async () => {
    const fetchImpl = fetchOk();
    const read = marketingReader(["mireva-cr"], { base: "https://kairo.test", fetchImpl: fetchImpl as never });
    await expect(read("/api/marketing/budget-change?store=mireva-cr")).rejects.toThrow(/no permitida/);
    await expect(read("/api/finance/orders?store=mireva-cr")).rejects.toThrow(/no permitida/);
    await expect(read("https://otro.example/api/marketing/summary?store=mireva-cr")).rejects.toThrow(/no permitida/);
    await expect(read("//otro.example/api/marketing/summary?store=mireva-cr")).rejects.toThrow(/no permitida/);
    await expect(read("/api/marketing/summary?store=mireva-hn")).rejects.toThrow(/Tienda no permitida/);
    await expect(read("/api/marketing/summary")).rejects.toThrow(/Tienda no permitida/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("no guarda un fallo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    const read = marketingReader(["mireva-cr"], { base: "https://kairo.test", fetchImpl: fetchImpl as never });
    const path = "/api/marketing/summary?store=mireva-cr";
    await expect(read(path)).rejects.toThrow(/503/);
    await new Promise((r) => setTimeout(r, 0));
    expect(await read(path)).toEqual({ ok: 1 });
  });
});

describe("herramientas de Marketing", () => {
  it("son siete, todas con esquema de entrada cerrado", () => {
    expect(MARKETING_TOOLS.map((t) => t.name)).toEqual([
      "kairo_tiendas",
      "marketing_resumen",
      "marketing_tendencia_cpa",
      "marketing_productos",
      "marketing_campanas",
      "marketing_anuncios",
      "marketing_gasto_por_cuenta",
    ]);
    for (const tool of MARKETING_TOOLS) {
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.description.length).toBeGreaterThan(40);
    }
  });

  it("kairo_tiendas: tiendas con su meta de CPA, metas y definiciones", async () => {
    const seen: string[] = [];
    const out = (await call("kairo_tiendas", {}, ctxOf(seen))).data;
    // Solo lee la meta de cada tienda.
    expect(seen).toEqual(["/api/marketing/target?store=mireva-cr"]);
    expect(out.hoy).toBe(TODAY);
    expect(out.tiendas).toEqual([
      expect.objectContaining({
        tienda: "mireva-cr",
        nombre: "Mireva Costa Rica",
        pais: "Costa Rica",
        moneda_de_venta: "CRC",
        // Sin la ruta, la meta fija.
        meta_cpa_real_usd: 8.5,
      }),
    ]);
    expect(out.tiendas[0].reglas_de_decision.escalar).toMatch(/≤ USD 8.5 /);
    expect(out.metas).toMatchObject({ pedidos_reales_por_dia: 200, gasto_por_dia_usd: 1700 });
    expect(out.metas.cpa_real).toMatch(/16 %/);
    expect(out.definiciones.cpa_real).toMatch(/pedidos reales/);
  });

  it("con la meta por ticket de la tienda, las reglas usan esa meta", async () => {
    storeTarget = cpaTargetOf(
      { from: "2026-11-06", to: "2026-12-05", orders: 3200, ticket: 24865.68, currency: "CRC" },
      { rate: 505, date: "2026-12-05", source: "hacienda", checkedAt: "x", message: "" },
    );
    try {
      const out = (await call("kairo_tiendas")).data;
      expect(out.tiendas[0].meta_cpa_real_usd).toBe(7.88);
      expect(out.tiendas[0].de_donde_sale_la_meta).toMatch(/^16 % del ticket promedio de 30 días/);
      expect(out.tiendas[0].reglas_de_decision.bajar).toBe(
        "CPA real de 3 días sobre USD 7.88 y hasta USD 10.2",
      );
      const campanas = (await call("marketing_campanas")).data;
      expect(campanas.meta_cpa_real_usd).toBe(7.88);
      const resumen = (await call("marketing_resumen", { desde: dates[0], hasta: TODAY })).data;
      expect(resumen.metas.cpa_real_usd).toBe(7.88);
    } finally {
      storeTarget = null;
    }
  });

  it("marketing_resumen: pedidos, gasto y los tres CPA del período", async () => {
    const seen: string[] = [];
    const res = await call("marketing_resumen", { desde: dates[0], hasta: TODAY }, ctxOf(seen));
    expect(res.isError).toBe(false);
    const out = res.data;
    expect(out.tienda).toBe("mireva-cr");
    expect(out.periodo).toMatchObject({ desde: dates[0], hasta: TODAY, dias: 14, incluye_hoy: true });
    expect(out.pedidos).toMatchObject({ creados: 14, reales: 14, anulados: 0 });
    expect(out.gasto_usd).toEqual({ meta: 140, tiktok: 28, total: 168 });
    expect(out.cpa_usd.real).toBe(12);
    expect(out.cpa_usd.con_todos_los_pedidos).toBe(12);
    expect(out.cpa_usd.pixel_de_meta).toBe(5);
    expect(out.metas).toMatchObject({ cpa_real_usd: 8.5, cpa_sobre_la_meta: true });
    expect(out.aproximado).toBe(false);
    expect(out.por_dia).toHaveLength(14);
    expect(seen.every((p) => p.includes("store=mireva-cr"))).toBe(true);
    expect(seen.some((p) => p.startsWith("/api/marketing/sources?") && p.endsWith("scope=basic"))).toBe(true);
  });

  it("marketing_tendencia_cpa: 14 días con CPA real, con todos y gasto", async () => {
    const out = (await call("marketing_tendencia_cpa")).data;
    expect(out.por_dia).toHaveLength(14);
    expect(out.por_dia[0]).toMatchObject({
      fecha: dates[0],
      pedidos_creados: 4,
      pedidos_reales: 3,
      gasto_meta_usd: 10,
      gasto_tiktok_usd: 2,
      gasto_total_usd: 12,
      cpa_real: 4,
      cpa_con_todos_los_pedidos: 3,
    });
    expect(out.por_dia[13]).toMatchObject({ fecha: TODAY, hoy_en_curso: true, dia_abierto: true });
    expect(typeof out.lectura.titulo).toBe("string");
    expect(out.meta_cpa_real_usd).toBe(8.5);
  });

  it("marketing_productos: CPA por producto y gasto sobre la meta", async () => {
    const out = (await call("marketing_productos", { desde: dates[0], hasta: TODAY })).data;
    expect(out.productos.length).toBeGreaterThan(0);
    const gomitas = out.productos[0];
    expect(gomitas.producto).toMatch(/Gomitas/);
    expect(gomitas).toMatchObject({ pedidos_reales: 14, pedidos_creados: 14, gasto_usd: 168, cpa_real: 12 });
    expect(gomitas.stock.unidades).toBe(6);
    expect(out.gasto_sobre_la_meta.total_usd).toBeGreaterThan(0);
    expect(out.gasto_sobre_la_meta.productos[0].producto).toMatch(/Gomitas/);
  });

  it("marketing_campanas: ventanas, CPA real y con todos, y la decisión", async () => {
    const seen: string[] = [];
    const out = (await call("marketing_campanas", {}, ctxOf(seen))).data;
    expect(out.campanas_totales).toBe(2);
    const meta = out.campanas.find((c: any) => c.plataforma === "meta");
    expect(meta).toMatchObject({ campana: "CBO GOMITAS | CR", cuenta: "CR4", tipo: "CBO", presupuesto_diario: 50 });
    expect(meta.producto).toMatch(/Gomitas/);
    expect(meta.ultimos_3_dias.gasto_usd).toBe(30);
    expect(meta.ultimos_3_dias.cpa_real).toBeGreaterThan(0);
    expect(meta.ultimos_3_dias.cpa_con_todos_los_pedidos).toBeLessThanOrEqual(meta.ultimos_3_dias.cpa_real);
    expect(meta.decision.accion).toEqual(expect.any(String));
    expect(seen.some((p) => p.includes("scope=actions"))).toBe(true);
    expect(seen.some((p) => p.startsWith("/api/marketing/changes?"))).toBe(true);
    // Filtros: una plataforma y un tope de campañas (las de más gasto primero).
    const tiktok = (await call("marketing_campanas", { plataforma: "tiktok" })).data;
    expect(tiktok.campanas.map((c: any) => c.plataforma)).toEqual(["tiktok"]);
    const una = (await call("marketing_campanas", { limite: 1 })).data;
    expect(una.campanas).toHaveLength(1);
    expect(una.campanas[0].plataforma).toBe("meta");
    expect(una.campanas_que_cumplen_el_filtro).toBe(2);
  });

  it("marketing_campanas: trae la puja de COST CAP de cada campaña", async () => {
    const out = (await call("marketing_campanas")).data;
    for (const c of out.campanas) expect(c).toHaveProperty("puja_cost_cap");
  });

  it("marketing_anuncios: cada anuncio con su conjunto, 7 y 30 días, y filtro por producto", async () => {
    const seen: string[] = [];
    const out = (await call("marketing_anuncios", {}, ctxOf(seen))).data;
    expect(seen.some((p) => p.startsWith("/api/marketing/charlie?") && p.includes("scope=ads"))).toBe(true);
    // El que no gastó en 30 días no sale; el de más gasto en 7 días va primero.
    expect(out.anuncios_totales).toBe(2);
    expect(out.anuncios.map((a: any) => a.anuncio_id)).toEqual(["501", "502"]);
    const fat = out.anuncios[0];
    expect(fat).toMatchObject({
      conjunto: "Mujeres 30-50",
      campana: "CBO FAT BURN | CR",
      cuenta: "CR4",
      estado: "ACTIVE",
      publicacion: "https://www.facebook.com/111_222",
    });
    expect(fat.ultimos_7_dias).toMatchObject({
      gasto: 30, gasto_usd: 30, impresiones: 2000, clics_todos: 40, ctr_pct: 2,
      frecuencia_promedio_diaria: 1.5, compras_pixel: 2, cpa_pixel_usd: 15,
    });
    expect(fat.ultimos_30_dias).toMatchObject({ gasto: 60, compras_pixel: 3, cpa_pixel_usd: 20 });
    expect(out.anuncios[1].ultimos_7_dias.gasto).toBe(0);
    // Buscar sin tildes ni mayúsculas, varios a la vez.
    const cay = (await call("marketing_anuncios", { buscar: "CAYENNE" })).data;
    expect(cay.anuncios.map((a: any) => a.anuncio_id)).toEqual(["502"]);
    const dos = (await call("marketing_anuncios", { buscar: "angulo energia, cayena" })).data;
    expect(dos.anuncios.map((a: any) => a.anuncio_id)).toEqual(["501", "502"]);
  });

  it("marketing_gasto_por_cuenta: gasto por cuenta en su moneda y en USD", async () => {
    const out = (await call("marketing_gasto_por_cuenta", { desde: dates[0], hasta: TODAY })).data;
    expect(out.gasto_total_usd).toBe(168);
    expect(out.cuentas).toEqual([
      expect.objectContaining({ plataforma: "meta", id: "1", gasto: 140, gasto_usd: 140, campanas_con_gasto: 1 }),
      expect.objectContaining({ plataforma: "tiktok", id: "7", gasto: 28, gasto_usd: 28 }),
    ]);
  });

  it("nunca devuelve datos de un cliente ni identificadores de pedido", async () => {
    for (const tool of MARKETING_TOOLS) {
      const text = (await call(tool.name, tool.name === "kairo_tiendas" ? {} : { tienda: "mireva-cr" })).content[0].text;
      expect(text).not.toMatch(/PEDIDO-SECRETO|Cliente Privado|50688887777|order_key|phone/);
    }
  });

  it("valida la tienda y el período con un aviso claro", async () => {
    const otra = await call("marketing_resumen", { tienda: "mireva-hn" });
    expect(otra).toMatchObject({ isError: true });
    expect(otra.content[0].text).toMatch(/Indica la tienda: "mireva-cr"/);
    expect((await call("marketing_resumen", { desde: "ayer" })).content[0].text).toMatch(/AAAA-MM-DD/);
    expect((await call("marketing_resumen", { hasta: "2026-11-06" })).content[0].text).toMatch(/futuro/);
    expect((await call("marketing_resumen", { desde: "2026-01-01", hasta: TODAY })).content[0].text).toMatch(/93 días/);
    expect((await call("marketing_resumen", { desde: TODAY, hasta: dates[0] })).content[0].text).toMatch(/93 días/);
    // Con varias tiendas hay que decir cuál.
    const varias = { ...ctxOf(), stores: mcpStores(undefined) };
    expect((await call("marketing_resumen", {}, varias)).content[0].text).toMatch(/mireva-hn/);
  });
});

describe("POST /api/mcp", () => {
  const anterior = { ...process.env };
  beforeEach(() => {
    limpiarCacheMcp();
    process.env.KAIRO_MCP_TOKEN = TOKEN;
    process.env.KAIRO_MCP_STORES = "mireva-cr";
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    process.env = { ...anterior };
    vi.restoreAllMocks();
  });
  const post = (body: unknown, headers: Record<string, string> = {}, pathToken?: string) =>
    handleMcpRequest(
      new Request("https://kairo.test/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      pathToken,
    );
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };

  it("sin KAIRO_MCP_TOKEN, o con una clave corta, esa variable no abre nada", async () => {
    delete process.env.KAIRO_MCP_TOKEN;
    expect((await post(list, { authorization: `Bearer ${TOKEN}` })).status).toBe(401);
    expect((await post(list, { authorization: "Bearer " })).status).toBe(401);
    process.env.KAIRO_MCP_TOKEN = "corta";
    expect((await post(list, { authorization: "Bearer corta" })).status).toBe(401);
  });

  it("exige la clave", async () => {
    const sin = await post(list);
    expect(sin.status).toBe(401);
    expect(sin.headers.get("www-authenticate")).toMatch(/Bearer/);
    expect((await post(list, { authorization: `Bearer ${"x".repeat(40)}` })).status).toBe(401);
    expect((await post(list, {}, "x".repeat(40))).status).toBe(401);
  });

  it("responde con la clave en el encabezado o al final de la URL", async () => {
    for (const res of [
      await post(list, { authorization: `Bearer ${TOKEN}` }),
      await post(list, { "x-api-key": TOKEN }),
      await post(list, {}, TOKEN),
    ]) {
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = await res.json();
      expect(body.result.tools).toHaveLength(7);
    }
  });

  it("contesta 202 a una notificación y 400 a un JSON inválido", async () => {
    const auth = { authorization: `Bearer ${TOKEN}` };
    const nota = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, auth);
    expect(nota.status).toBe(202);
    expect(await nota.text()).toBe("");
    const malo = await post("{no es json", auth);
    expect(malo.status).toBe(400);
    expect((await malo.json()).error.code).toBe(-32700);
    expect((await post("x".repeat(64_001), auth)).status).toBe(413);
  });

  it("no registra la clave", async () => {
    await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "kairo_tiendas" } }, {}, TOKEN);
    const lines = (console.info as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join(" ");
    expect(lines).toMatch(/\[mcp\] variable tools\/call:kairo_tiendas/);
    expect(lines).not.toContain(TOKEN);
  });
});
