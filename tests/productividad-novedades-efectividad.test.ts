// Novedades › Productividad: la columna "Efectividad" (como terminaron las
// novedades que cada persona reprogramo o dio por resueltas).
//
// POR QUE ESTE TEST EXISTE: el dueño compara a las personas con este %. Si la
// columna y el resumen de la lista de esa persona ("De las N que reprogramó o
// dio por resueltas: X entregadas…") usan otra regla, otra tienda u otro
// periodo, los dos numeros no coinciden y nadie confia en ninguno. Y con 1 de
// 1 cerrada nadie puede quedar primera con 100 %.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import type { Identidad } from "../lib/auth";
import { supabaseEnMemoria } from "./helpers/supabase-memoria";
import {
  conteoEfectividad,
  esResolucionPositiva,
  explicacionEfectividad,
  MIN_CERRADAS_EFECTIVIDAD,
  novedadesDePersona,
  ordenarPorEfectividad,
  resumenNovedades,
  tasaEfectividad,
  textoEfectividad,
  type AccionNovedad,
  type ConteoResultados,
} from "../lib/productividad-novedades";

const state = vi.hoisted(() => ({ yo: null as Identidad | null, db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDB: () => state.db }));
vi.mock("@/lib/identidad", () => ({ identidadActual: () => state.yo }));
vi.mock("@/lib/stores", () => ({
  getRequiredStoreFromSearchParams: (sp: URLSearchParams) => {
    const code = sp.get("store") || "";
    if (!state.yo?.tiendas.includes(code)) return null;
    return code === "mireva-cr" ? { id: 1, code } : code === "mireva-hn" ? { id: 2, code } : null;
  },
}));

import { listAccionesNovedades } from "../lib/incidents";
import { GET as productividad } from "../app/api/incidents/productividad/route";
import { GET as listaDeNovedades } from "../app/api/incidents/productividad/novedades/route";
import { CeldaEfectividad, ordenarPersonas } from "../components/ProductividadNovedades";

// "Hoy" 28/11/2026 en Costa Rica: [06:00Z del 28, 06:00Z del 29).
const FROM = "2026-11-28T06:00:00.000Z";
const TO = "2026-11-29T06:00:00.000Z";
const en = (min: number) => new Date(Date.parse(FROM) + min * 60_000).toISOString();

function sembrar() {
  const incidents: Array<Record<string, unknown>> = [];
  const incident_events: Array<Record<string, unknown>> = [];
  const novedad = (id: number, last_tracking_group: string, extra: Record<string, unknown> = {}) =>
    incidents.push({ id, store_id: 1, status: "reprogramada", last_tracking_group, order_name: `MV${id}`, ...extra });
  let eid = 0;
  const accion = (incident_id: number, created_at: string, nombre: string | null, kind: string, to_status = "") =>
    incident_events.push({
      id: ++eid, incident_id, kind, from_status: "", to_status, created_at,
      metadata: nombre === null ? {} : { actor: { id: 4, nombre, staff_id: 12 } },
    });

  // Leny en Costa Rica.
  for (const [id, g] of [[1, "delivered"], [2, "delivered"], [3, "delivered"], [4, "returned"], [5, "not_delivered"], [6, "in_progress"], [7, "cancelled"]] as const) {
    novedad(id, g);
    accion(id, en(10 + id), "Leny Mora", "llamada");
    accion(id, en(20 + id), "Leny Mora", "reprogramada");
  }
  accion(1, en(300), " leny  MORA ", "reprogramada"); // dos veces la misma novedad: cuenta una
  novedad(8, "delivered", { status: "resuelta" });
  accion(8, en(40), "Leny Mora", "estado_cambiado", "resuelta"); // la dio por resuelta a mano: cuenta
  novedad(9, "delivered");
  accion(9, en(41), "Leny Mora", "estado_cambiado", "reprogramada"); // cuenta
  novedad(10, "delivered", { status: "pendiente" });
  accion(10, en(42), "Leny Mora", "estado_cambiado", "pendiente"); // trabajada, pero no resuelta
  novedad(11, "returned", { status: "descartada" });
  accion(11, en(43), "Leny Mora", "reprogramada"); // hoy descartada: no entra
  novedad(12, "delivered");
  accion(12, en(44), "Leny Mora", "llamada");
  accion(12, TO, "Leny Mora", "reprogramada"); // borde de arriba: no cuenta
  novedad(13, "delivered");
  accion(13, "2026-11-28T05:59:59.000Z", "Leny Mora", "reprogramada"); // la reprogramo ayer...
  accion(13, en(45), "Leny Mora", "llamada"); // ...hoy solo llamo: no es resuelta de hoy
  novedad(14, "delivered");
  accion(14, FROM, "Leny Mora", "reprogramada"); // borde de abajo: cuenta
  novedad(15, "delivered");
  accion(15, en(46), null, "estado_cambiado", "resuelta"); // el courier (sin persona): de nadie

  // Jeanny: comparte la 1 con Leny; solo 2 cerradas -> sin %.
  novedad(16, "returned");
  novedad(17, "failed");
  for (const id of [1, 16, 17]) accion(id, en(100 + id), "Jeanny Linares", "reprogramada");

  // Honduras: Leny reprogramo una; no cuenta en Costa Rica.
  incidents.push({ id: 900, store_id: 2, status: "reprogramada", last_tracking_group: "returned", order_name: "HN900" });
  accion(900, en(50), "Leny Mora", "reprogramada");
  return { incidents, incident_events };
}

