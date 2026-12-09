// La importación automática de liquidaciones de Boxful: qué importa y qué no.
//
// POR QUE ESTE TEST EXISTE: corre sola cada día y guarda dinero en
// Liquidaciones. No puede importar dos veces la misma liquidación (ni la que
// ya se subió a mano) ni una que no cuadra con lo que Boxful pagó.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const importSettlement = vi.fn();
const listSettlementImports = vi.fn();
const listSettlementRows = vi.fn();
let guiasGuardadas: string[] = [];

vi.mock("../lib/settlement-import", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/settlement-import")>()),
  importSettlement: (...args: unknown[]) => importSettlement(...args),
}));
vi.mock("../lib/finance", () => ({
  listSettlementImports: (...args: unknown[]) => listSettlementImports(...args),
  listSettlementRows: (...args: unknown[]) => listSettlementRows(...args),
}));
const loadOrdersForMatching = vi.fn(async () => []);
vi.mock("../lib/finance-matching", () => ({
  loadOrdersForMatching: (...args: unknown[]) => loadOrdersForMatching(...(args as [])),
}));
vi.mock("../lib/db", () => ({
  getDB: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          in: async (_col: string, values: string[]) => ({
            data: values.filter((g) => guiasGuardadas.includes(g)).map((g) => ({ guide_number: g })),
            error: null,
          }),
        }),
      }),
    }),
  }),
}));

import { syncBoxfulSettlements, tramos } from "../lib/boxful-sync";

const STORE = { id: 2, code: "mireva-hn" as const, timezone: "America/Tegucigalpa" };
const envio = (guia: string, settle: number, patch: Record<string, unknown> = {}) => ({
  shipmentNumber: guia,
  orderNumber: "#1",
  statusDescription: "Entregado",
  createdAt: "2026-11-20T15:00:00.000Z",
  codAmount: 1000,
  codComissionAmount: 45,
  shippingCost: 109,
  pickAndPackLocalCost: 31.5,
  bagPerOrderLocalCost: 0,
  settlementAmount: settle,
  ...patch,
});
const liq = (conf: string, fecha: string, guias: string[], total?: number) => {
  const shipments = guias.map((g) => envio(g, 814.5));
  return {
    confirmationNumber: conf,
    createdAt: `${fecha}T16:00:00.000Z`,
    codAmount: 1000 * guias.length,
    comissionAmount: 45 * guias.length,
    shipmentAmount: 109 * guias.length,
    pickAndPackCostAmount: 31.5 * guias.length,
    packingCostAmount: 0,
    storageAmount: 0,
    total: total ?? 814.5 * guias.length,
    shipments,
  };
};

function boxful(settlements: unknown[]) {
  return (async (url: string) =>
    String(url).endsWith("/auth/client")
      ? new Response(JSON.stringify({ accessToken: "token-de-prueba-123" }), { status: 200 })
      : new Response(JSON.stringify({ status: "success", settlements }), { status: 200 })) as unknown as typeof fetch;
}

