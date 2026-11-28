// Productividad de Novedades: quien trabaja las novedades (llamadas,
// reprogramaciones, notas, descartes, RTS, cambios de estado), por persona y
// por dia. Ventana "Productividad" de Novedades.
//
// Cada accion queda en incident_events con la persona que la hizo en
// metadata.actor (recordIncidentEvent, desde fines de octubre de 2026; antes no se
// guardaba quien). Los eventos del sistema (deteccion, cambios del courier)
// van sin persona y no cuentan.
//
// Puro: se prueba en tests/productividad-novedades.test.ts.

import { localDateKey } from "@/lib/leads-metrics";
import { diasDelRango } from "@/lib/productividad-despacho";

export interface AccionNovedad {
  incident_id: number | string;
  kind: string;
  created_at: string;
  /** metadata.actor.nombre: quien hizo la accion. */
  actor: string | null;
}

export interface PersonaNovedades {
  nombre: string;
  /** Novedades distintas que trabajo. */
  novedades: number;
  acciones: number;
  llamadas: number;
  reprogramadas: number;
  notas: number;
  /** Descartes, RTS, cancelaciones, cambios de estado o de causa, no llamar. */
  otras: number;
  /** Novedades distintas trabajadas por dia local (YYYY-MM-DD). */
  porDia: Record<string, number>;
}

export interface ResumenNovedades {
  personas: PersonaNovedades[];
  dias: string[];
  /** Novedades distintas trabajadas por alguien en el periodo. */
  novedades: number;
  acciones: number;
}

// ─── La regla de la columna "Novedades" ──────────────────────────────────────
//
// Una accion cuenta para una persona si tiene persona (metadata.actor.nombre,
// sin espacios de mas y sin importar mayusculas: "jeanny  linares" y "Jeanny
// Linares" son la misma) y cae en [desde, hasta). "Novedades" de la persona =
// las novedades DISTINTAS con al menos una accion suya que cuente.
//
// La usan el conteo de la tabla (`resumenNovedades`) y la lista que se abre al
// apretar el numero (`novedadesDePersona`): asi la lista siempre tiene tantas
// novedades como dice el numero (tests/productividad-novedades-lista.test.ts).

/** El nombre de quien hizo la accion como lo muestra la tabla ("" = sistema). */
export function nombreDeActor(actor: string | null | undefined): string {
  return String(actor ?? "").trim().replace(/\s+/g, " ");
}

/** La clave con la que la tabla agrupa a una persona. */
export function clavePersona(actor: string | null | undefined): string {
  return nombreDeActor(actor).toLowerCase();
}

/** true si la accion cuenta en el periodo [desdeMs, hastaMs) (y tiene persona). */
export function accionCuenta(a: Pick<AccionNovedad, "actor" | "created_at">, desdeMs: number, hastaMs: number): boolean {
  if (!nombreDeActor(a.actor)) return false;
  const t = new Date(a.created_at).getTime();
  return Number.isFinite(t) && t >= desdeMs && t < hastaMs;
}

export function resumenNovedades(acciones: AccionNovedad[], desdeIso: string, hastaIso: string): ResumenNovedades {
  const desde = new Date(desdeIso).getTime();
  const hasta = new Date(hastaIso).getTime();
  const personas = new Map<string, PersonaNovedades & { _novedades: Set<string>; _porDia: Map<string, Set<string>> }>();
  const todas = new Set<string>();
  let total = 0;

  for (const a of acciones) {
    if (!accionCuenta(a, desde, hasta)) continue;
    const nombre = nombreDeActor(a.actor);
    const clave = clavePersona(nombre);
    let p = personas.get(clave);
    if (!p) {
      p = {
        nombre,
        novedades: 0,
        acciones: 0,
        llamadas: 0,
        reprogramadas: 0,
        notas: 0,
        otras: 0,
        porDia: {},
        _novedades: new Set(),
        _porDia: new Map(),
      };
      personas.set(clave, p);
    }
    const id = String(a.incident_id);
    p.acciones += 1;
    if (a.kind === "llamada") p.llamadas += 1;
    else if (a.kind === "reprogramada") p.reprogramadas += 1;
    else if (a.kind === "nota") p.notas += 1;
    else p.otras += 1;
    p._novedades.add(id);
    const dia = localDateKey(a.created_at);
    if (dia) {
      const delDia = p._porDia.get(dia) ?? new Set<string>();
      delDia.add(id);
      p._porDia.set(dia, delDia);
    }
    todas.add(id);
    total += 1;
  }

  const lista: PersonaNovedades[] = Array.from(personas.values()).map(({ _novedades, _porDia, ...p }) => ({
    ...p,
    novedades: _novedades.size,
    porDia: Object.fromEntries(Array.from(_porDia.entries()).map(([dia, ids]) => [dia, ids.size])),
  }));
  lista.sort((a, b) => b.novedades - a.novedades || b.acciones - a.acciones || a.nombre.localeCompare(b.nombre));
  return { personas: lista, dias: diasDelRango(desdeIso, hastaIso), novedades: todas.size, acciones: total };
}

