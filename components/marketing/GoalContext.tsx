"use client";
// La meta de CPA de la tienda (16 % del ticket promedio de 30 días,
// lib/marketing-cpa-target.ts) para todas las vistas de Marketing. Mientras no
// llega, la meta fija de siempre.
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { MARKETING_TARGETS, type MarketingTargets } from "@/lib/marketing-targets";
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

export function goalOf(cpa: CpaTarget | null): MarketingGoal {
  if (!cpa) return FIXED;
  return { targets: targetsWithCpa(cpa.cpaUsd), rules: decisionRulesFor(cpa.cpaUsd), cpa };
}

export function MarketingGoalProvider({
  cpa,
  children,
}: {
  cpa: CpaTarget | null;
  children: ReactNode;
}) {
  const value = useMemo(() => goalOf(cpa), [cpa]);
  return <Goal.Provider value={value}>{children}</Goal.Provider>;
}

export const useMarketingGoal = () => useContext(Goal);
