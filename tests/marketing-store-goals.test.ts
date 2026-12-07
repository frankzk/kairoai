// Metas diarias por tienda (07/12/2026).
//
// POR QUE ESTE TEST EXISTE: Marketing de El Salvador mostraba las metas de
// Costa Rica ("20 de 1 400" pedidos, "de USD 11 900" de gasto en una semana).
// El dueño fijó 30 pedidos reales y USD 150 por día para El Salvador.
import { describe, expect, it } from "vitest";
import { MARKETING_TARGETS, targetsForStore } from "@/lib/marketing-targets";
import { targetsWithCpa } from "@/lib/marketing-cpa-target";
import { goalOf } from "@/components/marketing/GoalContext";
import { periodGoals } from "@/lib/marketing-period-goals";

describe("metas diarias por tienda", () => {
  it("El Salvador tiene las suyas; Costa Rica y Honduras siguen con las generales", () => {
    expect(targetsForStore("mireva-sv")).toMatchObject({ dailyOrders: 30, dailySpendUsd: 150, cpaUsd: 8.5 });
    expect(targetsForStore("mireva-cr")).toBe(MARKETING_TARGETS);
    expect(targetsForStore("mireva-hn")).toBe(MARKETING_TARGETS);
    expect(targetsForStore(null)).toBe(MARKETING_TARGETS);
  });

  it("se combinan con la meta de CPA de la tienda", () => {
    expect(targetsWithCpa(7.2, "mireva-sv")).toMatchObject({ dailyOrders: 30, dailySpendUsd: 150, cpaUsd: 7.2 });
    expect(targetsWithCpa(7.2, "mireva-hn")).toMatchObject({ dailyOrders: 200, dailySpendUsd: 1700, cpaUsd: 7.2 });
    expect(targetsWithCpa(8.5)).toBe(MARKETING_TARGETS);
  });

  it("las pantallas las toman de la tienda elegida, también mientras se calcula la meta de CPA", () => {
    expect(goalOf(null, "mireva-sv").targets).toMatchObject({ dailyOrders: 30, dailySpendUsd: 150 });
    expect(goalOf(null, "mireva-cr").targets).toBe(MARKETING_TARGETS);
  });

  it("7 días de El Salvador: 210 pedidos y USD 1 050", () => {
    const goals = periodGoals({
      period: { from: "2026-12-01", to: "2026-12-07", days: 7 },
      today: "2026-12-07",
      realOrders: 20,
      spendUsd: 96.18,
      cpaReal: 4.81,
      targets: targetsForStore("mireva-sv"),
    });
    expect(goals.orders.goal).toBe(210);
    expect(goals.spend.goal).toBe(1050);
  });
});
