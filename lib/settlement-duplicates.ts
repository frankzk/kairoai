// No dejar entrar una liquidación que ya está en Kairo (09/12/2026).
//
// POR QUE EXISTE: en Costa Rica la liquidación «E6354D» (10/11/2026, 418
// envíos, ₡3 920 370) quedó dos veces: se subió el mismo Excel dos veces y nada
// lo frenaba. Cada fila contaba doble en Liquidaciones y en el cierre.
//
// Es la misma liquidación si:
// - el nombre del archivo es el mismo (sin la extensión, sin el " (1)" que pone
//   el navegador al bajarlo otra vez, sin mayúsculas ni espacios de más), o
// - la mitad o más de sus guías ya está en otra liquidación de la tienda (la
//   misma regla que usa el jalado de Boxful, lib/boxful-sync.ts).
//
// Puro: se prueba en tests/settlement-duplicates.test.ts.

export const PARTE_REPETIDA = 0.5;

/** "Liquidación E6354D (1).XLSX" → "liquidación e6354d". */
export function nombreBase(fileName: string): string {
  return String(fileName ?? "")
    .replace(/\.(xlsx|xls|csv)$/i, "")
    .replace(/\s*\(\d+\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export interface LiquidacionExistente {
  id: number;
  file_name: string;
  period_end?: string | null;
}

/**
 * null si se puede importar; si no, el motivo para la persona.
 * `guiasEnKairo`: guía (en mayúsculas) → id de la liquidación donde ya está.
 */
export function motivoDeDuplicado(
  nueva: { fileName: string; guias: string[] },
  existentes: LiquidacionExistente[],
  guiasEnKairo: Map<string, number>,
): string | null {
  const base = nombreBase(nueva.fileName);
  const mismoNombre = base ? existentes.find((e) => nombreBase(e.file_name) === base) : undefined;
  if (mismoNombre) {
    return `Esta liquidación ya está en Kairo como «${mismoNombre.file_name}»${
      mismoNombre.period_end ? ` (corte ${mismoNombre.period_end})` : ""
    }. No se volvió a importar.`;
  }
  const guias = Array.from(new Set(nueva.guias.map((g) => String(g ?? "").trim().toUpperCase()).filter(Boolean)));
  if (!guias.length) return null;
  const porLiquidacion = new Map<number, number>();
  let repetidas = 0;
  for (const g of guias) {
    const id = guiasEnKairo.get(g);
    if (id == null) continue;
    repetidas += 1;
    porLiquidacion.set(id, (porLiquidacion.get(id) ?? 0) + 1);
  }
  if (repetidas / guias.length < PARTE_REPETIDA) return null;
  const [idPrincipal] = Array.from(porLiquidacion.entries()).sort((a, b) => b[1] - a[1])[0];
  const principal = existentes.find((e) => e.id === idPrincipal);
  return `${repetidas} de ${guias.length} guías ya están en ${
    principal ? `«${principal.file_name}»` : "otra liquidación"
  }: parece la misma liquidación. No se volvió a importar.`;
}

export class LiquidacionDuplicadaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LiquidacionDuplicadaError";
  }
}
