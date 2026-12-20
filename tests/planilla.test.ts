import { describe, expect, it } from "vitest";
import {
  AVISO_MS,
  avisoSinAbonos,
  duracionDelAviso,
  formatoMonto,
  pagosAnterioresPorMes,
  montoEnColones,
  moverQuincena,
  notaGasto,
  nombreQuincena,
  puedeCerrar,
  quincenaDe,
  quincenaDeFecha,
  totalesLinea,
  totalesQuincena,
} from "@/lib/planilla";

describe("quincenas", () => {
  it("calcula las fechas de cada mitad, con fin de mes real", () => {
    expect(quincenaDe("2026-11-1")).toEqual({ startsOn: "2026-11-01", endsOn: "2026-11-15" });
    expect(quincenaDe("2026-11-2")).toEqual({ startsOn: "2026-11-16", endsOn: "2026-11-30" });
    expect(quincenaDe("2028-02-2")).toEqual({ startsOn: "2028-02-16", endsOn: "2028-02-29" });
    expect(quincenaDe("2026-13-1")).toBeNull();
    expect(quincenaDe("2026-11-3")).toBeNull();
  });

  it("ubica una fecha y se mueve entre quincenas y años", () => {
    expect(quincenaDeFecha("2026-11-15")).toBe("2026-11-1");
    expect(quincenaDeFecha("2026-11-16")).toBe("2026-11-2");
    expect(moverQuincena("2026-12-2", 1)).toBe("2027-01-1");
    expect(moverQuincena("2027-01-1", -1)).toBe("2026-12-2");
    expect(moverQuincena("2026-11-1", -1)).toBe("2026-10-2");
    expect(nombreQuincena("2026-11-2")).toBe("16 al 30 de noviembre 2026");
  });
});

describe("totales por persona", () => {
  it("suma extras y resta rebajos; los abonos anulados no cuentan", () => {
    const t = totalesLinea(
      150000,
      [
        { kind: "extra", amount: 12000 },
        { kind: "bono", amount: 10000 },
        { kind: "rebajo", amount: 5000 },
        { kind: "ccss", amount: 15975 },
      ],
      [
        { amount: 50000 },
        { amount: 30000, voided_at: "2026-11-10T10:00:00Z" },
      ]
    );
    expect(t).toEqual({ base: 150000, sumas: 22000, restas: 20975, total: 151025, abonado: 50000, saldo: 101025, estado: "parcial" });
  });

  it("estados", () => {
    expect(totalesLinea(100, [], []).estado).toBe("pendiente");
    expect(totalesLinea(100, [], [{ amount: 100 }]).estado).toBe("pagado");
    expect(totalesLinea(100, [], [{ amount: 120 }]).estado).toBe("sobrepago");
    expect(totalesLinea(0, [], []).estado).toBe("sin_monto");
  });

  it("totales de la quincena por moneda y cierre", () => {
    const a = { moneda: "CRC", totales: totalesLinea(100, [], [{ amount: 100 }]) };
    const b = { moneda: "CRC", totales: totalesLinea(200, [], [{ amount: 50 }]) };
    const c = { moneda: "USD", totales: totalesLinea(300, [], []) };
    expect(totalesQuincena([a, b, c])).toEqual([
      { moneda: "CRC", total: 300, abonado: 150, saldo: 150, personas: 2, pagadas: 1 },
      { moneda: "USD", total: 300, abonado: 0, saldo: 300, personas: 1, pagadas: 0 },
    ]);
    expect(puedeCerrar([a, b])).toBe(false);
    expect(puedeCerrar([a])).toBe(true);
    expect(puedeCerrar([])).toBe(false);
  });

  it("formato de montos", () => {
    const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
    expect(plain(formatoMonto(151025, "CRC"))).toBe("₡151 025");
    expect(plain(formatoMonto(-500, "CRC"))).toBe("−₡500");
    expect(plain(formatoMonto(250.5, "PEN"))).toBe("S/ 250,5");
  });

  it("convierte el abono a colones con la nota que Gastos lee", () => {
    expect(montoEnColones("PEN", 1200, 141.25)).toBe(169500);
    expect(montoEnColones("CRC", 50000, null)).toBe(50000);
    expect(notaGasto("PEN", 1200, 141.25, "Abono 1")).toBe("Monto original: PEN 1200.00\nTipo de cambio PEN->CRC: 141.25\nNota: Abono 1");
    expect(notaGasto("CRC", 50000, null, "x")).toBe("x");
  });
});

// 20/12/2026: la planilla vive solo en su pestaña. La 2.ª quincena de
// noviembre se cerró sin abonos y el Cierre mensual quedó sin planilla.
describe("aviso de quincena sin abonos", () => {
  const linea = (total: number, abonado: number) => ({ totales: { total, abonado } });

  it("avisa una quincena cerrada con montos y sin abonos", () => {
    expect(avisoSinAbonos({ status: "cerrada" }, [linea(1000, 0), linea(500, 0)])).toMatch(/se cerró sin abonos/);
  });

  it("avisa también si se cerró sin montos ni abonos", () => {
    expect(avisoSinAbonos({ status: "cerrada" }, [linea(0, 0)])).toMatch(/sin montos ni abonos/);
  });

  it("no avisa una quincena abierta, una con abonos ni una vacía", () => {
    expect(avisoSinAbonos({ status: "abierta" }, [linea(1000, 0)])).toBeNull();
    expect(avisoSinAbonos({ status: "cerrada" }, [linea(1000, 1000)])).toBeNull();
    expect(avisoSinAbonos({ status: "cerrada" }, [])).toBeNull();
    expect(avisoSinAbonos(null, [linea(1000, 0)])).toBeNull();
  });
});

describe("pagos anteriores (cargados a mano en Gastos)", () => {
  const pago = (id: number, expense_date: string, amount: number | string, platform = "Persona A") => ({
    id,
    expense_date,
    month: expense_date.slice(0, 7),
    platform,
    category: "Sueldo quincena",
    description: "",
    amount,
  });

  it("agrupa por mes, el más reciente primero, con su total", () => {
    const meses = pagosAnterioresPorMes([
      pago(1, "2026-07-15", 100),
      pago(2, "2026-08-15", "250.5"),
      pago(3, "2026-08-30", 49.5, "Persona B"),
    ]);
    expect(meses.map((m) => [m.mes, m.total, m.pagos.map((p) => p.id)])).toEqual([
      ["2026-08", 300, [3, 2]],
      ["2026-07", 100, [1]],
    ]);
  });

  it("sin pagos, sin meses", () => {
    expect(pagosAnterioresPorMes([])).toEqual([]);
  });
});

// 20/12/2026: el aviso de lo que se acaba de hacer pasó a flotar abajo a la
// derecha y se va solo; antes quedaba fijo arriba de la quincena.
describe("cuánto dura el aviso flotante", () => {
  it("un aviso corto se va a los 5 segundos", () => {
    expect(AVISO_MS).toBe(5000);
    expect(duracionDelAviso("Abono registrado a Persona A.", false)).toBe(5000);
  });

  it("un resumen largo dura lo que toma leerlo, hasta 20 segundos", () => {
    expect(duracionDelAviso("x".repeat(200), false)).toBe(12000);
    expect(duracionDelAviso("x".repeat(2000), false)).toBe(20000);
  });

  it("un error no se va solo", () => {
    expect(duracionDelAviso("No se pudo guardar.", true)).toBeNull();
  });
});
