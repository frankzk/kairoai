// Los pedidos detrás de cada número de Productividad de despacho (Gestión).
//
// POR QUE ESTE TEST EXISTE: la lista sirve para auditar. Si no tiene los mismos
// pedidos que el número que se apretó (113 despachados de Sandra deben ser 113
// pedidos), la auditoría miente. La regla es una sola, la de la tabla.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { supabaseEnMemoria } from "./helpers/supabase-memoria";
import {
  CELDAS_DESPACHO,
  pedidosDeLaCelda,
  resumenDespacho,
  upsellsDeLaPersona,
  type AtribucionPedido,
  type CeldaDespacho,
  type PersonaDespacho,
} from "../lib/productividad-despacho";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDB: () => state.db }));
vi.mock("@/lib/stores", () => ({
  getRequiredStoreFromSearchParams: (sp: URLSearchParams) => (sp.get("store") === "mireva-cr" ? { id: 1, code: "mireva-cr" } : null),
}));

import { GET as pedidosRoute } from "../app/api/finance/productividad/pedidos/route";
import { listAtribucionDespacho } from "../lib/finance";
import { ListaPedidosDeCelda } from "../components/ProductividadDespachoPedidos";

const DESDE = "2026-12-01T06:00:00.000Z";
const HASTA = "2026-12-18T06:00:00.000Z";
const en = (dia: number, hora = 12) => new Date(Date.UTC(2026, 11, dia, hora)).toISOString();
const PERSONAS = ["Persona A", "Persona B", "persona  a", "Asistente Logístico", ""];
const ESTADOS = ["Entregado", "Devolución", "En ruta", "Novedad", "Cancelado"];
const MOTIVOS = ["Cliente no responde", "Duplicado", "Lista negra", null];

function sembrar() {
  const filas: Array<AtribucionPedido & { icomfly_order_id: string }> = [];
  for (let i = 0; i < 240; i++) {
    const quien = PERSONAS[i % PERSONAS.length];
    filas.push({
      icomfly_order_id: String(1000 + i),
      guide_final_at: i % 4 === 0 ? null : en(1 + (i % 20)), // algunos fuera del rango (días 18-20)
      confirmed_at: i % 3 === 0 ? en(2 + (i % 19)) : null,
      cancelled_at: i % 5 === 0 ? en(3 + (i % 15)) : null,
      guia_por: quien || null,
      confirmo_por: PERSONAS[(i + 1) % PERSONAS.length] || null,
      anulo_por: PERSONAS[(i + 2) % PERSONAS.length] || null,
      estado_actual: ESTADOS[i % ESTADOS.length],
      motivo_anulacion: MOTIVOS[i % MOTIVOS.length],
    });
  }
  return filas;
}

const UPSELLS = [
  { id: "u1", advisor_name: "Persona A", completed_at: en(5), original_id: "1001", original_name: "IC-W10", replacement_id: "5001", replacement_name: "IC-W11", canal: "whatsapp", expected: { total: 39800 } },
  { id: "u1", advisor_name: "Persona A", completed_at: en(5), original_id: "1001", original_name: "IC-W10", replacement_id: "5001", replacement_name: "IC-W11", canal: "whatsapp", expected: { total: 39800 } },
  { id: "u2", advisor_name: "persona a ", completed_at: en(9), original_id: "1002", original_name: "IC-W12", replacement_id: "5002", replacement_name: "IC-W13", canal: "llamada", expected: { total: 29900 } },
  { id: "u3", advisor_name: "Persona B", completed_at: en(25), original_id: "1003", original_name: "IC-W14", replacement_id: null, replacement_name: null, canal: null, expected: null },
];

function columna(p: PersonaDespacho, celda: CeldaDespacho): number {
  return celda === "excluidos" ? p.anuladosExcluidos : p[celda];
}

describe("la regla de cada número es la de la tabla", () => {
  it("cada persona y cada columna: la lista tiene tantos pedidos como el número", () => {
    const filas = sembrar();
    const resumen = resumenDespacho(filas, DESDE, HASTA, UPSELLS);
    expect(resumen.despachados).toBeGreaterThan(0);
    for (const p of resumen.personas) {
      for (const celda of CELDAS_DESPACHO) {
        const n = celda === "upsells"
          ? upsellsDeLaPersona(UPSELLS, DESDE, HASTA, p.nombre).length
          : pedidosDeLaCelda(filas, DESDE, HASTA, p.nombre, celda).length;
        expect([p.nombre, celda, n]).toEqual([p.nombre, celda, columna(p, celda)]);
      }
    }
  });

  it("mismo nombre con otras mayúsculas o espacios es la misma persona; los upsells repetidos cuentan una vez", () => {
    const ups = upsellsDeLaPersona(UPSELLS, DESDE, HASTA, "PERSONA A");
    expect(ups.map((u) => u.id)).toEqual(["u2", "u1"]); // el más reciente primero, u1 una sola vez
    expect(upsellsDeLaPersona(UPSELLS, DESDE, HASTA, "Persona B")).toHaveLength(0); // u3 fuera del rango
  });

  it("los anulados que cuentan y los que no cuentan no se mezclan", () => {
    const filas = sembrar();
    const anulados = pedidosDeLaCelda(filas, DESDE, HASTA, "Persona A", "anulados").map((x) => x.fila.motivo_anulacion);
    const excluidos = pedidosDeLaCelda(filas, DESDE, HASTA, "Persona A", "excluidos").map((x) => x.fila.motivo_anulacion);
    expect(anulados.every((m) => m !== "Duplicado" && m !== "Lista negra")).toBe(true);
    expect(excluidos.every((m) => m === "Duplicado" || m === "Lista negra")).toBe(true);
  });
});

