// Planilla: el abono crea su gasto en la moneda de la tienda (21/12/2026).
//
// POR QUE ESTE TEST EXISTE: registrarAbono convertía siempre a colones y
// guardaba el gasto como CRC. En la quincena de Mireva Honduras eso habría
// puesto colones en un Cierre mensual que cuenta en lempiras.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Fila = Record<string, unknown>;
const base = vi.hoisted(() => ({
  filas: {} as Record<string, Record<string, unknown>>,
  insertados: [] as Array<{ tabla: string; fila: Record<string, unknown> }>,
}));

vi.mock("@/lib/db", () => ({
  getDB: () => ({
    from: (tabla: string) => {
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        maybeSingle: async () => ({ data: base.filas[tabla] ?? null, error: null }),
        insert: (fila: Fila) => {
          base.insertados.push({ tabla, fila });
          const hecho = { data: { id: base.insertados.length }, error: null };
          return { select: () => ({ single: async () => hecho }), then: (ok: (v: typeof hecho) => unknown) => Promise.resolve(hecho).then(ok) };
        },
      };
      return consulta;
    },
  }),
}));

import { registrarAbono } from "@/lib/planilla-db";

const abono = { amount: 675, paid_on: "2026-12-15", method: "Transferencia", reference: "OP-1", note: "", exchange_rate: 7.84 as number | null };
const preparar = (storeId: number, moneda: string) => {
  base.insertados.length = 0;
  base.filas.payroll_lines = { id: 10, period_id: 1, staff_id: 1, staff_name: "Persona A", staff_role: "Asesora", base: 675, moneda };
  base.filas.payroll_periods = { id: 1, store_id: storeId, period_key: "2026-12-1", starts_on: "2026-12-01", ends_on: "2026-12-15", status: "abierta" };
};
const insertado = (tabla: string) => base.insertados.find((i) => i.tabla === tabla)?.fila;

describe("registrarAbono", () => {
  beforeEach(() => vi.clearAllMocks());

  it("en Honduras (tienda 2) convierte los soles a lempiras", async () => {
    preparar(2, "PEN");
    await registrarAbono(2, 10, abono, "Persona Z");
    expect(insertado("business_expenses")).toMatchObject({
      type: "payroll",
      store_id: 2,
      amount: 5292,
      currency: "HNL",
      notes: "Monto original: PEN 675.00\nTipo de cambio PEN->HNL: 7.84\nNota: Abono de planilla · OP-1",
    });
    expect(insertado("payroll_payments")).toMatchObject({ amount: 675, exchange_rate: 7.84, amount_crc: 5292 });
    expect(insertado("payroll_events")?.detail).toMatchObject({ moneda: "PEN", colones: 5292, moneda_gasto: "HNL" });
  });

  it("en Costa Rica (tienda 1) sigue convirtiendo a colones", async () => {
    preparar(1, "PEN");
    await registrarAbono(1, 10, { ...abono, exchange_rate: 127.29 }, "Persona Z");
    expect(insertado("business_expenses")).toMatchObject({ amount: 85920.75, currency: "CRC" });
    expect(String(insertado("business_expenses")?.notes)).toContain("Tipo de cambio PEN->CRC: 127.29");
  });

  it("quien cobra en la moneda de la tienda no lleva tipo de cambio", async () => {
    preparar(2, "HNL");
    await registrarAbono(2, 10, { ...abono, amount: 5000, exchange_rate: null }, "Persona Z");
    expect(insertado("business_expenses")).toMatchObject({ amount: 5000, currency: "HNL", notes: "Abono de planilla · OP-1" });
    expect(insertado("payroll_payments")).toMatchObject({ exchange_rate: null, amount_crc: 5000 });
  });

  it("en otra moneda, sin tipo de cambio no registra nada", async () => {
    preparar(2, "PEN");
    await expect(registrarAbono(2, 10, { ...abono, exchange_rate: null }, "Persona Z")).rejects.toThrow("Indica el tipo de cambio PEN a lempiras.");
    // Colones en Honduras también se convierten: antes pasaban sin tipo de cambio.
    preparar(2, "CRC");
    await expect(registrarAbono(2, 10, { ...abono, exchange_rate: null }, "Persona Z")).rejects.toThrow("Indica el tipo de cambio CRC a lempiras.");
    expect(base.insertados).toEqual([]);
  });
});