let mem: ReturnType<typeof supabaseEnMemoria>;
const LOGISTICA: Identidad = { id: 7, nombre: "Lucía", staffId: null, tiendas: ["mireva-cr", "mireva-hn"], permisos: ["novedades"] };
const tabla = async (store = "mireva-cr") =>
  (await productividad(new NextRequest(`https://kairo.test/api/incidents/productividad?store=${store}&from=2026-11-28&to=2026-11-28`))).json();
const lista = async (q: Record<string, string>) =>
  (await listaDeNovedades(new NextRequest(`https://kairo.test/api/incidents/productividad/novedades?${new URLSearchParams(q)}`))).json();

beforeEach(() => {
  mem = supabaseEnMemoria(sembrar());
  state.db = mem.db;
  state.yo = LOGISTICA;
});

const conteo = (entregado: number, devuelto: number, abierto = 0): ConteoResultados => ({
  total: entregado + devuelto + abierto, entregado, devuelto, abierto,
});

describe("la regla", () => {
  it("resolución positiva: reprogramar, o pasarla a mano a resuelta o reprogramada", () => {
    expect(esResolucionPositiva({ kind: "reprogramada" })).toBe(true);
    expect(esResolucionPositiva({ kind: "estado_cambiado", to_status: "resuelta" })).toBe(true);
    expect(esResolucionPositiva({ kind: "estado_cambiado", to_status: "reprogramada" })).toBe(true);
    expect(esResolucionPositiva({ kind: "estado_cambiado", to_status: "pendiente" })).toBe(false);
    expect(esResolucionPositiva({ kind: "estado_cambiado", to_status: "descartada" })).toBe(false);
    expect(esResolucionPositiva({ kind: "estado_cambiado" })).toBe(false);
    for (const kind of ["llamada", "nota", "descartada", "accion_rts", "no_llamar"]) expect(esResolucionPositiva({ kind, to_status: "resuelta" })).toBe(false);
  });

  it("efectividad = entregadas / cerradas; las abiertas aparte; las descartadas de hoy no entran", () => {
    const c = conteoEfectividad([
      { group: "delivered" }, { group: "delivered" }, { group: "returned" }, { group: "cancelled" }, { group: "not_delivered" },
      { group: "in_progress" }, { group: "" }, { group: "returned", status: "descartada" },
    ]);
    expect(c).toEqual({ total: 7, entregado: 2, devuelto: 3, abierto: 2 });
    expect(tasaEfectividad(c)).toBeCloseTo(0.4);
    expect(textoEfectividad(c)).toBe("40%");
  });

  it("muestra chica: con menos de 5 cerradas no hay %, aunque sea 1 de 1", () => {
    expect(MIN_CERRADAS_EFECTIVIDAD).toBe(5);
    expect(tasaEfectividad(conteo(1, 0, 30))).toBeNull();
    expect(textoEfectividad(conteo(4, 0))).toBe("—");
    expect(tasaEfectividad(conteo(4, 1))).toBeCloseTo(0.8);
    expect(explicacionEfectividad(conteo(1, 1, 1), "Jeanny")).toContain("Muy pocas cerradas");
    expect(explicacionEfectividad(conteo(203, 297, 87), "Baddy")).toBe(
      "Baddy: de 587 que reprogramó o dio por resueltas, 203 entregadas de 500 cerradas; 87 siguen abiertas. Efectividad 41%."
    );
  });

  it("ordenar por Efectividad: las de muestra chica siempre al final, en los dos sentidos", () => {
    const filas = [
      { n: "chica", c: conteo(1, 0) },
      { n: "41", c: conteo(203, 297, 87) },
      { n: "36", c: conteo(230, 409) },
      { n: "nada", c: conteo(0, 0) },
      { n: "40", c: conteo(84, 128) },
    ];
    expect(ordenarPorEfectividad(filas, (f) => f.c, "desc").map((f) => f.n)).toEqual(["41", "40", "36", "chica", "nada"]);
    expect(ordenarPorEfectividad(filas, (f) => f.c, "asc").map((f) => f.n)).toEqual(["36", "40", "41", "chica", "nada"]);
  });
});

