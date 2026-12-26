import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import LeadOwners, { fraseDeTrabajo } from "../components/LeadOwners";
import { tenenciasDeLead, type Traspaso } from "../lib/leads-duenas";

const respuestas: Record<string, { data: unknown; error: { code?: string; message: string } | null }> = {};
vi.mock("../lib/db", () => ({
  getDB: () => ({
    from: (tabla: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "limit", "maybeSingle"]) q[m] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(respuestas[tabla]).then(ok);
      return q;
    },
  }),
}));

const PERSONAS = [
  { id: 1, nombre: "Persona A", staff_id: 101 },
  { id: 2, nombre: "Persona B", staff_id: 102 },
  { id: 3, nombre: "Persona C", staff_id: null },
];
const paso = (from: number | null, since: string | null, to: number | null, motivo: Traspaso["motivo"], at: string): Traspaso => ({
  from_user: from, from_since: since, to_user: to, motivo, changed_at: at,
});
const T1 = "2026-12-24T10:00:00Z";
const T2 = "2026-12-25T10:00:00Z";
const T3 = "2026-12-26T10:00:00Z";

describe("tenenciasDeLead", () => {
  it("encadena los traspasos, primero quien lo tiene ahora, y llegan en cualquier orden", () => {
    const t = tenenciasDeLead({
      traspasos: [paso(2, T2, 3, "rebalanceo", T3), paso(1, T1, 2, "liberado", T2)],
      actual: { claimed_by: 3, claimed_at: T3 },
      gestiones: [],
      personas: PERSONAS,
    });
    expect(t.map((x) => [x.nombre, x.desde, x.hasta, x.motivo])).toEqual([
      ["Persona C", T3, null, "rebalanceo"],
      ["Persona B", T2, T3, "liberado"],
      ["Persona A", T1, T2, null],
    ]);
  });

  it("sin traspasos sale solo la dueña de ahora; sin dueña, nada", () => {
    const base = { traspasos: [], gestiones: [], personas: PERSONAS };
    expect(tenenciasDeLead({ ...base, actual: { claimed_by: 1, claimed_at: T1 } })).toEqual([
      { userId: 1, nombre: "Persona A", desde: T1, hasta: null, motivo: null, gestiones: 0, llamadas: 0 },
    ]);
    expect(tenenciasDeLead({ ...base, actual: { claimed_by: null, claimed_at: null } })).toEqual([]);
  });

  it("si la dueña cambió por fuera del reparto, manda lo que dice el lead", () => {
    const t = tenenciasDeLead({
      traspasos: [paso(null, null, 1, "nuevo", T1)],
      actual: { claimed_by: 2, claimed_at: T2 },
      gestiones: [],
      personas: PERSONAS,
    });
    expect(t.map((x) => [x.userId, x.hasta])).toEqual([[2, null], [1, T2]]);
  });

  it("cuenta solo lo que hizo cada una mientras lo tuvo, por usuario o por su ficha de planilla", () => {
    const t = tenenciasDeLead({
      traspasos: [paso(null, null, 1, "nuevo", T1), paso(1, T1, 2, "trabajado", T2)],
      actual: { claimed_by: 2, claimed_at: T2 },
      gestiones: [
        { kind: "call", occurred_at: "2026-12-24T11:00:00Z", kairo_user_id: 1 },
        { kind: "phone", occurred_at: "2026-12-24T11:01:00Z", staff_id: 101 },
        { kind: "note", occurred_at: "2026-12-25T11:00:00Z", kairo_user_id: 1, staff_id: 101 }, // ya no era suyo
        { kind: "call", occurred_at: "2026-12-24T12:00:00Z", kairo_user_id: 2 }, // todavía no era suyo
        { kind: "call", occurred_at: "2026-12-25T12:00:00Z", kairo_user_id: 3, staff_id: 102 }, // la hizo otra
      ],
      personas: PERSONAS,
    });
    expect(t.map((x) => [x.userId, x.gestiones, x.llamadas])).toEqual([[2, 0, 0], [1, 1, 1]]);
  });

  it("un lead sin dueña que ella ya estaba trabajando cuenta esa gestión", () => {
    const [t] = tenenciasDeLead({
      traspasos: [paso(null, null, 1, "nuevo", T1)],
      actual: { claimed_by: 1, claimed_at: T1 },
      gestiones: [
        { kind: "call", occurred_at: "2026-12-24T09:50:00Z", kairo_user_id: 1 },
        { kind: "call", occurred_at: "2026-12-24T08:00:00Z", kairo_user_id: 1 },
      ],
      personas: PERSONAS,
    });
    expect(t.gestiones).toBe(1);
  });
});

