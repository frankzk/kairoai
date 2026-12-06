import { beforeEach, describe, expect, it, vi } from "vitest";

// Lectura de Marketing del origen de los leads, con una tabla en memoria.
type Row = Record<string, unknown>;
const mem = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], missing: false }));

function from() {
  const filters: Array<(r: Row) => boolean> = [];
  let window: [number, number] | null = null;
  let max: number | null = null;
  const q: Record<string, unknown> = {};
  const chain = (name: string, fn: (...a: never[]) => void) => {
    q[name] = (...args: never[]) => {
      fn(...args);
      return q;
    };
  };
  chain("select", () => {});
  chain("eq", (c: string, v: unknown) => filters.push((r) => r[c] === v));
  chain("gte", (c: string, v: string) => filters.push((r) => String(r[c]) >= v));
  chain("lt", (c: string, v: string) => filters.push((r) => String(r[c]) < v));
  chain("in", (c: string, v: unknown[]) => filters.push((r) => v.map(String).includes(String(r[c]))));
  chain("order", () => {});
  chain("range", (a: number, b: number) => (window = [a, b]));
  chain("limit", (n: number) => (max = n));
  q.then = (resolve: (v: unknown) => unknown) => {
    if (mem.missing) return Promise.resolve({ data: null, error: { code: "42P01" } }).then(resolve);
    let out = mem.rows.filter((r) => filters.every((f) => f(r)));
    if (window) out = out.slice(window[0], window[1] + 1);
    if (max != null) out = out.slice(0, max);
    return Promise.resolve({ data: out, error: null }).then(resolve);
  };
  return q;
}
vi.mock("../lib/db", () => ({ getDB: () => ({ from }) }));
vi.mock("@/lib/db", () => ({ getDB: () => ({ from }) }));

import { readLeadOrderOriginsByIds, readLeadOrderOriginsByRange } from "../lib/lead-order-origin-db";

const fila = (store: number, id: string, extra: Row = {}): Row => ({
  store_id: store,
  icomfly_order_id: id,
  order_created_at: "2026-12-05T15:00:00Z",
  has_referral: false,
  referral_received_at: null,
  lead_cart: false,
  first_message_kind: "libre",
  ...extra,
});
const rango = (store: number) => readLeadOrderOriginsByRange(store, "2026-12-01", "2026-12-07");

beforeEach(() => {
  mem.missing = false;
  mem.rows = [
    // Costa Rica: el conector entrega anuncios.
    fila(1, "101", { has_referral: true, referral_received_at: "2026-12-04T18:00:00Z" }),
    fila(1, "102", { lead_cart: true, first_message_kind: "ninguno" }),
    fila(1, "103"),
    fila(1, "104", { has_referral: null }), // la consulta falló: sin origen
    // Honduras: ni un contacto con anuncio (iComfly no lo entrega ahí).
    fila(2, "201"),
    fila(2, "202", { first_message_kind: "saludo_anuncio" }),
    fila(2, "203", { lead_cart: true }),
    fila(2, "204", { first_message_kind: "boton_web" }),
  ];
});

describe("lectura del origen de los leads", () => {
  it("con anuncios en la tienda, cada pedido revisado tiene su origen", async () => {
    expect(Object.fromEntries(await rango(1))).toEqual({ "101": "anuncio", "102": "web", "103": "sin_anuncio" });
    expect(Object.fromEntries(await readLeadOrderOriginsByIds(1, ["103", "104", "x"]))).toEqual({ "103": "sin_anuncio" });
  });

  it("en una tienda sin ningún anuncio por contacto, «sin anuncio» no se usa; la página web sí", async () => {
    // 201 y 202 quedan fuera del mapa: se ven "Leads · sin dato de anuncio".
    expect(Object.fromEntries(await rango(2))).toEqual({ "203": "web", "204": "web" });
    expect(Object.fromEntries(await readLeadOrderOriginsByIds(2, ["201", "203"]))).toEqual({ "203": "web" });
    // En cuanto la tienda tiene un contacto con anuncio, sus "sin anuncio" valen.
    mem.rows.push(fila(2, "205", { has_referral: true, referral_received_at: "2026-11-20T10:00:00Z", order_created_at: "2026-11-21T10:00:00Z" }));
    expect(Object.fromEntries(await rango(2))).toEqual({ "201": "sin_anuncio", "202": "sin_anuncio", "203": "web", "204": "web" });
  });

  it("sin la tabla devuelve vacío, sin fallar", async () => {
    mem.missing = true;
    expect((await rango(1)).size).toBe(0);
    expect((await readLeadOrderOriginsByIds(1, ["101"])).size).toBe(0);
  });
});
