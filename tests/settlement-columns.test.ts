// Las columnas de dinero del Excel de liquidacion de Boxful.
//
// POR QUE ESTE TEST EXISTE: Boxful cambio los titulos de su Excel y Kairo leia
// solo los anteriores: la liquidacion de Honduras del 05/11/2026 entro con las
// 208 filas en 0 (colectado, comision, tarifa y a liquidar), sin ningun aviso.

import { describe, expect, it } from "vitest";
import {
  columnasDeDineroFaltantes,
  montoDeCelda,
  montosDeFilaLiquidacion,
  resumenPorEstado,
} from "../lib/settlement-columns";

// Filas reales (sin datos del cliente) de cada formato.
const ANTERIOR = {
  Orden: "#MIRH12764",
  Estado: "Entregado",
  "No. Guia": "FD34122346",
  "Monto COD": "890.00",
  "Monto de comision COD": "35.60",
  "Com. Tarjeta": "0.00",
  "Costo de entrega": "105.00",
  "Pick&Pack": "31.50",
  Empaque: "0.00",
  "A Liquidar": "717.90",
  "Tipo de Servicio": "COD",
};

const NUEVO = {
  Orden: "#179333226288488053",
  Estado: "Entregado",
  "No. Guia": "FD44707158",
  Pago: "PCE",
  Tipo: "Fulfillment",
  Colectado: "3,339.00",
  "Com. Colectado": "150.25",
  Tarifa: "109.00",
  "Pick&Pack": "53.05",
  Empaque: "0.00",
  Liquidado: "3,026.69",
};

describe("montos de una fila de liquidación", () => {
  it("lee el formato anterior", () => {
    expect(montosDeFilaLiquidacion(ANTERIOR)).toEqual({
      service_type: "COD",
      cod_amount: 890,
      cod_commission: 35.6,
      card_commission: 0,
      delivery_cost: 105,
      pick_pack_cost: 31.5,
      packaging_cost: 0,
      amount_to_liquidate: 717.9,
    });
  });

  it("lee el formato nuevo de Boxful", () => {
    const m = montosDeFilaLiquidacion(NUEVO);
    expect(m).toEqual({
      service_type: "PCE",
      cod_amount: 3339,
      cod_commission: 150.25,
      card_commission: 0,
      delivery_cost: 109,
      pick_pack_cost: 53.05,
      packaging_cost: 0,
      amount_to_liquidate: 3026.69,
    });
    // Lo colectado menos lo que cobra Boxful es lo liquidado (un centavo de redondeo).
    const neto = m.cod_amount - m.cod_commission - m.delivery_cost - m.pick_pack_cost - m.packaging_cost;
    expect(Math.abs(neto - m.amount_to_liquidate)).toBeLessThan(0.02);
  });

  it("un no entregado liquida en negativo", () => {
    const m = montosDeFilaLiquidacion({
      ...NUEVO,
      Estado: "No entregado",
      Colectado: "0.00",
      "Com. Colectado": "0.00",
      "Pick&Pack": "31.50",
      Liquidado: "-140.50",
    });
    expect(m.cod_amount).toBe(0);
    expect(m.amount_to_liquidate).toBe(-140.5);
  });

  it("vacío o guion es 0", () => {
    expect(montoDeCelda("")).toBe(0);
    expect(montoDeCelda("-")).toBe(0);
    expect(montoDeCelda(null)).toBe(0);
    expect(montoDeCelda("L 1,234.50")).toBe(1234.5);
  });
});

describe("un Excel con títulos que Kairo no conoce", () => {
  it("los dos formatos conocidos pasan", () => {
    expect(columnasDeDineroFaltantes(ANTERIOR)).toEqual([]);
    expect(columnasDeDineroFaltantes(NUEVO)).toEqual([]);
  });

  it("uno sin colectado ni liquidado se detecta, para no importarlo en 0", () => {
    expect(columnasDeDineroFaltantes({ Orden: "#1", "No. Guia": "FD1", "Valor cobrado": "100" })).toEqual([
      "Monto COD / Colectado",
      "A Liquidar / Liquidado",
    ]);
  });
});

describe("resumen por estado de una liquidación", () => {
  it("cuenta filas y suma lo liquidado de cada estado, sin arrastrar decimales", () => {
    expect(
      resumenPorEstado([
        { settlement_status: "Entregado", amount_to_liquidate: 3026.69 },
        { settlement_status: "Entregado", amount_to_liquidate: 0.1 },
        { settlement_status: "Entregado", amount_to_liquidate: 0.2 },
        { settlement_status: "No entregado", amount_to_liquidate: -140.5 },
      ])
    ).toEqual({
      Entregado: { count: 3, amount_to_liquidate: 3026.99 },
      "No entregado": { count: 1, amount_to_liquidate: -140.5 },
    });
  });
});
