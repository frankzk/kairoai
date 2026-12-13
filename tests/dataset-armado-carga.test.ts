// Cuánto le pide a la base cada reconstrucción del dataset de Finanzas.
//
// POR QUE ESTE TEST EXISTE: el 12/12/2026 a las 21:17 UTC la base se cayó ocho
// minutos (y antes el 26/11, el 07/12 y el 10/12, siempre entre el minuto :17
// y el :25). A las :15 corre el cron finance-index, que reconstruía las tres
// tiendas seguidas y además reescribía entero el índice por pedido: 54.176
// filas con 8 índices, unos 800 MB de WAL en dos minutos, para una tabla que
// nadie lee. Y cada reconstrucción de Honduras y El Salvador leía los 62 MB de
// rastreo de Moovin, que solo reparte en Costa Rica.

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const base = vi.hoisted(() => ({
  lecturas: [] as string[],
  escrituras: [] as string[],
}));

vi.mock("@/lib/db", () => {
  const cadena = (tabla: string): unknown => {
    let escribe = false;
    const api: Record<string, unknown> = new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === "then") {
            (escribe ? base.escrituras : base.lecturas).push(tabla);
            return (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
          }
          if (prop === "upsert" || prop === "insert" || prop === "update" || prop === "delete") {
            return () => ((escribe = true), api);
          }
          return () => api;
        },
      }
    );
    return api;
  };
  return {
    getDB: () => ({
      from: (t: string) => cadena(t),
      rpc: async (nombre: string) => ({ data: nombre === "finance_dataset_tomar_turno" ? true : null, error: null }),
    }),
  };
});

const CR = { id: 1, code: "mireva-cr", currency: "CRC", logisticsProvider: "moovin" } as never;
const HN = { id: 2, code: "mireva-hn", currency: "HNL", logisticsProvider: "forza" } as never;

beforeEach(() => {
  vi.resetModules();
  base.lecturas = [];
  base.escrituras = [];
});

describe("reconstrucción del dataset: qué lee", () => {
  it("Costa Rica, que reparte con Moovin, lee su rastreo", async () => {
    const { refreshFinanceDatasetCache } = await import("../app/api/finance/_shared/orders-dataset");
    await refreshFinanceDatasetCache(CR);
    expect(base.lecturas).toContain("moovin_tracking");
  });

  it("Honduras no lee el rastreo de Moovin y sí el de Forza", async () => {
    const { refreshFinanceDatasetCache } = await import("../app/api/finance/_shared/orders-dataset");
    await refreshFinanceDatasetCache(HN);
    expect(base.lecturas).not.toContain("moovin_tracking");
    expect(base.lecturas).toContain("forza_tracking");
    // El resto del armado sigue igual.
    expect(base.lecturas).toEqual(expect.arrayContaining(["logistics_rows", "settlement_rows", "shopify_orders"]));
  });

  it("usaMoovin decide por el courier de la tienda", async () => {
    const { usaMoovin } = await import("../app/api/finance/_shared/orders-dataset");
    expect(usaMoovin({ logisticsProvider: "moovin" })).toBe(true);
    expect(usaMoovin({ logisticsProvider: "forza" })).toBe(false);
  });
});

describe("reconstrucción del dataset: qué escribe", () => {
  it("guarda la caché y no toca el índice por pedido", async () => {
    const { refreshFinanceDatasetCache } = await import("../app/api/finance/_shared/orders-dataset");
    await refreshFinanceDatasetCache(CR);
    expect(base.escrituras).toEqual(["finance_dataset_cache"]);
  });

  it("el índice solo se escribe si alguien lo pide a propósito", async () => {
    const { refreshFinanceDatasetCache } = await import("../app/api/finance/_shared/orders-dataset");
    await refreshFinanceDatasetCache(CR, { writeOrderIndex: true });
    expect(base.escrituras).toContain("finance_order_index");
  });
});

describe("cron finance-index", () => {
  it("reconstruye cada tienda sin pedir el índice por pedido", async () => {
    const refresh = vi.fn().mockResolvedValue(10);
    vi.doMock("@/app/api/finance/_shared/orders-dataset", () => ({ EN_COLA: -1, refreshFinanceDatasetCache: refresh }));
    vi.doMock("@/lib/icomfly", () => ({ tiendasActivas: () => [{ code: "mireva-cr" }, { code: "mireva-hn" }] }));
    vi.doMock("@/lib/stores", () => ({ getStoreConfig: (code: string) => ({ code }) }));
    vi.doMock("@/lib/cron-runs", () => ({ withCronRun: (_n: string, h: unknown) => h }));

    const { GET } = await import("../app/api/cron/finance-index/route");
    const res = await (GET as (r: NextRequest) => Promise<Response>)(new NextRequest("http://x/api/cron/finance-index"));
    const json = await res.json();

    expect(json.results.map((r: { store: string }) => r.store)).toEqual(["mireva-cr", "mireva-hn"]);
    expect(refresh).toHaveBeenCalledTimes(2);
    for (const llamada of refresh.mock.calls) {
      expect(llamada[1]?.writeOrderIndex).toBeFalsy();
    }

    vi.doUnmock("@/app/api/finance/_shared/orders-dataset");
    vi.doUnmock("@/lib/icomfly");
    vi.doUnmock("@/lib/stores");
    vi.doUnmock("@/lib/cron-runs");
  });
});
