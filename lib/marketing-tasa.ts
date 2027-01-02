// El tipo de cambio con el que se pasan las VENTAS a dólares (02/01/2027).
//
// Costa Rica ya tiene el de Hacienda y una tienda puede guardar el suyo
// (Marketing › Estado de las cuentas). Para el lempira no hay uno oficial
// conectado: si el equipo no lo guardó, se usa el de referencia de
// open.er-api.com, el mismo del formulario de gastos. Solo para los campos nuevos
// de ventas y siempre con su fuente: las metas y el CPA siguen igual.
import { esMonedaDeCambio, tasaDeLaTabla } from "./gasto-moneda";
import { readCharlieSettings } from "./marketing-charlie-settings";
import type { UsdRate } from "./marketing-charlie-types";
import { marketingStoreInfo } from "./marketing-stores";
import type { FinanceStoreConfig } from "./stores";

export interface TasaDeVenta {
  moneda: string;
  /** Cuántas unidades de la moneda son 1 USD. */
  por_usd: number;
  fecha: string;
  fuente: string;
}

const VALE_MS = 6 * 3_600_000;
const memoria = new Map<string, { a: number; tasa: TasaDeVenta }>();

/** De lo que ya sabe Marketing. null = no hay tasa para esa moneda. */
export function tasaGuardada(fx: UsdRate | null, moneda: string): TasaDeVenta | null {
  if (moneda === "USD") return { moneda, por_usd: 1, fecha: "", fuente: "sin conversión" };
  if (moneda === "CRC" && fx?.rate && fx.date) return { moneda, por_usd: fx.rate, fecha: fx.date, fuente: fx.source === "manual" ? "guardada en Kairo" : "Hacienda de Costa Rica" };
  if (fx?.local && fx.local.currency === moneda && fx.local.rate > 0)
    return { moneda, por_usd: fx.local.rate, fecha: fx.local.date, fuente: fx.local.source === "manual" ? "guardada en Kairo" : "Banco Central de Honduras" };
  return null;
}

export async function tasaDeReferencia(moneda: string, fetcher: typeof fetch = fetch, ahora = Date.now()): Promise<TasaDeVenta | null> {
  const previa = memoria.get(moneda);
  if (previa && ahora - previa.a < VALE_MS) return previa.tasa;
  if (!esMonedaDeCambio(moneda)) return null;
  try {
    const r = await fetcher("https://open.er-api.com/v6/latest/USD", { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8_000) });
    const json = (await r.json()) as { result?: string; rates?: Record<string, number>; time_last_update_utc?: string };
    const por_usd = tasaDeLaTabla(json.rates, moneda);
    const publicada = Date.parse(json.time_last_update_utc ?? "");
    if (!r.ok || json.result !== "success" || !por_usd || !Number.isFinite(publicada)) return previa?.tasa ?? null;
    const tasa = { moneda, por_usd, fecha: new Date(publicada).toISOString().slice(0, 10), fuente: "referencia de open.er-api.com" };
    memoria.set(moneda, { a: ahora, tasa });
    return tasa;
  } catch {
    // Mejor la última que se tuvo, con su fecha, que ninguna.
    return previa?.tasa ?? null;
  }
}

export async function tasaDeVenta(store: Pick<FinanceStoreConfig, "id" | "code">): Promise<TasaDeVenta | null> {
  const moneda = marketingStoreInfo(store.code).currency;
  if (moneda === "USD") return tasaGuardada(null, moneda);
  const fx = await readCharlieSettings(store.id, store.code).then(
    (s) => s.fx,
    () => null,
  );
  return tasaGuardada(fx, moneda) ?? tasaDeReferencia(moneda);
}
