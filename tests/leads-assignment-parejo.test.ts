// Reparto de leads parejo (23/12/2026).
//
// POR QUE ESTE TEST EXISTE: una asesora de Costa Rica recibio 14.681 leads de
// golpe por ser la unica activa a las 8:23, y como los nuevos iban a la de menor
// total, despues casi no recibia ninguno. Ademas, lo que una asesora habia
// trabajado quedaba a su nombre para siempre aunque no volviera.
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AsignacionDetalle, { frasesDeAsignacion } from "../components/AsignacionDetalle";
import {
  ASSIGNMENT_MAX_PER_ADVISOR_PER_RUN as TOPE,
  assignmentCounts,
  assignmentDetails,
  planLeadAssignment,
  receivedInWindow,
  type AssignmentAdvisor,
  type AssignmentKind,
  type AssignmentPlanInput,
  type PlanLead,
} from "../lib/leads-assignment";

const NOW = Date.parse("2026-12-23T18:00:00Z");
const HORA = 3_600_000;
const asesora = (userId: number, over: Partial<AssignmentAdvisor> = {}): AssignmentAdvisor => ({
  userId, name: `Persona ${userId}`, repartible: true, status: "active", lastSeenMs: NOW, ...over,
});
const ausente = (userId: number, horas: number) => asesora(userId, { status: "offline", lastSeenMs: NOW - horas * HORA });
const deX = (n: number, claimed_by: number | null, desde: number, extra: Partial<PlanLead> = {}): PlanLead[] =>
  Array.from({ length: n }, (_, i) => ({ id: desde + i, claimed_by, ...extra }));
const plan = (o: Partial<AssignmentPlanInput>) =>
  planLeadAssignment({ enabled: true, nowMs: NOW, advisors: [], leads: [], protectedIds: new Set(), ...o });
const recibio = (r: Record<number, Partial<Record<AssignmentKind, number>>>) =>
  new Map(Object.entries(r).map(([id, k]) => [Number(id), new Map(Object.entries(k) as Array<[AssignmentKind, number]>)]));

describe("tope por asesora y corrida", () => {
  it("la unica activa de la mañana no se lleva todo: el resto sigue con su dueña", () => {
    const p = plan({ advisors: [asesora(1), ausente(2, 14)], leads: deX(14_681, 2, 1) });
    expect(p.changes).toHaveLength(TOPE);
    expect(p.stats).toMatchObject({ liberados: TOPE, en_espera: 14_681 - TOPE, cargas: { 1: TOPE, 2: 14_681 - TOPE } });
  });

  it("los nuevos entran al cupo antes que los liberados", () => {
    const p = plan({ advisors: [asesora(1), ausente(2, 14)], leads: [...deX(50, 2, 1), ...deX(10, null, 1000)] });
    expect(p.stats).toMatchObject({ nuevos: 10, liberados: TOPE - 10 });
  });

  it("los liberados no van a quien ya carga mas que el promedio", () => {
    const p = plan({
      advisors: [asesora(1), asesora(2), ausente(3, 14)],
      leads: [...deX(300, 1, 1), ...deX(300, 3, 1000)],
      protectedIds: new Set(deX(300, 1, 1).map((l) => l.id)),
    });
    expect(p.changes.filter((c) => c.from_user === 3).every((c) => c.to_user === 2)).toBe(true);
  });
});

describe("los nuevos, por lo recibido hace poco y no por el total", () => {
  it("quien acumula miles igual recibe su parte de los nuevos", () => {
    const viejos = deX(5000, 1, 1);
    const p = plan({
      advisors: [asesora(1), asesora(2)],
      leads: [...viejos, ...deX(10, null, 9000)],
      protectedIds: new Set(viejos.map((l) => l.id)),
    });
    expect(p.changes.filter((c) => c.to_user === 1)).toHaveLength(5);
    expect(p.changes.filter((c) => c.to_user === 2)).toHaveLength(5);
  });

  it("el rebalanceo no le quita los nuevos que recibio hace poco", () => {
    const p = plan({ advisors: [asesora(1), asesora(2)], leads: deX(60, 1, 1).map((l, i) => ({ ...l, reciente: i >= 30 })) });
    expect(p.changes).toEqual([]);
  });

  it("cada tipo se compara por separado: el carrito va a quien no recibio carritos", () => {
    const p = plan({
      advisors: [asesora(1), asesora(2)],
      leads: deX(1, null, 1, { kind: "carrito" }),
      received: recibio({ 1: { carrito: 2 }, 2: { solo_saludo: 9 } }),
    });
    expect(p.changes[0].to_user).toBe(2);
  });

  it("la ventana: solo lo asignado en 2 h y que entro en 24 h", () => {
    const base = { claimed_by: 1, board_stage: "carrito" as const, segment: "carrito" as const };
    const hace = (h: number) => new Date(NOW - h * HORA).toISOString();
    const r = receivedInWindow(
      [
        { ...base, claimed_at: hace(1), first_seen_at: hace(1) },
        { ...base, claimed_at: hace(1), first_seen_at: hace(1), board_stage: "pago_verificar" },
        { ...base, claimed_at: hace(3), first_seen_at: hace(3) }, // ya paso
        { ...base, claimed_at: hace(1), first_seen_at: hace(200) }, // viejo rebalanceado
        { ...base, claimed_by: null, claimed_at: null, first_seen_at: hace(1) },
      ],
      NOW
    );
    expect(Array.from(r.get(1) ?? [])).toEqual([["carrito", 1], ["pago", 1]]);
    expect(r.size).toBe(1);
  });
});

