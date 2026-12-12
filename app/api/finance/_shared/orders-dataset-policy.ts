export type DatasetCacheReadStatus = "hit" | "miss" | "error";

export type DatasetLoadDecision =
  | "use-l2"
  | "use-stale-l1"
  | "build"
  | "unavailable";

// Un error de Supabase no equivale a un cache miss. Reconstruir el historico
// ante una falla de lectura multiplica el trabajo y termina en timeouts 504.
export function decideDatasetLoad(
  cacheStatus: DatasetCacheReadStatus,
  hasStaleL1: boolean
): DatasetLoadDecision {
  if (cacheStatus === "hit") return "use-l2";
  if (cacheStatus === "miss") return "build";
  return hasStaleL1 ? "use-stale-l1" : "unavailable";
}

// ---------------------------------------------------------------------------
// Memoria de la copia en la instancia (L1), 12/12/2026.
//
// POR QUE EXISTE: las funciones se quedaban sin memoria (11 cortes en 16 h).
// Cada pantalla de Finanzas de Costa Rica usa ~60 MB de JSON (33 MB de filas,
// 19 de liquidaciones, 6 de trazas), que ya cargados ocupan varias veces eso.
// La copia en memoria vencia a los 60 s y se volvia a BAJAR Y PARSEAR ENTERA
// aunque la base no hubiera cambiado, con la copia vieja todavia viva; y una
// copia que nadie usaba no se soltaba nunca. Ahora:
//   1. Revalidar antes de bajar: se pregunta solo la marca `refreshed_at` de
//      cada seccion; si es la misma que ya se tiene, se reusa la copia.
//   2. Una copia sin uso por 10 minutos se suelta.
// ---------------------------------------------------------------------------

/** Una copia en memoria sin uso por este tiempo se suelta. */
export const L1_IDLE_MS = 10 * 60_000;

const mismoInstante = (a: string | null | undefined, b: string | null | undefined) => {
  if (!a || !b) return false;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && ta === tb;
};

/**
 * De las secciones pedidas, cuales se pueden reusar tal cual (la base tiene la
 * misma marca que la copia en memoria) y cuales hay que bajar.
 */
export function separarPorMarca<S extends string>(
  pedidas: readonly S[],
  enMemoria: (seccion: S) => string | null | undefined,
  enBase: (seccion: S) => string | null | undefined
): { reusar: S[]; bajar: S[] } {
  const reusar: S[] = [];
  const bajar: S[] = [];
  for (const seccion of pedidas) (mismoInstante(enMemoria(seccion), enBase(seccion)) ? reusar : bajar).push(seccion);
  return { reusar, bajar };
}

/** Claves cuya copia lleva demasiado sin usarse. */
export function clavesOciosas(
  entradas: ReadonlyMap<string, { usedAt: number }>,
  ahora: number,
  maxIdleMs = L1_IDLE_MS
): string[] {
  const out: string[] = [];
  entradas.forEach((entrada, clave) => {
    if (ahora - entrada.usedAt >= maxIdleMs) out.push(clave);
  });
  return out;
}
