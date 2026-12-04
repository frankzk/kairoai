import { describe, expect, it } from "vitest";
import {
  buildCpaTrend,
  buildOverspend,
  enoughToJudge,
  missingToJudge,
  platformDaySpend,
  readCpaTrend,
  trendReadingText,
  type CpaTrendDay,
} from "@/lib/marketing-cpa-trend";
import type { MarketingSources } from "@/lib/marketing-source-types";

const campaign = (id: string, daily: Record<string, number> | null) => ({
  id,
  name: id,
  spend: 0,
  impressions: 0,
  clicks: 0,
  ...(daily
    ? { daily: Object.entries(daily).map(([date, spend]) => ({ date, spend, impressions: 0, clicks: 0, purchases: null })) }
    : {}),
});
const ready = (accounts: unknown[], extra: Record<string, unknown> = {}) =>
  ({ status: "ready", checkedAt: "", message: "", data: { accounts }, ...extra }) as never;
const sources = (meta: unknown, tiktok: unknown) => ({ meta, tiktok, shiphero: ready([]) }) as unknown as MarketingSources;
const fx = { rate: 500, pen: { rate: 4 } } as never;

describe("gasto por día y plataforma", () => {
  const meta = ready([
    { accountId: "1", currency: "USD", timezone: "America/Costa_Rica", campaigns: [campaign("a", { "2026-12-01": 100, "2026-12-02": 50 }), campaign("b", { "2026-12-01": 20 })] },
    { accountId: "2", currency: "CRC", timezone: "America/Costa_Rica", campaigns: [campaign("c", { "2026-12-01": 5000 })] },
  ]);
  const tiktok = ready([{ accountId: "t", currency: "PEN", timezone: "America/Lima", campaigns: [campaign("x", { "2026-12-01": 40 })] }]);

  it("suma las campañas de todas las cuentas en USD", () => {
    expect(platformDaySpend(sources(meta, tiktok), "meta", "2026-12-01", fx)).toBe(130); // 100 + 20 + 5000/500
    expect(platformDaySpend(sources(meta, tiktok), "meta", "2026-12-02", fx)).toBe(50);
    expect(platformDaySpend(sources(meta, tiktok), "tiktok", "2026-12-01", fx)).toBe(10); // 40/4
  });

  it("no asume cero: TikTok atrasado, fuente caída, campaña sin detalle o moneda sin tasa", () => {
    expect(platformDaySpend(sources(meta, tiktok), "tiktok", "2026-12-02", fx)).toBeNull();
    expect(platformDaySpend(sources({ status: "error", data: null }, tiktok), "meta", "2026-12-01", fx)).toBeNull();
    expect(platformDaySpend(sources(ready([{ accountId: "1", currency: "USD", timezone: "", campaigns: [{ ...campaign("a", null), spend: 40 }] }]), tiktok), "meta", "2026-12-01", fx)).toBeNull();
    // Sin detalle y sin gasto en el rango: no aporta, no deja el día sin dato.
    expect(platformDaySpend(sources(ready([{ accountId: "1", currency: "USD", timezone: "", campaigns: [campaign("a", null), campaign("b", { "2026-12-01": 7 })] }]), tiktok), "meta", "2026-12-01", fx)).toBe(7);
    expect(platformDaySpend(sources(meta, tiktok), "meta", "2026-12-01", null)).toBeNull();
    expect(platformDaySpend(null, "meta", "2026-12-01", fx)).toBeNull();
  });

  it("una tienda sin esa plataforma (TikTok en Honduras) suma cero", () => {
    expect(platformDaySpend(sources(meta, ready([], { notConnected: true })), "tiktok", "2026-12-02", fx)).toBe(0);
  });
});

