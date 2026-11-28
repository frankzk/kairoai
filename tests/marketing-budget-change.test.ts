// "Cambiar presupuesto": la parte pura (centavos, topes, dónde está el
// presupuesto, presupuesto viejo, auditoría y motivos de error). Nada de esto
// toca Meta.
import { describe, expect, it } from "vitest";
import {
  BUDGET_LARGE_DECREASE,
  BUDGET_LARGE_INCREASE,
  BUDGET_MAX_DAILY,
  BUDGET_MAX_MULTIPLIER,
  BUDGET_TEXT,
  budgetChange,
  budgetClaimDetail,
  budgetDoneDetail,
  budgetLimits,
  budgetMarker,
  budgetText,
  budgetWriteFailure,
  buildBudgetPreview,
  checkBudget,
  cleanBudgetNote,
  fromMinor,
  isBudgetClaim,
  isLargeChange,
  metaBudgetEntity,
  parseBudgetInput,
  parseMinor,
  percentText,
  quickBudgets,
  resolveBudgetTarget,
  toMinor,
  tokenPermission,
  validateBudgetRequest,
  type BudgetAccount,
  type BudgetEntity,
} from "../lib/marketing-budget-change";
import { parseDoneMark } from "../lib/marketing-decisions";

const campaign = (extra: Partial<BudgetEntity> = {}): BudgetEntity => ({
  level: "campaign",
  id: "120210000000001",
  name: "WSP Saw Palmetto 2411 | HN",
  campaignId: "120210000000001",
  effectiveStatus: "ACTIVE",
  dailyMinor: 600,
  lifetimeMinor: null,
  ...extra,
});
const adset = (extra: Partial<BudgetEntity> = {}): BudgetEntity => ({
  level: "adset",
  id: "120210000000050",
  name: "Abierto 25-65",
  campaignId: "120210000000001",
  effectiveStatus: "ACTIVE",
  dailyMinor: null,
  lifetimeMinor: null,
  ...extra,
});
const account: BudgetAccount = {
  id: "111",
  name: "Mireva HN 1",
  currency: "USD",
  status: 1,
  minDailyMinor: 100,
};

describe("topes con nombre", () => {
  it("son los acordados: ×3, USD 500/día, +100 % y −50 %", () => {
    expect(BUDGET_MAX_MULTIPLIER).toBe(3);
    expect(BUDGET_MAX_DAILY).toEqual({ USD: 500 });
    expect(BUDGET_LARGE_INCREASE).toBe(1);
    expect(BUDGET_LARGE_DECREASE).toBe(-0.5);
  });
});

describe("centavos", () => {
  it("Meta da y recibe centavos como texto", () => {
    expect(parseMinor("1200")).toBe(1200);
    expect(parseMinor(1200)).toBe(1200);
    expect(parseMinor("0")).toBeNull();
    expect(parseMinor("")).toBeNull();
    expect(parseMinor("12.5")).toBeNull();
    expect(parseMinor("-5")).toBeNull();
    expect(parseMinor(undefined)).toBeNull();
    expect(toMinor(12)).toBe(1200);
    expect(toMinor(7.2)).toBe(720);
    expect(toMinor(0.1 + 0.2)).toBe(30);
    expect(fromMinor(1250)).toBe(12.5);
  });

  it("lo que escribe la persona: coma o punto, hasta 2 decimales", () => {
    expect(parseBudgetInput("12")).toBe(1200);
    expect(parseBudgetInput(" 12,5 ")).toBe(1250);
    expect(parseBudgetInput("12.50")).toBe(1250);
    expect(parseBudgetInput("$ 15")).toBe(1500);
    expect(parseBudgetInput("USD 15,05")).toBe(1505);
    expect(parseBudgetInput("0")).toBe(0);
    for (const bad of ["", "abc", "-5", "12,345", "1.234,56", "1e3", "12,"])
      expect(parseBudgetInput(bad), bad).toBeNull();
  });

  it("texto del historial y %", () => {
    expect(budgetText(600, "USD")).toBe("USD 6,00");
    expect(budgetText(123456, "USD")).toBe("USD 1.234,56");
    expect(percentText(budgetChange(600, 1200))).toBe("+100 %");
    expect(percentText(budgetChange(1000, 1500))).toBe("+50 %");
    expect(percentText(budgetChange(1000, 750))).toBe("−25 %");
    expect(percentText(budgetChange(800, 900))).toBe("+12,5 %");
  });
});

