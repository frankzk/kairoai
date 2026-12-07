"use client";
// La meta de CPA de la tienda (16 % del ticket promedio de 30 días,
// lib/marketing-cpa-target.ts) para todas las vistas de Marketing. Mientras no
// llega, la meta fija de siempre.
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { MARKETING_TARGETS, targetsForStore, type MarketingTargets } from "@/lib/marketing-targets";
import { DECISION_RULES, decisionRulesFor, type DecisionRules } from "@/lib/marketing-decisions";
import { targetsWithCpa, type CpaTarget } from "@/lib/marketing-cpa-target";

export interface MarketingGoal {
  targets: MarketingTargets;
  rules: DecisionRules;
  /** null mientras se calcula. */
  cpa: CpaTarget | null;
}

const FIXED: MarketingGoal = { targets: MARKETING_TARGETS, rules: DECISION_RULES, cpa: null };
const Goal = createContext<MarketingGoal>(FIXED);

export function goalOf(cpa: CpaTarget | null, store?: string | null): MarketingGoal {
  if (!cpa) {
    const targets = targetsForStore(store);
    return targets === MARKETING_TARGETS ? FIXED : { ...FIXED, targets };
  }
  return { targets: targetsWithCpa(cpa.cpaUsd, store), rules: decisionRulesFor(cpa.cpaUsd), cpa };
}

export function MarketingGoalProvider({
  cpa,
  store,
  children,
}: {
  cpa: CpaTarget | null;
  /** Tienda elegida: algunas tienen metas diarias propias (STORE_DAILY_GOALS). */
  store?: string | null;
  children: ReactNode;
}) {
  const value = useMemo(() => goalOf(cpa, store), [cpa, store]);
  return <Goal.Provider value={value}>{children}</Goal.Provider>;
}

export const useMarketingGoal = () => useContext(Goal);
