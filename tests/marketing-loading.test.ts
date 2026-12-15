import { describe, expect, it, vi } from "vitest";
import {
  DETAIL_VIEWS,
  MARKETING_VIEWS,
  marketingLoadPlan,
  marketingTab,
  viewFromParam,
} from "../lib/marketing-loading";
import { getMarketingSources } from "../lib/marketing-sources";
import { marketingPeriod } from "../lib/marketing-dates";
import { buildCharlieRevenue } from "../lib/marketing-charlie-revenue";
import { buildCharlieModel } from "../lib/marketing-charlie";
import type { CharlieSettings } from "../lib/marketing-charlie-types";

const now = new Date("2026-11-04T14:00:00Z"),
  period = marketingPeriod("2026-11-01", "2026-11-04")!;
const env = {
  META_CR_AD_ACCOUNT_IDS: "123",
  META_CR_GRAPH_VERSION: "v26.0",
  META_CR_ACCESS_TOKEN: "private-fixture",
};
const rows = [
  {
    campaign_id: "1",
    campaign_name: "Producto",
    date_start: "2026-10-29",
    spend: "99",
    impressions: "99",
    clicks: "1",
  },
  {
    campaign_id: "1",
    campaign_name: "Producto",
    date_start: "2026-11-01",
    spend: "5",
    impressions: "20",
    clicks: "2",
  },
  {
    campaign_id: "1",
    campaign_name: "Producto",
    date_start: "2026-11-04",
    spend: "7",
    impressions: "30",
    clicks: "3",
  },
];
function provider(data = rows) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.hostname).toBe("graph.facebook.com");
    expect(String(input)).not.toContain(env.META_CR_ACCESS_TOKEN);
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${env.META_CR_ACCESS_TOKEN}`,
    });
    if (url.pathname.endsWith("act_123"))
      return Response.json({
        id: "act_123",
        currency: "USD",
        timezone_name: "America/Costa_Rica",
      });
    expect(url.pathname.endsWith("/insights")).toBe(true);
    expect(url.searchParams.get("level")).toBe("campaign");
    expect(url.searchParams.get("time_increment")).toBe("1");
    expect(url.searchParams.get("fields")).not.toContain("actions");
    expect(JSON.parse(url.searchParams.get("time_range")!)).toEqual({
      since: "2026-10-29",
      until: "2026-11-04",
    });
    return Response.json({ data });
  });
}
describe("Marketing view loading boundaries", () => {
  it("opens the summary without all-ad reports, budgets or product settings", () => {
    expect(marketingLoadPlan("summary")).toMatchObject({
      summary: true,
      sourceScope: "overview",
      settings: false,
      reportScope: null,
    });
    expect(marketingLoadPlan("summary", true).settings).toBe(true);
  });
  it("defers the full creative catalogue to Control and Testing and avoids orders in ad-only views", () => {
    expect(marketingLoadPlan("matrix")).toMatchObject({
      summary: false,
      settings: false,
      reportScope: "ads",
      sourceScope: "basic",
      control: false,
      periodControl: false,
    });
    // Subtraction uses real orders: catalogue, assignments and the period's orders.
    expect(marketingLoadPlan("subtraction")).toMatchObject({
      summary: true,
      settings: true,
      reportScope: "ads",
      sourceScope: "basic",
      control: false,
      periodControl: true,
      actions: false,
    });
    expect(marketingLoadPlan("structure")).toMatchObject({
      summary: false,
      reportScope: "structure",
      sourceScope: "details",
    });
    expect(marketingLoadPlan("sources")).toMatchObject({
      summary: false,
      settings: false,
      reportScope: null,
    });
    for (const view of ["details", "trends"] as const)
      expect(marketingLoadPlan(view)).toMatchObject({
        summary: true,
        settings: true,
        sourceScope: "details",
      });
  });
});
describe("Lightweight executive Meta query", () => {
  it("uses only account and daily campaign insights, keeping trailing days out of period spend", async () => {
    const fetcher = provider();
    const sources = await getMarketingSources(period, env, fetcher, {
      overview: true,
      now,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(sources.meta.status).toBe("ready");
    const account = sources.meta.data!.accounts[0];
    expect(account.campaigns).toEqual([
      { id: "1", name: "Producto", spend: 12, impressions: 50, clicks: 5 },
    ]);
    expect(account.dailySpend).toEqual({
      from: "2026-10-29",
      to: "2026-11-04",
      days: rows.map((row) => ({
        date: row.date_start,
        spend: Number(row.spend),
      })),
    });
    expect(account.budgetMessage).toBeUndefined();
    expect(JSON.stringify(sources)).not.toContain(env.META_CR_ACCESS_TOKEN);
  });
  it("renders the seven-day Meta graph from aggregate data without any ad report", async () => {
    const sources = await getMarketingSources(period, env, provider(), {
      overview: true,
      now,
    });
    // TikTok spend remains available for combined metrics, but is not mislabeled as Meta in the graph.
    sources.tiktok = {
      ...sources.meta,
      data: {
        accounts: [
          {
            accountId: "456",
            currency: "USD",
            timezone: "America/Costa_Rica",
            campaigns: [
              {
                id: "9",
                name: "TikTok",
                spend: 333,
                impressions: 0,
                clicks: 0,
              },
            ],
          },
        ],
      },
    };
    const settings: CharlieSettings = {
      config: { crc_per_usd: null, rate_date: null, hero_product_keys: [] },
      roles: [],
      fx: {
        rate: 500,
        date: "2026-11-04",
        source: "hacienda",
        checkedAt: now.toISOString(),
        message: "",
      },
    };
    const business = buildCharlieRevenue([], new Map(), period, [], now);
    const model = buildCharlieModel(
      { period, totals: { generated: 0, delivered: 0 } },
      business,
      sources,
      null,
      settings,
      "",
      now,
    );
    expect(model.trailing).toHaveLength(7);
    expect(model.trailing.map((row) => row.metaSpendUsd)).toEqual([
      99, 0, 0, 5, 0, 0, 7,
    ]);
    expect(model.spendUsd).toBe(345);
  });
  it("does not turn a missing or duplicated report into known zero spend", async () => {
    const duplicate = await getMarketingSources(
      period,
      env,
      provider([...rows, rows[0]]),
      { overview: true, now },
    );
    expect(duplicate.meta).toMatchObject({ status: "error", data: null });
    const absent = await getMarketingSources(
      period,
      env,
      vi.fn().mockRejectedValue(new Error("provider unavailable")),
      { overview: true, now },
    );
    expect(absent.meta).toMatchObject({ status: "error", data: null });
    const settings: CharlieSettings = {
      config: { crc_per_usd: null, rate_date: null, hero_product_keys: [] },
      roles: [],
      fx: {
        rate: 500,
        date: "2026-11-04",
        source: "hacienda",
        checkedAt: now.toISOString(),
        message: "",
      },
    };
    expect(
      buildCharlieModel(
        { period, totals: { generated: 0, delivered: 0 } },
        buildCharlieRevenue([], new Map(), period, [], now),
        absent,
        null,
        settings,
        "",
        now,
      ).trailing.every((row) => row.metaSpendUsd === null),
    ).toBe(true);
  });
});

describe("Publicidad tab loading", () => {
  it("has its own URL value and top-level tab", () => {
    expect(MARKETING_VIEWS).toContain("publicidad");
    expect(viewFromParam("publicidad")).toBe("publicidad");
    expect(viewFromParam(" Publicidad ")).toBe("publicidad");
    expect(marketingTab("publicidad")).toBe("publicidad");
    // It is a tab of its own, not a sub-tab of Detalle.
    expect(DETAIL_VIEWS.map(([view]) => view)).not.toContain("publicidad");
    expect(MARKETING_VIEWS.indexOf("publicidad")).toBe(
      MARKETING_VIEWS.indexOf("cpa") + 1,
    );
  });
  it("loads nothing shared: it reads Meta through its own route", () => {
    expect(marketingLoadPlan("publicidad")).toEqual({
      summary: false,
      settings: false,
      sourceScope: null,
      reportScope: null,
      recent: "never",
      control: false,
      periodControl: false,
      actions: false,
      changes: false,
      inventory: false,
      accounts: false,
      ordersInsights: false,
      cancellations: false,
      costCapAds: false,
      productsInsights: false,
    });
    // Equipo de pauta lee el historial de Meta por su propia ruta: tampoco pide nada compartido.
    expect(marketingLoadPlan("equipo")).toEqual(marketingLoadPlan("publicidad"));
    // Publicar (el Publicador) solo habla con su propia ruta.
    expect(marketingLoadPlan("publicar")).toEqual(marketingLoadPlan("publicidad"));
    // Every other view still asks for the shared sources.
    for (const view of MARKETING_VIEWS.filter((v) => v !== "publicidad" && v !== "equipo" && v !== "publicar"))
      expect(marketingLoadPlan(view).sourceScope, view).not.toBeNull();
  });
});

describe("Team report loading", () => {
  it("opens the PDF report without creative scans or budget scans", () => {
    expect(marketingLoadPlan("report")).toMatchObject({
      summary: true,
      settings: true,
      sourceScope: "report",
      reportScope: null,
      control: true,
      periodControl: true,
      actions: true,
      changes: true,
      inventory: true,
    });
    for (const view of ["summary", "details", "trends", "sources"] as const)
      expect(marketingLoadPlan(view)).toMatchObject({
        control: false,
        periodControl: false,
        actions: false,
        changes: false,
        inventory: false,
      });
  });
  it("reads campaign actions and daily metrics without fetching the budget catalogue", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("act_123"))
        return Response.json({
          id: "act_123",
          currency: "USD",
          timezone_name: "America/Costa_Rica",
        });
      expect(url.pathname.endsWith("/insights")).toBe(true);
      expect(url.searchParams.get("fields")).toContain("actions");
      expect(url.searchParams.get("time_increment")).toBe("1");
      return Response.json({
        data: [
          {
            ...rows[1],
            actions: [{ action_type: "omni_purchase", value: "2" }],
          },
        ],
      });
    });
    const result = await getMarketingSources(period, env, fetcher, {
      daily: true,
      details: false,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.meta.data!.accounts[0].campaigns[0]).toMatchObject({
      spend: 5,
      purchases: 2,
      daily: [{ date: "2026-11-01", spend: 5, purchases: 2 }],
    });
  });
});

describe("Analysis tab loading (modules 4–12)", () => {
  it("loads orders and product insights only in the analysis tab", () => {
    expect(marketingLoadPlan("analysis")).toMatchObject({
      summary: true,
      settings: true,
      sourceScope: "basic",
      reportScope: null,
      actions: true,
      control: true,
      periodControl: false,
      changes: false,
      inventory: true,
      accounts: true,
      ordersInsights: true,
      productsInsights: true,
    });
  });
  it("keeps the report light: no account status (Resumen has it), no heavy insights", () => {
    expect(marketingLoadPlan("report")).toMatchObject({
      accounts: false,
      ordersInsights: false,
      productsInsights: false,
    });
    for (const view of [
      "summary",
      "details",
      "trends",
      "sources",
      "matrix",
      "structure",
      "subtraction",
    ] as const)
      expect(marketingLoadPlan(view)).toMatchObject({
        accounts: false,
        ordersInsights: false,
        productsInsights: false,
      });
  });
});
