// Liquidaciones de Boxful como filas de Kairo, con su control de cuadre.
//
// POR QUE ESTE TEST EXISTE: la importación automática no puede adivinar qué
// campo es la "Tarifa" o el "Pick&Pack" (vienen en moneda local y en otra).
// Cada columna sale del campo cuya suma da el total de la liquidación; si
// nada cuadra, no se importa.
import { describe, expect, it } from "vitest";
import {
  compararConExcel,
  cuadreDe,
  esLaMismaLiquidacion,
  fechaLocal,
  filasDeLiquidacion,
  nombreDeLiquidacion,
  type BoxfulSettlement,
} from "../lib/boxful-settlements";

const TZ = "America/Tegucigalpa";
const envio = (patch: Record<string, unknown>) => ({
  shipmentNumber: "FD44707158",
  orderNumber: "#179333226288488053",
  storeOrderNumber: null,
  customerName: "Jose",
  customerLastname: "Samara",
  customerPhone: "99915700",
  customerEmail: "x@y.z",
  customerAddress: "Colonia Altamira",
  createdAt: "2026-10-30T03:00:00.000Z",
  statusDescription: "Entregado",
  serviceType: "cod",
  type: "fulfillment",
  cod: true,
  Courier: { name: "Forza" },
  codAmount: 3339,
  initialCodAmount: 3339,
  codComissionAmount: 150.25,
  courierCodComissionAmount: 100,
  shippingCost: 109,
  courierPrice: 80,
  total: 3339,
  pickAndPackLocalCost: 53.05,
  pickAndPackCost: 2.1,
  bagPerOrderLocalCost: 0,
  bagPerOrderCost: 0,
  settlementAmount: 3026.7,
  ...patch,
});
const liquidacion = (patch: Partial<BoxfulSettlement> = {}): BoxfulSettlement => ({
  confirmationNumber: "2374781-2377660-2374782",
  createdAt: "2026-12-04T16:13:29.087Z",
  codAmount: 4449,
  comissionAmount: 200.2,
  shipmentAmount: 327,
  packingCostAmount: 0,
  pickAndPackCostAmount: 116.05,
  storageAmount: 10,
  extrasAmount: 0,
  loanAmount: 0,
  creditsAmount: 0,
  total: 3795.75,
  shipments: [
    envio({}),
    envio({
      shipmentNumber: "FD44707108",
      codAmount: 1110,
      initialCodAmount: 1110,
      codComissionAmount: 49.95,
      pickAndPackLocalCost: 31.5,
      settlementAmount: 919.55,
    }),
    // No entregado: conserva el monto a cobrar, pero no colectó nada.
    envio({
      shipmentNumber: "FD44566268",
      statusDescription: "No entregado",
      codAmount: 890,
      initialCodAmount: 890,
      codComissionAmount: 0,
      pickAndPackLocalCost: 31.5,
      settlementAmount: -140.5,
    }),
  ] as BoxfulSettlement["shipments"],
  ...patch,
});

describe("cuadre de una liquidación", () => {
  it("elige para cada columna el campo cuya suma da el total de Boxful", () => {
    const c = cuadreDe(liquidacion());
    expect(c.ok).toBe(true);
    expect(c.campos).toEqual({
      cod_amount: "codAmount",
      cod_commission: "codComissionAmount",
      delivery_cost: "shippingCost",
      pick_pack_cost: "pickAndPackLocalCost",
      packaging_cost: "bagPerOrderLocalCost",
    });
    // Lo liquidado por envío menos el almacenamiento da lo pagado.
    expect(c).toMatchObject({ liquidadoFilas: 3805.75, descuentosAparte: 10, pagado: 3795.75 });
  });

  it("si lo pagado no cuadra, no se importa", () => {
    const c = cuadreDe(liquidacion({ total: 3700 }));
    expect(c.ok).toBe(false);
    expect(c.problemas.join(" ")).toMatch(/no da lo pagado 3700/);
  });

  it("si ningún campo suma el total de una columna, no se importa", () => {
    const c = cuadreDe(liquidacion({ shipmentAmount: 999 }));
    expect(c.ok).toBe(false);
    expect(c.campos.delivery_cost).toBeNull();
    expect(c.problemas[0]).toBe("Tarifa: ningún campo suma 999");
  });

  it("sin envíos o sin número de confirmación, no se importa", () => {
    expect(cuadreDe(liquidacion({ shipments: [] })).ok).toBe(false);
    expect(cuadreDe(liquidacion({ confirmationNumber: "" })).ok).toBe(false);
  });
});