describe("GET /api/finance/productividad/pedidos", () => {
  beforeEach(() => {
    const filas = sembrar();
    state.db = supabaseEnMemoria({
      icomfly_orders: filas.map((f) => ({
        store_id: 1,
        icomfly_order_id: f.icomfly_order_id,
        guide_final_at: f.guide_final_at,
        confirmed_at: f.confirmed_at,
        cancelled_at: f.cancelled_at,
        cancellation_reason: f.motivo_anulacion,
        status: f.estado_actual,
        tracking_number: `G-${f.icomfly_order_id}`,
        raw_attribution: { genero_guia: { name: f.guia_por }, confirmo: { name: f.confirmo_por }, cancelo: { name: f.anulo_por } },
      })),
      icomfly_order_payloads: [...filas.map((f) => f.icomfly_order_id), "5001", "5002"].map((id) => ({
        store_id: 1,
        icomfly_order_id: id,
        payload: {
          id, order_number: id, store_web_seq: null, status: "Confirmado", total: 19900, created_at: en(1),
          shipping_name: `Cliente ${id}`, shipping_phone: "50600000000",
          items: [{ product_name: "Producto X", quantity: 2 }],
        },
      })),
      order_upsell_replacements: UPSELLS.slice(1).map((u) => ({ ...u, store_id: 1 })),
    }).db;
  });

  const pedir = (q: Record<string, string>) =>
    pedidosRoute(new NextRequest(`https://kairo.test/api/finance/productividad/pedidos?${new URLSearchParams({ store: "mireva-cr", from: DESDE, to: HASTA, ...q })}`));

  it("devuelve los mismos pedidos que la tabla, con cliente, teléfono, guía y productos", async () => {
    const resumen = resumenDespacho(await listAtribucionDespacho(1, DESDE, HASTA), DESDE, HASTA);
    // "Persona A" y "persona  a" son la misma fila; se muestra el primer nombre que llegó.
    const a = resumen.personas.find((p) => p.nombre.toLowerCase() === "persona a")!;
    const res = await pedir({ persona: "Persona A", celda: "despachados" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(a.despachados);
    expect(body.pedidos).toHaveLength(a.despachados);
    expect(body.pedidos[0]).toMatchObject({ cliente: expect.stringMatching(/^Cliente \d+$/), telefono: "50600000000", total: 19900, productos: "2 × Producto X" });
    expect(body.pedidos[0].guia).toMatch(/^G-\d+$/);
    expect(body.pedidos[0].pedido).toMatch(/^IC-\d+$/);
  });

  it("los upsells muestran el pedido original, el nuevo y el cliente", async () => {
    const body = await (await pedir({ persona: "Persona A", celda: "upsells" })).json();
    expect(body.total).toBe(2); // u1 y u2: «persona a » es la misma persona
    expect(body.pedidos[0]).toMatchObject({ pedido: "IC-W13", cliente: "Cliente 5002", upsell: { original: "IC-W12", nuevo: "IC-W13", canal: "llamada", total: 29900 } });
  });

  it("rechaza tienda, columna, persona o periodo inválidos", async () => {
    expect((await pedir({ store: "otra", persona: "Persona A", celda: "despachados" })).status).toBe(400);
    expect((await pedir({ persona: "Persona A", celda: "todo" })).status).toBe(400);
    expect((await pedir({ persona: "", celda: "despachados" })).status).toBe(400);
    expect((await pedir({ persona: "Persona A", celda: "despachados", from: "2026-12-01" })).status).toBe(400);
  });
});

describe("la lista en pantalla", () => {
  it("muestra pedido, cliente, estado, guía y motivo, y avisa si el número cambió", () => {
    const html = renderToStaticMarkup(createElement(ListaPedidosDeCelda, {
      data: {
        total: 1, max: 500,
        pedidos: [{ icomfly_order_id: "1", pedido: "IC-W1871", cliente: "Persona C", telefono: "50400000000", total: 2220, productos: "3 × Shorts",
          estado: "Cancelado", guia: "G-1", fecha: en(5), motivo: "Duplicado", creado: en(4) }],
      },
      esperado: 2, celda: "excluidos", timeZone: "America/Costa_Rica", moneda: "L", onAbrir: () => {},
    }));
    expect(html).toContain("IC-W1871");
    expect(html).toContain("Persona C");
    expect(html).toContain("Guía G-1");
    expect(html).toContain("Duplicado");
    expect(html).toMatch(/L2.220/);
    expect(html).toContain("La tabla decía 2 y ahora hay 1");
  });
});
