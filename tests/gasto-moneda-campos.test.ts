// Gastos → Varios: los campos de moneda se dibujan con la moneda de la tienda.
//
// POR QUE ESTE TEST EXISTE: el formulario decía «Colones (CRC)», «Tipo de
// cambio USD a colones» y «CRC por 1 USD» también en Honduras, y guardaba el
// gasto con el tipo de cambio del colón. Este test dibuja los campos en cada
// tienda.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GastoMonedaCampos } from "../components/GastoMonedaCampos";

const nada = () => {};
const dibujar = (extra: Partial<Parameters<typeof GastoMonedaCampos>[0]>) =>
  renderToStaticMarkup(
    createElement(GastoMonedaCampos, {
      monedaTienda: "HNL",
      moneda: "USD",
      monto: "374",
      tipoCambio: "26.92",
      pista: "TC del dia: 26.92 HNL por 1 USD",
      convertido: "L 10,068",
      onMoneda: nada,
      onMonto: nada,
      onTipoCambio: nada,
      ...extra,
    })
  );

describe("campos de moneda del gasto", () => {
  it("en Honduras ofrece lempiras y convierte a lempiras", () => {
    const html = dibujar({});
    expect(html).toContain("Lempiras (HNL)");
    expect(html).toContain("Dólares (USD)");
    expect(html).toContain("Soles (PEN)");
    expect(html).not.toContain("Colones");
    expect(html).not.toContain("CRC");
    expect(html).toContain("Monto pagado en dólares");
    expect(html).toContain("Tipo de cambio USD a lempiras");
    expect(html).toContain('placeholder="HNL por 1 USD"');
    expect(html).toContain("TC del dia: 26.92 HNL por 1 USD · autocompletado, editable");
    expect(html).toContain("Se guardara en cierre mensual como L 10,068.");
  });

  it("pagado en lempiras no pide tipo de cambio", () => {
    const html = dibujar({ moneda: "HNL", tipoCambio: "", pista: "", convertido: "" });
    expect(html).toContain("Monto en lempiras");
    expect(html).not.toContain("Tipo de cambio");
    expect(html).toContain("Se guardara en cierre mensual sin conversion.");
  });

  it("sin monto o sin tipo de cambio dice a qué moneda va a convertir", () => {
    expect(dibujar({ convertido: "" })).toContain("Ingresa monto y tipo de cambio para calcular el gasto en lempiras.");
  });

  it("en Costa Rica sigue siendo colones; en El Salvador, dólares sin repetir", () => {
    const cr = dibujar({ monedaTienda: "CRC", convertido: "₡165 196" });
    expect(cr).toContain("Colones (CRC)");
    expect(cr).toContain("Tipo de cambio USD a colones");
    const sv = dibujar({ monedaTienda: "USD", moneda: "USD", tipoCambio: "", pista: "", convertido: "" });
    expect(sv.match(/\(USD\)/g)).toHaveLength(1);
    expect(sv).toContain("Monto en dólares");
    expect(sv).not.toContain("Tipo de cambio");
  });
});
