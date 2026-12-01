// Server-only consumers: tokens are read here, never returned to the browser.
import {
  periodFromInput,
  marketingDate,
  shiftDate,
  type MarketingPeriod,
} from "./marketing-dates";
import {
  readMetaCampaignCatalog,
  type MetaCampaignBudget,
} from "./marketing-meta-budgets";
import {
  changesFromUpdatedTime,
  readMetaActivities,
} from "./marketing-meta-activity";
import { metaDestinationChannel } from "./marketing-channel-cpa";
import type {
  CampaignLifetime,
  MarketingAdsAccounts,
  MarketingAdsData,
  MarketingCampaign,
  MarketingHourlySpend,
  MarketingInventory,
  MarketingSource,
  MarketingSources,
  MarketingStock,
} from "./marketing-source-types";
import {
  metaAuthHeaders,
  metaConfigAccountIds,
  metaConfigFor,
  metaPendingMessage,
  type MetaStoreConfig,
} from "./marketing-meta-config";
import { marketingClockZones, marketingStoreInfo, sinShipHeroMensaje } from "./marketing-stores";
import type { FinanceStoreCode } from "./store-config";

type Env = Record<string, string | undefined>;
type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown) => (typeof value === "string" ? value : "");
function metric(value: unknown): number {
  if (
    value == null ||
    value === "" ||
    !["string", "number"].includes(typeof value)
  )
    throw new Error("Invalid metric");
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error("Invalid metric");
  return parsed;
}
function campaigns(rows: MarketingCampaign[]): MarketingCampaign[] {
  const grouped = new Map<string, MarketingCampaign>();
  for (const row of rows) {
    if (!row.id) throw new Error("Missing campaign identifier");
    const current = grouped.get(row.id) ?? {
      id: row.id,
      name: row.name || row.id,
      spend: 0,
      impressions: 0,
      clicks: 0,
    };
    if (row.daily) current.daily = [...(current.daily ?? []), ...row.daily];
    if (row.purchases !== undefined)
      current.purchases = (current.purchases ?? 0) + (row.purchases ?? 0);
    current.spend += row.spend;
    current.impressions += row.impressions;
    current.clicks += row.clicks;
    grouped.set(row.id, current);
  }
  return Array.from(grouped.values())
    .map((row) => ({ ...row, spend: Math.round(row.spend * 100) / 100 }))
    .sort((a, b) => b.spend - a.spend);
}

const PURCHASE_TYPES = [
  "omni_purchase",
  "purchase",
  "offsite_conversion.fb_pixel_purchase",
];
export const ATTRIBUTION_WINDOWS = JSON.stringify(["7d_click", "1d_view"]);
/** The first canonical purchase type only, so the same purchase is never counted twice. */
export function purchasesOf(row: Json): number {
  const actions = list(row.actions).map(obj);
  const purchase = PURCHASE_TYPES.map((type) =>
    actions.find((action) => action.action_type === type),
  ).find(Boolean);
  return purchase ? metric(purchase.value) : 0;
}

/** `"14:00:00 - 14:59:59"` → 14; anything else → null. */
export function hourOfBreakdown(value: unknown): number | null {
  const match = /^(\d{2}):00:00\s*-\s*\d{2}:59:59$/.exec(str(value).trim());
  const hour = match ? Number(match[1]) : NaN;
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null;
}

