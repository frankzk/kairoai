import { describe, expect, it } from "vitest";
import {
  buildCampaignDecisions,
  buildCreativeDecisions,
  costCapRuleMet,
  decideCampaign,
  decisionChanges,
  decisionCounts,
  DECISION_RULES,
  learningChange,
  todayAlert,
  budgetText,
  doneDetail,
  findDoneMark,
  parseDoneMark,
  suggestedBudget,
  type CampaignDecision,
} from "../lib/marketing-decisions";
import type { CampaignActionRow, Window } from "../lib/marketing-actions";
import { coverageOf } from "../lib/marketing-coverage";
import type { CampaignChange } from "../lib/marketing-source-types";
import type {
  CharlieAccount,
  CharlieDay,
  CharlieReport,
} from "../lib/marketing-charlie-types";

const now = new Date("2026-11-13T20:35:00Z"); // 14:35 CR, 13 nov
const TODAY = "2026-11-13";
const WINDOW = ["2026-11-10", "2026-11-11", "2026-11-12"];
const plain = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value).replace(/ | /g, " "));
const hoursAgo = (h: number) =>
  new Date(now.getTime() - h * 3_600_000).toISOString();
const w = (patch: Partial<Window> = {}): Window => ({
  spendNative: 0,
  spendUsd: 0,
  pixel: 0,
  real: 0,
  utm: 0,
  partial: false,
  cpaReal: null,
  cpaPixel: null,
  ...patch,
});
/** 3-day window with spend and real orders (CPA = spend / real). */
const days3 = (spend: number, real: number, patch: Partial<Window> = {}) =>
  w({
    spendNative: spend,
    spendUsd: spend,
    real,
    cpaReal: real > 0 ? spend / real : null,
    ...patch,
  });
const row = (patch: Partial<CampaignActionRow> = {}): CampaignActionRow => ({
  key: "meta:1:9",
  platform: "meta",
  accountId: "1",
  accountLabel: "CR4",
  campaignId: "9",
  name: "CBO GOMITAS | CR",
  type: "CBO",
  status: "activa",
  currency: "USD",
  dailyBudget: 50,
  bid: null,
  bidMixed: false,
  product: { key: "family:1", name: "Gomitas", automatic: true, reason: "" },
  coverage: coverageOf(100, 70),
  restocked: null,
  restockedFromLow: null,
  stockStale: null,
  dataThrough: TODAY,
  today: w(),
  yesterday: w({ spendNative: 30, spendUsd: 30 }),
  days3: days3(80, 10),
  days7: w(),
  launch: {
    date: "2026-10-01",
    ageDays: 43,
    lifetimeSpendNative: 900,
    testSpend: 900,
    lifetimeReal: null,
    lifetimePixel: 80,
    inTest: false,
  },
  lastChange: null,
  lastStatusChange: null,
  changesStatus: "activity",
  action: { code: "mantener", label: "Mantener", tone: "info", detail: "" },
  notes: [],
  ...patch,
});
const change = (
  h: number,
  kind: CampaignChange["kind"] = "presupuesto",
  campaignId = "9",
): CampaignChange => ({
  platform: "meta",
  accountId: "1",
  campaignId,
  at: hoursAgo(h),
  kind,
  detail: "",
  source: "meta",
});
const decide = (r: CampaignActionRow, changes: CampaignChange[] = []) =>
  plain(decideCampaign(r, { now, changes }));
const action = (r: CampaignActionRow, changes: CampaignChange[] = []) =>
  decide(r, changes)?.action;

