// Gastos: el monto se guarda en la moneda de la tienda (21/12/2026).
//
// POR QUE ESTE TEST EXISTE: el formulario de Gastos convertía todo «a
// colones», en cualquier tienda. En Mireva Honduras (lempiras) un gasto de
// USD 374 quedó como L 169 679, con el tipo de cambio del colón. Hubo que
// corregir 36 gastos a mano en la base. Estas pruebas fijan la regla: un gasto
// se convierte a la moneda de SU tienda.
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ejemploDeMonto,
  etiquetaDelMonto,
  etiquetaDelTipoDeCambio,
  formatoDeTasa,
  monedaDePago,
  monedasDelGasto,
  montoParaGuardar,
  necesitaTipoDeCambio,
  notaDeConversion,
  pagoOriginalDeNota,
  tasaDeLaTabla,
} from "@/lib/gasto-moneda";
import { montoEnTienda, notaGasto } from "@/lib/planilla";

describe("monedas que ofrece cada tienda", () => {
  it("la de la tienda primero, después dólares y soles, sin repetir", () => {
    expect(monedasDelGasto("CRC")).toEqual(["CRC", "USD", "PEN"]);
    expect(monedasDelGasto("HNL")).toEqual(["HNL", "USD", "PEN"]);
    expect(monedasDelGasto("USD")).toEqual(["USD", "PEN"]);
  });

  it("una moneda que la tienda no ofrece es la de la tienda (CRC viejo en Honduras)", () => {
    expect(monedaDePago("CRC", "HNL")).toBe("HNL");
    expect(monedaDePago("usd", "HNL")).toBe("USD");
    expect(monedaDePago("", "USD")).toBe("USD");
    expect(monedaDePago(null, "CRC")).toBe("CRC");
  });

  it("solo pide tipo de cambio si se pagó en otra moneda", () => {
    expect(necesitaTipoDeCambio("USD", "HNL")).toBe(true);
    expect(necesitaTipoDeCambio("USD", "USD")).toBe(false);
    expect(necesitaTipoDeCambio("HNL", "HNL")).toBe(false);
  });

  it("las etiquetas nombran la moneda de la tienda, no siempre colones", () => {
    expect(etiquetaDelMonto("HNL", "HNL")).toBe("Monto en lempiras");
    expect(etiquetaDelMonto("USD", "HNL")).toBe("Monto pagado en dólares");
    expect(etiquetaDelMonto("CRC", "CRC")).toBe("Monto en colones");
    expect(etiquetaDelTipoDeCambio("USD", "HNL")).toBe("Tipo de cambio USD a lempiras");
    expect(etiquetaDelTipoDeCambio("PEN", "USD")).toBe("Tipo de cambio PEN a dólares");
    expect(ejemploDeMonto("USD", "HNL")).toBe("US$ 0.00");
    expect(ejemploDeMonto("HNL", "HNL")).toBe("Monto");
  });

  it("un tipo de cambio chico se muestra con 4 decimales", () => {
    expect(formatoDeTasa(441.7)).toBe("441.70");
    expect(formatoDeTasa(26.92)).toBe("26.92");
    expect(formatoDeTasa(0.26954)).toBe("0.2695");
  });
});

describe("lo que se guarda", () => {
  const form = (extra: Partial<Parameters<typeof montoParaGuardar>[0]> = {}) => ({ amount: "374", currency: "USD", exchange_rate: "26.92", notes: "Factura 12", ...extra });

  it("USD en Honduras queda en lempiras, con la nota del pago original", () => {
    expect(montoParaGuardar(form(), "HNL")).toEqual({
      ok: true,
      amount: 10068.08,
      currency: "HNL",
      notes: "Monto original: USD 374.00\nTipo de cambio USD->HNL: 26.92\nNota: Factura 12",
    });
  });

  it("USD en Costa Rica sigue quedando en colones", () => {
    expect(montoParaGuardar(form({ exchange_rate: "441.7" }), "CRC")).toEqual({
      ok: true,
      amount: 165195.8,
      currency: "CRC",
      notes: "Monto original: USD 374.00\nTipo de cambio USD->CRC: 441.7\nNota: Factura 12",
    });
  });

  it("USD en El Salvador no se convierte: la tienda cuenta en dólares", () => {
    expect(montoParaGuardar(form({ exchange_rate: "" }), "USD")).toEqual({ ok: true, amount: 374, currency: "USD", notes: "Factura 12" });
  });

  it("en la moneda de la tienda no pide tipo de cambio", () => {
    expect(montoParaGuardar(form({ currency: "HNL", exchange_rate: "", notes: "" }), "HNL")).toEqual({ ok: true, amount: 374, currency: "HNL", notes: "" });
    // «CRC» en Honduras es el valor viejo del formulario: son lempiras.
    expect(montoParaGuardar(form({ currency: "CRC", exchange_rate: "" }), "HNL")).toMatchObject({ ok: true, amount: 374, currency: "HNL" });
  });

  it("sin tipo de cambio o sin monto no guarda, y dice qué falta", () => {
    expect(montoParaGuardar(form({ exchange_rate: "" }), "HNL")).toEqual({ ok: false, error: "Ingresa el tipo de cambio USD a lempiras para registrar este gasto." });
    expect(montoParaGuardar(form({ amount: "0" }), "HNL")).toMatchObject({ ok: false });
    expect(montoParaGuardar(form({ amount: "abc" }), "CRC")).toMatchObject({ ok: false });
  });
});

