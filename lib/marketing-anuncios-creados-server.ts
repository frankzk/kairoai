// Anuncios creados por día: lectura (solo servidor, solo lectura).
// Ver lib/marketing-anuncios-creados.ts para el porqué.
//
// Meta, por cuenta de la tienda:
//   GET act_X/ads?updated_since=<inicio>&fields=id,name,created_time,effective_status,campaign{name}
//       → los anuncios que SIGUEN existiendo, con su estado y campaña.
//   historial (lib/marketing-pauta-server.ts) → cada "anuncio creado", también
//       los que después se eliminaron (Meta no los devuelve en la lista).
//   GET act_X/campaigns?fields=id,name y act_X/adsets?fields=id,campaign_id
//       → nombre de la campaña de los que solo están en el historial.
//   GET act_X/insights?level=ad&filtering=[ad.id IN …] → gasto (opcional).
// TikTok: lib/tiktok-anuncios-nuevos.ts.
// Si una cuenta o una fuente falla, las demás siguen y se dice cuál faltó.
import {
  contarPorDia,
  diaEnZona,
  unirConHistorial,
  type AnuncioCreado,
  type AnunciosCreadosResultado,
} from "./marketing-anuncios-creados";
import { metaAuthHeaders, metaConfigAccountIds, metaConfigFor, metaPendingMessage } from "./marketing-meta-config";
import { metaTime } from "./marketing-meta-budgets";
import { diasEntre } from "./marketing-pauta";
import { leerPautaDeTienda, type PautaDeTienda } from "./marketing-pauta-server";
import { metaPages } from "./marketing-sources";
import { marketingStoreInfo } from "./marketing-stores";
import { leerAnunciosNuevosTiktok, type TiktokNuevos } from "./tiktok-anuncios-nuevos";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");

export type { AnunciosCreadosResultado };