describe("reglas de decisión (ventana de 3 días completos, CPA real)", () => {
  it("keeps the agreed thresholds as named constants", () => {
    expect(DECISION_RULES).toMatchObject({
      windowDays: 3,
      targetCpaUsd: 8.5,
      scaleMinRealOrders: 5,
      lowerMaxCpaUsd: 11,
      // Para bajar o apagar hacen falta 3 × la meta de gasto en la ventana.
      cutMinSpendUsd: 25.5,
      killNoOrdersSpendUsd: 25.5,
      todayNoOrdersSpendUsd: 17,
      confirmWindowDays: 7,
      costCapMinPurchases: 3,
      costCapMaxCostPerPurchaseUsd: 7,
      learningHours: 72,
      scaleStep: 0.2,
      reduceStep: 0.2,
    });
  });

  // 06/12/2026: con poco gasto uno o dos pedidos deciden el CPA, y una racha
  // de 3 días no borra una semana buena. Antes ambas salían para apagar.
  describe("no baja ni apaga con poca muestra ni contra los 7 días", () => {
    const days7 = (spend: number, real: number, patch: Partial<Window> = {}) =>
      days3(spend, real, patch);

    it("con menos de USD 25,50 en 3 días no baja ni apaga, aunque el CPA sea alto", () => {
      // CPA 12 (apagar) y CPA 10 (bajar), con muy poco gasto.
      expect(decide(row({ days3: days3(12, 1) }))).toMatchObject({
        action: "mantener",
        detail:
          "CPA real 3 días USD 12,00 con USD 12,00 de gasto: no se baja ni se apaga con menos de USD 25,50 en 3 días.",
      });
      expect(action(row({ days3: days3(20, 2) }))).toBe("mantener");
      // Con la muestra completa, las mismas cifras cortan.
      expect(action(row({ days3: days3(36, 3) }))).toBe("apagar");
      expect(action(row({ days3: days3(30, 3) }))).toBe("bajar");
    });

    it("el gasto mínimo no frena un escalado", () => {
      expect(action(row({ days3: days3(20, 5) }))).toBe("escalar");
    });

    it("si los 7 días están dentro de la meta, no baja ni apaga", () => {
      // WSP Saw Palmetto: 3 días malos, 7 días en USD 7,74.
      const d = decide(row({ days3: days3(60, 4), days7: days7(154.8, 20) }));
      expect(d).toMatchObject({
        action: "mantener",
        detail:
          "CPA real 3 días USD 15,00, pero en 7 días va en USD 7,74, dentro de la meta de USD 8,50: no se baja ni se apaga.",
      });
      expect(d?.window.cpaReal7).toBeCloseTo(7.74);
      // También frena un "bajar" y un "apagar" por gasto sin pedidos.
      expect(action(row({ days3: days3(30, 3), days7: days7(84, 10) }))).toBe("mantener");
      expect(
        decide(row({ days3: days3(30, 0), days7: days7(80, 10) })),
      ).toMatchObject({
        action: "mantener",
        detail:
          "USD 30,00 en 3 días sin pedidos reales, pero en 7 días va en USD 8,00, dentro de la meta de USD 8,50: no se baja ni se apaga.",
      });
    });

    it("si los 7 días también están sobre la meta, corta como antes", () => {
      expect(action(row({ days3: days3(60, 4), days7: days7(180, 20) }))).toBe("apagar");
      expect(action(row({ days3: days3(30, 3), days7: days7(100, 10) }))).toBe("bajar");
    });

    it("unos 7 días incompletos o sin pedidos no frenan nada", () => {
      expect(
        action(row({ days3: days3(60, 4), days7: days7(154.8, 20, { partial: true }) })),
      ).toBe("apagar");
      expect(action(row({ days3: days3(60, 4), days7: days7(60, 0) }))).toBe("apagar");
      expect(
        action(row({ days3: days3(60, 4), days7: w({ spendUsd: null, real: null }) })),
      ).toBe("apagar");
    });

    it("los 7 días buenos no convierten un corte en escalado", () => {
      expect(action(row({ days3: days3(60, 4), days7: days7(100, 20) }))).toBe("mantener");
    });
  });

  it("redondea el presupuesto sugerido a la moneda de la cuenta", () => {
    expect(suggestedBudget(50, 0.2, "USD")).toBe(60);
    expect(suggestedBudget(50, -0.2, "USD")).toBe(40);
    // USD 37 × 1,2 = 44,4 → USD 44; × 0,8 = 29,6 → USD 30.
    expect(suggestedBudget(37, 0.2, "USD")).toBe(44);
    expect(suggestedBudget(37, -0.2, "USD")).toBe(30);
    // Colones de 500 en 500: ₡25 000 → ₡30 000; ₡12 300 → ₡14 760 → ₡15 000.
    expect(suggestedBudget(25_000, 0.2, "CRC")).toBe(30_000);
    expect(suggestedBudget(12_300, 0.2, "crc")).toBe(15_000);
    // Tiny budgets keep the cents rather than not moving.
    expect(suggestedBudget(2, 0.2, "USD")).toBe(2.4);
    expect(suggestedBudget(2, -0.2, "USD")).toBe(1.6);
    expect(suggestedBudget(1, -0.2, "USD")).toBe(0.8);
    expect(plain(budgetText(60, "USD"))).toBe("USD 60");
    expect(plain(budgetText(2.4, "USD"))).toBe("USD 2,40");
  });

  it("escala con CPA real ≤ 8,50 y al menos 5 pedidos reales", () => {
    expect(decide(row({ days3: days3(80, 10) }))).toMatchObject({
      action: "escalar",
      label: "Escalar +20 %",
      detail:
        "CPA real 3 días USD 8,00 con 10 pedidos reales. Presupuesto USD 50 → USD 60.",
      suggestedBudget: 60,
      dailyBudget: 50,
      level: "campaign",
      levelNote: null,
    });
    // Boundaries: exactly the target and exactly 5 orders still scale.
    expect(action(row({ days3: days3(42.5, 5) }))).toBe("escalar");
    // 4,9 estimated orders are not enough.
    expect(decide(row({ days3: days3(30, 4.9) }))).toMatchObject({
      action: "mantener",
      detail:
        "CPA real 3 días USD 6,12 con 4,9 pedidos reales; para escalar se piden 5.",
    });
  });

  it("does not scale on incomplete windows (TikTok lag, unknown day)", () => {
    expect(
      decide(row({ days3: days3(60, 10, { partial: true }) })),
    ).toMatchObject({ action: "mantener" });
    expect(
      decide(row({ platform: "tiktok", days3: w({ spendUsd: null, real: null }) })),
    ).toMatchObject({
      action: "sin_datos",
      detail: "TikTok todavía no envía los últimos 3 días.",
    });
    expect(
      decide(row({ days3: w({ spendUsd: 30, real: null }) })),
    ).toMatchObject({
      action: "sin_datos",
      detail: "Faltan datos de gasto o de pedidos de los últimos 3 días.",
    });
  });

  it("baja entre 8,50 y 11 (inclusive) y apaga por encima de 11", () => {
    expect(decide(row({ days3: days3(90, 10) }))).toMatchObject({
      action: "bajar",
      label: "Bajar −20 %",
      detail:
        "CPA real 3 días USD 9,00: sobre la meta de USD 8,50 y hasta USD 11,00. Presupuesto USD 50 → USD 40.",
      suggestedBudget: 40,
    });
    // Without a known budget (TikTok via Make) there is no amount.
    expect(
      decide(row({ dailyBudget: null, days3: days3(90, 10) })),
    ).toMatchObject({
      detail:
        "CPA real 3 días USD 9,00: sobre la meta de USD 8,50 y hasta USD 11,00.",
      suggestedBudget: null,
    });
    expect(action(row({ days3: days3(8.51 * 10, 10) }))).toBe("bajar");
    expect(action(row({ days3: days3(110, 10) }))).toBe("bajar");
    expect(decide(row({ days3: days3(110.1, 10) }))).toMatchObject({
      action: "apagar",
      label: "Apagar",
      detail: "CPA real 3 días USD 11,01: más de USD 11,00.",
    });
  });

  it("apaga con USD 25,50 o más en 3 días sin ningún pedido real", () => {
    expect(decide(row({ days3: days3(25.5, 0) }))).toMatchObject({
      action: "apagar",
      detail:
        "USD 25,50 en 3 días sin pedidos reales (se apaga desde USD 25,50).",
    });
    expect(decide(row({ days3: days3(25.49, 0) }))).toMatchObject({
      action: "mantener",
      detail:
        "USD 25,49 en 3 días sin pedidos reales; se apaga desde USD 25,50.",
    });
    // A fraction of an estimated order is still a CPA far above 11.
    expect(action(row({ days3: days3(26, 0.2) }))).toBe("apagar");
    expect(decide(row({ days3: days3(0, 0) }))).toMatchObject({
      action: "mantener",
      detail: "Sin gasto en los últimos 3 días.",
    });
  });

  it("no escala lo que se tocó en las últimas 72 h: En aprendizaje", () => {
    const good = row({ days3: days3(80, 10) });
    expect(decide(good, [change(30)])).toMatchObject({
      action: "aprendizaje",
      label: "En aprendizaje",
      detail:
        "CPA real 3 días USD 8,00 con 10 pedidos reales, pero se cambió el presupuesto hace 30 h. No se escala hasta pasar 72 h.",
      learning: { kind: "presupuesto" },
    });
    expect(action(good, [change(10, "puja")])).toBe("aprendizaje");
    expect(action(good, [change(10, "lanzamiento")])).toBe("aprendizaje");
    // An unclassified Meta edit may be the budget: it also waits.
    expect(action(good, [change(10, "otro")])).toBe("aprendizaje");
    // 72 h or more ago, status changes, creatives or other campaigns: scale.
    expect(action(good, [change(72)])).toBe("escalar");
    expect(action(good, [change(5, "estado")])).toBe("escalar");
    expect(action(good, [change(5, "creativo")])).toBe("escalar");
    expect(action(good, [change(5, "presupuesto", "other")])).toBe("escalar");
    // A campaign younger than the window has not completed its 3 days.
    const young = row({
      days3: days3(80, 10),
      launch: { ...row().launch, date: "2026-11-11", ageDays: 2 },
    });
    expect(decide(young)).toMatchObject({
      action: "aprendizaje",
      learning: { kind: "nueva" },
    });
    expect(
      learningChange(
        row({ launch: { ...row().launch, date: "2026-11-10", ageDays: 3 } }),
        [],
        now,
      ),
    ).toBeNull();
  });

  it("never scales into a stock-out (current inventory only)", () => {
    expect(
      decide(row({ days3: days3(80, 10), coverage: coverageOf(0, 70) })),
    ).toMatchObject({
      action: "mantener",
      detail:
        "CPA real 3 días USD 8,00, pero el producto está agotado: no se escala.",
    });
    expect(
      decide(row({ days3: days3(80, 10), coverage: coverageOf(20, 70) }))
        ?.detail,
    ).toBe(
      "CPA real 3 días USD 8,00, pero queda stock para 2,0 días: no se escala.",
    );
    // A stale inventory file does not decide.
    expect(
      action(
        row({
          days3: days3(80, 10),
          coverage: coverageOf(0, 70),
          stockStale: "2026-11-10",
        }),
      ),
    ).toBe("escalar");
    // Stock does not stop bajar / apagar.
    expect(
      action(row({ days3: days3(95, 10), coverage: coverageOf(0, 70) })),
    ).toBe("bajar");
  });

  it("learning never blocks bajar or apagar", () => {
    expect(action(row({ days3: days3(95, 10) }), [change(5)])).toBe("bajar");
    expect(action(row({ days3: days3(40, 0) }), [change(5)])).toBe("apagar");
  });

  it("Hoy solo levanta una alerta y nunca cambia la acción", () => {
    const bad = row({
      days3: days3(80, 10),
      today: w({ spendNative: 25, spendUsd: 25, real: 0 }),
    });
    expect(decide(bad)).toMatchObject({
      action: "escalar",
      todayAlert: "Hoy: USD 25,00 sin pedidos reales.",
    });
    expect(
      plain(todayAlert(row({ today: w({ spendUsd: 36, real: 3 }) }))),
    ).toBe("Hoy: CPA real USD 12,00.");
    expect(
      plain(todayAlert(row({ today: w({ spendUsd: 36, real: 3, cpaAll: 9 }) }))),
    ).toBe("Hoy: CPA real USD 12,00 (con todos los pedidos USD 9,00).");
    expect(todayAlert(row({ today: w({ spendUsd: 10, real: 0 }) }))).toBeNull();
    expect(todayAlert(row({ today: w({ spendUsd: 30, real: 4 }) }))).toBeNull();
    // TikTok today is unknown (arrives the next day).
    expect(
      todayAlert(row({ today: w({ spendUsd: null, real: null }) })),
    ).toBeNull();
  });

  it("skips paused campaigns and needs a product to decide", () => {
    expect(decide(row({ status: "pausada" }))).toBeNull();
    // Unknown status: decided only when it spent recently.
    expect(
      decide(row({ status: null, today: w(), yesterday: w(), days3: w() })),
    ).toBeNull();
    expect(action(row({ status: null }))).toBe("escalar");
    expect(decide(row({ product: null }))).toMatchObject({
      action: "sin_datos",
      detail: "Sin producto asignado: no hay pedidos reales para decidir.",
    });
  });

  it("evalúa por campaña y lo anota en ABO; marca ≈ cuando hay reparto", () => {
    expect(decide(row({ type: "ABO" }))).toMatchObject({
      level: "campaign",
      levelNote:
        "ABO: se evalúa la campaña completa; no hay datos por conjunto de anuncios.",
    });
    expect(decide(row({ type: "COST CAP" }))?.levelNote).toBeNull();
    expect(decide(row({ platform: "tiktok", type: "Sin dato" }))?.levelNote).toBeNull();
    expect(decide(row({ days3: days3(80, 10, { utm: 4 }) }))?.approximate).toBe(
      true,
    );
    expect(
      decide(row({ days3: days3(80, 10, { utm: 10 }) }))?.approximate,
    ).toBe(false);
  });

  it("orders the list apagar → bajar → escalar → aprendizaje and counts it", () => {
    const list = plain(
      buildCampaignDecisions({
        now,
        changes: [change(5, "presupuesto", "learn")],
        rows: [
          row({ key: "a", campaignId: "a", days3: days3(80, 10) }),
          row({ key: "b", campaignId: "b", days3: days3(95, 10) }),
          row({ key: "c", campaignId: "c", days3: days3(40, 0) }),
          row({ key: "d", campaignId: "d", status: "pausada" }),
          row({ key: "learn", campaignId: "learn", days3: days3(60, 10) }),
          row({
            key: "e",
            campaignId: "e",
            days3: days3(12, 2),
            today: w({ spendUsd: 20, real: 0 }),
          }),
        ],
      }),
    );
    expect(list.map((d: CampaignDecision) => [d.key, d.action])).toEqual([
      ["c", "apagar"],
      ["b", "bajar"],
      ["a", "escalar"],
      ["learn", "aprendizaje"],
      ["e", "mantener"],
    ]);
    expect(decisionCounts(list, [])).toEqual({
      escalar: 1,
      bajar: 1,
      apagar: 1,
      aprendizaje: 1,
      costCap: 0,
      todayAlerts: 1,
    });
    expect(decisionCounts([], null).costCap).toBe(0);
  });

  it("lee la marca «Hecho» del registro manual (72 h) y la descuenta de lo pendiente", () => {
    const mark = (
      h: number,
      detail: string,
      campaignId = "9",
      kind: CampaignChange["kind"] = "presupuesto",
    ): CampaignChange => ({
      ...change(h, kind, campaignId),
      source: "manual",
      id: `m${h}`,
      by: "Ana",
      detail,
    });
    expect(doneDetail("escalar", "Escalar +20 % · USD 50 → USD 60")).toBe(
      "Hecho en Acciones (escalar): Escalar +20 % · USD 50 → USD 60",
    );
    expect(doneDetail("costcap", "x".repeat(300), "123")).toHaveLength(200);
    expect(
      parseDoneMark(mark(1, doneDetail("costcap", "Pasar", "123"))),
    ).toMatchObject({ action: "costcap", adId: "123", by: "Ana", id: "m1" });
    // Only manual entries with the tag are marks.
    expect(
      parseDoneMark({ ...mark(1, doneDetail("bajar", "")), source: "meta" }),
    ).toBeNull();
    expect(parseDoneMark(mark(1, "presupuesto 50 → 40"))).toBeNull();
    const target = {
      platform: "meta" as const,
      accountId: "1",
      campaignId: "9",
      action: "bajar" as const,
    };
    expect(findDoneMark([mark(80, doneDetail("bajar", ""))], target, now)).toBeNull();
    expect(
      findDoneMark(
        [mark(30, doneDetail("bajar", "")), mark(2, doneDetail("bajar", ""))],
        target,
        now,
      )?.id,
    ).toBe("m2");
    // A mark saved after the data cut (just clicked) still counts.
    expect(findDoneMark([mark(-0.1, doneDetail("bajar", ""))], target, now)).not.toBeNull();
    expect(findDoneMark([mark(2, doneDetail("apagar", ""))], target, now)).toBeNull();

    const list = buildCampaignDecisions({
      now,
      changes: [
        mark(1, doneDetail("bajar", ""), "b"),
        // The scale mark is also a budget change: the campaign is in learning.
        mark(2, doneDetail("escalar", ""), "a"),
      ],
      rows: [
        row({ key: "a", campaignId: "a", days3: days3(80, 10) }),
        row({ key: "b", campaignId: "b", days3: days3(95, 10) }),
        row({ key: "c", campaignId: "c", days3: days3(95, 10) }),
      ],
    });
    const byKey = Object.fromEntries(list.map((d) => [d.key, d]));
    expect(byKey.a).toMatchObject({ action: "aprendizaje", done: { action: "escalar" } });
    expect(byKey.b).toMatchObject({ action: "bajar", done: { action: "bajar" } });
    expect(byKey.c.done).toBeNull();
    expect(decisionCounts(list, [])).toMatchObject({
      escalar: 0,
      bajar: 1,
      aprendizaje: 1,
    });
  });

  it("merges Meta activity and the manual log for the learning guard", () => {
    const manual = { ...change(3), source: "manual" as const };
    expect(
      decisionChanges([{ changes: [change(1)] }, {}], [manual]),
    ).toHaveLength(2);
  });
});

