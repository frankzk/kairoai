import { beforeEach, describe, expect, it, vi } from "vitest";

type Fila = Record<string, unknown>;
interface Consulta {
  tabla: string;
  columnas: string;
  filtros: Array<[string, string, unknown]>;
  orden: string;
  rango: [number, number] | null;
  limite: number | null;
}

// Base de mentira: guarda cada consulta y la resuelve contra filas en memoria,
// devolviendo SOLO las columnas pedidas (asi un `events` que no se pidio no
// puede aparecer en el resultado por accidente).
const base = vi.hoisted(() => ({
  tablas: {} as Record<string, Array<Record<string, unknown>>>,
  consultas: [] as Array<{
    tabla: string;
    columnas: string;
    filtros: Array<[string, string, unknown]>;
    orden: string;
    rango: [number, number] | null;
    limite: number | null;
  }>,
  error: null as null | { message: string },
}));

vi.mock("@/lib/db", () => ({
  getDB: () => ({
    from: (tabla: string) => {
      const c: Consulta = { tabla, columnas: "", filtros: [], orden: "", rango: null, limite: null };
      const resolver = () => {
        base.consultas.push(c);
        if (base.error) return { data: null, error: base.error };
        let filas = [...(base.tablas[tabla] ?? [])];
        for (const [op, col, valor] of c.filtros) {
          filas = filas.filter((f) => (op === "eq" ? f[col] === valor : String(f[col]) > String(valor)));
        }
        if (c.orden) filas.sort((a, b) => String(a[c.orden]).localeCompare(String(b[c.orden])));
        if (c.rango) filas = filas.slice(c.rango[0], c.rango[1] + 1);
        if (c.limite != null) filas = filas.slice(0, c.limite);
        const columnas = c.columnas.split(",");
        return {
          data: filas.map((f) => Object.fromEntries(columnas.map((col) => [col, f[col]]))),
          error: null,
        };
      };
      const q = {
        select: (columnas: string) => ((c.columnas = columnas), q),
        eq: (col: string, valor: unknown) => (c.filtros.push(["eq", col, valor]), q),
        gt: (col: string, valor: unknown) => (c.filtros.push(["gt", col, valor]), q),
        order: (col: string) => ((c.orden = col), q),
        range: (desde: number, hasta: number) => ((c.rango = [desde, hasta]), q),
        limit: (n: number) => ((c.limite = n), q),
        then: (ok: (r: unknown) => unknown, mal?: (e: unknown) => unknown) =>
          Promise.resolve().then(resolver).then(ok, mal),
      };
      return q;
    },
  }),
}));

import {
  leerPreparadoForza,
  leerPreparadoMoovin,
  listForzaTrackingResumen,
  listMoovinTrackingResumen,
} from "@/lib/courier-tracking-resumen";

const id = (i: number) => `G${String(i).padStart(5, "0")}`;

function guiasMoovin(n: number): Fila[] {
  return Array.from({ length: n }, (_, i) => ({
    id_package: id(i),
    last_name: "Persona A",
    tracking_number: `T${i}`,
    latest_status: "En ruta",
    latest_group: "in_progress",
    latest_at: "2026-12-10T15:00:00Z",
    has_incident: i % 7 === 0,
    delivery_address: "Dirección de prueba",
    checked_at: "2026-12-11T00:00:00Z",
    events: [
      { code: "INROUTE", date: "2026-12-10T15:00:00Z", description: "x".repeat(200) },
      // Cada tercera guia todavia no tiene el evento de "Por preparar".
      ...(i % 3 === 0 ? [] : [{ code: "PREPARE", date: `2026-12-0${(i % 9) + 1}T10:00:00Z` }]),
    ],
  }));
}

beforeEach(() => {
  base.tablas = {};
  base.consultas = [];
  base.error = null;
});