describe("lo trabajado no queda atrapado si la dueña no vuelve", () => {
  const leads = [...deX(1, 2, 1, { hoy: true }), ...deX(1, 2, 2, { hoy: false })];
  const corrida = (dueña: AssignmentAdvisor | null, recientes: number[] | null = []) =>
    plan({
      advisors: dueña ? [asesora(1), dueña] : [asesora(1)],
      leads,
      protectedIds: new Set([1, 2]),
      ...(recientes ? { recentlyWorkedIds: new Set(recientes) } : {}),
    }).changes;

  it("menos de 24 h: sigue siendo suyo", () => expect(corrida(ausente(2, 23))).toEqual([]));
  it("mas de 24 h: se libera lo que toca hoy, marcado para la base", () =>
    expect(corrida(ausente(2, 25))).toEqual([{ lead_id: 1, from_user: 2, to_user: 1, worked: true, motivo: "trabajado" }]));
  it("mas de 72 h: todo", () => expect(corrida(ausente(2, 73)).map((c) => c.lead_id)).toEqual([1, 2]));
  it("ya no esta en Leads: todo, enseguida", () => expect(corrida(null).map((c) => c.lead_id)).toEqual([1, 2]));
  it("si alguien lo toco hace 30 min, no se mueve", () => expect(corrida(null, [1, 2])).toEqual([]));
  it("conectada pero quieta: nada", () => expect(corrida(asesora(2, { status: "idle" }))).toEqual([]));
  it("sin la migracion (la base no manda recent_work): como antes", () => expect(corrida(null, null)).toEqual([]));
});

describe("la migracion", () => {
  const sql = readFileSync("supabase/migrations/20261223120000_lead_assignment_worked_release.sql", "utf8");
  it("agrega recent_work y worked sin tocar tablas ni datos sueltos", () => {
    expect(sql).toContain("'recent_work'");
    expect(sql).toContain("worked boolean");
    expect(sql).not.toMatch(/^\s*(drop|alter|delete|truncate|insert)\b/im);
  });
});

describe("qué tiene cada persona", () => {
  const lead = (id: number, over: Record<string, unknown> = {}) => ({
    id, claimed_by: 5 as number | null, board_stage: "frio" as const, segment: "solo_saludo" as const,
    work_state: "sin_llamar" as "sin_llamar" | "seguimiento", in_call_queue: true, has_order: false,
    next_followup_at: null as string | null, last_interaction_at: new Date(NOW - id * 60_000).toISOString(),
    claimed_at: "2026-12-23T15:00:00Z", first_seen_at: "2026-12-23T14:00:00Z", ...over,
  });
  const leads = [
    lead(1, { board_stage: "carrito", segment: "carrito" }),
    lead(2, { first_seen_at: "2026-12-10T14:00:00Z" }),
    lead(3, { board_stage: "seguimiento", work_state: "seguimiento", claimed_at: "2026-12-20T15:00:00Z" }),
    lead(4, { claimed_by: 6, claimed_at: "2026-12-20T15:00:00Z" }),
    lead(5, { claimed_by: null, claimed_at: null }),
  ];
  const ahora = new Date(NOW);

  it("los totales son los mismos que los botones", () => {
    const d = assignmentDetails(leads, ahora);
    const c = assignmentCounts(leads, ahora);
    expect(d.map((x) => [x.userId, x.total])).toEqual([[5, 3], [6, 1], [null, 1]]);
    expect(c).toEqual({ porUsuario: { 5: 3, 6: 1 }, sinAsignar: 1, total: 5 });
  });

  it("las frases", () => {
    const [cinco, seis] = assignmentDetails(leads, ahora);
    expect(frasesDeAsignacion(cinco)).toEqual([
      "2 sin llamar · 1 ya trabajado",
      "Primero: 1 carrito sin llamar",
      "Hoy Kairo le pasó 2: 1 nuevo y 1 de días anteriores",
    ]);
    expect(frasesDeAsignacion(seis)).toEqual([
      "1 sin llamar · 0 ya trabajados",
      "Nada urgente",
      "Hoy Kairo no le pasó ninguno de estos",
    ]);
  });

  it("se dibuja, y sin leads no ocupa lugar", () => {
    const props = { yo: 6, nombreDe: (id: number) => `Persona ${id}` };
    const html = renderToStaticMarkup(createElement(AsignacionDetalle, { ...props, detalles: assignmentDetails(leads, ahora), conFechas: true }));
    for (const t of ["Qué tiene cada persona", "Persona 5", "Tú", "Sin asignar", "no los que ya gestionó", "fechas elegidas"]) expect(html).toContain(t);
    expect(renderToStaticMarkup(createElement(AsignacionDetalle, { ...props, detalles: [] }))).toBe("");
  });
});
