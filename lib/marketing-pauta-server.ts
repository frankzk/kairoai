// Lectura del historial de cambios de Meta por tienda (solo servidor, solo
// lectura). Ver lib/marketing-pauta.ts para el porqué.
//
// Por cuenta de la tienda:
//   GET act_X?fields=id,name,currency
//   GET act_X/activities?since=…&until=…&fields=event_time,event_type,object_id,
//       object_name,object_type,actor_id,actor_name,extra_data   (paginado)
// El resultado se guarda 5 minutos en memoria por tienda y rango: lo usan la
// gráfica de anuncios creados y el tablero del equipo sin pedirlo dos veces.
import { diaEnZona } from "./marketing-anuncios-creados";
import { metaTime } from "./marketing-meta-budgets";
import { metaAuthHeaders, metaConfigAccountIds, metaConfigFor, metaPendingMessage } from "./marketing-meta-config";
import {
  clasificarEvento,
  extraDeEvento,
  objetoDeEvento,
  padreDeEvento,
  type AccionPauta,
} from "./marketing-pauta";
import { marketingStoreInfo } from "./marketing-stores";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" && Number.isSafeInteger(v) ? String(v) : "");

export interface CuentaPauta {
  id: string;
  name: string;
  currency: string;
}

export interface PautaDeTienda {
  configured: boolean;
  mensaje?: string;
  timeZone: string;
  cuentas: CuentaPauta[];
  /** Todas las acciones clasificadas del rango, de personas y del sistema (actorId "0"). */
  acciones: AccionPauta[];
  noLeidas: Array<{ accountId: string; motivo: string }>;
}

const MAX_PAGINAS = 80;
const cache = new Map<string, { at: number; value: Promise<PautaDeTienda> }>();
const TTL = 5 * 60_000;

/** Una persona (no Meta ni el sistema). */
export const esPersona = (a: Pick<AccionPauta, "actorId" | "actorName">) =>
  Boolean(a.actorId) && a.actorId !== "0" && a.actorName.trim().toLowerCase() !== "meta";

export function leerPautaDeTienda(
  store: string,
  from: string,
  to: string,
  opts: { fetcher?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<PautaDeTienda> {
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
): Promise<PautaDeTienda> {
  const timeZone = marketingStoreInfo(store).timezone;
  const config = metaConfigFor(store, env);
  if (!config.configured)
    return { configured: false, mensaje: metaPendingMessage(config), timeZone, cuentas: [], acciones: [], noLeidas: [] };
  if (!/^v\d+\.\d+$/.test(config.version)) throw new Error("Invalid Meta configuration");
  const ids = metaConfigAccountIds(config);
  const headers = metaAuthHeaders(config);
  const controller = new AbortController();
  // 40 s: la gráfica de anuncios nuevos lo espera y aún tiene que pedir el gasto.
  const timer = setTimeout(() => controller.abort(), 40_000);
  const signal = controller.signal;
  // Un día de margen a cada lado: el corte exacto se hace por el día en la hora de la tienda.
  const since = Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000) - 86_400;
  const until = Math.floor(Date.parse(`${to}T00:00:00Z`) / 1000) + 2 * 86_400;

  async function getJson(url: URL | string): Promise<Json> {
    const res = await fetcher(url, { headers, signal, cache: "no-store", redirect: "error" });
    if (!res.ok) throw new Error(`Meta HTTP ${res.status}`);
    return obj(await res.json());
  }

  async function cuenta(id: string): Promise<{ cuenta: CuentaPauta; acciones: AccionPauta[] }> {
    const base = `https://graph.facebook.com/${config.version}/act_${id}`;
    const info = await getJson(`${base}?fields=id,name,currency`);
    if (info.error || str(info.id) !== `act_${id}`) throw new Error("Invalid Meta account");
    const datos: CuentaPauta = {
      id,
      name: str(info.name) || id,
      currency: /^[A-Z]{3}$/.test(str(info.currency)) ? str(info.currency) : "USD",
    };
    const acciones: AccionPauta[] = [];
    let after = "";
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGINAS) throw new Error("Activity pagination limit");
      const url = new URL(`${base}/activities`);
      url.searchParams.set(
        "fields",
        "event_time,event_type,object_id,object_name,object_type,actor_id,actor_name,extra_data",
      );
      url.searchParams.set("since", String(since));
      url.searchParams.set("until", String(until));
      url.searchParams.set("limit", "500");
      if (after) url.searchParams.set("after", after);
      const body = await getJson(url);
      if (body.error || !Array.isArray(body.data)) throw new Error("Invalid activity");
      for (const raw of body.data) {
        const row = obj(raw);
        const eventType = str(row.event_type);
        const extra = extraDeEvento(row.extra_data);
        const tipo = clasificarEvento(eventType, extra);
        if (!tipo) continue;
        const at = metaTime(row.event_time);
        const date = at ? diaEnZona(at, timeZone) : null;
        if (!at || !date || date < from || date > to) continue;
        acciones.push({
          at,
          date,
          accountId: id,
          accountName: datos.name,
          actorId: str(row.actor_id).trim(),
          actorName: str(row.actor_name).trim().slice(0, 80),
          tipo,
          objectId: str(row.object_id),
          objectName: str(row.object_name).slice(0, 200),
          objeto: objetoDeEvento(str(row.object_type), eventType),
          padreId: padreDeEvento(extra),
        });
      }
      const paging = obj(body.paging);
      if (!paging.next) break;
      const cursor = str(obj(paging.cursors).after);
      if (!cursor || cursor === after) throw new Error("Incomplete activity");
      after = cursor;
    }
    return { cuenta: datos, acciones };
  }

  try {
    const results = await Promise.allSettled(ids.map((id) => cuenta(id)));
    const cuentas: CuentaPauta[] = [];
    const acciones: AccionPauta[] = [];
    const noLeidas: PautaDeTienda["noLeidas"] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") {
        cuentas.push(r.value.cuenta);
        acciones.push(...r.value.acciones);
      } else noLeidas.push({ accountId: ids[i], motivo: "No se pudo leer el historial de esta cuenta en Meta." });
    });
    if (!cuentas.length) throw new Error("No se pudo leer ninguna cuenta de Meta.");
    acciones.sort((a, b) => b.at.localeCompare(a.at));
    return { configured: true, timeZone, cuentas, acciones, noLeidas };
  } finally {
    clearTimeout(timer);
  }
}
