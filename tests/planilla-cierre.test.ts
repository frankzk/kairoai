import { describe, expect, it } from "vitest";
import { gastosDeAbonosVigentes, mesesDelCierre, nombreMes, textoMotivo, verificarCierre } from "@/lib/planilla-cierre";

const abono = (id: number, amount_crc: number, expense_id: number | null, voided_at: string | null = null) => ({
  id,
  amount_crc,
  paid_on: "2026-12-05",
  expense_id,
  voided_at,
});

describe("verificarCierre", () => {
  it("cuadra cuando cada abono vigente tiene su gasto con el mismo monto", () => {
    const r = verificarCierre(
      [abono(1, 100000, 10), abono(2, 50000.5, 11)],
      [
        { id: 10, amount: 100000, month: "2026-12" },
        { id: 11, amount: 50000.5, month: "2026-12" },
      ]
    );
    expect(r).toMatchObject({ ok: true, abonado: 150000.5, en_cierre: 150000.5, abonos: 2, meses: ["2026-12"], faltantes: [] });
  });

  it("ignora los abonos anulados (su gasto se borró a propósito)", () => {
    const r = verificarCierre([abono(1, 100000, 10), abono(2, 9999, 11, "2026-12-06")], [{ id: 10, amount: 100000, month: "2026-12" }]);
    expect(r.ok).toBe(true);
    expect(r.abonos).toBe(1);
    expect(r.abonado).toBe(100000);
  });

  it("avisa del abono sin gasto, del gasto borrado y del monto distinto", () => {
    const r = verificarCierre(
      [abono(1, 100, null), abono(2, 200, 20), abono(3, 300, 30)],
      [{ id: 30, amount: 250, month: "2026-11" }]
    );
    expect(r.ok).toBe(false);
    expect(r.faltantes.map((f) => [f.abono_id, f.motivo])).toEqual([
      [1, "sin_gasto"],
      [2, "gasto_borrado"],
      [3, "monto_distinto"],
    ]);
    expect(r.faltantes[2]).toMatchObject({ esperado: 300, en_gastos: 250 });
    expect(r.abonado).toBe(600);
    expect(r.en_cierre).toBe(250);
  });

  it("tolera diferencias de redondeo de un céntimo", () => {
    expect(verificarCierre([abono(1, 100.004, 10)], [{ id: 10, amount: 100, month: "2026-12" }]).ok).toBe(true);
  });

  it("junta los meses del cierre donde cayeron los abonos", () => {
    const r = verificarCierre(
      [abono(1, 1, 10), abono(2, 1, 11)],
      [
        { id: 11, amount: 1, month: "2027-01" },
        { id: 10, amount: 1, month: "2026-12" },
      ]
    );
    expect(r.meses).toEqual(["2026-12", "2027-01"]);
  });
});

describe("textos", () => {
  it("lista solo los gastos de abonos vigentes, sin repetir", () => {
    expect(gastosDeAbonosVigentes([abono(1, 1, 10), abono(2, 1, 10), abono(3, 1, 12, "x"), abono(4, 1, null)])).toEqual([10]);
  });

  it("nombra los meses", () => {
    expect(nombreMes("2026-12")).toBe("diciembre 2026");
    expect(mesesDelCierre([])).toBe("");
    expect(mesesDelCierre(["2026-11", "2026-12"])).toBe("noviembre y diciembre 2026");
    expect(mesesDelCierre(["2026-12", "2027-01"])).toBe("diciembre 2026 y enero 2027");
  });

  it("explica cada motivo", () => {
    expect(textoMotivo("sin_gasto")).toBe("no tiene gasto");
    expect(textoMotivo("gasto_borrado")).toBe("su gasto fue borrado");
    expect(textoMotivo("monto_distinto")).toBe("su gasto tiene otro monto");
  });
});