describe("tendencia del CPA real por día", () => {
  const meta = ready([{ accountId: "1", currency: "USD", timezone: "", campaigns: [campaign("a", { "2026-12-01": 850, "2026-12-02": 900, "2026-12-03": 30, "2026-12-04": 10 })] }]);
  const sinTiktok = ready([], { notConnected: true });
  const days = [
    { date: "2026-12-02", created: 110, real: 90 },
    { date: "2026-12-01", created: 120, real: 100 },
    { date: "2026-12-03", created: 6, real: 5 },
    { date: "2026-12-04", created: 3, real: 2 },
  ];
  const trend = buildCpaTrend({ days, sources: sources(meta, sinTiktok), fx, today: "2026-12-04" });

  it("CPA del día = gasto del día ÷ pedidos reales creados ese día, en orden de fecha", () => {
    expect(trend.map((d) => d.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(trend[0]).toMatchObject({ spendUsd: 850, cpa: 8.5, today: false, open: false, enough: true, missing: [] });
    expect(trend[1].cpa).toBe(10);
    // «CPA con todos los pedidos»: el mismo gasto ÷ los creados (anulados incluidos).
    expect(trend[0].cpaAll).toBeCloseTo(850 / 120);
    expect(trend[1].cpaAll).toBeCloseTo(900 / 110);
  });

  it("marca hoy, los días abiertos y los días sin datos suficientes", () => {
    // 3/12: 5 pedidos, pero ya gastó más de 3× la meta (25,50): se puede leer.
    expect(trend[2]).toMatchObject({ cpa: 6, open: true, today: false, enough: true });
    // 4/12 (hoy): 2 pedidos y USD 10: todavía no.
    expect(trend[3]).toMatchObject({ today: true, open: true, enough: false });
  });

  it("sin el gasto de una plataforma no hay CPA ese día, y dice cuál falta", () => {
    const tiktok = ready([{ accountId: "t", currency: "USD", timezone: "", campaigns: [campaign("x", { "2026-12-01": 50 })] }]);
    const con = buildCpaTrend({ days, sources: sources(meta, tiktok), fx, today: "2026-12-04" });
    expect(con[0]).toMatchObject({ meta: 850, tiktok: 50, spendUsd: 900, cpa: 9 });
    expect(con[1]).toMatchObject({ meta: 900, tiktok: null, spendUsd: null, cpa: null, missing: ["tiktok"] });
  });

  it("la regla de muestra: 10 pedidos reales o 3 veces el CPA meta de gasto", () => {
    expect(enoughToJudge(10, 0)).toBe(true);
    expect(enoughToJudge(0, 25.5)).toBe(true);
    expect(enoughToJudge(9, 25.49)).toBe(false);
    expect(enoughToJudge(4, null)).toBe(false);
    expect(missingToJudge(4, 12)).toEqual({ orders: 6, spendUsd: 13.5 });
  });
});

const dia = (date: string, real: number, spendUsd: number, extra: Partial<CpaTrendDay> = {}): CpaTrendDay => ({
  date, created: real, real, meta: spendUsd, tiktok: 0, spendUsd, cpa: real > 0 ? spendUsd / real : null,
  cpaAll: real > 0 ? spendUsd / real : null,
  today: false, open: false, enough: true, missing: [], ...extra,
});

describe("lectura: ¿sube por escalar o sin gastar más?", () => {
  it("con menos de 4 días completos no lee nada", () => {
    const r = readCpaTrend([dia("d1", 100, 800), dia("d2", 100, 900), dia("d3", 100, 950)]);
    expect(r).toMatchObject({ kind: "pocos_dias", available: 3 });
    expect(trendReadingText(r).title).toBe("Todavía sin días suficientes para leer la tendencia");
    expect(trendReadingText(r).all).toBeNull();
  });

  it("no cuenta hoy, ni días sin gasto completo, ni días sin muestra", () => {
    const r = readCpaTrend([
      dia("d1", 100, 800), dia("d2", 100, 800), dia("d3", 100, 800),
      dia("d4", 3, 9, { enough: false }),
      dia("d5", 100, 0, { cpa: null, spendUsd: null, missing: ["tiktok"] }),
      dia("d6", 40, 400, { today: true }),
    ]);
    expect(r).toMatchObject({ kind: "pocos_dias", available: 3 });
  });

  it("sube con más gasto: el costo de escalar", () => {
    const r = readCpaTrend([dia("d1", 100, 800), dia("d2", 100, 800), dia("d3", 100, 800), dia("d4", 120, 1200), dia("d5", 120, 1200), dia("d6", 120, 1200)]);
    expect(r).toMatchObject({ kind: "sube_con_gasto", window: 3, recentCpa: 10, previousCpa: 8, streakOver: 3 });
    expect(r.cpaChange).toBeCloseTo(0.25);
    expect(r.spendChange).toBeCloseTo(0.5);
    // La misma comparación con todos los pedidos (aquí creados = reales).
    expect(r).toMatchObject({ recentCpaAll: 10, previousCpaAll: 8 });
    expect(trendReadingText(r).all).toMatch(/^CPA con todos los pedidos \(anulados incluidos\): subió 25\s?%\. /);
    expect(trendReadingText(r).title).toMatch(/^El CPA real subió 25\s?% mientras escalabas$/);
  });

  it("sube sin gastar más: no es por escalar", () => {
    const r = readCpaTrend([dia("d1", 100, 800), dia("d2", 100, 800), dia("d3", 80, 800), dia("d4", 80, 800)]);
    expect(r).toMatchObject({ kind: "sube_sin_gasto", window: 2 });
    expect(trendReadingText(r).detail).toContain("No es por escalar");
  });

  it("baja gastando más, baja, y se mantiene", () => {
    expect(readCpaTrend([dia("d1", 100, 1000), dia("d2", 100, 1000), dia("d3", 160, 1200), dia("d4", 160, 1200)]).kind).toBe("baja_con_gasto");
    expect(readCpaTrend([dia("d1", 100, 1000), dia("d2", 100, 1000), dia("d3", 110, 900), dia("d4", 110, 900)]).kind).toBe("baja");
    const estable = readCpaTrend([dia("d1", 100, 850), dia("d2", 100, 850), dia("d3", 100, 870), dia("d4", 100, 870)]);
    expect(estable).toMatchObject({ kind: "estable", streakOver: 2 });
  });

  it("el CPA de cada tramo es gasto ÷ pedidos del tramo, no el promedio de los días", () => {
    // Reciente: (100 + 900) ÷ (50 + 50) = 10. El promedio de 2 y 18 también es 10; el anterior distingue:
    // (100 + 900) ÷ (10 + 190) = 5, no (10 + 4,74) ÷ 2.
    const r = readCpaTrend([dia("d1", 10, 100), dia("d2", 190, 900), dia("d3", 50, 100), dia("d4", 50, 900)]);
    expect(r.previousCpa).toBe(5);
    expect(r.recentCpa).toBe(10);
  });
});

describe("dónde se va el gasto sobre la meta", () => {
  const p = (key: string, realOrders: number, spendUsd: number | null) => ({ key, name: key, realOrders, created: Math.round(realOrders * 1.25), spendUsd, approximate: false });

  it("ordena por gasto sobre la meta y dice cuántos concentran el 64 %", () => {
    const r = buildOverspend([
      p("a", 100, 1250), // 400 sobre la meta (100 × 8,50 = 850)
      p("b", 50, 525), // 100
      p("c", 20, 200), // 30
      p("d", 40, 300), // dentro de la meta
      p("e", 3, 12), // sin muestra
      p("f", 0, 60), // gastó 60 sin pedidos: evaluable, todo es exceso
      p("g", 12, null), // sin campaña asignada
      p("h", 5, 0), // sin gasto: no entra
    ]);
    expect(r.over.map((x) => x.key)).toEqual(["a", "b", "f", "c"]);
    expect(r.totalExcessUsd).toBe(590);
    expect(r.cut).toBe(1); // 400 ÷ 590 = 68 %
    expect(r.cutShare).toBeCloseTo(400 / 590);
    expect(r.over[2]).toMatchObject({ key: "f", cpaReal: null, cpaAll: null, excessUsd: 60 });
    // «Con todos los pedidos»: el mismo gasto ÷ los creados (100 reales de 125 creados).
    expect(r.over[0]).toMatchObject({ created: 125, cpaReal: 12.5, cpaAll: 10 });
    expect(r.within).toBe(1);
    expect(r.unassigned).toBe(1);
    expect(r.pending).toEqual([{ key: "e", name: "e", realOrders: 3, spendUsd: 12, missingOrders: 7, missingSpendUsd: 13.5 }]);
  });

  it("sin productos sobre la meta no hay corte", () => {
    const r = buildOverspend([p("d", 40, 300)]);
    expect(r).toMatchObject({ over: [], totalExcessUsd: 0, cut: 0, within: 1 });
  });
});
