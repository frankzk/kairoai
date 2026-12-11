// Lectura a Meta de los anuncios creados en un rango (solo servidor).
// Ver lib/marketing-anuncios-creados.ts para el porqué.
//
// Por cuenta de la tienda:
//   GET act_X?fields=id,name,currency
//   GET act_X/ads?updated_since=<inicio>&fields=id,name,created_time,effective_status,campaign{name}
//       (crear un anuncio lo actualiza: todo lo creado desde el inicio entra;
//        luego se filtra por created_time en la hora de la tienda)
//   GET act_X/insights?level=ad&time_range=…&filtering=[ad.id IN …]  (gasto, opcional)
// Solo lectura. Si una cuenta falla, las demás siguen y se dice cuál faltó.
import {
  contarPorDia,
  diaEnZona,
  type AnuncioCreado,
  type AnunciosCreadosResultado,
} from "./marketing-anuncios-creados";
import { metaAuthHeaders, metaConfigAccountIds, metaConfigFor, metaPendingMessage } from "./marketing-meta-config";
import { metaTime } from "./marketing-meta-budgets";
import { metaPages } from "./marketing-sources";
import { marketingStoreInfo } from "./marketing-stores";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

export type { AnunciosCreadosResultado };

const ESTADOS = [
  "ACTIVE",
  "PAUSED",
  "DELETED",
  "PENDING_REVIEW",
  "DISAPPROVED",
  "PREAPPROVED",
  "PENDING_BILLING_INFO",
  "CAMPAIGN_PAUSED",
  "ARCHIVED",
  "ADSET_PAUSED",
  "IN_PROCESS",
  "WITH_ISSUES",
];

function fechas(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end && out.length < 93; t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

const cache = new Map<string, { at: number; value: Promise<AnunciosCreadosResultado> }>();
const TTL = 5 * 60_000;

export function leerAnunciosCreados(
  store: string,
  from: string,
  to: string,
  opts: { fetcher?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<AnunciosCreadosResultado> {
  const usaCache = !opts.fetcher;
  const key = `${store}|${from}|${to}`;
  const hit = usaCache ? cache.get(key) : undefined;
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = leer(store, from, to, opts.fetcher ?? fetch, opts.env ?? process.env);
  if (usaCache) {
    if (cache.size > 50) cache.clear();
    cache.set(key, { at: Date.now(), value });
    value.catch(() => cache.delete(key));
  }
  return value;
}

async function leer(
  store: string,
  from: string,
  to: string,
  fetcher: typeof fetch,
  env: Record<string, string | undefined>,
): Promise<AnunciosCreadosResultado> {
  const dates = fechas(from, to);
  const config = metaConfigFor(store, env);
  if (!config.configured)
    return { configured: false, mensaje: metaPendingMessage(config), dias: contarPorDia([], dates), anuncios: [], noLeidas: [] };
  if (!/^v\d+\.\d+$/.test(config.version)) throw new Error("Invalid Meta configuration");
  const ids = metaConfigAccountIds(config);
  const timeZone = marketingStoreInfo(store).timezone;
  const headers = metaAuthHeaders(config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  const signal = controller.signal;
  // Un día antes del inicio: cubre cualquier diferencia de zona horaria.
  const desde = Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000) - 86_400;

  async function getJson(url: URL | string): Promise<Json> {
    const res = await fetcher(url, { headers, signal, cache: "no-store", redirect: "error" });
    if (!res.ok) throw new Error(`Meta HTTP ${res.status}`);
    return obj(await res.json());
  }

  async function cuenta(id: string): Promise<AnuncioCreado[]> {
    const base = `https://graph.facebook.com/${config.version}/act_${id}`;
    const info = await getJson(`${base}?fields=id,name,currency`);
    if (info.error || str(info.id) !== `act_${id}`) throw new Error("Invalid Meta account");
    const accountName = str(info.name) || id;
    const currency = /^[A-Z]{3}$/.test(str(info.currency)) ? str(info.currency) : "USD";
    const pedir = (conEstados: boolean) =>
      metaPages(
        fetcher,
        (after) => {
          const url = new URL(`${base}/ads`);
          url.searchParams.set("fields", "id,name,created_time,effective_status,campaign{name}");
          url.searchParams.set("updated_since", String(desde));
          url.searchParams.set("limit", "500");
          if (conEstados) url.searchParams.set("effective_status", JSON.stringify(ESTADOS));
          if (after) url.searchParams.set("after", after);
          return url;
        },
        headers,
        signal,
      );
    const filas = await pedir(true).catch(() => pedir(false));
    const anuncios: AnuncioCreado[] = [];
    for (const row of filas) {
      const createdAt = metaTime(row.created_time);
      const date = createdAt ? diaEnZona(createdAt, timeZone) : null;
      if (!createdAt || !date || date < from || date > to || !str(row.id)) continue;
      anuncios.push({
        id: str(row.id),
        name: str(row.name) || str(row.id),
        accountId: id,
        accountName,
        campaign: str(obj(row.campaign).name),
        status: str(row.effective_status),
        createdAt,
        date,
        spend: null,
        currency,
      });
    }
    // Gasto de esos anuncios en el rango: si falla, quedan sin dato.
    for (let i = 0; i < anuncios.length; i += 50) {
      const lote = anuncios.slice(i, i + 50);
      try {
        const filasGasto = await metaPages(
          fetcher,
          (after) => {
            const url = new URL(`${base}/insights`);
            url.searchParams.set("level", "ad");
            url.searchParams.set("fields", "ad_id,spend");
            url.searchParams.set("time_range", JSON.stringify({ since: from, until: to }));
            url.searchParams.set(
              "filtering",
              JSON.stringify([{ field: "ad.id", operator: "IN", value: lote.map((a) => a.id) }]),
            );
            url.searchParams.set("limit", "500");
            if (after) url.searchParams.set("after", after);
            return url;
          },
          headers,
          signal,
        );
        const gasto = new Map(filasGasto.map((r) => [str(r.ad_id), Number(r.spend)]));
        for (const a of lote) {
          const v = gasto.get(a.id);
          a.spend = v != null && Number.isFinite(v) ? v : 0;
        }
      } catch {
        // sin gasto para este lote
      }
    }
    return anuncios;
  }

  try {
    const results = await Promise.allSettled(ids.map((id) => cuenta(id)));
    const anuncios: AnuncioCreado[] = [];
    const noLeidas: AnunciosCreadosResultado["noLeidas"] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") anuncios.push(...r.value);
      else noLeidas.push({ accountId: ids[i], motivo: "No se pudo leer esta cuenta en Meta." });
    });
    if (!anuncios.length && noLeidas.length === ids.length) throw new Error("No se pudo leer ninguna cuenta de Meta.");
    anuncios.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { configured: true, dias: contarPorDia(anuncios, dates), anuncios, noLeidas };
  } finally {
    clearTimeout(timer);
  }
}
