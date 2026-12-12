// La copia en memoria del dataset de Finanzas (12/12/2026).
//
// POR QUE ESTE TEST EXISTE: las funciones se quedaban sin memoria (11 cortes
// en 16 h). Cada 60 s se volvia a bajar y parsear el dataset entero aunque la
// base no hubiera cambiado, y si esa lectura fallaba se bajaba ademas la fila
// vieja con TODO el dataset. Aqui se comprueba que ahora se revalida por marca,
// que solo se baja lo que cambio y que la fila vieja ya no se toca.
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clavesOciosas, L1_IDLE_MS, separarPorMarca } from "../app/api/finance/_shared/orders-dataset-policy";

type Fila = { section: string; payload: unknown; refreshed_at: string };
const gz = (value: unknown) => ({ gz: gzipSync(Buffer.from(JSON.stringify(value))).toString("base64") });

const base = {
  filas: new Map<string, Fila>(),
  /** Cada consulta a finance_dataset_cache: qué columnas y qué secciones. */
  consultas: [] as Array<{ columnas: string; secciones: string[] }>,
  rota: false,
};

vi.mock("@/lib/db", () => {
  const consulta = (tabla: string) => {
    const estado = { columnas: "", secciones: [] as string[], eqSection: "" };
    const api: Record<string, unknown> = {
      select: (c: string) => ((estado.columnas = c), api),
      eq: (col: string, v: unknown) => (col === "section" && (estado.eqSection = String(v)), api),
      in: (_c: string, v: string[]) => ((estado.secciones = v), api),
      maybeSingle: () => api,
      then: (ok: (v: unknown) => unknown) => {
        if (tabla !== "finance_dataset_cache") return Promise.resolve({ data: [], error: null }).then(ok);
        base.consultas.push({ columnas: estado.columnas, secciones: estado.eqSection ? [estado.eqSection] : estado.secciones });
        if (base.rota) return Promise.resolve({ data: null, error: { message: "base caida" } }).then(ok);
        const conPayload = /payload/.test(estado.columnas);
        const data = estado.secciones
          .map((s) => base.filas.get(s))
          .filter((f): f is Fila => Boolean(f))
          .map((f) => (conPayload ? { ...f } : { section: f.section, refreshed_at: f.refreshed_at }));
        return Promise.resolve({ data, error: null }).then(ok);
      },
    };
    return api;
  };
  return { getDB: () => ({ from: (t: string) => consulta(t), rpc: async () => ({ data: null, error: null }) }) };
});

const CR = { id: 1, code: "mireva-cr", currency: "CRC", logisticsProvider: "moovin" } as never;
const bajadas = () => base.consultas.filter((c) => /payload/.test(c.columnas));
const marcas = () => base.consultas.filter((c) => !/payload/.test(c.columnas));

async function modulo() {
  vi.resetModules();
  return import("../app/api/finance/_shared/orders-dataset");
}

beforeEach(() => {
  vi.useRealTimers();
  base.consultas = [];
  base.rota = false;
  base.filas = new Map<string, Fila>([
    ["rows", { section: "rows", payload: gz([{ order_name: "#1" }]), refreshed_at: "2026-12-12T18:21:10.846+00:00" }],
    ["imports", { section: "imports", payload: gz([{ id: 9 }]), refreshed_at: "2026-12-12T18:21:10.846+00:00" }],
  ]);
});

