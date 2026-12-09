// Las filas de liquidación de la vista, al día con la base (09/12/2026).
//
// POR QUE EXISTE: la vista lee las filas de la copia del dataset, que ahora se
// reconstruye unos minutos después de subir o borrar (cron finance-pendientes).
// Al subir «Liquidación CR.xlsx» (1119 filas) se veía «Mostrando 0 de 0 filas»
// hasta la reconstrucción. La lista de liquidaciones sí se lee de la base: con
// esa lista se sabe qué falta (recién subidas) y qué sobra (recién borradas).
//
// Puro: se prueba en tests/settlements-view-fresh.test.ts.

export function importsADesfasados(
  filasDataset: Array<{ import_id: number }>,
  importsEnBase: Array<{ id: number }>,
): { faltan: number[]; vigentes: Set<number> } {
  const vigentes = new Set(importsEnBase.map((i) => Number(i.id)));
  const enDataset = new Set(filasDataset.map((r) => Number(r.import_id)));
  const faltan = Array.from(vigentes).filter((id) => !enDataset.has(id));
  return { faltan, vigentes };
}

/** Las del dataset que siguen existiendo + las recién subidas, leídas de la base. */
export function filasAlDia<T extends { import_id: number }>(filasDataset: T[], vigentes: Set<number>, nuevas: T[]): T[] {
  return [...filasDataset.filter((r) => vigentes.has(Number(r.import_id))), ...nuevas];
}
