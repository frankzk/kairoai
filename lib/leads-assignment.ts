// Reparto automatico de leads entre las asesoras activas.
//
// Modulo PURO (sin base, sin Node, sin navegador): decide QUE lead va a QUIEN.
// Leer la base y aplicar los cambios vive en lib/leads-assignment-server.ts; el
// tablero usa de aca los conteos por asesora.
//
// LAS REGLAS
//
//   1. Que se reparte: los leads abiertos que el tablero muestra en Hoy y en
//      Seguimiento (ni Cerrado ni Descartados), en el MISMO orden de la cola de
//      Hoy (lib/leads-queue.ts: pagos, recontactos vencidos, por cerrar, y los
//      sin llamar por segmento: carrito, enganchado, converso, solo saludo),
//      seguidos de Seguimiento del mas reciente al mas viejo.
//   2. A quien: a las asesoras que el panel de Productividad muestra como
//      "Activa" en ese momento (presenceStatus === "active"), que tienen Leads
//      en la tienda y no son supervision. Sin ninguna activa, no se toca nada.
//   3. Los leads sin dueña se reparten en el orden de la cola, cada tipo (pago,
//      carrito, enganchado...) a la activa que MENOS recibio de ese tipo en las
//      ultimas ASSIGNMENT_RECEIVED_WINDOW_MS. Antes iba a la de menor total
//      acumulado: quien cargaba miles de leads viejos no recibia ninguno nuevo,
//      y quien entraba tarde se llevaba seguidos todos los pagos y carritos.
//      La ventana es corta a proposito: quien entra tarde no "recupera" la
//      mañana entera.
//      Ninguna recibe mas de ASSIGNMENT_MAX_PER_ADVISOR_PER_RUN por corrida
//      (sin dueña + liberados). El 22/12/2026 a las 8:23 una asesora recibio
//      14.681 leads de golpe por ser la unica activa.
//   4. Rebalanceo: si entre las activas la diferencia pasa de
//      ASSIGNMENT_REBALANCE_MIN_GAP (p. ej. se conecto una asesora nueva), se
//      pasan leads de la mas cargada a la menos cargada DE A POCO: como mucho
//      ASSIGNMENT_REBALANCE_MAX_PER_RUN por corrida, y nunca los primeros
//      ASSIGNMENT_KEEP_TOP de su cola (lo que tiene a la vista). Solo se mueven
//      leads que su dueña NO trabajo desde que se los asignaron y que nadie
//      trabajo en los ultimos 30 minutos.
//   5. Liberacion: los leads de una dueña Desconectada hace mas de
//      ASSIGNMENT_RELEASE_OFFLINE_MS vuelven al reparto, de a poco (el tope de
//      la regla 3) y en el orden de la cola; los que no entran en la corrida
//      siguen a nombre de ella. No van a quien ya carga mas que el promedio.
//      Lo que ella TRABAJO sigue siendo suyo mas tiempo: lo que toca hacer hoy
//      se libera a las ASSIGNMENT_RELEASE_WORKED_DUE_MS y el resto a las
//      ASSIGNMENT_RELEASE_WORKED_MS. Si ya no esta en Leads, enseguida.
//   6. Apagado: no se hace nada. Lo que haya en claimed_by queda, pero se
//      ignora.

import { localDateKey } from "./leads-metrics";
import { buildWorkQueue, esDeSeguimiento, queueBand, type QueueBand, type QueueLead } from "./leads-queue";
import type { LeadSegment, LeadWorkState } from "./leads-segment";
import type { PresenceStatus } from "./leads-presence";
import type { MotivoTraspaso } from "./leads-duenas";

/** Desconectada mas que esto: sus leads sin trabajar vuelven al reparto. */
export const ASSIGNMENT_RELEASE_OFFLINE_MS = 2 * 60 * 60_000;

/** Lo que la dueña trabajo y TOCA HOY (pago, recontacto vencido, por cerrar): se libera si no aparece en este tiempo. */
export const ASSIGNMENT_RELEASE_WORKED_DUE_MS = 24 * 60 * 60_000;
/** El resto de lo que ella trabajo (Seguimiento). Cubre un fin de semana libre. */
export const ASSIGNMENT_RELEASE_WORKED_MS = 72 * 60 * 60_000;

/** Como mucho estos leads (sin dueña + liberados) recibe cada asesora por corrida (cada 5 min). */
export const ASSIGNMENT_MAX_PER_ADVISOR_PER_RUN = 25;

