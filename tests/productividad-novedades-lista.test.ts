// Novedades › Productividad: el numero de "Novedades" de una persona abre la
// lista de esas novedades.
//
// POR QUE ESTE TEST EXISTE: el dueño mira el numero y abre la lista para ver
// que hizo cada persona y como termino cada envio. Si la lista usa otra regla
// que la tabla (otra tienda, otro periodo, otro criterio de "quien"), el
// numero y la lista no coinciden y nadie confia en ninguno de los dos.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Identidad } from "../lib/auth";
import { supabaseEnMemoria } from "./helpers/supabase-memoria";
import {
  accionCuenta,
  clavePersona,
  etiquetaVerNovedades,
  novedadesDePersona,
  patronPersona,
  resultadoEntrega,
  resumenNovedades,
  resumenResultados,
  resumenTiposNovedad,
  type AccionNovedad,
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

import { getNovedadesDePersona, listAccionesNovedades } from "../lib/incidents";
import { GET as productividad } from "../app/api/incidents/productividad/route";
import { GET as listaDeNovedades } from "../app/api/incidents/productividad/novedades/route";

// "Hoy" 28/11/2026 en Costa Rica: [06:00Z del 28, 06:00Z del 29).
const FROM = "2026-11-28T06:00:00.000Z";
const TO = "2026-11-29T06:00:00.000Z";
const en = (min: number) => new Date(Date.parse(FROM) + min * 60_000).toISOString();
const KINDS = ["llamada", "llamada", "reprogramada", "nota", "estado_cambiado"];
const GROUPS = ["delivered", "returned", "in_progress", "failed", ""];

function sembrar() {
  const incidents: Array<Record<string, unknown>> = [];
  const incident_events: Array<Record<string, unknown>> = [];
  const novedad = (id: number, store_id = 1, extra: Record<string, unknown> = {}) =>
    incidents.push({
      id, store_id, incident_key: `k${id}`, source: "moovin", order_name: `MV${1000 + id}`, guide_number: `G${id}`,
      shopify_order_id: "", customer_name: `Cliente ${id}`, customer_phone: "50688887777", courier: "Moovin",
      cod_amount: 15000, category: "cliente_no_responde", status: id % 3 ? "reprogramada" : "pendiente",
      detail: "", notes: "", reprogramada_para: id % 3 ? "2026-11-30" : null, reprogramada_at: null,
      intentos_llamada: 1, ultimo_intento_at: null, last_tracking_status: "", last_tracking_group: GROUPS[id % GROUPS.length],
      manual_override: true, created_at: FROM, updated_at: FROM, ...extra,
    });
  let eid = 0;
  const accion = (incident_id: number, created_at: string, nombre: string | null, kind = "llamada") =>
    incident_events.push({
      id: ++eid, incident_id, kind, from_status: "", to_status: "", message: "texto", result: "ok", created_at,
      metadata: nombre === null ? {} : { actor: { id: 4, nombre, staff_id: 12 }, resultado: "contesto" },
    });
  for (let id = 1; id <= 60; id++) novedad(id);
  novedad(900, 2, { order_name: "HN900", courier: "Forza" });
  // Leny: 1.200 acciones sobre 40 novedades (mas de una pagina de PostgREST),
  // con su nombre escrito de varias formas (la tabla las junta).
  for (let i = 0; i < 1200; i++) accion(1 + (i % 40), en(10 + (i % 1000)), i % 7 === 3 ? " leny  MORA " : "Leny Mora", KINDS[i % KINDS.length]);
  accion(41, FROM, "Leny Mora"); // justo en el borde de abajo: cuenta
  accion(42, TO, "Leny Mora"); // justo en el borde de arriba: NO cuenta
  accion(43, "2026-11-28T05:59:59.000Z", "Leny Mora"); // el dia anterior: NO cuenta
  accion(900, en(30), "Leny Mora", "reprogramada"); // otra tienda: NO cuenta en Costa Rica
  accion(44, en(40), "Leny Morales"); // otra persona: pasa el filtro de la base, no la regla
  accion(45, en(41), "Leny_Mora"); // "_" no es comodin: otra persona
  // Jeanny comparte novedades con Leny; su numero es solo de ella.
  for (let i = 0; i < 8; i++) accion(i < 6 ? 1 + (i % 3) : 50, en(200 + i), "Jeanny Linares", "nota");
  // El sistema (deteccion, courier): sin persona, no cuenta para nadie.
  accion(55, en(60), null, "detectada");
  // Una accion sobre una novedad borrada: ni la tabla ni la lista la ven.
  accion(9999, en(70), "Leny Mora");
  return { incidents, incident_events };
}

let mem: ReturnType<typeof supabaseEnMemoria>;
const LOGISTICA: Identidad = { id: 7, nombre: "Lucía", staffId: null, tiendas: ["mireva-cr"], permisos: ["novedades", "pedidos"] };
const lista = (q: Record<string, string>) =>
  listaDeNovedades(new NextRequest(`https://kairo.test/api/incidents/productividad/novedades?${new URLSearchParams(q)}`));
const base = { store: "mireva-cr", from: FROM, to: TO };

beforeEach(() => {
  mem = supabaseEnMemoria(sembrar());
  state.db = mem.db;
  state.yo = LOGISTICA;
});

const accion = (over: Partial<AccionNovedad> = {}): AccionNovedad => ({
  incident_id: 1, kind: "llamada", created_at: "2026-11-28T15:00:00.000Z", actor: "Leny Mora", ...over,
});

describe("la regla de la columna Novedades (una sola, para la tabla y la lista)", () => {
  it("misma persona con otras mayusculas o espacios; sin persona o fuera del periodo no cuenta", () => {
    expect(clavePersona("  leny   MORA ")).toBe("leny mora");
    const d = Date.parse(FROM);
    const h = Date.parse(TO);
    expect(accionCuenta(accion({ created_at: FROM }), d, h)).toBe(true);
    expect(accionCuenta(accion({ created_at: TO }), d, h)).toBe(false);
    expect(accionCuenta(accion({ actor: "  " }), d, h)).toBe(false);
    expect(accionCuenta(accion({ actor: null }), d, h)).toBe(false);
    expect(accionCuenta(accion({ created_at: "no es fecha" }), d, h)).toBe(false);
  });

  it("la lista de una persona tiene tantas novedades como su numero en la tabla", () => {
    const acciones = [
      accion({ incident_id: 1, kind: "llamada", created_at: "2026-11-28T14:00:00.000Z" }),
      accion({ incident_id: 1, kind: "reprogramada", created_at: "2026-11-28T16:00:00.000Z", actor: "leny mora" }),
      accion({ incident_id: 2, kind: "nota", created_at: "2026-11-28T15:00:00.000Z" }),
      accion({ incident_id: 2, kind: "llamada", actor: "Jeanny" }),
      accion({ incident_id: 3, created_at: TO }),
      accion({ incident_id: 4, actor: null, kind: "detectada" }),
    ];
    const tabla = resumenNovedades(acciones, FROM, TO);
    for (const p of tabla.personas) {
      const r = novedadesDePersona(acciones, p.nombre, FROM, TO);
      expect(r.novedades).toHaveLength(p.novedades);
      expect(r.acciones).toBe(p.acciones);
    }
    const leny = novedadesDePersona(acciones, "Leny Mora", FROM, TO);
    expect(leny.novedades.map((n) => n.incident_id)).toEqual([1, 2]); // la de accion mas reciente primero
    expect(leny.novedades[0]).toMatchObject({
      acciones: 2, primera: "2026-11-28T14:00:00.000Z", ultima: "2026-11-28T16:00:00.000Z", tipos: { llamada: 1, reprogramada: 1 },
    });
    expect(novedadesDePersona(acciones, "  ", FROM, TO).novedades).toEqual([]);
  });

  it("el filtro previo de la base deja pasar todas las formas del nombre y escapa los comodines", () => {
    expect(patronPersona(" Leny   Mora ")).toBe("%Leny%Mora%");
    expect(patronPersona("50%_off\\")).toBe("%50\\%\\_off\\\\%");
  });

  it("lo que hizo: en palabras y en el orden de la tabla", () => {
    expect(resumenTiposNovedad({ nota: 1, llamada: 2, reprogramada: 1 })).toBe("2 llamadas · 1 reprogramación · 1 nota");
    expect(resumenTiposNovedad({ accion_rts: 1, descartada: 2, estado_cambiado: 1, raro: 1 })).toBe("2 descartes · 1 RTS · 1 cambio de estado · 1 raro");
    expect(etiquetaVerNovedades(32, "Leny")).toBe("Ver las 32 novedades que gestionó Leny");
    expect(etiquetaVerNovedades(1, "Leny")).toBe("Ver la novedad que gestionó Leny");
  });
});

describe("cómo terminó el envío", () => {
  it("usa el último tracking de la novedad con las palabras de Kairo", () => {
    expect(resultadoEntrega("delivered")).toEqual({ clave: "entregado", label: "Entregado" });
    expect(resultadoEntrega("returned")).toEqual({ clave: "devuelto", label: "Devuelto" });
    expect(resultadoEntrega("not_delivered")).toEqual({ clave: "devuelto", label: "No entregado" });
    expect(resultadoEntrega("cancelled").clave).toBe("devuelto");
    expect(resultadoEntrega("in_progress")).toEqual({ clave: "abierto", label: "En camino" });
    expect(resultadoEntrega("failed")).toEqual({ clave: "abierto", label: "Intento fallido" });
    expect(resultadoEntrega("")).toEqual({ clave: "abierto", label: "Sin tracking" });
    expect(resultadoEntrega(null).clave).toBe("abierto");
  });

  it("resume entregadas / devueltas / abiertas, y lo mismo de las que resolvió (sin las descartadas)", () => {
    const r = resumenResultados([
      { group: "delivered", resolvio: true },
      { group: "delivered", resolvio: false },
      { group: "returned", resolvio: true },
      { group: "in_progress", resolvio: true },
      { group: "", resolvio: false },
      { group: "returned", status: "descartada", resolvio: true },
    ]);
    expect(r.todas).toEqual({ total: 6, entregado: 2, devuelto: 2, abierto: 2 });
    expect(r.resueltas).toEqual({ total: 3, entregado: 1, devuelto: 1, abierto: 1 });
  });
});

describe("conteo de la tabla == lista de la persona, de punta a punta con la base en memoria", () => {
  it("con paginas, bordes del periodo, otra tienda, nombres parecidos y novedades compartidas", async () => {
    const tabla = resumenNovedades(await listAccionesNovedades(1, FROM, TO), FROM, TO);
    const porNombre = new Map(tabla.personas.map((p) => [p.nombre, p]));
    expect(porNombre.get("Leny Mora")?.novedades).toBe(41); // 1..40 + la del borde de abajo
    expect(porNombre.get("Jeanny Linares")?.novedades).toBe(4);
    expect(porNombre.get("Leny Morales")?.novedades).toBe(1);
    expect(porNombre.get("Leny_Mora")?.novedades).toBe(1);
    for (const p of tabla.personas) {
      const r = await getNovedadesDePersona(1, p.nombre, FROM, TO);
      expect(r.total).toBe(p.novedades);
      expect(r.novedades).toHaveLength(p.novedades);
      expect(r.acciones).toBe(p.acciones);
      expect(new Set(r.novedades.map((n) => n.incident_id)).size).toBe(p.novedades);
      expect(r.incompleto).toBe(false);
    }
    const leny = await getNovedadesDePersona(1, "Leny Mora", FROM, TO);
    const ids = leny.novedades.map((n) => n.incident_id);
    expect(ids).toContain(41);
    for (const fuera of [42, 43, 44, 45, 900, 9999]) expect(ids).not.toContain(fuera);
    expect(leny.novedades.every((n) => n.incident && n.incident.store_id === 1)).toBe(true);
  });

  it("consultas acotadas: el filtro de la tabla + su nombre, de la mas reciente, por paginas; fichas por id y tienda en tandas", async () => {
    await getNovedadesDePersona(1, "Leny Mora", FROM, TO);
    const acciones = mem.consultas.filter((c) => c.tabla === "incident_events");
    expect(acciones).toHaveLength(2); // 1.200 acciones suyas: dos paginas
    for (const c of acciones) {
      expect(c.ops).toEqual(expect.arrayContaining([
        ["select", "incident_id, kind, to_status, created_at, actor:metadata->actor->>nombre, incidents!inner(store_id, status, last_tracking_group)"],
        ["eq", "incidents.store_id", 1], ["gte", "created_at", FROM], ["lt", "created_at", TO],
        ["not", "metadata->actor->>nombre", "is", null], ["ilike", "metadata->actor->>nombre", "%Leny%Mora%"],
        ["order", "created_at", { ascending: false }],
      ]));
    }
    expect(acciones.map((c) => c.ops.find((o) => o[0] === "range"))).toEqual([["range", 0, 999], ["range", 1000, 1999]]);
    const fichas = mem.consultas.filter((c) => c.tabla === "incidents");
    expect(fichas).toHaveLength(1); // 41 novedades: una tanda
    for (const c of fichas) {
      expect(c.ops).toContainEqual(["eq", "store_id", 1]);
      expect((c.ops.find((o) => o[0] === "in")?.[2] as unknown[]).length).toBeLessThanOrEqual(125);
      expect(String(c.ops.find((o) => o[0] === "select")?.[1])).not.toBe("*");
    }
  });

  it("con mas de 500 novedades trae la ficha de las 500 mas recientes, pero el total sigue siendo el de la tabla", async () => {
    const t = sembrar();
    for (let i = 0; i < 520; i++) {
      t.incidents.push({ ...t.incidents[0], id: 2000 + i, order_name: `X${i}` });
      t.incident_events.push({ id: 50_000 + i, incident_id: 2000 + i, kind: "llamada", created_at: en(i), metadata: { actor: { nombre: "Ana Ruiz" } } });
    }
    mem = supabaseEnMemoria(t);
    state.db = mem.db;
    const tabla = resumenNovedades(await listAccionesNovedades(1, FROM, TO), FROM, TO);
    const r = await getNovedadesDePersona(1, "Ana Ruiz", FROM, TO);
    expect(r.total).toBe(tabla.personas.find((p) => p.nombre === "Ana Ruiz")?.novedades);
    expect(r.total).toBe(520);
    expect(r.novedades).toHaveLength(500);
    expect(r.novedades[0].incident_id).toBe(2519); // la mas reciente primero
    expect(r.novedades.every((n) => n.incident)).toBe(true);
    expect(mem.consultas.filter((c) => c.tabla === "incidents")).toHaveLength(4); // 500 en tandas de 125
  });
});

describe("GET /api/incidents/productividad/novedades", () => {
  it("cada numero de la tabla abre una lista del mismo largo, con el periodo exacto que devolvio la tabla", async () => {
    const res = await productividad(new NextRequest("https://kairo.test/api/incidents/productividad?store=mireva-cr&from=2026-11-28&to=2026-11-28"));
    const tabla = await res.json();
    expect(tabla.from).toBe(FROM);
    expect(tabla.to).toBe(TO);
    // Leny Mora, Jeanny y las dos personas de nombre parecido (cada una su fila).
    expect(tabla.personas.length).toBe(4);
    for (const p of tabla.personas) {
      const r = await lista({ store: "mireva-cr", persona: p.nombre, from: tabla.from, to: tabla.to });
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("private, no-store");
      const body = await r.json();
      expect(body.total).toBe(p.novedades);
      expect(body.novedades).toHaveLength(p.novedades);
    }
  });

  it("devuelve cada novedad con lo que muestra la fila y lo que necesita el detalle para abrirse", async () => {
    const body = await (await lista({ ...base, persona: "Leny Mora" })).json();
    const una = body.novedades.find((n: { incident_id: number }) => n.incident_id === 1);
    expect(una.incident).toMatchObject({
      id: 1, store_id: 1, order_name: "MV1001", guide_number: "G1", customer_name: "Cliente 1", customer_phone: "50688887777",
      courier: "Moovin", status: "reprogramada", reprogramada_para: "2026-11-30", last_tracking_group: "returned",
    });
    expect(una.tipos).toEqual(expect.objectContaining({ llamada: expect.any(Number) }));
    expect(una.primera <= una.ultima).toBe(true);
  });

  it("exige sesion, Novedades, tienda permitida, persona y periodo validos; sin tocar la base si algo falta", async () => {
    state.yo = null;
    expect((await lista({ ...base, persona: "Leny Mora" })).status).toBe(401);
    state.yo = { ...LOGISTICA, permisos: ["leads"] };
    expect((await lista({ ...base, persona: "Leny Mora" })).status).toBe(403);
    state.yo = LOGISTICA;
    expect((await lista({ ...base, store: "mireva-hn", persona: "Leny Mora" })).status).toBe(400);
    expect((await lista({ ...base })).status).toBe(400);
    expect((await lista({ ...base, persona: "   " })).status).toBe(400);
    expect((await lista({ ...base, persona: "x".repeat(121) })).status).toBe(400);
    expect((await lista({ ...base, persona: "Leny Mora", from: TO, to: FROM })).status).toBe(400);
    expect((await lista({ ...base, persona: "Leny Mora", from: "2026-11-28" })).status).toBe(400);
    expect((await lista({ ...base, persona: "Leny Mora", from: "2024-01-01T06:00:00.000Z" })).status).toBe(400);
    expect(mem.consultas).toHaveLength(0);
  });

  it("permisos de la tabla: quien ve la tabla (Novedades) ve la lista de cualquiera de sus filas", async () => {
    // La tabla de Novedades no separa supervision: la ve entera quien tiene
    // "novedades" (tests/productividad-novedades.test.ts). La lista igual.
    const r = await lista({ ...base, persona: "Jeanny Linares" });
    expect(r.status).toBe(200);
    expect((await r.json()).total).toBe(4);
  });

  it("la tienda manda: la misma persona en Honduras ve solo lo de Honduras", async () => {
    state.yo = { ...LOGISTICA, tiendas: ["mireva-cr", "mireva-hn"] };
    const body = await (await lista({ ...base, store: "mireva-hn", persona: "Leny Mora" })).json();
    expect(body.total).toBe(1);
    expect(body.novedades[0]).toMatchObject({ incident_id: 900, incident: { store_id: 2, order_name: "HN900" } });
    expect(mem.consultas.filter((c) => c.tabla === "incidents").every((c) => c.ops.some((o) => o[0] === "eq" && o[1] === "store_id" && o[2] === 2))).toBe(true);
  });
});