// Meta no devuelve los eliminados por esta vía aunque se pidan: van por el historial.
const ESTADOS = [
  "ACTIVE",
  "PAUSED",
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

interface Opciones {
  fetcher?: typeof fetch;
  env?: Record<string, string | undefined>;
  /** Para pruebas: el historial y TikTok ya leídos. */
  pauta?: (store: string, from: string, to: string) => Promise<PautaDeTienda>;
  tiktok?: (storeId: number, from: string, to: string) => Promise<TiktokNuevos>;
}

const cache = new Map<string, { at: number; value: Promise<AnunciosCreadosResultado> }>();
const TTL = 5 * 60_000;

export function leerAnunciosCreados(store: string, from: string, to: string, opts: Opciones = {}): Promise<AnunciosCreadosResultado> {
  const usaCache = !opts.fetcher && !opts.pauta && !opts.tiktok;
  const key = `${store}|${from}|${to}`;
  const hit = usaCache ? cache.get(key) : undefined;
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = leer(store, from, to, opts);
  if (usaCache) {
    if (cache.size > 50) cache.clear();
    cache.set(key, { at: Date.now(), value });
    value.catch(() => cache.delete(key));
  }
  return value;
}

async function leer(store: string, from: string, to: string, opts: Opciones): Promise<AnunciosCreadosResultado> {
  const fetcher = opts.fetcher ?? fetch;
  const env = opts.env ?? process.env;
  const dates = diasEntre(from, to);
  const info = marketingStoreInfo(store);

  // TikTok no depende de Meta: se lee siempre y nunca tumba la respuesta.
  const tiktokPromise: Promise<TiktokNuevos | null> = (opts.tiktok ?? leerAnunciosNuevosTiktok)(info.id, from, to).catch(
    () => null,
  );

  const config = metaConfigFor(store, env);
  if (!config.configured) {
    const tiktok = await tiktokPromise;
    const anuncios = tiktok?.anuncios ?? [];
    return {
      configured: false,
      mensaje: metaPendingMessage(config),
      dias: contarPorDia(anuncios, dates),
      anuncios,
      noLeidas: [],
      historial: "sin_historial",
      tiktok: { estado: tiktok ? tiktok.estado : "error", hasta: tiktok?.hasta ?? null },
    };
  }
  if (!/^v\d+\.\d+$/.test(config.version)) throw new Error("Invalid Meta configuration");
  const ids = metaConfigAccountIds(config);
  const timeZone = info.timezone;
  const headers = metaAuthHeaders(config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50_000);
  const signal = controller.signal;
  // Un día antes del inicio: cubre cualquier diferencia de zona horaria.
  const desde = Math.floor(Date.parse(`${from}T00:00:00Z`) / 1000) - 86_400;

  // El historial (incluye eliminados). Si falla, se cuenta solo lo que sigue existiendo y se avisa.
  const pautaPromise: Promise<PautaDeTienda | null> = (
    opts.pauta ?? ((s, f, t) => leerPautaDeTienda(s, f, t, { fetcher: opts.fetcher, env: opts.env }))
  )(store, from, to).catch(() => null);

  async function getJson(url: URL | string): Promise<Json> {
    const res = await fetcher(url, { headers, signal, cache: "no-store", redirect: "error" });
    if (!res.ok) throw new Error(`Meta HTTP ${res.status}`);
    return obj(await res.json());
  }

  const paginas = (base: string, edge: string, params: Record<string, string>) =>
    metaPages(
      fetcher,
      (after) => {
        const url = new URL(`${base}/${edge}`);
        for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
        url.searchParams.set("limit", "500");
        if (after) url.searchParams.set("after", after);
        return url;
      },
      headers,
      signal,
    );

  // La lista de anuncios y el historial se piden a la vez; el historial se espera recién al unir.
  async function cuenta(id: string): Promise<AnuncioCreado[]> {
    const base = `https://graph.facebook.com/${config.version}/act_${id}`;
    const datos = await getJson(`${base}?fields=id,name,currency`);
    if (datos.error || str(datos.id) !== `act_${id}`) throw new Error("Invalid Meta account");
    const accountName = str(datos.name) || id;
    const currency = /^[A-Z]{3}$/.test(str(datos.currency)) ? str(datos.currency) : "USD";
    const campos = { fields: "id,name,created_time,effective_status,campaign{name}", updated_since: String(desde) };
    const filas = await paginas(base, "ads", { ...campos, effective_status: JSON.stringify(ESTADOS) }).catch(() =>
      paginas(base, "ads", campos),
    );
    const listados: AnuncioCreado[] = [];
    for (const row of filas) {
      const createdAt = metaTime(row.created_time);
      const date = createdAt ? diaEnZona(createdAt, timeZone) : null;
      if (!createdAt || !date || date < from || date > to || !str(row.id)) continue;
      listados.push({
        platform: "meta",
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

    // Lo que dice el historial: un "anuncio creado" por anuncio (el más antiguo).
    const pauta = await pautaPromise;
    const creados = new Map<string, { at: string; date: string; name: string; padre: string | null; por: string }>();
    for (const a of pauta?.acciones ?? []) {
      if (a.accountId !== id || a.tipo !== "anuncio_creado" || !a.objectId) continue;
      const previo = creados.get(a.objectId);
      if (!previo || a.at < previo.at)
        creados.set(a.objectId, { at: a.at, date: a.date, name: a.objectName, padre: a.padreId, por: a.actorName });
    }
    const soloHistorial = Array.from(creados.keys()).filter((adId) => !listados.some((l) => l.id === adId));
    // Nombre de la campaña de los que ya no existen: el evento trae el id de su campaña o de su conjunto.
    const nombreCampana = new Map<string, string>();
    if (soloHistorial.some((adId) => creados.get(adId)?.padre)) {
      const [campanas, conjuntos] = await Promise.all([
        paginas(base, "campaigns", { fields: "id,name" }).catch(() => []),
        paginas(base, "adsets", { fields: "id,campaign_id" }).catch(() => []),
      ]);
      for (const c of campanas) nombreCampana.set(str(c.id), str(c.name));
      for (const s of conjuntos) {
        const nombre = nombreCampana.get(str(s.campaign_id));
        if (nombre && !nombreCampana.has(str(s.id))) nombreCampana.set(str(s.id), nombre);
      }
    }
    const anuncios = unirConHistorial(
      listados,
      Array.from(creados.entries()).map(([adId, c]) => ({
        id: adId,
        name: c.name || adId,
        accountId: id,
        accountName,
        campaign: (c.padre && nombreCampana.get(c.padre)) || "",
        createdAt: c.at,
        date: c.date,
        currency,
        creadoPor: c.por || undefined,
      })),
    );

    // Gasto de esos anuncios en el rango: si falla, quedan sin dato.
    for (let i = 0; i < anuncios.length; i += 50) {
      const lote = anuncios.slice(i, i + 50);
      try {
        const filasGasto = await paginas(base, "insights", {
          level: "ad",
          fields: "ad_id,spend",
          time_range: JSON.stringify({ since: from, until: to }),
          filtering: JSON.stringify([{ field: "ad.id", operator: "IN", value: lote.map((a) => a.id) }]),
        });
        const gasto = new Map(filasGasto.map((r) => [str(r.ad_id), Number(r.spend)]));
        for (const a of lote) {
          const v = gasto.get(a.id);
          // Un anuncio eliminado sin fila de gasto: no se sabe, no es cero.
          a.spend = v != null && Number.isFinite(v) ? v : a.status === "DELETED" ? null : 0;
        }
      } catch {
        // sin gasto para este lote
      }
    }
    return anuncios;
  }

  try {
    const [results, tiktok, pauta] = await Promise.all([
      Promise.allSettled(ids.map((id) => cuenta(id))),
      tiktokPromise,
      pautaPromise,
    ]);
    const anuncios: AnuncioCreado[] = [];
    const noLeidas: AnunciosCreadosResultado["noLeidas"] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") anuncios.push(...r.value);
      else noLeidas.push({ accountId: ids[i], motivo: "No se pudo leer esta cuenta en Meta." });
    });
    if (!anuncios.length && noLeidas.length === ids.length && !tiktok?.anuncios.length)
      throw new Error("No se pudo leer ninguna cuenta de Meta.");
    // Una cuenta cuyo historial no se pudo leer tampoco cuenta sus eliminados.
    const historialCompleto = Boolean(pauta?.configured) && (pauta?.noLeidas.length ?? 0) === 0;
    anuncios.push(...(tiktok?.anuncios ?? []));
    anuncios.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      configured: true,
      dias: contarPorDia(anuncios, dates),
      anuncios,
      noLeidas,
      historial: historialCompleto ? "ok" : "sin_historial",
      tiktok: { estado: tiktok ? tiktok.estado : "error", hasta: tiktok?.hasta ?? null },
    };
  } finally {
    clearTimeout(timer);
  }
}
