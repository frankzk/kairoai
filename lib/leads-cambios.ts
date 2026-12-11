// Refresco automatico del tablero de Leads (11/12/2026).
//
// POR QUE EXISTE: la pantalla de Leads solo cargaba al abrirla o al tocar
// "Actualizar"; un lead que ya estaba en Kairo no se veia hasta entonces. Ahora
// el tablero pide cada 25 s SOLO lo que cambio desde la ultima vez
// (GET /api/leads?desde=…) y lo mezcla con lo que ya tiene, sin recargar la
// lista entera (miles de leads). Puro y sin base: lo usan la ruta y el tablero.

/** Cada cuanto pregunta el tablero por cambios. */
export const REFRESCO_LEADS_MS = 25_000;
/** Los conteos de las pestañas se recalculan como mucho cada 2 minutos. */
export const REFRESCO_CONTEOS_MS = 120_000;
/** Tope de filas por respuesta de cambios. */
export const MAX_CAMBIOS = 500;
/**
 * Un cambio solo interesa si el lead tuvo actividad hace poco: el cron
 * reescribe ~1.000 leads por tienda cada 5 minutos y casi ninguno cambio de
 * verdad. 30 minutos cubre de sobra el atraso con que un chat entra a Kairo.
 */
export const VENTANA_ACTIVIDAD_MS = 30 * 60_000;
/** Solape entre una consulta y la siguiente, para no perder nada en el borde. */
const SOLAPE_MS = 5_000;

/** "desde" de la proxima consulta a partir de la hora del servidor de la anterior. */
export function siguienteDesde(ahoraServidorIso: string): string | null {
  const t = Date.parse(ahoraServidorIso);
  return Number.isFinite(t) ? new Date(t - SOLAPE_MS).toISOString() : null;
}

/** Lee y valida el parametro `desde` (ISO). null = no es una consulta de cambios. */
export function leerDesde(valor: string | null | undefined, ahora = Date.now()): string | null {
  if (!valor) return null;
  const t = Date.parse(valor);
  if (!Number.isFinite(t)) return null;
  // Nunca mas de un dia atras: para eso esta la carga completa.
  return new Date(Math.max(t, ahora - 86_400_000)).toISOString();
}

/** Limite inferior de `last_interaction_at` para una consulta de cambios. */
export function actividadDesde(desdeIso: string): string {
  return new Date(Date.parse(desdeIso) - VENTANA_ACTIVIDAD_MS).toISOString();
}

export interface LeadCambiado {
  id: number;
  /** Ya no es de trabajo (cerrado, descartado o con pedido): sale del tablero. */
  en_archivo?: boolean;
}

/**
 * Mezcla los cambios con la lista de trabajo: reemplaza en su lugar los que ya
 * estaban, quita los que pasaron al archivo y pone los nuevos arriba (son los
 * de actividad mas reciente). Devuelve la MISMA lista si no cambio nada, para
 * no redibujar el tablero.
 */
export function mezclarCambios<T extends LeadCambiado>(lista: T[], cambios: T[]): { lista: T[]; nuevos: number } {
  if (!cambios.length) return { lista, nuevos: 0 };
  const porId = new Map(cambios.map((c) => [c.id, c]));
  const vistos = new Set<number>();
  const resultado: T[] = [];
  for (const lead of lista) {
    const cambio = porId.get(lead.id);
    if (!cambio) {
      resultado.push(lead);
      continue;
    }
    vistos.add(lead.id);
    if (!cambio.en_archivo) resultado.push(cambio);
  }
  const nuevos = cambios.filter((c) => !vistos.has(c.id) && !c.en_archivo);
  return { lista: [...nuevos, ...resultado], nuevos: nuevos.length };
}

/** Lo mismo para el archivo, si esta cargado: entran los que se archivaron y salen los que se reabrieron. */
export function mezclarArchivo<T extends LeadCambiado>(archivo: T[], cambios: T[]): T[] {
  if (!cambios.length) return archivo;
  const porId = new Map(cambios.map((c) => [c.id, c]));
  const vistos = new Set<number>();
  const resultado: T[] = [];
  for (const lead of archivo) {
    const cambio = porId.get(lead.id);
    if (!cambio) {
      resultado.push(lead);
      continue;
    }
    vistos.add(lead.id);
    if (cambio.en_archivo) resultado.push(cambio);
  }
  return [...cambios.filter((c) => c.en_archivo && !vistos.has(c.id)), ...resultado];
}