// ─── La lista detras del numero ──────────────────────────────────────────────

/** Lo que UNA persona hizo sobre UNA novedad en el periodo. */
export interface NovedadDePersona {
  incident_id: number;
  acciones: number;
  /** Primera y ultima accion suya sobre la novedad en el periodo (ISO). */
  primera: string | null;
  ultima: string | null;
  /** Acciones por tipo (kind de incident_events). */
  tipos: Record<string, number>;
}

/**
 * Las novedades de una persona con la MISMA regla que la tabla, la de accion
 * mas reciente primero. `acciones` = cuantas acciones suyas cuentan.
 */
export function novedadesDePersona(
  acciones: readonly AccionNovedad[],
  persona: string,
  desdeIso: string,
  hastaIso: string
): { novedades: NovedadDePersona[]; acciones: number } {
  const clave = clavePersona(persona);
  const desde = new Date(desdeIso).getTime();
  const hasta = new Date(hastaIso).getTime();
  const porId = new Map<number, NovedadDePersona>();
  let total = 0;
  if (!clave) return { novedades: [], acciones: 0 };
  for (const a of acciones) {
    if (!accionCuenta(a, desde, hasta) || clavePersona(a.actor) !== clave) continue;
    const id = Number(a.incident_id);
    if (!Number.isFinite(id)) continue;
    total += 1;
    let n = porId.get(id);
    if (!n) {
      n = { incident_id: id, acciones: 0, primera: null, ultima: null, tipos: {} };
      porId.set(id, n);
    }
    n.acciones += 1;
    n.tipos[a.kind] = (n.tipos[a.kind] ?? 0) + 1;
    const t = Date.parse(a.created_at);
    if (!n.primera || t < Date.parse(n.primera)) n.primera = a.created_at;
    if (!n.ultima || t > Date.parse(n.ultima)) n.ultima = a.created_at;
  }
  const novedades = Array.from(porId.values()).sort(
    (a, b) => (Date.parse(b.ultima ?? "") || 0) - (Date.parse(a.ultima ?? "") || 0) || b.incident_id - a.incident_id
  );
  return { novedades, acciones: total };
}

/**
 * Filtro previo para la base (ilike sobre metadata->actor->>nombre): deja pasar
 * TODO nombre que la regla junte con `persona` (cualquier mayuscula y cualquier
 * espacio entre palabras) y algo de mas ("Leny Morales" para "Leny Mora"), que
 * despues `novedadesDePersona` descarta. Asi la base devuelve pocas filas y la
 * lista sigue siendo exactamente la de la tabla.
 */
export function patronPersona(persona: string): string {
  const palabras = nombreDeActor(persona).split(" ").filter(Boolean);
  return `%${palabras.map((p) => p.replace(/[\\%_]/g, (c) => `\\${c}`)).join("%")}%`;
}

/** Tope de acciones que se leen para UNA persona (10 paginas de 1.000). */
export const MAX_ACCIONES_LISTA = 10_000;
/** Tope de novedades de las que se trae la ficha (en tandas de LOTE_NOVEDADES). */
export const MAX_NOVEDADES_LISTA = 500;
export const LOTE_NOVEDADES = 125;