async function json(
  fetcher: typeof fetch,
  url: string | URL,
  init: RequestInit,
): Promise<Json> {
  const response = await fetcher(url, {
    ...init,
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Provider HTTP error ${response.status}`);
  return obj(await response.json());
}

async function source<T>(
  configured: boolean,
  load: (signal: AbortSignal) => Promise<T>,
  pendingMessage = "Pendiente de configurar acceso de lectura.",
): Promise<MarketingSource<T>> {
  if (!configured)
    return {
      status: "pending",
      checkedAt: new Date().toISOString(),
      message: pendingMessage,
      data: null,
    };
  try {
    const data = await load(AbortSignal.timeout(25_000));
    return {
      status: "ready",
      checkedAt: new Date().toISOString(),
      message: "Consulta de lectura completada.",
      data,
    };
  } catch (error) {
    // Provider messages can echo credentials and account details. Never forward them.
    return {
      status: "error",
      checkedAt: new Date().toISOString(),
      message:
        "No se pudo consultar la fuente. Revisa acceso, permisos, límites y configuración de la cuenta.",
      data: null,
      // Meta: no account could be read; each one says why (generic reasons only).
      ...(error instanceof MetaAccountsError
        ? { unavailable: error.unavailable }
        : {}),
    };
  }
}

/** No Meta account could be read: carries each account's generic reason. */
export class MetaAccountsError extends Error {
  constructor(readonly unavailable: Array<{ accountId: string; reason: string }>) {
    super("No Meta account could be read");
    this.name = "MetaAccountsError";
  }
}

/** Why an account could not be read, without echoing provider text (it can carry credentials). */
export function metaAccountFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const http = /^Provider HTTP error (\d{3})$/.exec(message)?.[1];
  if (http === "400" || http === "403" || message === "Invalid Meta account")
    return "Meta no permite leer la cuenta (desactivada, restringida o sin acceso del token).";
  if (http === "401") return "El token de Meta venció o no es válido.";
  if (http === "429" || http === "613") return "Meta limitó las consultas; reintenta en unos minutos.";
  if (http) return `Meta respondió con error ${http}.`;
  if (error instanceof Error && /abort|timeout/i.test(error.name + message))
    return "La consulta a Meta tardó demasiado.";
  return "Respuesta incompleta o inesperada de Meta.";
}

/**
 * Reads every account; the ones that fail go to `unavailable`. If none can be
 * read, it throws (the whole source is an error, as before).
 */
export async function metaAccountsSettled(
  ids: string[],
  read: (id: string) => Promise<MarketingAdsData>,
): Promise<{ accounts: MarketingAdsData[]; unavailable?: Array<{ accountId: string; reason: string }> }> {
  const results = await Promise.allSettled(ids.map((id) => read(id)));
  const accounts: MarketingAdsData[] = [];
  const unavailable: Array<{ accountId: string; reason: string }> = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") accounts.push(r.value);
    else unavailable.push({ accountId: ids[i], reason: metaAccountFailure(r.reason) });
  });
  if (!accounts.length) throw new MetaAccountsError(unavailable);
  return unavailable.length ? { accounts, unavailable } : { accounts };
}

/** Meta accounts of the store (Costa Rica by default); throws on an invalid list. */
export function metaAccountIds(
  env: Env,
  store: FinanceStoreCode = "mireva-cr",
): string[] {
  return metaConfigAccountIds(metaConfigFor(store, env));
}

interface MetaExtras {
  /** Store whose accounts these are (Costa Rica by default). */
  store?: FinanceStoreCode;
  /** Landing/WhatsApp split of each campaign's daily spend for these CR dates (ad set destinations). */
  channels?: { from: string; to: string };
  /** Account-level spend per hour for these CR dates (only CR time-zone accounts). */
  hourly?: { from: string; to: string };
  /** Spend and pixel purchases since launch per campaign. */
  lifetime?: boolean;
  /** Activity log since the period start (falls back to `updated_time`). */
  activities?: boolean;
  now?: Date;
}

export async function metaPages(
  fetcher: typeof fetch,
  build: (after: string) => URL,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Json[]> {
  const rows: Json[] = [];
  let after = "";
  for (let page = 0; page < 25; page++) {
    const body = await json(fetcher, build(after), { headers, signal });
    if (body.error || !Array.isArray(body.data))
      throw new Error("Invalid Meta report");
    rows.push(...body.data.map(obj));
    const paging = obj(body.paging);
    if (!paging.next) return rows;
    const cursor = str(obj(paging.cursors).after);
    if (!cursor || cursor === after) throw new Error("Incomplete Meta report");
    after = cursor;
  }
  throw new Error("Meta pagination limit");
}

/** Lifetime spend and pixel purchases per campaign (`date_preset=maximum`). */
async function metaLifetime(
  base: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<Map<string, { spend: number; purchases: number }>> {
  const rows = await metaPages(
    fetcher,
    (after) => {
      const url = new URL(`${base}/insights`);
      url.searchParams.set("fields", "campaign_id,spend,actions");
      url.searchParams.set("level", "campaign");
      url.searchParams.set("date_preset", "maximum");
      url.searchParams.set("action_attribution_windows", ATTRIBUTION_WINDOWS);
      url.searchParams.set("limit", "500");
      if (after) url.searchParams.set("after", after);
      return url;
    },
    headers,
    signal,
  );
  const totals = new Map<string, { spend: number; purchases: number }>();
  for (const row of rows) {
    const id = str(row.campaign_id);
    if (!id) throw new Error("Missing campaign identifier");
    const current = totals.get(id) ?? { spend: 0, purchases: 0 };
    current.spend += metric(row.spend);
    current.purchases += purchasesOf(row);
    totals.set(id, current);
  }
  return totals;
}

/** Account spend per hour of the account day (`hourly_stats_aggregated_by_advertiser_time_zone`). */
async function metaHourly(
  base: string,
  range: { from: string; to: string },
  headers: Record<string, string>,
  signal: AbortSignal,
  fetcher: typeof fetch,
): Promise<MarketingHourlySpend> {
  const rows = await metaPages(
    fetcher,
    (after) => {
      const url = new URL(`${base}/insights`);
      url.searchParams.set("fields", "spend");
      url.searchParams.set("level", "account");
      url.searchParams.set("time_increment", "1");
      url.searchParams.set(
        "breakdowns",
        "hourly_stats_aggregated_by_advertiser_time_zone",
      );
      url.searchParams.set(
        "time_range",
        JSON.stringify({ since: range.from, until: range.to }),
      );
      url.searchParams.set("limit", "500");
      if (after) url.searchParams.set("after", after);
      return url;
    },
    headers,
    signal,
  );
  const days = new Map<string, number[]>();
  for (const row of rows) {
    const date = str(row.date_start);
    const hour = hourOfBreakdown(
      row.hourly_stats_aggregated_by_advertiser_time_zone,
    );
    if (
      !/^20\d{2}-\d{2}-\d{2}$/.test(date) ||
      date < range.from ||
      date > range.to ||
      hour == null
    )
      throw new Error("Invalid hourly row");
    const hours = days.get(date) ?? Array<number>(24).fill(0);
    hours[hour] += metric(row.spend);
    days.set(date, hours);
  }
  return {
    ...range,
    days: Array.from(days, ([date, hours]) => ({
      date,
      hours: hours.map((v) => Math.round(v * 100) / 100),
    })).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/**
 * Ad set → destination type. A destination does not change after creation,
 * so it is kept for a day per server instance; only unseen ad sets are asked.
 */
// Keyed by store and ad set: Costa Rica and Honduras never share entries.
const destinationCache = new Map<string, { at: number; destination: string }>();
const DESTINATION_TTL_MS = 24 * 3_600_000;
const DESTINATION_MAX = 5_000;

/** Test hook: empties the destination cache. */
export function clearDestinationCache() {
  destinationCache.clear();
}

/** Every ad set `effective_status`, deleted and archived included. */
const ADSET_STATUS_LIST = [
  "ACTIVE",
  "PAUSED",
  "CAMPAIGN_PAUSED",
  "ARCHIVED",
  "DELETED",
  "IN_PROCESS",
  "WITH_ISSUES",
];
const ADSET_STATUSES = JSON.stringify(ADSET_STATUS_LIST);

/** Warns once per request kind; never the token or the URL (only our own text). */
function warnMeta(what: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  console.warn(`[marketing/sources] ${what} (${message.slice(0, 120)})`);
}

/**
 * Destination of each ad set. Read from the account's own `/adsets` edge (the
 * same path as the reports that already work; the multi-id `?ids=` lookup was
 * refused by Meta for every ad set in production), filtered by the campaigns
 * that spent.
 *
 * Deleted and archived ad sets (campaigns recreated: "Eliminado" in
 * Publicidad) still spend in the period, but a request with `filtering` only
 * returns live objects unless the status is in the filter too (Meta, "Manage
 * your ad object's status"). So the status goes inside `filtering`
 * (`adset.effective_status IN [...]`, every status). If Meta refuses that
 * filter, it falls back to the earlier request (`effective_status` as its own
 * parameter) and then to no status at all, with a warning. Ad sets that still
 * do not answer are left out (the caller can fall back to the ad set's
 * optimization goal, and the CPA to the campaign name).
 */
async function adsetDestinations(
  base: string,
  wanted: Array<{ adset: string; campaign: string }>,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetcher: typeof fetch,
  store: FinanceStoreCode,
): Promise<Map<string, string>> {
  const now = Date.now();
  const out = new Map<string, string>();
  const missing = new Map<string, string>();
  for (const { adset, campaign } of wanted) {
    const hit = destinationCache.get(`${store}:${adset}`);
    if (hit && now - hit.at < DESTINATION_TTL_MS) out.set(adset, hit.destination);
    else missing.set(adset, campaign);
  }
  const campaigns = Array.from(new Set(missing.values()));
  type Mode = "filter" | "param" | "none";
  const read = (chunk: string[], mode: Mode) =>
    metaPages(
      fetcher,
      (after) => {
        const url = new URL(`${base}/adsets`);
        url.searchParams.set("fields", "id,destination_type");
        url.searchParams.set(
          "filtering",
          JSON.stringify([
            { field: "campaign.id", operator: "IN", value: chunk },
            ...(mode === "filter"
              ? [
                  {
                    field: "adset.effective_status",
                    operator: "IN",
                    value: ADSET_STATUS_LIST,
                  },
                ]
              : []),
          ]),
        );
        if (mode === "param")
          url.searchParams.set("effective_status", ADSET_STATUSES);
        url.searchParams.set("limit", "500");
        if (after) url.searchParams.set("after", after);
        return url;
      },
      headers,
      signal,
    );
  for (let i = 0; i < campaigns.length; i += 50) {
    const chunk = campaigns.slice(i, i + 50);
    let rows: Json[] = [];
    try {
      rows = await read(chunk, "filter");
    } catch (err) {
      if (signal.aborted) throw err;
      warnMeta(
        "Meta rechazó el filtro de estado en /adsets: los conjuntos borrados o archivados pueden quedar sin destino",
        err,
      );
      try {
        rows = await read(chunk, "param");
      } catch (again) {
        if (signal.aborted) throw again;
        // Some API versions refuse a status in the list: ask without it.
        rows = await read(chunk, "none").catch((last) => {
          if (signal.aborted) throw last;
          return [];
        });
      }
    }
    for (const row of rows) {
      const id = str(row.id);
      if (!id) continue;
      // Meta omits the field on some website ad sets: same as UNDEFINED.
      const destination = str(row.destination_type) || "UNDEFINED";
      out.set(id, destination);
      destinationCache.set(`${store}:${id}`, { at: now, destination });
    }
  }
  while (destinationCache.size > DESTINATION_MAX)
    destinationCache.delete(destinationCache.keys().next().value!);
  return out;
}

/**
 * Spend of each campaign's ad sets by channel over the range (account
 * currency): `level=adset` insights plus each ad set's `destination_type`.
 */
async function metaChannelSpend(
  base: string,
  range: { from: string; to: string },
  headers: Record<string, string>,
  signal: AbortSignal,
  fetcher: typeof fetch,
  store: FinanceStoreCode = "mireva-cr",
): Promise<Map<string, Array<{ date: string; whatsapp: number; landing: number }>>> {
  const read = (fields: string, statuses?: string[]) =>
    metaPages(
      fetcher,
      (after) => {
        const url = new URL(`${base}/insights`);
        // Period totals per ad set (no time_increment): a campaign keeps its
        // destination mix, and a day-by-day read of every ad set was too slow
        // for the 25 s the report has.
        url.searchParams.set("fields", fields);
        url.searchParams.set("level", "adset");
        url.searchParams.set(
          "time_range",
          JSON.stringify({ since: range.from, until: range.to }),
        );
        if (statuses)
          url.searchParams.set(
            "filtering",
            JSON.stringify([
              { field: "adset.effective_status", operator: "IN", value: statuses },
            ]),
          );
        url.searchParams.set("limit", "500");
        if (after) url.searchParams.set("after", after);
        return url;
      },
      headers,
      signal,
    );
  // The ad set's optimization goal is the fallback when its destination does
  // not answer; if Meta refuses the field, the spend is read without it.
  const readGoal = (statuses?: string[]) =>
    read("adset_id,campaign_id,optimization_goal,spend", statuses).catch(
      (err) => {
        if (signal.aborted) throw err;
        return read("adset_id,campaign_id,spend", statuses);
      },
    );
  // Account-level insights by ad set leave deleted and archived ad sets out
  // unless asked by status: a second read brings only those, and adds the ad
  // sets the first one did not have. If Meta refuses it, the split goes on
  // with the live ad sets (as before) and a warning.
  const [live, gone] = await Promise.all([
    readGoal(),
    readGoal(["DELETED", "ARCHIVED"]).catch((err) => {
      if (signal.aborted) throw err;
      warnMeta(
        "Meta rechazó leer el gasto de conjuntos borrados o archivados",
        err,
      );
      return [] as Json[];
    }),
  ]);
  const known = new Set(live.map((row) => str(row.adset_id)));
  const rows = [
    ...live,
    ...gone.filter((row) => {
      const id = str(row.adset_id);
      if (!id || known.has(id)) return false;
      known.add(id);
      return true;
    }),
  ];
  // One row per ad set for the whole range, dated at its first day.
  const parsed = rows.flatMap((row) =>
    str(row.adset_id) && str(row.campaign_id)
      ? [
          {
            adset: str(row.adset_id),
            campaign: str(row.campaign_id),
            date: range.from,
            spend: metric(row.spend),
            goal: str(row.optimization_goal).toUpperCase(),
          },
        ]
      : [],
  );
  const spent = parsed.filter((r) => r.spend > 0);
  const destinations = await adsetDestinations(
    base,
    Array.from(new Map(spent.map((r) => [r.adset, r])).values()),
    headers,
    signal,
    fetcher,
    store,
  );
  // Without a destination, a CONVERSATIONS goal is a WhatsApp ad set (the
  // messaging campaigns of the team are all WhatsApp); any other goal stays
  // unknown rather than guessed.
  for (const row of spent)
    if (!destinations.has(row.adset) && row.goal === "CONVERSATIONS")
      destinations.set(row.adset, "WHATSAPP");
  if (!destinations.size && spent.length)
    throw new Error("Meta destinations unreadable");
  const byCampaign = new Map<string, Map<string, { whatsapp: number; landing: number }>>();
  for (const row of parsed) {
    if (row.spend <= 0) continue;
    const destination = destinations.get(row.adset);
    if (destination === undefined) continue;
    const days = byCampaign.get(row.campaign) ?? new Map();
    const day = days.get(row.date) ?? { whatsapp: 0, landing: 0 };
    day[metaDestinationChannel(destination)] += row.spend;
    days.set(row.date, day);
    byCampaign.set(row.campaign, days);
  }
  return new Map(
    Array.from(byCampaign, ([campaign, days]) => [
      campaign,
      Array.from(days, ([date, v]) => ({
        date,
        whatsapp: Math.round(v.whatsapp * 100) / 100,
        landing: Math.round(v.landing * 100) / 100,
      })).sort((a, b) => a.date.localeCompare(b.date)),
    ]),
  );
}

/**
 * Budgets/bids, lifetime, activity log and hourly spend. None of them may fail
 * the account: each failure only leaves a message (spend stays usable).
 */
async function enrichMetaAccount(
  result: MarketingAdsData,
  base: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  fetcher: typeof fetch,
  extra: MetaExtras & { details: boolean; since: string; version: string },
) {
  const needCatalog = extra.details || extra.lifetime || extra.activities;
  const store = extra.store ?? "mireva-cr";
  // Only accounts on the orders' clock (Costa Rica's, or the store's own).
  const hourlyAllowed = marketingClockZones(store).has(result.timezone);
  const [catalog, lifetime, hourly, channels] = await Promise.all([
    needCatalog
      ? readMetaCampaignCatalog(
          base,
          result.currency,
          headers,
          signal,
          fetcher,
        ).catch(() => null)
      : Promise.resolve(null),
    extra.lifetime
      ? metaLifetime(base, headers, signal, fetcher).catch(() => null)
      : Promise.resolve(null),
    extra.hourly && hourlyAllowed
      ? metaHourly(base, extra.hourly, headers, signal, fetcher).catch(
          () => null,
        )
      : Promise.resolve(null),
    extra.channels
      ? metaChannelSpend(
          base,
          extra.channels,
          headers,
          signal,
          fetcher,
          store,
        ).catch((err) => {
          // No token or URL in the message: our own errors or fetch's.
          console.warn(
            `[marketing/sources] desglose por canal sin leer (${result.accountId}): ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        })
      : Promise.resolve(null),
  ]);
  if (extra.channels) {
    // Fail soft: without destinations the spend has no split (never guessed).
    result.channels = channels ? "ok" : "unavailable";
    if (channels)
      for (const campaign of result.campaigns) {
        const days = channels.get(campaign.id);
        if (days) campaign.channelSpend = days;
      }
  }
  if (catalog) {
    const merged = new Map(
      result.campaigns.map((campaign) => [campaign.id, campaign]),
    );
    for (const budget of catalog.campaigns)
      merged.set(budget.id, {
        ...(merged.get(budget.id) ?? {
          id: budget.id,
          name: budget.name,
          spend: 0,
          impressions: 0,
          clicks: 0,
          purchases: 0,
          daily: [],
        }),
        ...(extra.details ? budget : timesOnly(budget)),
      });
    result.campaigns = Array.from(merged.values()).sort(
      (a, b) => b.spend - a.spend,
    );
  } else if (needCatalog)
    result.budgetMessage =
      "La inversión está disponible, pero no se pudo consultar el presupuesto diario actual.";
  if (extra.lifetime) {
    if (!lifetime)
      result.lifetimeMessage =
        "No se pudo consultar el gasto acumulado desde el lanzamiento.";
    else
      for (const campaign of result.campaigns) {
        const total = lifetime.get(campaign.id);
        const launched = campaign.startTime ?? campaign.createdTime ?? null;
        const entry: CampaignLifetime = {
          spend: Math.round((total?.spend ?? 0) * 100) / 100,
          purchases: total ? total.purchases : 0,
          firstDate: launched ? marketingDate(new Date(launched)) : null,
        };
        campaign.lifetime = entry;
      }
  }
  if (extra.hourly) {
    if (!hourlyAllowed)
      result.hourlyMessage = `Sin gasto por hora: la cuenta no usa la hora de ${marketingStoreInfo(store).country}.`;
    else if (!hourly)
      result.hourlyMessage = "No se pudo consultar el gasto por hora.";
    else result.hourly = hourly;
  }
  if (extra.activities) {
    try {
      result.changes = await readMetaActivities(
        base,
        headers,
        signal,
        fetcher,
        extra.since,
        catalog?.adsetCampaign ?? new Map(),
        { currency: result.currency, now: extra.now },
      );
      // Without the catalog, ad set events (COST CAP bids, ABO budgets) have
      // no campaign and are dropped: the log is incomplete.
      result.changesStatus = catalog ? "activity" : "unavailable";
    } catch {
      if (catalog) {
        result.changes = changesFromUpdatedTime(
          result.accountId,
          catalog.campaigns,
        );
        result.changesStatus = "updated_time";
      } else {
        result.changes = [];
        result.changesStatus = "unavailable";
      }
    }
  }
}