/** Ventana en la que se compara cuanto recibio cada activa para repartir los nuevos. */
export const ASSIGNMENT_RECEIVED_WINDOW_MS = 2 * 60 * 60_000;

/** Un lead trabajado por alguien en estos minutos no se mueve. */
export const ASSIGNMENT_RECENT_WORK_MINUTES = 30;

/**
 * Diferencia de carga entre activas a partir de la cual se rebalancea. Debajo
 * de esto no se mueve nada: los leads nuevos ya van a la menos cargada, y mover
 * leads de a uno cada 5 minutos solo confunde. Cuando se rebalancea, se deja
 * la diferencia en 1 como mucho.
 */
export const ASSIGNMENT_REBALANCE_MIN_GAP = 10;
/**
 * Rebalanceo GRADUAL: como mucho estos leads cambian de dueña por corrida (cada
 * 5 min). Antes se emparejaba de una vez y una asesora perdia la mitad de su
 * cola en un instante (11/11/2026: 1.474 leads de golpe).
 */
export const ASSIGNMENT_REBALANCE_MAX_PER_RUN = 40;
/** Los primeros leads de la cola de cada asesora (lo que tiene a la vista) nunca se le quitan al rebalancear. */
export const ASSIGNMENT_KEEP_TOP = 30;

/** La misma ventana que el tablero muestra por defecto (sin "Incluir antiguos"). */
export const ASSIGNMENT_WINDOW_DAYS = 30;

/** Quien puede prender o apagar el reparto: quien administra configuracion o usuarios. */
export function puedeConfigurarReparto(permisos: readonly string[]): boolean {
  return permisos.includes("config") || permisos.includes("usuarios");
}

/**
 * Puede recibir leads: tiene Leads (o Leads del equipo: en Costa Rica quien
 * más vende también supervisa) y NO administra configuracion ni usuarios, para
 * que el dueño no se quede con la mitad de la cola al abrir Leads. A una
 * persona puntual se la saca del reparto en Configuración (excluded_user_ids).
 */
export function esAsesoraRepartible(permisos: readonly string[]): boolean {
  return (
    (permisos.includes("leads") || permisos.includes("leads_equipo")) &&
    !permisos.includes("usuarios") &&
    !permisos.includes("config")
  );
}

export interface AssignableLead extends QueueLead {
  id: number;
  in_call_queue: boolean;
  work_state: LeadWorkState;
  claimed_by: number | null;
}

/**
 * Los leads que llevan dueña, en el orden en que se reparten: la cola de Hoy
 * tal cual la arma el tablero (`buildWorkQueue`) y despues Seguimiento, del mas
 * reciente al mas viejo (el orden por defecto de ese tab).
 */
export function assignableLeadsInOrder<T extends AssignableLead>(leads: T[], now: Date): T[] {
  const nowMs = now.getTime();
  const hoy = buildWorkQueue(leads, now);
  const enHoy = new Set(hoy.map((l) => l.id));
  const seguimiento = leads
    .filter((l) => !enHoy.has(l.id) && esDeSeguimiento(l, nowMs))
    .sort((a, b) => (b.last_interaction_at ?? "").localeCompare(a.last_interaction_at ?? ""));
  return [...hoy, ...seguimiento];
}

/** Leads abiertos por dueña, para los contadores del tablero y de Productividad. */
export function assignmentCounts<T extends AssignableLead>(
  leads: T[],
  now: Date
): { porUsuario: Record<number, number>; sinAsignar: number; total: number } {
  const porUsuario: Record<number, number> = {};
  let sinAsignar = 0;
  const abiertos = assignableLeadsInOrder(leads, now);
  for (const lead of abiertos) {
    if (lead.claimed_by == null) sinAsignar += 1;
    else porUsuario[lead.claimed_by] = (porUsuario[lead.claimed_by] ?? 0) + 1;
  }
  return { porUsuario, sinAsignar, total: abiertos.length };
}

/** Que tiene una persona (o "sin dueña"), para explicarlo en el tablero. */
export interface AssignmentDetail {
  /** null = sin asignar. */
  userId: number | null;
  total: number;
  /** Nadie los llamo todavia. */
  sinLlamar: number;
  /** Una asesora ya los trabajo. */
  trabajados: number;
  /** Lo que toca hoy, por banda de la cola (solo las que tienen leads). */
  paraHoy: Partial<Record<QueueBand, number>>;
  /** De estos, los que Kairo le paso hoy. */
  recibidosHoy: number;
  /** De los recibidos hoy, los que ademas entraron hoy (el resto venia de antes). */
  nuevosHoy: number;
}