const TIPO_LABEL: Record<string, [string, string]> = {
  llamada: ["llamada", "llamadas"],
  reprogramada: ["reprogramación", "reprogramaciones"],
  nota: ["nota", "notas"],
  descartada: ["descarte", "descartes"],
  accion_rts: ["RTS", "RTS"],
  no_llamar: ["no llamar", "no llamar"],
  estado_cambiado: ["cambio de estado", "cambios de estado"],
  categoria_cambiada: ["cambio de causa", "cambios de causa"],
  accion_cancelar_shopify: ["cancelación", "cancelaciones"],
  detectada: ["detección", "detecciones"],
};
const ORDEN_TIPOS = Object.keys(TIPO_LABEL);

/** "2 llamadas · 1 reprogramación · 1 nota" (en el orden de la tabla). */
export function resumenTiposNovedad(tipos: Record<string, number>): string {
  return Object.keys(tipos)
    .filter((k) => tipos[k] > 0)
    .sort((a, b) => {
      const ia = ORDEN_TIPOS.indexOf(a);
      const ib = ORDEN_TIPOS.indexOf(b);
      return (ia < 0 ? ORDEN_TIPOS.length : ia) - (ib < 0 ? ORDEN_TIPOS.length : ib) || a.localeCompare(b);
    })
    .map((k) => {
      const n = tipos[k];
      const [uno, varios] = TIPO_LABEL[k] ?? [k, k];
      return `${n} ${n === 1 ? uno : varios}`;
    })
    .join(" · ");
}

/** El texto del boton del numero: "Ver las 32 novedades que gestionó Leny". */
export function etiquetaVerNovedades(n: number, nombre: string): string {
  return n === 1 ? `Ver la novedad que gestionó ${nombre}` : `Ver las ${n} novedades que gestionó ${nombre}`;
}

// ─── Como termino el envio ───────────────────────────────────────────────────

export type ResultadoEntrega = "entregado" | "devuelto" | "abierto";

/**
 * Como termino (o va) el envio segun el ultimo tracking guardado en la novedad
 * (incidents.last_tracking_group: delivered/returned/failed/in_progress/
 * pending de Moovin, Forza, WYN y los de Honduras; cancelled de Forza;
 * not_delivered de Boxful). Mismas palabras que el resto de Kairo.
 */
export function resultadoEntrega(group: string | null | undefined): { clave: ResultadoEntrega; label: string } {
  switch (String(group ?? "").trim()) {
    case "delivered":
      return { clave: "entregado", label: "Entregado" };
    case "returned":
      return { clave: "devuelto", label: "Devuelto" };
    case "not_delivered":
      return { clave: "devuelto", label: "No entregado" };
    case "cancelled":
      return { clave: "devuelto", label: "Anulado" };
    case "failed":
      return { clave: "abierto", label: "Intento fallido" };
    case "pending":
      return { clave: "abierto", label: "Sin despachar" };
    case "in_progress":
    case "in_transit":
    case "en_route":
      return { clave: "abierto", label: "En camino" };
    default:
      return { clave: "abierto", label: "Sin tracking" };
  }
}

export interface ConteoResultados {
  total: number;
  entregado: number;
  devuelto: number;
  abierto: number;
}

/**
 * Resumen de arriba de la lista: de las novedades listadas, cuantas terminaron
 * entregadas, devueltas o siguen abiertas; y lo mismo solo para las que esa
 * persona reprogramo (lo que el dueño llama "resolvio positivamente").
 */
export function resumenResultados(
  items: ReadonlyArray<{ group: string | null | undefined; tipos: Record<string, number> }>
): { todas: ConteoResultados; reprogramadas: ConteoResultados } {
  const vacio = (): ConteoResultados => ({ total: 0, entregado: 0, devuelto: 0, abierto: 0 });
  const todas = vacio();
  const reprogramadas = vacio();
  for (const it of items) {
    const { clave } = resultadoEntrega(it.group);
    todas.total += 1;
    todas[clave] += 1;
    if ((it.tipos.reprogramada ?? 0) > 0) {
      reprogramadas.total += 1;
      reprogramadas[clave] += 1;
    }
  }
  return { todas, reprogramadas };
}