describe("de punta a punta con la base en memoria", () => {
  it("la columna: periodo por fecha de la accion, resultado de hoy, cada novedad una vez", async () => {
    const t = await tabla();
    const leny = t.personas.find((p: { nombre: string }) => p.nombre === "Leny Mora");
    const jeanny = t.personas.find((p: { nombre: string }) => p.nombre === "Jeanny Linares");
    // 1,2,3,8,9,14 entregadas · 4,5,7 devueltas (devuelto, no entregado, anulado) · 6 en camino.
    expect(leny.efectividad).toEqual({ total: 10, entregado: 6, devuelto: 3, abierto: 1 });
    expect(textoEfectividad(leny.efectividad)).toBe("67%");
    expect(jeanny.efectividad).toEqual({ total: 3, entregado: 1, devuelto: 1, abierto: 1 });
    expect(tasaEfectividad(jeanny.efectividad)).toBeNull();
    // Equipo: la 1 la resolvieron las dos y cuenta una vez.
    expect(t.efectividad).toEqual({ total: 12, entregado: 6, devuelto: 4, abierto: 2 });
  });

  it("columna == resumen de la lista de la persona (\"De las N que reprogramó o dio por resueltas\")", async () => {
    const t = await tabla();
    for (const p of t.personas) {
      const body = await lista({ store: "mireva-cr", persona: p.nombre, from: t.from, to: t.to });
      expect(body.resultados.resueltas).toEqual(p.efectividad);
      // Y lo mismo si se calcula con las fichas que trae la lista.
      const deFichas = body.novedades.filter((n: { resolvio: boolean; incident: { status: string } }) => n.resolvio && n.incident.status !== "descartada");
      expect(deFichas).toHaveLength(p.efectividad.total);
    }
  });

  it("con mas de 500 novedades el resumen de la lista sigue siendo el de la columna (no solo las 500 con ficha)", async () => {
    const s = sembrar();
    for (let i = 0; i < 520; i++) {
      s.incidents.push({ id: 2000 + i, store_id: 1, status: "reprogramada", last_tracking_group: i % 4 ? "delivered" : "returned" });
      s.incident_events.push({ id: 90_000 + i, incident_id: 2000 + i, kind: "reprogramada", to_status: "", created_at: en(i), metadata: { actor: { nombre: "Ana Ruiz" } } });
    }
    mem = supabaseEnMemoria(s);
    state.db = mem.db;
    const t = await tabla();
    const ana = t.personas.find((p: { nombre: string }) => p.nombre === "Ana Ruiz");
    expect(ana.efectividad).toEqual({ total: 520, entregado: 390, devuelto: 130, abierto: 0 });
    const body = await lista({ store: "mireva-cr", persona: "Ana Ruiz", from: t.from, to: t.to });
    expect(body.novedades).toHaveLength(500);
    expect(body.resultados.resueltas).toEqual(ana.efectividad);
  });

  it("cada tienda lo suyo: lo de Honduras no entra en Costa Rica y al reves", async () => {
    const hn = await tabla("mireva-hn");
    expect(hn.personas).toHaveLength(1);
    expect(hn.personas[0].efectividad).toEqual({ total: 1, entregado: 0, devuelto: 1, abierto: 0 });
    const cr = await tabla();
    expect(cr.efectividad.total).toBe(12); // sin la 900
  });

  it("sin consultas nuevas: la tabla sigue leyendo solo incident_events (la novedad viene unida en la misma lectura)", async () => {
    await tabla();
    expect(mem.consultas.every((c) => c.tabla === "incident_events")).toBe(true);
    expect(mem.consultas).toHaveLength(1);
  });

  it("puro == base: resumenNovedades y novedadesDePersona dan lo mismo sobre las mismas acciones", async () => {
    const acciones: AccionNovedad[] = await listAccionesNovedades(1, FROM, TO);
    const r = resumenNovedades(acciones, FROM, TO);
    for (const p of r.personas) expect(novedadesDePersona(acciones, p.nombre, FROM, TO).resultados.resueltas).toEqual(p.efectividad);
  });
});