describe("reglas de la copia en memoria", () => {
  it("reusa la sección cuya marca es la misma y baja la que cambió o no tenía", () => {
    const enMemoria: Record<string, string | null> = { rows: "2026-12-12T18:21:10.846Z", imports: "2026-12-12T18:00:00Z", otra: null };
    const enBase: Record<string, string> = { rows: "2026-12-12T18:21:10.846+00:00", imports: "2026-12-12T18:21:10.846+00:00", otra: "2026-12-12T18:21:10.846+00:00" };
    expect(separarPorMarca(["rows", "imports", "otra"], (s) => enMemoria[s], (s) => enBase[s])).toEqual({
      reusar: ["rows"],
      bajar: ["imports", "otra"],
    });
  });

  it("suelta la copia que nadie usa hace 10 minutos", () => {
    const ahora = 1_000_000_000;
    const entradas = new Map([
      ["cr:rows", { usedAt: ahora - 30_000 }],
      ["hn:rows", { usedAt: ahora - L1_IDLE_MS }],
    ]);
    expect(clavesOciosas(entradas, ahora)).toEqual(["hn:rows"]);
  });
});

describe("getOrdersDataset: memoria", () => {
  it("dentro de los 60 s no toca la base", async () => {
    const { getOrdersDataset } = await modulo();
    const a = await getOrdersDataset(CR, ["rows"]);
    const b = await getOrdersDataset(CR, ["rows"]);
    expect(a.rows).toEqual([{ order_name: "#1" }]);
    expect(b.rows).toBe(a.rows);
    expect(base.consultas).toHaveLength(1);
  });

  it("vencida la copia, pregunta solo la marca y la reusa si la base no cambió", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-12T18:30:00Z") });
    const { getOrdersDataset } = await modulo();
    const a = await getOrdersDataset(CR, ["rows"]);
    vi.advanceTimersByTime(61_000);
    const b = await getOrdersDataset(CR, ["rows"]);
    expect(b.rows).toBe(a.rows); // el mismo objeto: no se volvió a parsear
    expect(bajadas()).toHaveLength(1);
    expect(marcas()).toEqual([{ columnas: "section, refreshed_at", secciones: ["rows"] }]);
  });

  it("si la base cambió una sección, baja solo esa", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-12T18:30:00Z") });
    const { getOrdersDataset } = await modulo();
    const a = await getOrdersDataset(CR, ["rows", "imports"]);
    base.filas.set("rows", { section: "rows", payload: gz([{ order_name: "#2" }]), refreshed_at: "2026-12-12T18:40:00+00:00" });
    vi.advanceTimersByTime(61_000);
    const b = await getOrdersDataset(CR, ["rows", "imports"]);
    expect(b.rows).toEqual([{ order_name: "#2" }]);
    expect(b.imports).toBe(a.imports);
    expect(bajadas().map((c) => c.secciones)).toEqual([["rows", "imports"], ["rows"]]);
  });

  it("si la base no contesta, sirve la copia vencida sin intentar bajar nada", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-12T18:30:00Z") });
    const { getOrdersDataset } = await modulo();
    const a = await getOrdersDataset(CR, ["rows"]);
    base.rota = true;
    vi.advanceTimersByTime(61_000);
    const b = await getOrdersDataset(CR, ["rows"]);
    expect(b.rows).toBe(a.rows);
    expect(bajadas()).toHaveLength(1);
  });

  it("sin copia y con la base caída responde no disponible, y nunca lee la fila vieja 'full'", async () => {
    base.rota = true;
    const { getOrdersDataset, isOrdersDatasetUnavailableError } = await modulo();
    const err = await getOrdersDataset(CR, ["rows"]).catch((e) => e);
    expect(isOrdersDatasetUnavailableError(err)).toBe(true);
    expect(base.consultas.some((c) => c.secciones.includes("full"))).toBe(false);
  });

  it("una copia sin uso por 10 minutos se suelta y se vuelve a bajar", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-12T18:30:00Z") });
    const { getOrdersDataset } = await modulo();
    const a = await getOrdersDataset(CR, ["rows"]);
    vi.advanceTimersByTime(L1_IDLE_MS + 1_000);
    const b = await getOrdersDataset(CR, ["rows"]);
    expect(b.rows).not.toBe(a.rows);
    expect(b.rows).toEqual(a.rows);
    expect(bajadas()).toHaveLength(2);
    expect(marcas()).toHaveLength(0);
  });
});
