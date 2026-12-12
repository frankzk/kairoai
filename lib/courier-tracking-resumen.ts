import { getDB } from "@/lib/db";
import { getForzaPrepareAt, getMoovinPrepareAt } from "@/lib/finance-orders";
import type { ForzaTrackingResumen, MoovinTrackingResumen } from "@/lib/finance-types";

/**
 * Lecturas livianas del rastreo de Moovin y Forza para la pantalla de Finanzas.
 *
 * POR QUE EXISTE: la pantalla bajaba la tabla entera con el historial de cada
 * guia cada vez que se abria. El 12/12/2026 eso eran 18.376 guias y 57 MB en
 * Costa Rica (55 MB solo de `events`) y 15 MB en Honduras: la funcion los
 * cargaba completos en memoria para serializarlos y se cortaba, y el navegador
 * los guardaba completos para pintar una etiqueta por fila.
 *
 * Ahora la pantalla recibe solo las columnas del estado, y el historial se lee
 * en dos momentos puntuales: al abrir una guia (una fila) y al exportar (la
 * fecha de "Por preparar", que se reduce pagina por pagina sin acumular los
 * eventos).
 */

export const COLUMNAS_RESUMEN_MOOVIN = "id_package,latest_status,latest_group,latest_at,has_incident";
export const COLUMNAS_RESUMEN_FORZA =
  "guide_number,tracking_number,latest_status,latest_group,latest_at,has_incident";

const PAGINA = 1000;
/** Tope de seguridad: 100.000 guias. Hoy la tabla mas grande tiene 18.376. */
const MAX_PAGINAS = 100;
const CONCURRENCIA = 5;

type Evento = { code?: string; date?: string | null };

/**
 * Lee una tabla completa por lotes de paginas concurrentes, ordenada por su
 * clave (estable: no depende de `checked_at`, que cambia mientras el cron
 * reconsulta guias). Solo para columnas livianas.
 */
async function leerResumen<T>(
  tabla: string,
  columnas: string,
  clave: string,
  storeId: number | null
): Promise<T[]> {
  const todo: T[] = [];
  for (let base = 0; base < MAX_PAGINAS; base += CONCURRENCIA) {
    const paginas = await Promise.all(
      Array.from({ length: Math.min(CONCURRENCIA, MAX_PAGINAS - base) }, (_, i) => {
        const desde = (base + i) * PAGINA;
        let consulta = getDB().from(tabla).select(columnas);
        if (storeId != null) consulta = consulta.eq("store_id", storeId);
        return consulta.order(clave, { ascending: true }).range(desde, desde + PAGINA - 1);
      })
    );
    let ultima = false;
    for (const { data, error } of paginas) {
      if (error) throw new Error(`${tabla}: ${error.message}`);
      const pagina = (data ?? []) as T[];
      for (const fila of pagina) todo.push(fila);
      if (pagina.length < PAGINA) ultima = true;
    }
    if (ultima) break;
  }
  return todo;
}

export function listMoovinTrackingResumen(): Promise<MoovinTrackingResumen[]> {
  return leerResumen<MoovinTrackingResumen>("moovin_tracking", COLUMNAS_RESUMEN_MOOVIN, "id_package", null);
}

export function listForzaTrackingResumen(storeId: number): Promise<ForzaTrackingResumen[]> {
  return leerResumen<ForzaTrackingResumen>("forza_tracking", COLUMNAS_RESUMEN_FORZA, "guide_number", storeId);
}

/**
 * Fecha de ingreso a "Por preparar" de cada guia, por su clave. Recorre la
 * tabla de a una pagina (paginado por clave, en serie) y de cada pagina se
 * queda solo con la fecha: los eventos se descartan antes de pedir la
 * siguiente, asi el pico de memoria es una pagina y no la tabla.
 */
async function leerPreparado(
  tabla: string,
  clave: string,
  storeId: number | null,
  fechaDe: (eventos: Evento[] | null | undefined) => string | null
): Promise<Record<string, string>> {
  const preparado: Record<string, string> = {};
  let ultima: string | null = null;
  for (let i = 0; i < MAX_PAGINAS; i++) {
    let consulta = getDB().from(tabla).select(`${clave},events`);
    if (storeId != null) consulta = consulta.eq("store_id", storeId);
    if (ultima != null) consulta = consulta.gt(clave, ultima);
    const { data, error } = await consulta.order(clave, { ascending: true }).limit(PAGINA);
    if (error) throw new Error(`${tabla}: ${error.message}`);
    const pagina = (data ?? []) as unknown as Array<Record<string, unknown>>;
    for (const fila of pagina) {
      const id = String(fila[clave] ?? "");
      const fecha = fechaDe(fila.events as Evento[] | null | undefined);
      if (id && fecha) preparado[id] = fecha;
    }
    if (pagina.length < PAGINA) break;
    const siguiente = String(pagina[pagina.length - 1][clave] ?? "");
    // Sin clave no se puede avanzar: cortar antes que repetir la misma pagina.
    if (!siguiente || siguiente === ultima) break;
    ultima = siguiente;
  }
  return preparado;
}

/** { id_package: fecha ISO } de las guias de Moovin que ya tienen ese evento. */
export function leerPreparadoMoovin(): Promise<Record<string, string>> {
  return leerPreparado("moovin_tracking", "id_package", null, getMoovinPrepareAt);
}

/** { guide_number: fecha ISO } de las guias de Forza de la tienda. */
export function leerPreparadoForza(storeId: number): Promise<Record<string, string>> {
  return leerPreparado("forza_tracking", "guide_number", storeId, getForzaPrepareAt);
}