describe("la celda", () => {
  it("muestra %, entregadas/cerradas y abiertas aparte, con la frase entera para lectores de pantalla", () => {
    const html = renderToStaticMarkup(createElement(CeldaEfectividad, { conteo: conteo(203, 297, 87), quien: "Baddy" }));
    expect(html).toContain(">41%<");
    expect(html).toContain(">203/500<");
    expect(html).toContain("+87 abiertas");
    expect(html).toContain('class="sr-only">Baddy: de 587 que reprogramó');
    expect(html).toContain("width:41%");
  });

  it("con muestra chica: sin % ni barra, solo cuántas cerraron", () => {
    const html = renderToStaticMarkup(createElement(CeldaEfectividad, { conteo: conteo(1, 1, 1), quien: "Jeanny" }));
    expect(html).not.toMatch(/\d%</);
    expect(html).not.toContain("width:");
    expect(html).toContain("2 cerradas");
    expect(html).toContain("+1 abierta");
    expect(renderToStaticMarkup(createElement(CeldaEfectividad, { conteo: conteo(0, 0), quien: "X" }))).toContain(">—<");
  });

  it("la tabla se ordena por Novedades (como venía) o por Efectividad", () => {
    const p = (nombre: string, novedades: number, efectividad: ConteoResultados) => ({
      nombre, novedades, acciones: novedades, llamadas: 0, reprogramadas: 0, notas: 0, otras: 0, porDia: {}, efectividad,
    });
    const personas = [p("Leny", 900, conteo(230, 409)), p("Baddy", 700, conteo(203, 297)), p("Nueva", 5, conteo(1, 0))];
    expect(ordenarPersonas(personas, { col: "novedades", dir: "desc" }).map((x) => x.nombre)).toEqual(["Leny", "Baddy", "Nueva"]);
    expect(ordenarPersonas(personas, { col: "efectividad", dir: "desc" }).map((x) => x.nombre)).toEqual(["Baddy", "Leny", "Nueva"]);
    expect(ordenarPersonas(personas, { col: "efectividad", dir: "asc" }).map((x) => x.nombre)).toEqual(["Leny", "Baddy", "Nueva"]);
  });
});