describe("traer liquidaciones de Boxful", () => {
  beforeEach(() => {
    process.env.BOXFUL_HN_EMAIL = "equipo@ejemplo.com";
    process.env.BOXFUL_HN_PASSWORD = "x";
    guiasGuardadas = [];
    listSettlementImports.mockResolvedValue([
      { id: 28, file_name: "Liquidación 2357651-2357652 (1).xlsx", period_end: "2026-11-11" },
    ]);
    listSettlementRows.mockResolvedValue([]);
    importSettlement.mockImplementation(async (_store: number, input: { fileName: string }) => ({
      settlementImport: { id: 99, file_name: input.fileName },
      matchedRows: 2,
      statusSummary: {},
    }));
  });
  afterEach(() => {
    vi.clearAllMocks();
    delete process.env.BOXFUL_HN_EMAIL;
    delete process.env.BOXFUL_HN_PASSWORD;
  });

  it("importa solo la que falta y cuadra, con su nombre y fecha de Boxful", async () => {
    guiasGuardadas = ["FD3"];
    const out = await syncBoxfulSettlements(STORE, {
      fetcher: boxful([
        liq("2374781-2377660", "2026-12-04", ["FD1", "FD2"]),
        liq("2357651-2357652", "2026-11-11", ["FD3"]),
        liq("2363459-2364290", "2026-11-18", ["FD4", "FD5"], 1),
      ]),
    });
    expect(out.ok).toBe(true);
    expect(out.importadas).toBe(1);
    // De la más vieja a la más nueva.
    expect(out.liquidaciones.map((l) => [l.confirmacion, l.estado])).toEqual([
      ["2357651-2357652", "ya_estaba"],
      ["2363459-2364290", "no_cuadra"],
      ["2374781-2377660", "importada"],
    ]);
    expect(importSettlement).toHaveBeenCalledTimes(1);
    // Los pedidos del cruce se leen una vez, sin consultar Shopify.
    expect(loadOrdersForMatching).toHaveBeenCalledTimes(1);
    expect(loadOrdersForMatching.mock.calls[0]).toEqual([null, 2, { includeFreshShopify: false, fallbackToShopify: false }]);
    expect(importSettlement.mock.calls[0][1]).toMatchObject({
      fileName: "Liquidación 2374781-2377660.xlsx",
      periodEnd: "2026-12-04",
      periodLabel: "Corte 2026-12-04",
      totalCollected: 2000,
      totalToLiquidate: 1629,
    });
  });

  it("si las guías ya están en otra liquidación, no la importa de nuevo", async () => {
    guiasGuardadas = ["FD1", "FD2"];
    const out = await syncBoxfulSettlements(STORE, { fetcher: boxful([liq("999-888", "2026-12-04", ["FD1", "FD2"])]) });
    expect(out.liquidaciones[0]).toMatchObject({ estado: "ya_estaba", detalle: "2 de 2 guías ya están en otra liquidación" });
    expect(importSettlement).not.toHaveBeenCalled();
  });

  it("en simulación no guarda nada", async () => {
    const out = await syncBoxfulSettlements(STORE, {
      simulacion: true,
      fetcher: boxful([liq("2374781-2377660", "2026-12-04", ["FD1"])]),
    });
    expect(out.liquidaciones[0]).toMatchObject({ estado: "por_importar", detalle: "Cuadra con lo que Boxful pagó: se importaría" });
    expect(importSettlement).not.toHaveBeenCalled();
  });

  it("si ningún envío es un pedido de la tienda, no la importa (cuenta de otro país)", async () => {
    // Pedidos de Costa Rica que no tienen nada que ver con las guías FD de Honduras.
    loadOrdersForMatching.mockResolvedValueOnce([
      { id: 1, name: "#MIR1001", order_number: 1001, tracking_number: "CR0000000001" },
    ] as never);
    const out = await syncBoxfulSettlements(
      { id: 1, code: "mireva-hn", timezone: "America/Costa_Rica" },
      { fetcher: boxful([liq("777-666", "2026-12-04", ["FD7", "FD8", "FD9"])]) },
    );
    expect(out.importadas).toBe(0);
    expect(out.liquidaciones[0]).toMatchObject({ estado: "otra_tienda" });
    expect(out.liquidaciones[0].detalle).toMatch(/Ninguno de sus 3 envíos es un pedido de esta tienda/);
    expect(importSettlement).not.toHaveBeenCalled();
  });

  it("sin variables o con Boxful caído, no importa y lo dice", async () => {
    delete process.env.BOXFUL_HN_PASSWORD;
    expect(await syncBoxfulSettlements(STORE, { fetcher: boxful([]) })).toMatchObject({
      ok: false,
      importadas: 0,
      error: "Faltan las variables de Boxful de la tienda en Vercel: BOXFUL_HN_PASSWORD.",
    });
    process.env.BOXFUL_HN_PASSWORD = "x";
    const caido = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    const out = await syncBoxfulSettlements(STORE, { fetcher: caido });
    expect(out).toMatchObject({ ok: false, error: "Boxful respondió 503" });
  });

  it("con «desde» lee el historial por tramos y no repite una liquidación del borde", async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(String(url));
      return String(url).endsWith("/auth/client")
        ? new Response(JSON.stringify({ accessToken: "token-de-prueba-123" }), { status: 200 })
        : new Response(JSON.stringify({ status: "success", settlements: [liq("111-222", "2026-01-10", ["FD9"])] }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await syncBoxfulSettlements(STORE, { fetcher, desde: "2025-12-01" });
    expect(out.desde).toBe("2025-12-01");
    // Un login y una lectura por tramo de 30 días hasta hoy.
    expect(urls.filter((u) => u.includes("/settlement/client")).length).toBeGreaterThan(10);
    // La misma liquidación vista en todos los tramos se importa una sola vez.
    expect(out.liquidaciones).toHaveLength(1);
    expect(importSettlement).toHaveBeenCalledTimes(1);
  });

  it("si se acaba el tiempo, dice cuántos tramos faltan", async () => {
    const out = await syncBoxfulSettlements(STORE, {
      fetcher: boxful([]),
      desde: "2026-01-01",
      deadline: Date.now() - 1,
    });
    expect(out.ok).toBe(true);
    expect(out.tramosPendientes).toBeGreaterThan(0);
  });
});

describe("tramos del historial", () => {
  it("de 30 días, el último hasta el final", () => {
    const t = tramos(new Date("2026-01-01T00:00:00Z"), new Date("2026-02-15T00:00:00Z"));
    expect(t.map(([a, b]) => [a.toISOString().slice(0, 10), b.toISOString().slice(0, 10)])).toEqual([
      ["2026-01-01", "2026-01-31"],
      ["2026-01-31", "2026-02-15"],
    ]);
  });
});