/** Without `details`, only launch/edit times are merged (no budget catalogue). */
const timesOnly = (budget: MetaCampaignBudget) => ({
  createdTime: budget.createdTime,
  startTime: budget.startTime,
  updatedTime: budget.updatedTime,
});

async function metaAds(
  id: string,
  period: MarketingPeriod,
  config: MetaStoreConfig,
  fetcher: typeof fetch,
  signal: AbortSignal,
  details: boolean,
  overview?: { from: string; to: string },
  daily = details,
  extra: MetaExtras = {},
): Promise<MarketingAdsData> {
  const version = config.version;
  if (!/^\d+$/.test(id) || !/^v\d+\.\d+$/.test(version))
    throw new Error("Invalid Meta configuration");
  const base = `https://graph.facebook.com/${version}/act_${id}`;
  const headers = metaAuthHeaders(config);
  const account = await json(
    fetcher,
    `${base}?fields=id,name,currency,timezone_name`,
    { headers, signal },
  );
  if (
    account.error ||
    str(account.id) !== `act_${id}` ||
    !/^[A-Z]{3}$/.test(str(account.currency)) ||
    !str(account.timezone_name)
  )
    throw new Error("Invalid Meta account");
  const since =
    overview && overview.from < period.from ? overview.from : period.from;
  const until = period.to;
  const rows: MarketingCampaign[] = [];
  const dailySpend = new Map<string, number>();
  const seen = new Set<string>();
  let after = "";
  for (let page = 0; page < 25; page++) {
    const url = new URL(`${base}/insights`);
    url.searchParams.set(
      "fields",
      `campaign_id,campaign_name,spend,impressions,clicks${daily ? ",actions" : ""}`,
    );
    if (daily || overview) {
      url.searchParams.set("time_increment", "1");
    }
    if (daily) {
      url.searchParams.set("action_attribution_windows", ATTRIBUTION_WINDOWS);
    }
    url.searchParams.set("level", "campaign");
    url.searchParams.set("time_range", JSON.stringify({ since, until }));
    url.searchParams.set("limit", "500");
    if (after) url.searchParams.set("after", after);
    const body = await json(fetcher, url, { headers, signal });
    if (body.error || !Array.isArray(body.data))
      throw new Error("Invalid Meta report");
    for (const rawEntry of body.data) {
      const row = obj(rawEntry);
      const day = str(row.date_start);
      if (daily || overview) {
        if (!/^20\d{2}-\d{2}-\d{2}$/.test(day) || day < since || day > until)
          throw new Error("Invalid report day");
      }
      if (overview) {
        const key = `${str(row.campaign_id)}:${day}`;
        if (!str(row.campaign_id) || seen.has(key))
          throw new Error("Duplicate report day");
        seen.add(key);
        if (day >= overview.from && day <= overview.to)
          dailySpend.set(day, (dailySpend.get(day) ?? 0) + metric(row.spend));
        // The extra trailing days belong only to the graph, never to period spend or CPA.
        if (day < period.from || day > period.to) continue;
      }
      const purchases = purchasesOf(row);
      const entry: MarketingCampaign = {
        id: str(row.campaign_id),
        name: str(row.campaign_name),
        spend: metric(row.spend),
        impressions: metric(row.impressions),
        clicks: metric(row.clicks),
      };
      if (daily) {
        if (
          !/^20\d{2}-\d{2}-\d{2}$/.test(str(row.date_start)) ||
          str(row.date_start) < since ||
          str(row.date_start) > until
        )
          throw new Error("Invalid report day");
        entry.purchases = purchases;
        entry.daily = [
          {
            date: str(row.date_start),
            spend: entry.spend,
            impressions: entry.impressions,
            clicks: entry.clicks,
            purchases,
          },
        ];
      }
      rows.push(entry);
    }
    const paging = obj(body.paging);
    if (!paging.next) {
      const result: MarketingAdsData = {
        accountId: id,
        accountName: str(account.name) || id,
        currency: str(account.currency),
        timezone: str(account.timezone_name),
        campaigns: campaigns(rows),
        ...(overview
          ? {
              dailySpend: {
                ...overview,
                days: Array.from(dailySpend, ([date, spend]) => ({
                  date,
                  spend,
                })),
              },
            }
          : {}),
      };
      if (
        details ||
        extra.lifetime ||
        extra.activities ||
        extra.hourly ||
        extra.channels
      )
        await enrichMetaAccount(result, base, headers, signal, fetcher, {
          ...extra,
          store: config.store,
          details,
          since: period.from,
          version,
        });
      return result;
    }
    const cursor = str(obj(paging.cursors).after);
    if (!cursor || cursor === after) throw new Error("Incomplete Meta report");
    // Rebuild the URL with a cursor, never follow provider-controlled next URLs.
    after = cursor;
  }
  throw new Error("Meta pagination limit");
}