describe("lista liviana del rastreo", () => {
  it("trae todas las guias de Moovin sin pedir el historial", async () => {
    base.tablas.moovin_tracking = guiasMoovin(2300);
    const filas = await listMoovinTrackingResumen();

    expect(filas).toHaveLength(2300);
    expect(new Set(filas.map((f) => f.id_package)).size).toBe(2300);
    expect(Object.keys(filas[0]).sort()).toEqual(
      ["has_incident", "id_package", "latest_at", "latest_group", "latest_status"].sort()
    );
    for (const c of base.consultas) {
      expect(c.columnas).not.toMatch(/events|\*/);
      // Paginado por la clave: `checked_at` cambia mientras el cron reconsulta.
      expect(c.orden).toBe("id_package");
    }
  });

  it("el peso baja a una fraccion del de la lista con historial", async () => {
    const completas = guiasMoovin(500);
    base.tablas.moovin_tracking = completas;
    const livianas = await listMoovinTrackingResumen();
    expect(JSON.stringify(livianas).length).toBeLessThan(JSON.stringify(completas).length / 3);
  });

  it("Forza se lee solo de la tienda pedida", async () => {
    base.tablas.forza_tracking = [
      { store_id: 2, guide_number: "FD1", tracking_number: "1", latest_status: "Entregado", latest_group: "delivered", latest_at: null, has_incident: false, events: [{ code: "CREADO", date: "2026-12-01T10:00:00Z" }] },
      { store_id: 6, guide_number: "FD2", tracking_number: "2", latest_status: "Creado", latest_group: "pending", latest_at: null, has_incident: false, events: [] },
    ];
    const filas = await listForzaTrackingResumen(2);
    expect(filas.map((f) => f.guide_number)).toEqual(["FD1"]);
    expect(filas[0]).not.toHaveProperty("events");
    expect(base.consultas.every((c) => c.filtros.some(([op, col, v]) => op === "eq" && col === "store_id" && v === 2))).toBe(true);
  });

  it("si la base falla, avisa en vez de devolver una lista a medias", async () => {
    base.error = { message: "timeout" };
    await expect(listMoovinTrackingResumen()).rejects.toThrow(/moovin_tracking: timeout/);
  });
});

describe("fecha de ingreso a Por preparar para el export", () => {
  it("devuelve la fecha de cada guia que ya tiene el evento", async () => {
    base.tablas.moovin_tracking = guiasMoovin(2300);
    const preparado = await leerPreparadoMoovin();

    const esperadas = guiasMoovin(2300).filter((_, i) => i % 3 !== 0);
    expect(Object.keys(preparado)).toHaveLength(esperadas.length);
    expect(preparado[id(1)]).toBe("2026-12-02T10:00:00Z");
    expect(preparado[id(0)]).toBeUndefined();
  });

  it("recorre la tabla de a una pagina, avanzando por la clave", async () => {
    base.tablas.moovin_tracking = guiasMoovin(2300);
    await leerPreparadoMoovin();

    // 2.300 guias = 3 paginas de 1.000, pedidas en serie.
    expect(base.consultas).toHaveLength(3);
    expect(base.consultas.map((c) => c.limite)).toEqual([1000, 1000, 1000]);
    expect(base.consultas[0].filtros).toEqual([]);
    expect(base.consultas[1].filtros).toEqual([["gt", "id_package", id(999)]]);
    expect(base.consultas[2].filtros).toEqual([["gt", "id_package", id(1999)]]);
    expect(base.consultas.every((c) => c.rango === null)).toBe(true);
  });

  it("si hay varios eventos de preparacion se queda con el mas antiguo", async () => {
    base.tablas.moovin_tracking = [
      {
        id_package: "A1",
        events: [
          { code: "PREPARE", date: "2026-12-05T10:00:00Z" },
          { code: "PREPARE", date: "2026-12-03T08:00:00Z" },
          { code: "PREPARE", date: null },
        ],
      },
      { id_package: "A2", events: null },
    ];
    expect(await leerPreparadoMoovin()).toEqual({ A1: "2026-12-03T08:00:00Z" });
  });

  it("Forza usa su evento Creado y filtra por tienda", async () => {
    base.tablas.forza_tracking = [
      { store_id: 2, guide_number: "FD1", events: [{ code: "CREADO", date: "2026-12-01T10:00:00Z" }, { code: "ENTREGADO", date: null }] },
      { store_id: 2, guide_number: "FD3", events: [{ code: "CREADO", date: null }] },
      { store_id: 6, guide_number: "FD2", events: [{ code: "CREADO", date: "2026-12-02T10:00:00Z" }] },
    ];
    expect(await leerPreparadoForza(2)).toEqual({ FD1: "2026-12-01T10:00:00Z" });
  });
});
