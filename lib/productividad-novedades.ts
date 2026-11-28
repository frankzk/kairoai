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
  /** to_status del evento (los cambios de estado dicen a que estado pasaron). */
  to_status?: string | null;
  /**
   * La novedad HOY, embebida en la misma lectura de acciones (el !inner que ya
   * filtra la tienda): su estado y su ultimo tracking. Es lo que usa la
   * columna Efectividad, sin otra consulta.
   */
  incidents?: { status?: string | null; last_tracking_group?: string | null } | null;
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
  /** Columna Efectividad: como terminaron las que resolvio (ver `esResolucionPositiva`). */
  efectividad: ConteoResultados;
}

export interface ResumenNovedades {
  personas: PersonaNovedades[];
  dias: string[];
  /** Novedades distintas trabajadas por alguien en el periodo. */
  novedades: number;
  acciones: number;
  /** Efectividad del equipo: cada novedad resuelta cuenta una vez aunque la tocaran dos. */
  efectividad: ConteoResultados;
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
  const personas = new Map<
    string,
    PersonaNovedades & { _novedades: Set<string>; _porDia: Map<string, Set<string>>; _resueltas: Map<string, EstadoHoy> }
  >();
  const todas = new Set<string>();
  const resueltasEquipo = new Map<string, EstadoHoy>();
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
        efectividad: conteoVacio(),
        _novedades: new Set(),
        _porDia: new Map(),
        _resueltas: new Map(),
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
    if (esResolucionPositiva(a)) {
      const hoy = estadoHoy(a);
      p._resueltas.set(id, hoy);
      resueltasEquipo.set(id, hoy);
    }
    todas.add(id);
    total += 1;
  }

  const lista: PersonaNovedades[] = Array.from(personas.values()).map(({ _novedades, _porDia, _resueltas, ...p }) => ({
    ...p,
    novedades: _novedades.size,
    porDia: Object.fromEntries(Array.from(_porDia.entries()).map(([dia, ids]) => [dia, ids.size])),
    efectividad: conteoEfectividad(_resueltas.values()),
  }));
  lista.sort((a, b) => b.novedades - a.novedades || b.acciones - a.acciones || a.nombre.localeCompare(b.nombre));
  return {
    personas: lista,
    dias: diasDelRango(desdeIso, hastaIso),
    novedades: todas.size,
    acciones: total,
    efectividad: conteoEfectividad(resueltasEquipo.values()),
  };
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
  /** Tuvo en el periodo al menos una accion suya de resolucion positiva (`esResolucionPositiva`). */
  resolvio: boolean;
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
): { novedades: NovedadDePersona[]; acciones: number; resultados: ResumenResultados } {
  const clave = clavePersona(persona);
  const desde = new Date(desdeIso).getTime();
  const hasta = new Date(hastaIso).getTime();
  const porId = new Map<number, NovedadDePersona>();
  const hoyPorId = new Map<number, EstadoHoy>();
  let total = 0;
  if (!clave) return { novedades: [], acciones: 0, resultados: resumenResultados([]) };
  for (const a of acciones) {
    if (!accionCuenta(a, desde, hasta) || clavePersona(a.actor) !== clave) continue;
    const id = Number(a.incident_id);
    if (!Number.isFinite(id)) continue;
    total += 1;
    let n = porId.get(id);
    if (!n) {
      n = { incident_id: id, acciones: 0, primera: null, ultima: null, tipos: {}, resolvio: false };
      porId.set(id, n);
    }
    hoyPorId.set(id, estadoHoy(a));
    n.acciones += 1;
    if (esResolucionPositiva(a)) n.resolvio = true;
    n.tipos[a.kind] = (n.tipos[a.kind] ?? 0) + 1;
    const t = Date.parse(a.created_at);
    if (!n.primera || t < Date.parse(n.primera)) n.primera = a.created_at;
    if (!n.ultima || t > Date.parse(n.ultima)) n.ultima = a.created_at;
  }
  const novedades = Array.from(porId.values()).sort(
    (a, b) => (Date.parse(b.ultima ?? "") || 0) - (Date.parse(a.ultima ?? "") || 0) || b.incident_id - a.incident_id
  );
  // Como terminaron TODAS (no solo las que traen ficha), con el estado de hoy
  // que vino embebido en la misma lectura: es lo que dice la columna Efectividad.
  const resultados = resumenResultados(novedades.map((n) => ({ ...hoyPorId.get(n.incident_id)!, resolvio: n.resolvio })));
  return { novedades, acciones: total, resultados };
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

const conteoVacio = (): ConteoResultados => ({ total: 0, entregado: 0, devuelto: 0, abierto: 0 });

// ─── La regla de la columna "Efectividad" ────────────────────────────────────
//
// Lo que el dueño llama "resolvio positivamente": la persona reprogramo la
// novedad (kind 'reprogramada') o la paso a mano a resuelta/reprogramada
// (kind 'estado_cambiado', to_status 'resuelta' o 'reprogramada'), con una
// accion suya que cuente en el periodo (`accionCuenta`: la fecha de la ACCION
// manda). Se cuenta cada novedad una vez. No entran las que HOY estan
// descartadas. Como termino cada una sale de su ultimo tracking HOY
// (`resultadoEntrega`): entregada, devuelta (devuelto, no entregado, anulado)
// o sigue abierta.
//
// Efectividad = entregadas / (entregadas + devueltas): solo sobre las ya
// cerradas, porque las abiertas todavia pueden ir para cualquier lado (se
// muestran aparte). Con menos de MIN_CERRADAS_EFECTIVIDAD cerradas no se da %.
//
// La usan la columna (`resumenNovedades`) y el resumen de la lista de la
// persona (`novedadesDePersona` -> "De las N que reprogramó o dio por
// resueltas"), con los mismos datos: tests/productividad-novedades-efectividad.test.ts.

export const ESTADOS_RESOLUCION_POSITIVA: readonly string[] = ["resuelta", "reprogramada"];
/** Con menos cerradas que esto, el % no se muestra (1 de 1 no es 100 %). */
export const MIN_CERRADAS_EFECTIVIDAD = 5;

export function esResolucionPositiva(a: Pick<AccionNovedad, "kind" | "to_status">): boolean {
  if (a.kind === "reprogramada") return true;
  return a.kind === "estado_cambiado" && ESTADOS_RESOLUCION_POSITIVA.includes(String(a.to_status ?? "").trim());
}

interface EstadoHoy {
  status?: string | null;
  group?: string | null;
}

function estadoHoy(a: Pick<AccionNovedad, "incidents">): EstadoHoy {
  return { status: a.incidents?.status ?? null, group: a.incidents?.last_tracking_group ?? null };
}

/** Como terminaron las novedades resueltas, sin las que hoy estan descartadas. */
export function conteoEfectividad(items: Iterable<EstadoHoy>): ConteoResultados {
  const c = conteoVacio();
  for (const it of Array.from(items)) {
    if (String(it.status ?? "").trim() === "descartada") continue;
    c.total += 1;
    c[resultadoEntrega(it.group).clave] += 1;
  }
  return c;
}

export function cerradas(c: Pick<ConteoResultados, "entregado" | "devuelto">): number {
  return c.entregado + c.devuelto;
}

/** entregadas / cerradas (0..1), o null si hay menos de MIN_CERRADAS_EFECTIVIDAD cerradas. */
export function tasaEfectividad(c: Pick<ConteoResultados, "entregado" | "devuelto">): number | null {
  const n = cerradas(c);
  return n >= MIN_CERRADAS_EFECTIVIDAD ? c.entregado / n : null;
}

/** "41%" (como "% del total" en la misma tabla), o "—" con muestra chica. */
export function textoEfectividad(c: Pick<ConteoResultados, "entregado" | "devuelto">): string {
  const t = tasaEfectividad(c);
  return t == null ? "—" : `${Math.round(t * 100)}%`;
}

/**
 * Ordena por Efectividad (mayor o menor primero). Las de muestra chica (sin %)
 * van SIEMPRE al final, en los dos sentidos: nadie queda primero con 1 de 1.
 * Empates: mas cerradas primero.
 */
export function ordenarPorEfectividad<T>(filas: readonly T[], de: (f: T) => ConteoResultados, sentido: "desc" | "asc"): T[] {
  const signo = sentido === "desc" ? -1 : 1;
  const conTasa = filas.filter((f) => tasaEfectividad(de(f)) != null);
  const sinTasa = filas.filter((f) => tasaEfectividad(de(f)) == null);
  conTasa.sort((a, b) => signo * (tasaEfectividad(de(a))! - tasaEfectividad(de(b))!) || cerradas(de(b)) - cerradas(de(a)));
  sinTasa.sort((a, b) => cerradas(de(b)) - cerradas(de(a)) || de(b).total - de(a).total);
  return [...conTasa, ...sinTasa];
}

/** La frase completa de una celda (title / aria-label). */
export function explicacionEfectividad(c: ConteoResultados, quien: string): string {
  const n = cerradas(c);
  if (!c.total) return `${quien}: ninguna novedad reprogramada o dada por resuelta en el período.`;
  const abiertas = c.abierto ? `; ${c.abierto} ${c.abierto === 1 ? "sigue abierta" : "siguen abiertas"}` : "";
  const base = `${quien}: de ${c.total} que reprogramó o dio por resueltas, ${c.entregado} ${c.entregado === 1 ? "entregada" : "entregadas"} de ${n} ${n === 1 ? "cerrada" : "cerradas"}${abiertas}`;
  const t = tasaEfectividad(c);
  return t == null ? `${base}. Muy pocas cerradas para dar un %.` : `${base}. Efectividad ${textoEfectividad(c)}.`;
}

export interface ResumenResultados {
  /** Todas las novedades de la lista. */
  todas: ConteoResultados;
  /** Las que resolvio (regla de la columna Efectividad). */
  resueltas: ConteoResultados;
}

/**
 * Resumen de arriba de la lista: de las novedades listadas, cuantas terminaron
 * entregadas, devueltas o siguen abiertas; y lo mismo para las que esa persona
 * resolvio con la regla de la columna Efectividad (sin las descartadas).
 */
export function resumenResultados(
  items: ReadonlyArray<{ group?: string | null; status?: string | null; resolvio: boolean }>
): ResumenResultados {
  const todas = conteoVacio();
  for (const it of items) {
    todas.total += 1;
    todas[resultadoEntrega(it.group).clave] += 1;
  }
  return { todas, resueltas: conteoEfectividad(items.filter((it) => it.resolvio)) };
}