/* -------------------------------------------------------------- COST CAP */

const charlieDay = (
  date: string,
  spend: number,
  purchases: number,
): CharlieDay => ({
  date,
  spend,
  impressions: 1000,
  clicks: 30,
  frequency: 1.2,
  purchases,
  purchaseValue: null,
  interactions: 0,
});
/** One ad: spend and Meta purchases per day of the window (index = day). */
type AdInput = {
  id: string;
  campaignId: string;
  spend: number[];
  purchases: number[];
};
const adsAccount = (
  ads: AdInput[],
  patch: Partial<CharlieAccount> = {},
): CharlieAccount => ({
  platform: "meta",
  id: "1",
  name: "CR4",
  currency: "USD",
  timezone: "America/Costa_Rica",
  adsets: [],
  ads: ads.map((ad) => ({
    id: ad.id,
    name: `Anuncio ${ad.id}`,
    adsetId: "s1",
    campaignId: ad.campaignId,
    campaignName: `CBO ${ad.campaignId}`,
    effectiveStatus: "",
    postId: `100_${ad.id.replace(/\D/g, "") || "1"}`,
    creativeId: null,
    assets: null,
    daily: ad.spend.map((spend, i) =>
      charlieDay(WINDOW[i], spend, ad.purchases[i] ?? 0),
    ),
  })),
  ...patch,
});
const report = (accounts: CharlieAccount[]): CharlieReport => ({
  status: "ready",
  checkedAt: now.toISOString(),
  message: "",
  data: {
    accounts,
    from: WINDOW[0],
    to: WINDOW[2],
    trailFrom: WINDOW[0],
    trailTo: WINDOW[2],
  },
});
const rowsFor = (...campaigns: Array<Partial<CampaignActionRow> & { campaignId: string }>) =>
  campaigns.map((c) =>
    row({ key: `meta:1:${c.campaignId}`, name: `CBO ${c.campaignId}`, ...c }),
  );