async function tiktokAds(
  period: MarketingPeriod,
  env: Env,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<MarketingAdsData> {
  const id = env.TIKTOK_CR_ADVERTISER_ID || "";
  if (!/^\d+$/.test(id)) throw new Error("Invalid TikTok configuration");
  const base = "https://business-api.tiktok.com/open_api/v1.3";
  const headers = { "Access-Token": env.TIKTOK_CR_ACCESS_TOKEN! };
  const accountUrl = new URL(`${base}/advertiser/info/`);
  accountUrl.searchParams.set("advertiser_ids", JSON.stringify([id]));
  accountUrl.searchParams.set(
    "fields",
    JSON.stringify(["advertiser_id", "name", "currency", "timezone"]),
  );
  const info = await json(fetcher, accountUrl, { headers, signal });
  const account = list(obj(info.data).list)
    .map(obj)
    .find((row) => str(row.advertiser_id) === id);
  if (
    info.code !== 0 ||
    !account ||
    !/^[A-Z]{3}$/.test(str(account.currency)) ||
    !str(account.timezone)
  )
    throw new Error("Invalid TikTok account");
  const { from: since, to: until } = period;
  const rows: MarketingCampaign[] = [];
  for (let page = 1; page <= 25; page++) {
    const url = new URL(`${base}/report/integrated/get/`);
    const params = {
      advertiser_id: id,
      report_type: "BASIC",
      data_level: "AUCTION_CAMPAIGN",
      dimensions: JSON.stringify(["campaign_id"]),
      metrics: JSON.stringify([
        "campaign_name",
        "spend",
        "impressions",
        "clicks",
      ]),
      start_date: since,
      end_date: until,
      page: String(page),
      page_size: "1000",
    };
    for (const [key, value] of Object.entries(params))
      url.searchParams.set(key, value);
    const body = await json(fetcher, url, { headers, signal });
    const data = obj(body.data);
    if (body.code !== 0 || !Array.isArray(data.list))
      throw new Error("Invalid TikTok report");
    for (const entry of data.list) {
      const row = obj(entry),
        dimensions = obj(row.dimensions),
        metrics = obj(row.metrics);
      rows.push({
        id: str(dimensions.campaign_id),
        name: str(metrics.campaign_name),
        spend: metric(metrics.spend),
        impressions: metric(metrics.impressions),
        clicks: metric(metrics.clicks),
      });
    }
    const totalPages = Number(obj(data.page_info).total_page);
    if (!Number.isInteger(totalPages) || totalPages < 0 || totalPages > 25)
      throw new Error("Incomplete TikTok report");
    if (page >= totalPages)
      return {
        accountId: id,
        accountName: str(account.name) || id,
        currency: str(account.currency),
        timezone: str(account.timezone),
        campaigns: campaigns(rows),
      };
  }
  throw new Error("TikTok pagination limit");
}

async function shipheroStock(
  env: Env,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<{ stock: MarketingStock[]; origin: "shiphero" }> {
  // Both IDs are explicit to avoid reading another 3PL customer's inventory.
  const warehouse = env.SHIPHERO_CR_WAREHOUSE_ID!;
  const account = env.SHIPHERO_CR_ACCOUNT_ID!;
  const stock: MarketingStock[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  const query = `query MarketingStock($warehouse: String!, $account: String!, $after: String) {
    warehouse_products(warehouse_id: $warehouse, customer_account_id: $account) {
      data(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        edges { node { id sku account_id warehouse_id on_hand available allocated } }
      }
    }
  }`;
  for (let page = 0; page < 25; page++) {
    const body = await json(
      fetcher,
      "https://public-api.shiphero.com/graphql",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.SHIPHERO_CR_ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query,
          variables: { warehouse, account, after },
        }),
        signal,
      },
    );
    const data = obj(obj(obj(body.data).warehouse_products).data);
    if (list(body.errors).length || !Array.isArray(data.edges))
      throw new Error("Invalid ShipHero response");
    for (const entry of data.edges) {
      const row = obj(obj(entry).node);
      if (
        str(row.warehouse_id) !== warehouse ||
        str(row.account_id) !== account ||
        !str(row.id) ||
        !str(row.sku)
      )
        throw new Error("ShipHero scope mismatch");
      if (seen.has(str(row.id))) throw new Error("Duplicate ShipHero row");
      seen.add(str(row.id));
      stock.push({
        sku: str(row.sku),
        warehouseId: warehouse,
        onHand: metric(row.on_hand),
        available: metric(row.available),
        allocated: metric(row.allocated),
      });
    }
    const paging = obj(data.pageInfo);
    if (paging.hasNextPage === false) return { stock, origin: "shiphero" };
    const next = str(paging.endCursor);
    if (paging.hasNextPage !== true || !next || next === after)
      throw new Error("Incomplete ShipHero inventory");
    after = next;
  }
  throw new Error("ShipHero pagination limit");
}