describe("topes", () => {
  const ok = (current: number, next: number | null, confirmLarge = false) =>
    checkBudget({
      currentMinor: current,
      nextMinor: next,
      currency: "USD",
      minDailyMinor: 100,
      confirmLarge,
    });

  it("los cambios del dueño pasan: 6 → 12 (+100 %, sin casilla) y 10 → 15", () => {
    expect(ok(600, 1200)).toEqual({ ok: true, change: 1, large: false });
    expect(ok(1000, 1500)).toEqual({ ok: true, change: 0.5, large: false });
  });

  it("mayor a 0 y distinto del actual", () => {
    expect(ok(600, 0)).toMatchObject({ ok: false, code: "invalid" });
    expect(ok(600, null)).toMatchObject({ ok: false, code: "invalid" });
    expect(ok(600, -100)).toMatchObject({ ok: false, code: "invalid" });
    expect(ok(600, 12.5)).toMatchObject({ ok: false, code: "invalid" });
    expect(ok(600, 600)).toMatchObject({ ok: false, code: "same" });
  });

  it("más de +100 % o menos de −50 % pide la casilla", () => {
    expect(isLargeChange(600, 1201)).toBe(true);
    expect(isLargeChange(600, 1200)).toBe(false);
    expect(isLargeChange(1000, 500)).toBe(false);
    expect(isLargeChange(1000, 499)).toBe(true);
    expect(ok(600, 1500)).toMatchObject({ ok: false, code: "confirm", large: true });
    expect(ok(600, 1500, true)).toMatchObject({ ok: true, large: true });
    expect(ok(1000, 400)).toMatchObject({ ok: false, code: "confirm" });
    expect(ok(1000, 400, true)).toMatchObject({ ok: true, large: true });
  });

  it("como mucho ×3 el actual y USD 500 por día", () => {
    expect(ok(600, 1800, true).ok).toBe(true);
    expect(ok(600, 1801, true)).toMatchObject({
      ok: false,
      code: "aboveMultiplier",
    });
    expect(ok(30000, 50000, true).ok).toBe(true);
    expect(ok(30000, 50001, true)).toMatchObject({
      ok: false,
      code: "aboveDaily",
    });
    // Con la casilla marcada igual se respetan los topes.
    expect(ok(20000, 60000, true)).toMatchObject({ code: "aboveDaily" });
    expect(budgetLimits(600, "USD", 100)).toEqual({
      minMinor: 100,
      maxMinor: 1800,
      multiplierMaxMinor: 1800,
      dailyMaxMinor: 50000,
    });
  });

  it("el mínimo diario de la cuenta, si Meta lo da", () => {
    expect(ok(600, 99, true)).toMatchObject({ ok: false, code: "belowMin" });
    expect(
      checkBudget({
        currentMinor: 600,
        nextMinor: 99,
        currency: "USD",
        minDailyMinor: null,
        confirmLarge: true,
      }).ok,
    ).toBe(true);
  });

  it("solo cuentas en USD (otra moneda: cámbialo en Meta)", () => {
    const check = checkBudget({
      currentMinor: 600000,
      nextMinor: 700000,
      currency: "CRC",
      minDailyMinor: null,
      confirmLarge: false,
    });
    expect(check).toMatchObject({ ok: false, code: "currency" });
    expect(!check.ok && check.reason).toContain("CRC");
  });

  it("botones rápidos: +20 %, +50 % y ×2, desactivados si pasan un tope", () => {
    expect(quickBudgets(600, "USD", 100)).toEqual([
      { label: "+20 %", minor: 720, allowed: true, reason: "" },
      { label: "+50 %", minor: 900, allowed: true, reason: "" },
      { label: "×2", minor: 1200, allowed: true, reason: "" },
    ]);
    const near = quickBudgets(35000, "USD", 100);
    expect(near.map((q) => q.allowed)).toEqual([true, false, false]);
    expect(near[2].reason).toContain("500");
  });
});

