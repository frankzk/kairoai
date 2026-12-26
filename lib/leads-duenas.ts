// Quién ha tenido un lead: arma los periodos de cada persona a partir de los
// traspasos (lead_owner_history) y de la dueña de ahora (leads.claimed_by).
//
// Los traspasos los escribe lead_assignment_apply en la misma sentencia que
// cambia la dueña (migración 20261226120000). Lo anterior no se guardaba: de un
// lead viejo solo se sabe quién lo tiene y desde cuándo.

import { ASSIGNMENT_RECENT_WORK_MINUTES } from "./leads-assignment";

/** Por qué cambió de dueña. "trabajado" = liberado aunque su dueña anterior lo trabajó. */
export type MotivoTraspaso = "nuevo" | "liberado" | "trabajado" | "rebalanceo";

export interface Traspaso {
  from_user: number | null;
  from_since: string | null;
  to_user: number | null;
  motivo: MotivoTraspaso | null;
  changed_at: string;
}

/** Una gestión o llamada del historial del lead, con su autora. */
export interface GestionDeLead {
  kind: string;
  occurred_at: string;
  kairo_user_id?: number | null;
  staff_id?: number | null;
}

export interface PersonaKairo {
  id: number;
  nombre: string;
  staff_id: number | null;
}

export interface TenenciaLead {
  /** null = la persona ya no existe en Kairo. */
  userId: number | null;
  nombre: string | null;
  desde: string | null;
  /** null = lo tiene ahora. */
  hasta: string | null;
  /** Por qué le llegó. null = es de antes de guardar el historial. */
  motivo: MotivoTraspaso | null;
  /** Lo que registró ella mientras lo tuvo. */
  gestiones: number;
  llamadas: number;
}

type Periodo = Pick<TenenciaLead, "userId" | "desde" | "hasta" | "motivo">;

/** Periodos en orden, del más antiguo al de ahora. */
function periodos(
  traspasos: readonly Traspaso[],
  actual: { claimed_by: number | null; claimed_at: string | null }
): Periodo[] {
  const orden = [...traspasos].sort((a, b) => Date.parse(a.changed_at) - Date.parse(b.changed_at));
  const out: Periodo[] = [];
  for (const t of orden) {
    const previo = out[out.length - 1];
    if (previo) previo.hasta = t.changed_at;
    // Solo el primer traspaso aporta una dueña que no está en la lista.
    else if (t.from_user != null) out.push({ userId: t.from_user, desde: t.from_since, hasta: t.changed_at, motivo: null });
    out.push({ userId: t.to_user, desde: t.changed_at, hasta: null, motivo: t.motivo });
  }
  const ultimo = out[out.length - 1];
  if (actual.claimed_by != null && ultimo?.userId !== actual.claimed_by) {
    // Cambió por fuera del reparto (o no hay traspasos): vale lo que dice el lead.
    if (ultimo) ultimo.hasta = actual.claimed_at;
    out.push({ userId: actual.claimed_by, desde: actual.claimed_at, hasta: null, motivo: null });
  }
  return out;
}

/** Quién ha tenido el lead, primero quien lo tiene ahora. */
export function tenenciasDeLead(input: {
  traspasos: readonly Traspaso[];
  actual: { claimed_by: number | null; claimed_at: string | null };
  gestiones: readonly GestionDeLead[];
  personas: readonly PersonaKairo[];
}): TenenciaLead[] {
  const porId = new Map(input.personas.map((p) => [p.id, p]));
  return periodos(input.traspasos, input.actual)
    .map((p) => {
      const persona = p.userId != null ? porId.get(p.userId) : undefined;
      // Un lead sin dueña que ella estaba trabajando se le asigna DESPUÉS de esa
      // gestión: sin este margen saldría como que no lo trabajó.
      const margen = p.motivo === "nuevo" ? ASSIGNMENT_RECENT_WORK_MINUTES * 60_000 : 0;
      const desde = p.desde ? Date.parse(p.desde) - margen : -Infinity;
      const hasta = p.hasta ? Date.parse(p.hasta) : Infinity;
      const suyas = input.gestiones.filter((g) => {
        const t = Date.parse(g.occurred_at);
        if (p.userId == null || !(t >= desde && t < hasta)) return false;
        return (
          g.kairo_user_id === p.userId ||
          (g.kairo_user_id == null && persona?.staff_id != null && g.staff_id === persona.staff_id)
        );
      });
      const llamadas = suyas.filter((g) => g.kind === "phone").length;
      return { ...p, nombre: persona?.nombre ?? null, gestiones: suyas.length - llamadas, llamadas };
    })
    .reverse();
}
