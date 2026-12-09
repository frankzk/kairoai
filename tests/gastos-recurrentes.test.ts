// Gastos recurrentes (09/12/2026).
//
// POR QUE ESTE TEST EXISTE: iComfly (USD 45 al mes) de Costa Rica faltó de
// agosto a noviembre porque se cargaba a mano; y en Honduras los gastos en
// dólares se convertían "a colones" aunque la tienda cuenta en lempiras.
import { describe, expect, it } from "vitest";
import { convertirAMonedaTienda, fechaDelMes, gastoQueToca, notaDelGasto, proximoCobro } from "@/lib/gastos-recurrentes";

const icomfly = { id: 7, active: true, day_of_month: 31, last_month: "2026-11", amount: 45, currency: "USD", rate: null };

describe("gastos recurrentes", () => {
  it("el día 31 es el último día de cada mes", () => {
    expect(fechaDelMes("2026-02", 31)).toBe("2026-02-28");
    expect(fechaDelMes("2026-11", 31)).toBe("2026-11-30");
    expect(fechaDelMes("2026-12", 31)).toBe("2026-12-31");
    expect(fechaDelMes("2026-12", 5)).toBe("2026-12-05");
  });

  it("crea el gasto del mes una sola vez, desde el día del cobro", () => {
    expect(gastoQueToca(icomfly, "2026-12-30")).toBeNull(); // todavía no es el 31
    expect(gastoQueToca(icomfly, "2026-12-31")).toEqual({ month: "2026-12", fecha: "2026-12-31" });
    expect(gastoQueToca({ ...icomfly, last_month: "2026-12" }, "2026-12-31")).toBeNull(); // ya se creó
    expect(gastoQueToca({ ...icomfly, active: false }, "2026-12-31")).toBeNull(); // en pausa
    // Creado a mitad de mes con un día ya pasado: el de este mes se crea hoy.
    expect(gastoQueToca({ ...icomfly, day_of_month: 5, last_month: null }, "2026-12-09")).toEqual({ month: "2026-12", fecha: "2026-12-05" });
  });

  it("dice cuándo es el próximo cobro", () => {
    expect(proximoCobro(icomfly, "2026-12-09")).toBe("2026-12-31");
    expect(proximoCobro({ ...icomfly, last_month: "2026-12" }, "2026-12-31")).toBe("2027-01-31");
  });

  it("convierte a la moneda de la tienda: colones con Hacienda, lempiras con la tasa puesta", () => {
    expect(convertirAMonedaTienda(icomfly, "CRC", 442.81)).toEqual({ monto: 19926.45, tasa: 442.81 });
    expect(convertirAMonedaTienda({ ...icomfly, rate: 26.1 }, "HNL", 442.81)).toEqual({ monto: 1174.5, tasa: 26.1 });
    // Honduras sin tasa: no se inventa (antes se usaba la de colones).
    expect(convertirAMonedaTienda(icomfly, "HNL", 442.81)).toEqual({ error: "Falta el tipo de cambio USD→HNL: ponlo en el gasto recurrente." });
    expect(convertirAMonedaTienda(icomfly, "USD", null)).toEqual({ monto: 45, tasa: 1 });
  });

  it("la nota trae el monto original y la tasa, como los gastos cargados a mano", () => {
    expect(notaDelGasto(icomfly, "CRC", 442.81)).toBe("Monto original: USD 45.00\nTipo de cambio USD->CRC: 442.81\nNota: gasto recurrente #7");
    expect(notaDelGasto(icomfly, "USD", 1)).toBe("Nota: gasto recurrente #7");
  });
});
