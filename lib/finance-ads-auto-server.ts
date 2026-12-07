// Lee el gasto mensual de Ads de una tienda para el cierre (lib/finance-ads-auto.ts).
// Solo servidor: usa el token de Meta de la tienda (nunca sale de aquí) y la
// tabla tiktok_ads_diario. Si una fuente falla, el cierre sigue con lo que hay
// y lo dice; nunca se cae por esto.
import { getDB } from "@/lib/db";
import { readCharlieSettings } from "./marketing-charlie-settings";
import {
  metaAuthHeaders,
  metaConfigAccountIds,
  metaConfigFor,
  metaVersionValid,
} from "./marketing-meta-config";
import { metaPages } from "./marketing-sources";
import { isMarketingStore } from "./marketing-stores";
import { marketingDate } from "./marketing-dates";
import { sumAdsByMonth, type AdsSpendLine, type AutoAdsResult } from "./finance-ads-auto";
import type { FinanceStoreCode } from "./store-config";

const CACHE_MS = 30 * 60_000;
const TIMEOUT_MS = 20_000;
/** Meta guarda 37 meses de insights. */
const MAX_MONTHS_BACK = 36;
const cache = new Map<string, { at: number; result: AutoAdsResult }>();

interface StoreLike {
  id: number;
  code: FinanceStoreCode;
  currency: string;
}

function monthStart(month: string): string {
  return `${month}-01`;
}

function clampSince(sinceMonth: string, today: string): string {
  const [y, m] = today.slice(0, 7).split("-").map(Number);
  const limit = new Date(Date.UTC(y, m - 1 - MAX_MONTHS_BACK, 1)).toISOString().slice(0, 7);
  return sinceMonth < limit ? limit : sinceMonth;
}

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

async function metaMonthly(
  store: FinanceStoreCode,
  since: string,
  until: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<AdsSpendLine[]> {
  const config = metaConfigFor(store);
  if (!config.configured || !metaVersionValid(config)) return [];
  const ids = metaConfigAccountIds(config);
  const headers = metaAuthHeaders(config);
  const perAccount = await Promise.all(
    ids.map(async (id) => {
      const base = `https://graph.facebook.com/${config.version}/act_${id}`;
      const res = await fetcher(`${base}?fields=currency`, {
        headers,
        signal,
        cache: "no-store",
        redirect: "error",
      });
      if (!res.ok) throw new Error(`Provider HTTP error ${res.status}`);
      const account = (await res.json()) as Json;
      const currency = str(account.currency);
      if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Invalid Meta account");
      const rows = await metaPages(
        fetcher,
        (after) => {
          const url = new URL(`${base}/insights`);
          url.searchParams.set("fields", "spend");
          url.searchParams.set("level", "account");
          url.searchParams.set("time_increment", "monthly");
          url.searchParams.set("time_range", JSON.stringify({ since, until }));
          url.searchParams.set("limit", "100");
          if (after) url.searchParams.set("after", after);
          return url;
        },
        headers,
        signal,
      );
      return rows
        .map((row) => ({
          month: str((row as Json).date_start).slice(0, 7),
          platform: "meta" as const,
          amount: Number((row as Json).spend),
          currency,
        }))
        .filter((line) => /^\d{4}-\d{2}$/.test(line.month) && line.amount > 0);
    }),
  );
  return perAccount.flat();
}

async function tiktokMonthly(storeId: number, since: string, until: string): Promise<AdsSpendLine[]> {
  const lines: AdsSpendLine[] = [];
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await getDB()
      .from("tiktok_ads_diario")
      .select("fecha,spend,currency,campaign_id")
      .eq("store_id", storeId)
      .gte("fecha", since)
      .lte("fecha", until)
      .order("fecha", { ascending: true })
      .order("campaign_id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error("tiktok");
    const page = (data ?? []) as Array<{ fecha: string; spend: number | string; currency: string }>;
    for (const row of page)
      lines.push({
        month: String(row.fecha).slice(0, 7),
        platform: "tiktok",
        amount: Number(row.spend),
        currency: String(row.currency || "").toUpperCase(),
      });
    if (page.length < 1000) break;
  }
  return lines;
}

/**
 * Gasto de Meta + TikTok por mes desde `sinceMonth` ("YYYY-MM") hasta hoy, en
 * la moneda de la tienda. Cache de 30 minutos por tienda y mes de inicio.
 */
export async function readMonthlyAdSpend(
  store: StoreLike,
  sinceMonth: string,
  fetcher: typeof fetch = fetch,
): Promise<AutoAdsResult> {
  const today = marketingDate();
  const since = monthStart(clampSince(sinceMonth, today));
  const key = `${store.code}|${since}|${today}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const errors: string[] = [];
  try {
    const [meta, tiktok, settings] = await Promise.all([
      isMarketingStore(store.code)
        ? metaMonthly(store.code, since, today, fetcher, controller.signal).catch(() => {
            errors.push("No se pudo leer el gasto de Meta.");
            return [] as AdsSpendLine[];
          })
        : Promise.resolve([] as AdsSpendLine[]),
      tiktokMonthly(store.id, since, today).catch(() => {
        errors.push("No se pudo leer el gasto de TikTok.");
        return [] as AdsSpendLine[];
      }),
      readCharlieSettings(store.id, store.code).catch(() => null),
    ]);
    const result: AutoAdsResult = {
      months: sumAdsByMonth([...meta, ...tiktok], store.currency, settings?.fx ?? null),
      errors,
    };
    // Con una fuente caída no se cachea: el próximo intento vuelve a leer.
    if (!errors.length) cache.set(key, { at: Date.now(), result });
    return result;
  } finally {
    clearTimeout(timer);
  }
}
