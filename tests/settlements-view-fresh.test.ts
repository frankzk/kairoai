// Filas de liquidación al día aunque el dataset se reconstruya después.
//
// POR QUE ESTE TEST EXISTE: el 09/12/2026 «Liquidación CR.xlsx» (1119 filas,
// todas cruzadas) se veía con «Mostrando 0 de 0 filas» hasta que el cron
// reconstruyó el dataset unos minutos después de subirla.
import { describe, expect, it } from "vitest";
import { filasAlDia, importsADesfasados } from "@/lib/settlements-view-fresh";

describe("filas de la vista de liquidaciones", () => {
  const dataset = [
    { import_id: 9, guia: "A" },
    { import_id: 72, guia: "B" }, // la copia de E6354D que se borró
  ];
  const base = [{ id: 9 }, { id: 111 }]; // 111 = Liquidación CR.xlsx, recién subida

  it("sabe cuáles faltan (recién subidas) y cuáles siguen existiendo", () => {
    const { faltan, vigentes } = importsADesfasados(dataset, base);
    expect(faltan).toEqual([111]);
    expect(Array.from(vigentes)).toEqual([9, 111]);
  });

  it("agrega las recién subidas y quita las recién borradas", () => {
    const { vigentes } = importsADesfasados(dataset, base);
    const filas = filasAlDia(dataset, vigentes, [{ import_id: 111, guia: "2328091" }]);
    expect(filas.map((f) => f.guia)).toEqual(["A", "2328091"]);
  });
});
