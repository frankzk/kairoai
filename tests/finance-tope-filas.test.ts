// POR QUE ESTE TEST EXISTE: con un tope de 20 000 filas, Costa Rica (20 550
// filas de liquidación el 09/12/2026) perdía las 550 más viejas: de
// «Liquidación CR.xlsx» se veían 573 de 1119 y sus pedidos seguían «Sin
// liquidación». El tope tiene que quedar holgado sobre lo que ya hay.
import { describe, expect, it } from "vitest";
import { MAX_FILAS_POR_TABLA } from "@/lib/finance";

describe("tope de filas de liquidación y logística", () => {
  it("cubre de sobra las 20 550 de Costa Rica y las 17 177 de logística de Honduras", () => {
    expect(MAX_FILAS_POR_TABLA).toBeGreaterThanOrEqual(4 * 20_550);
  });
});