describe("dónde está el presupuesto", () => {
  const req = (level: "campaign" | "adset", id: string) => ({ level, id });

  it("CBO: la campaña tiene daily_budget → se cambia la campaña", () => {
    const out = resolveBudgetTarget({
      requested: req("campaign", campaign().id),
      campaign: campaign(),
    });
    expect(out).toMatchObject({
      kind: "daily",
      via: "own",
      currentMinor: 600,
      blocked: null,
      target: { level: "campaign", id: campaign().id },
    });
  });

  it("CBO desde la fila de un conjunto: se cambia la campaña", () => {
    const out = resolveBudgetTarget({
      requested: req("adset", adset().id),
      campaign: campaign(),
      adset: adset(),
    });
    expect(out).toMatchObject({
      via: "campaign",
      currentMinor: 600,
      target: { level: "campaign", id: campaign().id },
      entity: { level: "adset", id: adset().id },
    });
  });

  it("ABO: el conjunto tiene su presupuesto → se cambia el conjunto; la campaña no", () => {
    const abo = campaign({ dailyMinor: null });
    const set = adset({ dailyMinor: 1000 });
    expect(
      resolveBudgetTarget({
        requested: req("adset", set.id),
        campaign: abo,
        adset: set,
      }),
    ).toMatchObject({
      via: "own",
      currentMinor: 1000,
      target: { level: "adset", id: set.id, campaignName: abo.name },
    });
    expect(
      resolveBudgetTarget({ requested: req("campaign", abo.id), campaign: abo }),
    ).toMatchObject({ target: null, blocked: BUDGET_TEXT.inAdsets });
  });

  it("presupuesto total: «cámbialo en Meta» y no se permite", () => {
    const life = campaign({ dailyMinor: null, lifetimeMinor: 50000 });
    expect(
      resolveBudgetTarget({ requested: req("campaign", life.id), campaign: life }),
    ).toMatchObject({
      kind: "lifetime",
      target: null,
      blocked: "Esta campaña usa presupuesto total; cámbialo en Meta.",
    });
    expect(
      resolveBudgetTarget({
        requested: req("adset", adset().id),
        campaign: life,
        adset: adset(),
      }),
    ).toMatchObject({ kind: "lifetime", blocked: BUDGET_TEXT.lifetimeCampaign });
    expect(
      resolveBudgetTarget({
        requested: req("adset", adset().id),
        campaign: campaign({ dailyMinor: null }),
        adset: adset({ lifetimeMinor: 9000 }),
      }),
    ).toMatchObject({ kind: "lifetime", blocked: BUDGET_TEXT.lifetimeAdset });
  });

  it("no encontrada, eliminada o campaña sin leer", () => {
    expect(
      resolveBudgetTarget({ requested: req("campaign", "999"), campaign: null }),
    ).toMatchObject({ blocked: BUDGET_TEXT.notFound, entity: null });
    expect(
      resolveBudgetTarget({
        requested: req("campaign", campaign().id),
        campaign: campaign({ effectiveStatus: "DELETED" }),
      }),
    ).toMatchObject({ blocked: BUDGET_TEXT.gone });
    expect(
      resolveBudgetTarget({
        requested: req("adset", adset().id),
        campaign: undefined,
        adset: adset(),
      }),
    ).toMatchObject({ blocked: BUDGET_TEXT.campaignUnread });
  });

  it("lee las filas de Meta (centavos, campaña del conjunto)", () => {
    expect(
      metaBudgetEntity(
        {
          id: "50",
          name: "Abierto",
          campaign_id: "10",
          effective_status: "ACTIVE",
          daily_budget: "1000",
        },
        "adset",
      ),
    ).toEqual({
      level: "adset",
      id: "50",
      name: "Abierto",
      campaignId: "10",
      effectiveStatus: "ACTIVE",
      dailyMinor: 1000,
      lifetimeMinor: null,
    });
    expect(metaBudgetEntity({ id: "10", lifetime_budget: "0" }, "campaign"))
      .toMatchObject({ campaignId: "10", dailyMinor: null, lifetimeMinor: null });
    expect(metaBudgetEntity({ id: "x" }, "campaign")).toBeNull();
    expect(metaBudgetEntity({ id: "50" }, "adset")).toBeNull();
  });
});