/**
 * El detalle de cada persona, de los mismos leads que cuentan los botones de
 * Asignacion (assignmentCounts): los totales no pueden diferir.
 */
export function assignmentDetails<
  T extends AssignableLead & { claimed_at?: string | null; first_seen_at?: string | null }
>(leads: T[], now: Date): AssignmentDetail[] {
  const hoy = localDateKey(now);
  const porDuena = new Map<number | null, AssignmentDetail>();
  for (const lead of assignableLeadsInOrder(leads, now)) {
    const userId = lead.claimed_by ?? null;
    let d = porDuena.get(userId);
    if (!d) {
      d = { userId, total: 0, sinLlamar: 0, trabajados: 0, paraHoy: {}, recibidosHoy: 0, nuevosHoy: 0 };
      porDuena.set(userId, d);
    }
    d.total += 1;
    if (lead.work_state === "seguimiento") d.trabajados += 1;
    else d.sinLlamar += 1;
    const banda = queueBand(lead, now.getTime());
    if (banda) d.paraHoy[banda] = (d.paraHoy[banda] ?? 0) + 1;
    if (userId != null && lead.claimed_at && localDateKey(lead.claimed_at) === hoy) {
      d.recibidosHoy += 1;
      if (lead.first_seen_at && localDateKey(lead.first_seen_at) === hoy) d.nuevosHoy += 1;
    }
  }
  return Array.from(porDuena.values()).sort(
    (a, b) => Number(a.userId == null) - Number(b.userId == null) || b.total - a.total
  );
}

export interface AssignmentAdvisor {
  userId: number;
  name: string;
  /** Asesora que puede recibir leads (ver esAsesoraRepartible). */
  repartible: boolean;
  /** El estado actual que muestra Productividad. */
  status: PresenceStatus;
  /** Ultima señal de Leads (lead_presence.last_seen_at) en ms; null = nunca. */
  lastSeenMs: number | null;
}

/** El tipo con el que se mezcla el reparto: el pago manda; si no, el segmento. */
export type AssignmentKind = "pago" | LeadSegment;

export function assignmentKind(lead: Pick<QueueLead, "board_stage" | "segment">): AssignmentKind {
  return lead.board_stage === "pago_verificar" ? "pago" : lead.segment ?? "solo_saludo";
}

export interface PlanLead {
  id: number;
  claimed_by: number | null;
  kind?: AssignmentKind;
  /** Esta en la cola de Hoy (no en Seguimiento). */
  hoy?: boolean;
  /** Se lo dieron hace poco y es nuevo (esRecienRecibido): el rebalanceo no se lo quita. */
  reciente?: boolean;
}

/** Lo que recibio cada asesora en la ventana: usuario -> tipo -> cantidad. */
export type ReceivedCounts = ReadonlyMap<number, ReadonlyMap<AssignmentKind, number>>;

/** Entro en las ultimas 24 h y se asigno en la ventana: cuenta como recibido y no se rebalancea. */
export function esRecienRecibido(
  lead: { claimed_by: number | null; claimed_at?: string | null; first_seen_at?: string | null },
  nowMs: number
): boolean {
  if (lead.claimed_by == null || !lead.claimed_at || !lead.first_seen_at) return false;
  return (
    nowMs - Date.parse(lead.claimed_at) <= ASSIGNMENT_RECEIVED_WINDOW_MS &&
    nowMs - Date.parse(lead.first_seen_at) <= 24 * 60 * 60_000
  );
}

/**
 * Cuanto recibio cada una en ASSIGNMENT_RECEIVED_WINDOW_MS, por tipo. Solo
 * cuentan los leads que ENTRARON en las ultimas 24 h: un lead viejo que cambio
 * de dueña por rebalanceo no le quita el turno para los nuevos.
 */