describe("creativos listos para COST CAP (compras de Meta)", () => {
  it("la regla: 3 compras o más y costo por compra menor a USD 7", () => {
    expect(costCapRuleMet({ purchases: 3, spendUsd: 20.97 })).toBe(true);
    // 2 compras no alcanzan, aunque salgan baratas.
    expect(costCapRuleMet({ purchases: 2, spendUsd: 4 })).toBe(false);
    // Exactamente USD 7 por compra no es "menor a 7".
    expect(costCapRuleMet({ purchases: 3, spendUsd: 21 })).toBe(false);
    expect(costCapRuleMet({ purchases: 10, spendUsd: 69.99 })).toBe(true);
    // Sin gasto, sin compras o sin dato: nunca.
    expect(costCapRuleMet({ purchases: 5, spendUsd: 0 })).toBe(false);
    expect(costCapRuleMet({ purchases: 0, spendUsd: 30 })).toBe(false);
    expect(costCapRuleMet({ purchases: null, spendUsd: 30 })).toBe(false);
    expect(costCapRuleMet({ purchases: 5, spendUsd: null })).toBe(false);
    expect(costCapRuleMet({ purchases: 5, spendUsd: Number.NaN })).toBe(false);
  });

  it("toma los anuncios con las compras de Meta de los 3 días completos, no los pedidos reales", () => {
    const out = plain(
      buildCreativeDecisions({
        report: report([
          adsAccount([
            { id: "a1", campaignId: "c1", spend: [5, 5, 5], purchases: [1, 0, 2] },
          ]),
        ]),
        rows: rowsFor({ campaignId: "c1" }),
        fx: null,
        now,
      }),
    );
    expect(out).toEqual([
      expect.objectContaining({
        key: "meta:1:a1",
        accountId: "1",
        campaignId: "c1",
        adId: "a1",
        adName: "Anuncio a1",
        accountLabel: "CR4",
        campaignName: "CBO c1",
        postId: "100_1",
        product: "Gomitas",
        productKey: "family:1",
        spendUsd: 15,
        purchases: 3,
        costPerPurchase: 5,
        done: null,
      }),
    ]);
  });

  it("ordena por costo por compra y deja fuera lo que no cumple", () => {
    const out = buildCreativeDecisions({
      report: report([
        adsAccount([
          { id: "a1", campaignId: "c1", spend: [6, 6, 6], purchases: [1, 1, 1] }, // 6,00
          { id: "a2", campaignId: "c1", spend: [3, 3, 3], purchases: [2, 2, 2] }, // 1,50
          { id: "a3", campaignId: "c1", spend: [7, 7, 7], purchases: [1, 1, 1] }, // 7,00: no
          { id: "a4", campaignId: "c1", spend: [1, 1, 1], purchases: [1, 1, 0] }, // 2 compras: no
        ]),
      ]),
      rows: rowsFor({ campaignId: "c1" }),
      fx: null,
      now,
    });
    expect(out.map((c) => [c.adId, c.purchases, c.costPerPurchase])).toEqual([
      ["a2", 6, 1.5],
      ["a1", 3, 6],
    ]);
  });

  it("solo cuenta los días de la ventana (hoy y lo anterior no entran)", () => {
    const account = adsAccount([
      { id: "a1", campaignId: "c1", spend: [5, 5, 5], purchases: [1, 0, 1] },
    ]);
    // Hoy (parcial) y hace 4 días traen compras: no cuentan.
    account.ads[0].daily.push(charlieDay(TODAY, 2, 4), charlieDay("2026-11-09", 2, 4));
    expect(
      buildCreativeDecisions({
        report: report([account]),
        rows: rowsFor({ campaignId: "c1" }),
        fx: null,
        now,
      }),
    ).toHaveLength(0);
  });

  it("nunca recomienda lo que ya está en una COST CAP, lo que no entrega ni lo que no se puede leer", () => {
    const run = (
      patch: Partial<CampaignActionRow> = {},
      tweak: (account: CharlieAccount) => void = () => undefined,
      changes: CampaignChange[] = [],
    ) => {
      const account = adsAccount([
        { id: "a1", campaignId: "c1", spend: [5, 5, 5], purchases: [1, 1, 1] },
      ]);
      tweak(account);
      return buildCreativeDecisions({
        report: report([account]),
        rows: rowsFor({ campaignId: "c1", ...patch }),
        fx: null,
        now,
        changes,
      });
    };
    expect(run()).toMatchObject([{ adId: "a1", done: null }]);
    // Ya está en una COST CAP: por el tipo de la campaña o por su nombre.
    expect(run({ type: "COST CAP" })).toHaveLength(0);
    expect(
      run({}, (a) => (a.ads[0].campaignName = "COST CAP GOMITAS | CR")),
    ).toHaveLength(0);
    // No entrega: campaña pausada o con problemas, anuncio no activo.
    expect(run({ status: "pausada" })).toHaveLength(0);
    expect(run({ status: "otra" })).toHaveLength(0);
    expect(run({}, (a) => (a.ads[0].effectiveStatus = "NO_ACTIVO"))).toHaveLength(0);
    expect(run({}, (a) => (a.ads[0].effectiveStatus = "DISAPPROVED"))).toHaveLength(0);
    expect(run({}, (a) => (a.ads[0].effectiveStatus = "ACTIVE"))).toHaveLength(1);
    // Producto agotado: no se le da más entrega.
    expect(run({ coverage: coverageOf(0, 70) })).toHaveLength(0);
    // TikTok no tiene compras de Meta ni COST CAP de Meta.
    expect(run({}, (a) => (a.platform = "tiktok"))).toHaveLength(0);
    // Gasto en una moneda sin tipo de cambio: no se inventa el costo.
    expect(run({}, (a) => (a.currency = "CRC"))).toHaveLength(0);
    // Sin fila de la campaña no se puede saber si ya es una COST CAP.
    expect(
      buildCreativeDecisions({
        report: report([
          adsAccount([
            { id: "a1", campaignId: "c9", spend: [5, 5, 5], purchases: [1, 1, 1] },
          ]),
        ]),
        rows: rowsFor({ campaignId: "c1" }),
        fx: null,
        now,
      }),
    ).toHaveLength(0);
    expect(
      buildCreativeDecisions({
        report: { ...report([]), status: "error", data: null },
        rows: [],
        fx: null,
        now,
      }),
    ).toEqual([]);

    // "Hecho" de este anuncio (no de otro de la campaña) lo marca hecho.
    const doneMark = (adId: string, text = "Pasar a COST CAP"): CampaignChange => ({
      ...change(1, "creativo", "c1"),
      source: "manual",
      id: "m1",
      detail: doneDetail("costcap", text, adId),
    });
    expect(run({}, undefined, [doneMark("a1")])[0].done).toMatchObject({
      adId: "a1",
      newAdId: null,
    });
    expect(run({}, undefined, [doneMark("a2")])[0].done).toBeNull();
    expect(
      decisionCounts([], run({}, undefined, [doneMark("a1")])).costCap,
    ).toBe(0);
    // Creado con el botón: la marca trae el anuncio nuevo.
    expect(
      run({}, undefined, [
        doneMark("a1", "post 100_1 · camp 77 · conj 88 · nuevo 120299"),
      ])[0].done,
    ).toMatchObject({ adId: "a1", newAdId: "120299" });
  });

  it("convierte el gasto a USD con el tipo de cambio de la cuenta", () => {
    const account = adsAccount(
      [{ id: "a1", campaignId: "c1", spend: [2500, 2500, 2500], purchases: [1, 1, 1] }],
      { currency: "CRC" },
    );
    const out = buildCreativeDecisions({
      report: report([account]),
      rows: rowsFor({ campaignId: "c1" }),
      fx: { rate: 500, date: TODAY, source: "hacienda", checkedAt: "", message: "" } as never,
      now,
    });
    // ₡7 500 ÷ 500 = USD 15 → USD 5 por compra.
    expect(out).toMatchObject([{ spendUsd: 15, purchases: 3, costPerPurchase: 5 }]);
  });
});