describe("permiso del token", () => {
  it("ads_management concedido, faltante o desconocido", () => {
    expect(
      tokenPermission({
        data: [
          { permission: "ads_read", status: "granted" },
          { permission: "ads_management", status: "granted" },
        ],
      }),
    ).toBe("granted");
    expect(
      tokenPermission({
        data: [
          { permission: "ads_read", status: "granted" },
          { permission: "ads_management", status: "declined" },
        ],
      }),
    ).toBe("missing");
    expect(tokenPermission({ data: [] })).toBe("unknown");
    expect(tokenPermission(null)).toBe("unknown");
  });

  it("sin ads_management la vista previa lo dice con el texto exacto", () => {
    const preview = buildBudgetPreview({
      readAt: "2026-11-28T15:00:00.000Z",
      account,
      requested: { level: "campaign", id: campaign().id },
      campaign: campaign(),
      permission: "missing",
    });
    expect(preview.blocked).toBe(
      "El token de Meta de esta tienda no tiene permiso para editar campañas (ads_management).",
    );
    // Igual muestra el presupuesto actual.
    expect(preview.budget.currentMinor).toBe(600);
    expect(
      validateBudgetRequest(preview, {
        targetLevel: "campaign",
        targetId: campaign().id,
        currentMinor: 600,
        nextMinor: 1200,
        confirmLarge: false,
      }),
    ).toMatchObject({ ok: false, kind: "permission", status: 502 });
  });
});

describe("vista previa y presupuesto viejo", () => {
  const preview = buildBudgetPreview({
    readAt: "2026-11-28T15:00:00.000Z",
    account,
    requested: { level: "campaign", id: campaign().id },
    campaign: campaign(),
    permission: "unknown",
  });
  const request = {
    targetLevel: "campaign" as const,
    targetId: campaign().id,
    currentMinor: 600,
    nextMinor: 1200,
    confirmLarge: false,
  };

  it("la vista previa trae todo lo del diálogo", () => {
    expect(preview).toMatchObject({
      account: { id: "111", currency: "USD", minDailyMinor: 100 },
      target: { level: "campaign", name: "WSP Saw Palmetto 2411 | HN" },
      via: "own",
      budget: { kind: "daily", currentMinor: 600 },
      limits: { maxMinor: 1800, dailyMaxMinor: 50000 },
      rules: { maxMultiplier: 3, maxDaily: 500 },
      blocked: null,
    });
  });

  it("el mismo presupuesto que vio la persona: pasa", () => {
    expect(validateBudgetRequest(preview, request)).toMatchObject({
      ok: true,
      currentMinor: 600,
      nextMinor: 1200,
      change: 1,
    });
  });

  it("si en Meta ya es otro, no escribe y pide volver a abrir", () => {
    const out = validateBudgetRequest(preview, { ...request, currentMinor: 500 });
    expect(out).toMatchObject({ ok: false, status: 409, kind: "stale" });
    expect(!out.ok && out.reason).toContain("USD 6,00");
  });

  it("si cambió dónde está el presupuesto, tampoco", () => {
    expect(
      validateBudgetRequest(preview, {
        ...request,
        targetLevel: "adset",
        targetId: "50",
      }),
    ).toMatchObject({ ok: false, status: 409, kind: "stale" });
  });

  it("topes y casilla también en el servidor", () => {
    expect(
      validateBudgetRequest(preview, { ...request, nextMinor: 1500 }),
    ).toMatchObject({ ok: false, status: 422, kind: "confirm" });
    expect(
      validateBudgetRequest(preview, {
        ...request,
        nextMinor: 1900,
        confirmLarge: true,
      }),
    ).toMatchObject({ ok: false, status: 422, kind: "guardrail" });
  });

  it("cuenta desactivada u otra moneda: bloqueada", () => {
    expect(
      buildBudgetPreview({
        readAt: "",
        account: { ...account, status: 2 },
        requested: { level: "campaign", id: campaign().id },
        campaign: campaign(),
        permission: "granted",
      }).blocked,
    ).toBe(BUDGET_TEXT.accountOff);
    const crc = buildBudgetPreview({
      readAt: "",
      account: { ...account, currency: "CRC" },
      requested: { level: "campaign", id: campaign().id },
      campaign: campaign(),
      permission: "granted",
    });
    expect(crc.blocked).toContain("CRC");
    expect(crc.limits).toBeNull();
  });
});