describe("la nota del pago original", () => {
  it("se lee de vuelta, en lempiras y en las notas viejas que decían ->CRC", () => {
    expect(pagoOriginalDeNota(notaDeConversion("USD", "HNL", 374, 26.92, "Factura 12"))).toEqual({ currency: "USD", amount: 374, exchangeRate: 26.92, cleanNotes: "Factura 12" });
    expect(pagoOriginalDeNota("Monto original: PEN 1200.00\nTipo de cambio PEN->CRC: 141.25")).toEqual({ currency: "PEN", amount: 1200, exchangeRate: 141.25, cleanNotes: "" });
  });

  it("una nota común no es un pago original", () => {
    expect(pagoOriginalDeNota("Pago de diciembre")).toBeNull();
    expect(pagoOriginalDeNota(null)).toBeNull();
    expect(pagoOriginalDeNota("Monto original: USD 0")).toBeNull();
  });
});

describe("el abono de planilla va a Gastos en la moneda de la tienda", () => {
  it("soles en Honduras se convierten a lempiras", () => {
    expect(montoEnTienda("PEN", 675, 7.84, "HNL")).toBe(5292);
    expect(notaGasto("PEN", 675, 7.84, "Abono de planilla", "HNL")).toBe("Monto original: PEN 675.00\nTipo de cambio PEN->HNL: 7.84\nNota: Abono de planilla");
  });

  it("en la moneda de la tienda no hay conversión", () => {
    expect(montoEnTienda("HNL", 5000, null, "HNL")).toBe(5000);
    expect(notaGasto("HNL", 5000, null, "Abono de planilla", "HNL")).toBe("Abono de planilla");
    expect(montoEnTienda("USD", 300, null, "USD")).toBe(300);
  });

  it("colones en Honduras sí se convierten (antes pasaban sin tipo de cambio)", () => {
    expect(montoEnTienda("CRC", 50000, 0.061, "HNL")).toBe(3050);
  });
});

describe("GET /api/finance/exchange-rate", () => {
  afterEach(() => vi.unstubAllGlobals());
  const pedir = async (query: string) => {
    const { GET } = await import("@/app/api/finance/exchange-rate/route");
    return GET(new NextRequest(`http://localhost/api/finance/exchange-rate${query}`));
  };
  const proveedor = (rates: Record<string, number>) =>
    vi.fn(async (_url: string) => new Response(JSON.stringify({ result: "success", rates, time_last_update_utc: "Mon, 21 Dec 2026 00:02:31 +0000" })));

  it("devuelve la tasa a la moneda pedida, y a colones si no se pide ninguna", async () => {
    const fetchMock = proveedor({ CRC: 441.7, HNL: 26.92, PEN: 3.47, USD: 1 });
    vi.stubGlobal("fetch", fetchMock);
    const hn = await pedir("?from=USD&to=HNL");
    expect(await hn.json()).toMatchObject({ from: "USD", to: "HNL", rate: 26.92, cached: false });
    // La segunda sale de la misma tabla, sin volver al proveedor.
    const cr = await pedir("?from=USD");
    expect(await cr.json()).toMatchObject({ from: "USD", to: "CRC", rate: 441.7, cached: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://open.er-api.com/v6/latest/USD");
  });

  it("rechaza una moneda que no conoce", async () => {
    vi.stubGlobal("fetch", proveedor({}));
    expect((await pedir("?from=USD&to=XYZ")).status).toBe(400);
    expect((await pedir("?from=EUR&to=HNL")).status).toBe(400);
  });

  it("si el proveedor no trae esa moneda, lo dice", async () => {
    vi.stubGlobal("fetch", proveedor({ USD: 0.27 }));
    expect((await pedir("?from=PEN&to=HNL")).status).toBe(502);
    expect(tasaDeLaTabla({ HNL: 0 }, "HNL")).toBeNull();
    expect(tasaDeLaTabla({ HNL: 7.84 }, "HNL")).toBe(7.84);
  });
});