export function receivedInWindow(
  leads: ReadonlyArray<
    Pick<QueueLead, "board_stage" | "segment"> & {
      claimed_by: number | null;
      claimed_at?: string | null;
      first_seen_at?: string | null;
    }
  >,
  nowMs: number
): Map<number, Map<AssignmentKind, number>> {
  const out = new Map<number, Map<AssignmentKind, number>>();
  for (const lead of leads) {
    if (lead.claimed_by == null || !esRecienRecibido(lead, nowMs)) continue;
    const mio = out.get(lead.claimed_by) ?? new Map<AssignmentKind, number>();
    const kind = assignmentKind(lead);
    mio.set(kind, (mio.get(kind) ?? 0) + 1);
    out.set(lead.claimed_by, mio);
  }
  return out;
}

export interface AssignmentPlanInput {
  enabled: boolean;
  nowMs: number;
  /** Las personas de Leads de la tienda, con su presencia. */
  advisors: AssignmentAdvisor[];
  /** Los leads a repartir YA en orden de prioridad (assignableLeadsInOrder). */
  leads: PlanLead[];
  /** Leads con dueña que no se pueden mover: ella los trabajo, o alguien hace poco. */
  protectedIds: ReadonlySet<number>;
  /**
   * De los protegidos, los que alguien trabajo en los ultimos 30 min: esos no se
   * mueven nunca. Sin este dato (migracion 20261223120000 sin aplicar) lo
   * trabajado no se libera, como antes.
   */
  recentlyWorkedIds?: ReadonlySet<number>;
  /** Leads sin dueña que alguien trabajo hace poco: lead -> usuario. */
  recentWorker?: ReadonlyMap<number, number>;
  /** Lo que recibio cada una en la ventana (receivedInWindow). */
  received?: ReceivedCounts;
}

export interface AssignmentChange {
  lead_id: number;
  from_user: number | null;
  to_user: number;
  /** Su dueña lo habia trabajado y no volvio: la base lo deja pasar igual. */
  worked?: true;
  /** Por que se movio; queda en lead_owner_history (lib/leads-duenas.ts). */
  motivo: MotivoTraspaso;
}

export type AssignmentSkip = "apagado" | "sin_asesoras_activas";

export interface AssignmentPlan {
  skipped: AssignmentSkip | null;
  changes: AssignmentChange[];
  stats: {
    /** Leads que no tenian dueña y ahora si. */
    nuevos: number;
    /** Leads de una dueña desconectada (o sin acceso) que pasaron a otra. */
    liberados: number;
    /** De los liberados, los que su dueña habia trabajado y no volvio. */
    liberados_trabajados: number;
    /** Leads que esperan a la proxima corrida por el tope por asesora. */
    en_espera: number;
    /** Leads movidos entre activas para emparejar. */
    rebalanceados: number;
    /** Leads con dueña que no se podian mover. */
    protegidos: number;
    /** Leads abiertos por dueña despues de la corrida (usuario -> cantidad). */
    cargas: Record<number, number>;
  };
}

const VACIO = (skipped: AssignmentSkip): AssignmentPlan => ({
  skipped,
  changes: [],
  stats: { nuevos: 0, liberados: 0, liberados_trabajados: 0, en_espera: 0, rebalanceados: 0, protegidos: 0, cargas: {} },
});

/**
 * Decide la corrida. No lee nada ni escribe nada: recibe la foto y devuelve
 * los cambios (de quien a quien), para que el servidor los aplique de una vez.
 */