describe("filas de la liquidación", () => {
  const s = liquidacion();
  const filas = filasDeLiquidacion(s, cuadreDe(s).campos, TZ);

  it("una fila por envío, con las columnas del Excel", () => {
    expect(filas).toHaveLength(3);
    expect(filas[0]).toMatchObject({
      guide_number: "FD44707158",
      order_name: "#179333226288488053",
      store_order_number: "-",
      customer_name: "Jose Samara",
      // 03:00 UTC del 30/10 es el 29/10 en Honduras.
      created_on: "2026-10-29",
      courier: "Forza",
      service_type: "PCE",
      cod_amount: 3339,
      cod_commission: 150.25,
      delivery_cost: 109,
      pick_pack_cost: 53.05,
      packaging_cost: 0,
      amount_to_liquidate: 3026.7,
      settlement_status: "Entregado",
      internal_status: "delivered",
    });
    expect(filas[0].raw).toMatchObject({ "No. Guia": "FD44707158", Colectado: "3339.00", Liquidado: "3026.70", Tarifa: "109.00" });
  });

  it("un no entregado no colecta y liquida en negativo", () => {
    expect(filas[2]).toMatchObject({ cod_amount: 0, amount_to_liquidate: -140.5, internal_status: "not_delivered" });
  });
});

describe("identificar la liquidación", () => {
  it("el nombre del Excel que se descarga de Boxful", () => {
    expect(nombreDeLiquidacion(liquidacion())).toBe("Liquidación 2374781-2377660-2374782.xlsx");
  });

  it("reconoce el archivo subido a mano, también con «(1)»", () => {
    expect(
      esLaMismaLiquidacion("Liquidación 2357651-2357652-2357653-2357949-42402235 (1).xlsx", "2357651-2357652-2357653-2357949-42402235"),
    ).toBe(true);
    expect(esLaMismaLiquidacion("Liquidación 2374781-2377660-2374782.xlsx", "2374781-2377660-2374782")).toBe(true);
    // Un número contenido en otro no es la misma.
    expect(esLaMismaLiquidacion("Liquidación 2374781-2377660-23747829.xlsx", "2374781-2377660-2374782")).toBe(false);
    expect(esLaMismaLiquidacion("Liquidación 967066 (1).xlsx", "")).toBe(false);
  });

  it("la fecha de corte es el día de Boxful en la hora de la tienda", () => {
    expect(fechaLocal("2026-12-04T16:13:29.087Z", TZ)).toBe("2026-12-04");
    expect(fechaLocal("2026-12-05T02:00:00.000Z", TZ)).toBe("2026-12-04");
    expect(fechaLocal(null, TZ)).toBeNull();
  });
});

describe("comparación con la liquidación subida a mano", () => {
  it("cuenta por campo las filas que no coinciden", () => {
    const s = liquidacion();
    const nuevas = filasDeLiquidacion(s, cuadreDe(s).campos, TZ);
    const guardadas = nuevas.map((f, i) => (i === 1 ? { ...f, delivery_cost: 100 } : f)).slice(0, 2);
    expect(compararConExcel(nuevas, guardadas)).toEqual({
      filas_boxful: 3,
      filas_excel: 2,
      en_ambas: 2,
      distintas: { delivery_cost: 1 },
    });
  });
});

describe("colectado cuando el monto a cobrar no da lo colectado", () => {
  it("lo saca de la propia fila: liquidado + comisión + tarifa + pick&pack", () => {
    // Liquidación del 18/11/2026: el monto a cobrar de un envío no era lo colectado.
    const base = liquidacion();
    const ships = [...(base.shipments ?? [])];
    // Entregado con cobro parcial: el envío dice 1 110, pero se colectaron 1 000.
    ships[1] = { ...ships[1], codAmount: 1110, settlementAmount: 809.55, codComissionAmount: 49.95 };
    const s = liquidacion({ shipments: ships, codAmount: 4339, total: 3685.75 });
    const c = cuadreDe(s);
    expect(c.ok).toBe(true);
    expect(c.campos.cod_amount).toBe("derivado");
    const filas = filasDeLiquidacion(s, c.campos, TZ);
    // Las filas normales siguen con su monto a cobrar exacto.
    expect(filas.map((f) => f.cod_amount)).toEqual([3339, 1000, 0]);
  });
});