describe("auditoría", () => {
  const target = {
    level: "campaign" as const,
    id: "120210000000001",
    name: "WSP Saw Palmetto 2411 | HN",
  };

  it("reserva y línea definitiva llevan la marca y el de cuánto a cuánto", () => {
    const claim = budgetClaimDetail({
      target,
      currentMinor: 600,
      nextMinor: 1200,
      currency: "USD",
    });
    expect(claim).toBe(
      "Intento de cambio de presupuesto: presupuesto camp 120210000000001 · USD 6,00 → USD 12,00",
    );
    expect(isBudgetClaim(claim)).toBe(true);
    const done = budgetDoneDetail({
      target,
      currentMinor: 600,
      nextMinor: 1200,
      currency: "USD",
      note: "escala por CPA bajo",
    });
    expect(done).toBe(
      "Presupuesto diario de la campaña: USD 6,00 → USD 12,00 (+100 %) desde Kairo · presupuesto camp 120210000000001 · Nota: escala por CPA bajo",
    );
    expect(isBudgetClaim(done)).toBe(false);
    expect(done).toContain(budgetMarker(target));
    // No es un "Hecho" de Acciones: es un cambio de presupuesto a secas.
    expect(
      parseDoneMark({
        platform: "meta",
        accountId: "111",
        campaignId: target.id,
        at: "2026-11-28T15:00:00.000Z",
        kind: "presupuesto",
        detail: done,
        source: "manual",
      }),
    ).toBeNull();
  });

  it("≤ 200 caracteres: la nota se recorta, nunca la marca", () => {
    const done = budgetDoneDetail({
      target: { level: "adset", id: "120210000000050", name: "N".repeat(120) },
      currentMinor: 1000,
      nextMinor: 1500,
      currency: "USD",
      note: "x".repeat(80),
    });
    expect(done.length).toBeLessThanOrEqual(200);
    expect(done).toContain("presupuesto conj 120210000000050");
    expect(done).toContain("del conjunto «" + "N".repeat(50) + "»");
  });

  it("la nota: una línea, sin caracteres de control, ≤ 80", () => {
    expect(cleanBudgetNote("  hola\n\tmundo\u0000 ")).toBe("hola mundo");
    expect(cleanBudgetNote("a".repeat(200))).toHaveLength(80);
    expect(cleanBudgetNote(42)).toBe("");
  });
});

describe("errores de Meta al escribir", () => {
  it("permiso (token sin ads_management): el texto exacto", () => {
    for (const error of [
      { http: 403, code: 200 },
      { http: 400, code: 10 },
      { http: 400, code: 294 },
      { http: 403 },
    ])
      expect(budgetWriteFailure(error)).toEqual({
        kind: "permission",
        reason:
          "El token de Meta de esta tienda no tiene permiso para editar campañas (ads_management).",
      });
  });

  it("los demás: motivo corto en español, por código", () => {
    expect(budgetWriteFailure({ http: 400, code: 190 }).kind).toBe("token");
    expect(budgetWriteFailure({ http: 400, code: 17 }).kind).toBe("limit");
    expect(budgetWriteFailure({ http: 500, code: 2 }).kind).toBe("temporary");
    expect(budgetWriteFailure({ http: 0 }).kind).toBe("temporary");
    const rejected = budgetWriteFailure({ http: 400, code: 100 });
    expect(rejected.kind).toBe("rejected");
    expect(rejected.reason).toContain("mínimo");
  });
});