export function planLeadAssignment(input: AssignmentPlanInput): AssignmentPlan {
  if (!input.enabled) return VACIO("apagado");

  const activas = input.advisors
    .filter((a) => a.repartible && a.status === "active")
    .sort((a, b) => a.userId - b.userId);
  if (!activas.length) return VACIO("sin_asesoras_activas");

  const personas = new Map(input.advisors.map((a) => [a.userId, a]));
  const esActiva = new Set(activas.map((a) => a.userId));
  const carga = new Map<number, number>(activas.map((a) => [a.userId, 0]));
  const sumar = (userId: number, n: number) => {
    if (carga.has(userId)) carga.set(userId, (carga.get(userId) ?? 0) + n);
  };

  /** ms que lleva desconectada; 0 = conectada; Infinity = ya no esta en Leads o nunca entro. */
  const ausencia = (userId: number): number => {
    const p = personas.get(userId);
    if (!p) return Infinity;
    if (p.status !== "offline") return 0;
    return p.lastSeenMs == null ? Infinity : input.nowMs - p.lastSeenMs;
  };
  /** Una dueña conserva lo no trabajado mientras sea asesora y no lleve 2 h desconectada. */
  const conserva = (userId: number): boolean =>
    personas.get(userId)?.repartible === true && ausencia(userId) <= ASSIGNMENT_RELEASE_OFFLINE_MS;
  /** Lo que trabajo se libera solo si no volvio en mucho mas tiempo, y nunca si alguien lo toco recien. */
  const sueltaTrabajado = (lead: PlanLead, userId: number): boolean =>
    input.recentlyWorkedIds != null &&
    !input.recentlyWorkedIds.has(lead.id) &&
    ausencia(userId) > (lead.hoy ? ASSIGNMENT_RELEASE_WORKED_DUE_MS : ASSIGNMENT_RELEASE_WORKED_MS);

  const duena = new Map<number, number | null>();
  const motivo = new Map<number, "nuevo" | "liberado" | "rebalanceo">();
  const prioridad = new Map<number, number>();
  // Asignados en esta corrida: no se rebalancean.
  const fijos = new Set<number>();
  const sinDuena: PlanLead[] = [];
  const liberables: PlanLead[] = [];
  const trabajados = new Set<number>();
  let protegidos = 0;

  input.leads.forEach((lead, i) => {
    prioridad.set(lead.id, i);
    const actual = lead.claimed_by;
    if (actual == null) {
      sinDuena.push(lead);
      motivo.set(lead.id, "nuevo");
      return;
    }
    const protegido = input.protectedIds.has(lead.id);
    const soltar = protegido && sueltaTrabajado(lead, actual);
    if (protegido && !soltar) protegidos += 1;
    if (!soltar && (protegido || conserva(actual))) {
      duena.set(lead.id, actual);
      sumar(actual, 1);
      return;
    }
    if (soltar) trabajados.add(lead.id);
    liberables.push(lead);
  });

  const menosCargada = (candidatas: readonly number[]): number | null => {
    let mejor: number | null = null;
    for (const id of candidatas) {
      if (mejor === null || (carga.get(id) ?? 0) < (carga.get(mejor) ?? 0)) mejor = id;
    }
    return mejor;
  };
  const ordenActivas = activas.map((a) => a.userId);

  // Lo recibido en la ventana mas lo que se va dando en esta corrida.
  const recibido = new Map<number, Map<AssignmentKind, number>>(
    ordenActivas.map((id) => [id, new Map(input.received?.get(id) ?? [])])
  );
  const recibidoTotal = (id: number) => Array.from(recibido.get(id)?.values() ?? []).reduce((s, n) => s + n, 0);
  const enCorrida = new Map<number, number>();
  const tipo = (lead: PlanLead): AssignmentKind => lead.kind ?? "solo_saludo";
  const dar = (lead: PlanLead, para: number) => {
    duena.set(lead.id, para);
    fijos.add(lead.id);
    sumar(para, 1);
    enCorrida.set(para, (enCorrida.get(para) ?? 0) + 1);
    const suyo = recibido.get(para) as Map<AssignmentKind, number>;
    suyo.set(tipo(lead), (suyo.get(tipo(lead)) ?? 0) + 1);
  };
  /** La que menos recibio de ese tipo; empate: la que menos recibio en total; empate: la menos cargada. */
  const leToca = (lead: PlanLead, candidatas: readonly number[]): number | null => {
    const puntaje = (id: number) => [recibido.get(id)?.get(tipo(lead)) ?? 0, recibidoTotal(id), carga.get(id) ?? 0];
    let mejor: number | null = null;
    for (const id of candidatas) {
      if ((enCorrida.get(id) ?? 0) >= ASSIGNMENT_MAX_PER_ADVISOR_PER_RUN) continue;
      if (mejor === null) {
        mejor = id;
        continue;
      }
      const a = puntaje(id);
      const b = puntaje(mejor);
      const i = a.findIndex((n, k) => n !== b[k]);
      if (i >= 0 && a[i] < b[i]) mejor = id;
    }
    return mejor;
  };
  let enEspera = 0;

  // 1a. Sin dueña -> en orden de la cola, mezclando por tipo. Si alguien activa
  //     lo estaba trabajando recien, es suyo (aunque pase del tope).
  for (const lead of sinDuena) {
    const trabajando = input.recentWorker?.get(lead.id);
    if (trabajando != null && esActiva.has(trabajando)) {
      dar(lead, trabajando);
      continue;
    }
    const para = leToca(lead, ordenActivas);
    if (para === null) enEspera += 1; // sigue sin dueña: todas lo ven en "Mis leads"
    else dar(lead, para);
  }

  // 1b. Los de una dueña ausente, con el cupo que queda. No a quien ya carga
  //     mas que el promedio de las activas.
  const promedio = ordenActivas.reduce((s, id) => s + (carga.get(id) ?? 0), 0) / ordenActivas.length;
  const conLugar = ordenActivas.filter((id) => (carga.get(id) ?? 0) <= promedio + ASSIGNMENT_REBALANCE_MIN_GAP);
  for (const lead of liberables) {
    const para = leToca(lead, conLugar);
    if (para === null) {
      enEspera += 1;
      duena.set(lead.id, lead.claimed_by);
      continue;
    }
    motivo.set(lead.id, "liberado");
    dar(lead, para);
  }

  // 2. Rebalanceo entre activas.
  const cargas = () => ordenActivas.map((id) => carga.get(id) ?? 0);
  if (Math.max(...cargas()) - Math.min(...cargas()) > ASSIGNMENT_REBALANCE_MIN_GAP) {
    const total = cargas().reduce((s, n) => s + n, 0);
    const base = Math.floor(total / ordenActivas.length);
    let extra = total % ordenActivas.length;
    // Las mas cargadas se quedan con el +1: asi se mueve lo minimo.
    const meta = new Map<number, number>();
    for (const id of [...ordenActivas].sort((a, b) => (carga.get(b) ?? 0) - (carga.get(a) ?? 0) || a - b)) {
      meta.set(id, base + (extra > 0 ? 1 : 0));
      if (extra > 0) extra -= 1;
    }

    // De cada cargada se toman leads repartidos a lo largo de SU cola (no los
    // primeros), para que la que recibe se lleve la misma mezcla.
    const aMover: Array<{ id: number; desde: number }> = [];
    let cupo = ASSIGNMENT_REBALANCE_MAX_PER_RUN;
    for (const id of ordenActivas) {
      const sobra = (carga.get(id) ?? 0) - (meta.get(id) ?? 0);
      if (sobra <= 0 || cupo <= 0) continue;
      // Su cola en orden; lo que tiene arriba (lo que esta mirando) se queda.
      const suyos = input.leads.filter((l) => duena.get(l.id) === id);
      const movibles = suyos
        .slice(ASSIGNMENT_KEEP_TOP)
        .filter((l) => !input.protectedIds.has(l.id) && !fijos.has(l.id) && !l.reciente);
      const k = Math.min(sobra, movibles.length, cupo);
      cupo -= k;
      for (let i = 0; i < k; i++) {
        aMover.push({ id: movibles[Math.floor(((i + 0.5) * movibles.length) / k)].id, desde: id });
      }
    }
    aMover.sort((a, b) => (prioridad.get(a.id) ?? 0) - (prioridad.get(b.id) ?? 0));
    for (const { id, desde } of aMover) {
      const para = menosCargada(ordenActivas.filter((u) => (carga.get(u) ?? 0) < (meta.get(u) ?? 0)));
      if (para === null) break;
      duena.set(id, para);
      sumar(desde, -1);
      sumar(para, 1);
      if (!motivo.has(id)) motivo.set(id, "rebalanceo");
    }
  }

  const changes: AssignmentChange[] = [];
  const stats = {
    nuevos: 0,
    liberados: 0,
    liberados_trabajados: 0,
    en_espera: enEspera,
    rebalanceados: 0,
    protegidos,
    cargas: {} as Record<number, number>,
  };
  for (const lead of input.leads) {
    const final = duena.get(lead.id) ?? null;
    if (final != null) stats.cargas[final] = (stats.cargas[final] ?? 0) + 1;
    if (final == null || final === lead.claimed_by) continue;
    const m = motivo.get(lead.id) ?? "rebalanceo";
    const worked = trabajados.has(lead.id);
    changes.push({
      lead_id: lead.id,
      from_user: lead.claimed_by,
      to_user: final,
      ...(worked ? { worked: true as const } : {}),
      motivo: m === "liberado" && worked ? "trabajado" : m,
    });
    if (m === "nuevo") stats.nuevos += 1;
    else if (m === "liberado") {
      stats.liberados += 1;
      if (trabajados.has(lead.id)) stats.liberados_trabajados += 1;
    }
    else stats.rebalanceados += 1;
  }
  return { skipped: null, changes, stats };
}
