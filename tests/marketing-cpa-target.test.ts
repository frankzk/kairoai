// La meta de CPA de cada tienda: 16 % del ticket promedio de 30 días, en USD.
//
// POR QUE ESTE TEST EXISTE: la meta era USD 8,50 fija para todas las tiendas.
// El dueño la define como el 16 % del ticket promedio (06/12/2026); con los
// tickets de entonces Costa Rica daba ≈ 7,90, Honduras ≈ 7,20 y El Salvador
// tenía muy pocos pedidos para decidir.
import { describe, expect, it } from "vitest";
import {
  cpaTargetOf,
  cpaTargetText,
  localPerUsd,
  targetsWithCpa,
  type Ticket30,
} from "../lib/marketing-cpa-target";
import { DECISION_RULES, decisionRulesFor } from "../lib/marketing-decisions";
import { MARKETING_TARGETS } from "../lib/marketing-targets";
import type { UsdRate } from "../lib/marketing-charlie-types";

const fx = (patch: Partial<UsdRate> = {}): UsdRate => ({
  rate: null,
  date: null,
  source: "unavailable",
  checkedAt: "2026-12-06T12:00:00Z",
  message: "",
  ...patch,
});
const ticket = (patch: Partial<Ticket30> = {}): Ticket30 => ({
  from: "2026-11-06",
  to: "2026-12-05",
  orders: 3200,
  ticket: 24865.68,
  currency: "CRC",
  ...patch,
});

describe("meta de CPA por tienda", () => {
  it("Costa Rica: 16 % del ticket en colones, pasado a dólares", () => {
    const t = cpaTargetOf(ticket(), fx({ rate: 505, source: "hacienda" }));
    expect(t.source).toBe("ticket");
    expect(t.ticketUsd).toBeCloseTo(49.24, 2);
    expect(t.cpaUsd).toBe(7.88);
    expect(t.reason).toBe("");
  });

  it("Honduras: con la tasa de lempiras del equipo", () => {
    const t = cpaTargetOf(
      ticket({ ticket: 1164.47, orders: 1523, currency: "HNL" }),
      fx({ local: { currency: "HNL", rate: 26.2, date: "2026-12-05", source: "manual" } }),
    );
    expect(t.cpaUsd).toBe(7.11);
    expect(t.rate).toBe(26.2);
  });

  it("una tienda en dólares no necesita tipo de cambio", () => {
    const t = cpaTargetOf(ticket({ ticket: 50, orders: 150, currency: "USD" }), null);
    expect(t).toMatchObject({ source: "ticket", cpaUsd: 8, rate: 1 });
  });

  it("con pocos pedidos queda la meta fija y dice por qué", () => {
    const t = cpaTargetOf(ticket({ ticket: 36.35, orders: 19, currency: "USD" }), null);
    expect(t).toMatchObject({ source: "fija", cpaUsd: 8.5 });
    expect(t.reason).toBe("19 pedidos en 30 días; la meta por ticket se usa desde 100");
  });

  it("sin tipo de cambio queda la meta fija", () => {
    expect(cpaTargetOf(ticket({ currency: "HNL" }), fx())).toMatchObject({
      source: "fija",
      cpaUsd: 8.5,
      reason: "sin tipo de cambio HNL",
    });
    // La tasa de otra moneda no sirve.
    expect(localPerUsd("HNL", fx({ local: { currency: "PEN", rate: 3.5, date: "x", source: "manual" } }))).toBeNull();
  });

  it("sin ticket ni pedidos con valor, la meta fija", () => {
    expect(cpaTargetOf(null, fx()).source).toBe("fija");
    expect(cpaTargetOf(ticket({ ticket: null }), fx({ rate: 505 })).source).toBe("fija");
  });

  it("las metas de Marketing cambian solo el CPA", () => {
    const t = targetsWithCpa(7.88);
    expect(t.cpaUsd).toBe(7.88);
    expect(t.dailyOrders).toBe(MARKETING_TARGETS.dailyOrders);
    expect(targetsWithCpa(8.5)).toBe(MARKETING_TARGETS);
    expect(targetsWithCpa(Number.NaN)).toBe(MARKETING_TARGETS);
  });
});

describe("reglas de decisión con la meta de la tienda", () => {
  it("lo que depende de la meta se mueve en la misma proporción", () => {
    const r = decisionRulesFor(7.88);
    expect(r).toMatchObject({
      targetCpaUsd: 7.88,
      lowerMaxCpaUsd: 10.2, // 11 × 7,88 / 8,5
      cutMinSpendUsd: 23.64, // 3 × 7,88
      killNoOrdersSpendUsd: 23.64,
      todayNoOrdersSpendUsd: 15.76,
    });
  });

  it("COST CAP, escalado y ventanas no cambian", () => {
    const r = decisionRulesFor(7.11);
    expect(r.costCapMaxCostPerPurchaseUsd).toBe(DECISION_RULES.costCapMaxCostPerPurchaseUsd);
    expect(r.costCapMinPurchases).toBe(DECISION_RULES.costCapMinPurchases);
    expect(r.scaleMinRealOrders).toBe(DECISION_RULES.scaleMinRealOrders);
    expect(r.windowDays).toBe(3);
  });

  it("con la meta fija son las reglas de siempre", () => {
    expect(decisionRulesFor(8.5)).toBe(DECISION_RULES);
    expect(decisionRulesFor(0)).toBe(DECISION_RULES);
  });
});

describe("texto de la meta", () => {
  const plain = (text: string) => text.replace(/ | /g, " ");
  it("dice de dónde sale, con el ticket local sin decimales", () => {
    const t = cpaTargetOf(
      { from: "2026-11-06", to: "2026-12-05", orders: 3200, ticket: 24865.68, currency: "CRC" },
      { rate: 505, date: "x", source: "hacienda", checkedAt: "x", message: "" },
    );
    expect(plain(cpaTargetText(t))).toBe(
      "16 % del ticket promedio de 30 días (CRC 24 866 ≈ USD 49,24, 3 200 pedidos).",
    );
  });
  it("la fija dice por qué", () => {
    expect(plain(cpaTargetText(null))).toBe("USD 8,50 fija mientras se calcula la del ticket.");
    expect(
      plain(cpaTargetText(cpaTargetOf({ from: "a", to: "b", orders: 19, ticket: 36.35, currency: "USD" }, null))),
    ).toBe("USD 8,50 fija: 19 pedidos en 30 días; la meta por ticket se usa desde 100.");
  });
});
