// Gasto de Ads automático en el cierre mensual.
//
// POR QUE ESTE TEST EXISTE: el cierre de noviembre 2026 de Honduras decía
// "Ads L 0" porque solo sumaba los gastos cargados a mano, y Honduras nunca
// cargó ninguno. La utilidad neta salía inflada por todo el gasto de Meta.

import { describe, expect, it } from "vitest";
import {
  applyAutoAds,
  manualAdsMonths,
  sumAdsByMonth,
  toStoreCurrency,
  type AutoAdsResult,
} from "../lib/finance-ads-auto";
import type { MonthlyCloseRow } from "../lib/finance-orders";
import type { UsdRate } from "../lib/marketing-charlie-types";

const fxHn: UsdRate = {
  rate: null,
  date: null,
  source: "unavailable",
  checkedAt: "2026-12-06T00:00:00Z",
  message: "",
  local: { currency: "HNL", rate: 26, date: "2026-12-01", source: "manual" },
};
const fxCr: UsdRate = {
  rate: 500,
  date: "2026-12-06",
  source: "hacienda",
  checkedAt: "2026-12-06T00:00:00Z",
  message: "",
  pen: { rate: 3.5, date: "2026-12-05", source: "bcrp" },
};

const row = (month: string, over: Partial<MonthlyCloseRow> = {}): MonthlyCloseRow =>
  ({ month, ads: 0, net_profit: 10_000, contribution_margin: 10_000, ...over }) as MonthlyCloseRow;

describe("gasto de Ads del cierre mensual", () => {
  it("convierte a la moneda de la tienda con el tipo de cambio de Marketing", () => {
    expect(toStoreCurrency(100, "USD", "HNL", fxHn)).toBe(2600);
    expect(toStoreCurrency(700, "HNL", "HNL", null)).toBe(700);
    expect(toStoreCurrency(35, "PEN", "CRC", fxCr)).toBe(5000);
    expect(toStoreCurrency(100, "USD", "HNL", null)).toBeNull();
  });

  it("suma Meta y TikTok por mes y deja aparte lo que no se puede convertir", () => {
    const months = sumAdsByMonth(
      [
        { month: "2026-11", platform: "meta", amount: 100, currency: "USD" },
        { month: "2026-11", platform: "meta", amount: 50.5, currency: "USD" },
        { month: "2026-11", platform: "tiktok", amount: 35, currency: "PEN" },
        { month: "2026-10", platform: "tiktok", amount: 7, currency: "EUR" },
      ],
      "CRC",
      fxCr,
    );
    expect(months["2026-11"]).toEqual({
      month: "2026-11",
      meta: 75_250,
      tiktok: 5000,
      total: 80_250,
      unconverted: [],
    });
    expect(months["2026-10"].total).toBe(0);
    expect(months["2026-10"].unconverted).toEqual(["EUR 7.00 (TikTok)"]);
  });

  it("los meses con Ads cargados a mano no reciben lo automático", () => {
    const auto: AutoAdsResult = {
      months: {
        "2026-11": { month: "2026-11", meta: 2600, tiktok: 0, total: 2600, unconverted: [] },
        "2026-07": { month: "2026-07", meta: 9999, tiktok: 0, total: 9999, unconverted: [] },
      },
      errors: [],
    };
    const manual = manualAdsMonths([
      { type: "ads", month: "2026-07", expense_date: "2026-07-31" },
      { type: "payroll", month: "2026-11", expense_date: "2026-11-30" },
    ]);
    const [nov, jul, oct] = applyAutoAds(
      [row("2026-11"), row("2026-07", { ads: 500, net_profit: 9500 }), row("2026-10")],
      auto,
      manual,
    );
    expect(nov).toMatchObject({ ads: 2600, net_profit: 7400, ads_source: "auto", ads_meta: 2600 });
    expect(jul).toMatchObject({ ads: 500, net_profit: 9500, ads_source: "manual" });
    expect(oct.ads).toBe(0);
    expect(oct.ads_source).toBeUndefined();
  });

  it("si Meta no se pudo leer, el mes lo dice en vez de mostrar Ads 0 sin más", () => {
    const [nov] = applyAutoAds([row("2026-11")], { months: {}, errors: ["No se pudo leer el gasto de Meta."] }, new Set());
    expect(nov.ads).toBe(0);
    expect(nov.ads_errors).toEqual(["No se pudo leer el gasto de Meta."]);
  });
});