describe("readLeadOwners", () => {
  beforeEach(() => {
    respuestas.leads = { data: { claimed_by: 1, claimed_at: T1 }, error: null };
    respuestas.kairo_users = { data: PERSONAS, error: null };
  });

  it("sin la migración dice al menos quién lo tiene ahora", async () => {
    respuestas.lead_owner_history = { data: null, error: { code: "PGRST205", message: "no existe" } };
    const { readLeadOwners } = await import("../lib/leads-duenas-db");
    expect((await readLeadOwners(1, 5, [])).map((d) => d.nombre)).toEqual(["Persona A"]);
  });

  it("otro error de la base no se disfraza de vacío", async () => {
    respuestas.lead_owner_history = { data: null, error: { code: "57014", message: "timeout" } };
    const { readLeadOwners } = await import("../lib/leads-duenas-db");
    await expect(readLeadOwners(1, 5, [])).rejects.toThrow("timeout");
  });
});

describe("LeadOwners", () => {
  const html = (duenas: Parameters<typeof LeadOwners>[0]["duenas"]) => renderToStaticMarkup(createElement(LeadOwners, { duenas }));
  const a = { userId: 1, nombre: "Persona A", desde: T1, hasta: T2, motivo: "nuevo" as const, gestiones: 0, llamadas: 0 };
  const b = { userId: 2, nombre: "Persona B", desde: T2, hasta: null, motivo: "liberado" as const, gestiones: 2, llamadas: 1 };

  it("dice quién, cuándo, por qué y qué hizo", () => {
    const h = html([b, a]);
    expect(h).toContain("Quién lo ha tenido");
    expect(h).toContain("Lo tiene ahora");
    expect(h).toContain("Le llegó porque quien lo tenía no estaba conectado");
    expect(h).toContain("Hizo 2 gestiones y 1 llamada");
    expect(h).toContain("No lo trabajó");
    expect(h).not.toContain("no quedó registrado");
  });

  it("avisa cuando lo de antes no se guardaba, y no pinta nada si nadie lo ha tenido", () => {
    expect(html([{ ...b, motivo: null }])).toContain("no quedó registrado");
    expect(html([{ ...a, nombre: null }])).toContain("Alguien que ya no está en Kairo");
    expect(html([])).toBe("");
  });

  it("las frases en singular", () => {
    expect(fraseDeTrabajo({ gestiones: 1, llamadas: 0, hasta: null })).toBe("Hizo 1 gestión");
    expect(fraseDeTrabajo({ gestiones: 0, llamadas: 0, hasta: null })).toBe("Todavía no lo ha trabajado");
  });
});

describe("migración lead_owner_history", () => {
  const sql = readFileSync("supabase/migrations/20261226120000_lead_owner_history.sql", "utf8");
  it("anota en la misma sentencia y solo la usa el servidor", () => {
    expect(sql).toContain("insert into public.lead_owner_history");
    expect(sql).toContain("worked boolean, motivo text");
    expect(sql).toContain("revoke all on table public.lead_owner_history from public, anon, authenticated");
    expect(sql).not.toMatch(/drop |delete from|truncate/i);
  });
});