/** TikTok desde lo que mando Make: sin filas en el periodo no es gasto cero, es "pendiente". */
async function tiktokDesdeMake(
  leer: (from: string, to: string) => Promise<MarketingAdsData[]>,
  period: MarketingPeriod,
): Promise<MarketingSource<MarketingAdsAccounts>> {
  const checkedAt = new Date().toISOString();
  try {
    const accounts = await leer(period.from, period.to);
    if (!accounts.length)
      return {
        status: "pending",
        checkedAt,
        message: "Make todavía no envió gasto de TikTok para este período.",
        data: null,
      };
    return {
      status: "ready",
      checkedAt,
      message: "Gasto diario enviado por Make (reporte de TikTok Ads).",
      data: { accounts },
    };
  } catch {
    return {
      status: "error",
      checkedAt,
      message: "No se pudo leer el gasto de TikTok guardado.",
      data: null,
    };
  }
}

export async function getMarketingSources(
  input: string | Pick<MarketingPeriod, "from" | "to">,
  env: Env = process.env,
  fetcher: typeof fetch = fetch,
  options: {
    /**
     * Store whose sources are read (Costa Rica by default). Each store reads
     * only its own Meta variables (lib/marketing-meta-config.ts); TikTok and
     * ShipHero only exist for Costa Rica (lib/marketing-stores.ts).
     */
    store?: FinanceStoreCode;
    details?: boolean;
    overview?: boolean;
    /** Campaign daily metrics without the budget catalogue. */
    daily?: boolean;
    /** Account spend per hour for today and the previous 7 days (CR accounts only). */
    hourly?: boolean;
    /** Meta: Landing/WhatsApp split of each campaign's daily spend (ad set destinations). */
    channels?: boolean;
    /** Actions table: details + daily + lifetime + activity log (Meta) and lifetime (TikTok). */
    actions?: boolean;
    now?: Date;
    /**
     * Gasto de TikTok que manda Make (lib/tiktok-diario.ts), para cuando no hay
     * acceso directo a la API. Recibe los dias YYYY-MM-DD, inclusivos.
     */
    tiktokDesdeMake?: (from: string, to: string) => Promise<MarketingAdsData[]>;
    /**
     * Foto guardada por la conexión de ShipHero (lib/shiphero-connection.ts).
     * null = sin conexión (o desconectada): se usa SHIPHERO_CR_* o el CSV.
     * Sin foto lista (pendiente) y con SHIPHERO_CR_* completo, también se usa
     * SHIPHERO_CR_*.
     */
    shipheroGuardado?: () => Promise<MarketingSource<MarketingInventory> | null>;
  } = {},
): Promise<MarketingSources> {
  const period = periodFromInput(input);
  if (!period) throw new Error("Invalid period");
  const has = (...keys: string[]) =>
    keys.every((key) => Boolean(env[key]?.trim()));
  const today = marketingDate(options.now ?? new Date());
  const details = options.details === true || options.actions === true;
  const trailTo = period.to < today ? period.to : today;
  const overview = options.overview
    ? { from: shiftDate(trailTo, -6), to: trailTo }
    : undefined;
  const store = options.store ?? "mireva-cr";
  const info = marketingStoreInfo(store);
  const metaConfig = metaConfigFor(store, env);
  // TikTok and ShipHero variables (TIKTOK_CR_*, SHIPHERO_CR_*) belong to
  // Costa Rica: another store never reads them.
  const tiktokApi =
    info.tiktok && has("TIKTOK_CR_ADVERTISER_ID", "TIKTOK_CR_ACCESS_TOKEN");
  const [meta, tiktok, shiphero] = await Promise.all([
    source(
      metaConfig.configured,
      async (signal) => ({
        // One account that cannot be read (disabled, restricted, lost access)
        // must not blank the others; it is listed in `unavailable` so the
        // spend is shown as partial and never as complete.
        ...(await metaAccountsSettled(
          metaConfigAccountIds(metaConfig),
          (id) =>
            metaAds(
              id,
              period,
              metaConfig,
              fetcher,
              signal,
              details,
              overview,
              options.daily ?? details,
              {
                hourly: options.hourly
                  ? { from: shiftDate(today, -7), to: today }
                  : undefined,
                channels: options.channels
                  ? { from: period.from, to: period.to }
                  : undefined,
                lifetime: options.actions === true,
                activities: options.actions === true,
                now: options.now,
                store,
              },
            ),
        )),
      }),
      store === "mireva-cr"
        ? undefined
        : metaPendingMessage(metaConfig),
    ),
    !info.tiktok
      ? // The store has no TikTok at all (Honduras): no spend to wait for, so
        // the totals are Meta's alone and complete. "ready" with no accounts;
        // the Conexiones panel shows it as "No conectado".
        Promise.resolve<MarketingSource<MarketingAdsAccounts>>({
          status: "ready",
          checkedAt: new Date().toISOString(),
          message: `TikTok Ads no está conectado para ${info.country}.`,
          data: { accounts: [] },
          notConnected: true,
        })
      : tiktokApi || !options.tiktokDesdeMake
        ? source(tiktokApi, async (signal) => ({
            accounts: [await tiktokAds(period, env, fetcher, signal)],
          }))
        : tiktokDesdeMake(options.tiktokDesdeMake, period),
    (async (): Promise<MarketingSource<MarketingInventory>> => {
      // A store without ShipHero (Honduras, El Salvador) says so plainly
      // instead of "pendiente de configurar": there is nothing to connect.
      if (!info.shiphero)
        return {
          status: "pending",
          checkedAt: new Date().toISOString(),
          message: sinShipHeroMensaje(store),
          data: null,
        };
      // A ready snapshot of the Kairo connection goes first. Without one (no
      // connection, disconnected, pending or waiting for a choice), the static
      // SHIPHERO_CR_* configuration works exactly as before.
      const saved = options.shipheroGuardado
        ? await options.shipheroGuardado().catch(() => null)
        : null;
      if (saved?.status === "ready") return saved;
      const staticEnv =
        info.shiphero &&
        has(
          "SHIPHERO_CR_ACCESS_TOKEN",
          "SHIPHERO_CR_ACCOUNT_ID",
          "SHIPHERO_CR_WAREHOUSE_ID",
        );
      if (saved && !staticEnv) return saved;
      return source(staticEnv, (signal) => shipheroStock(env, fetcher, signal));
    })(),
  ]);
  return { meta, tiktok, shiphero };
}
