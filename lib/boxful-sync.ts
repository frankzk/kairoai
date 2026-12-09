// Trae a Kairo las liquidaciones de Boxful que faltan (06/12/2026): las de los
// últimos días que todavía no están en Liquidaciones, con su fecha de Boxful.
// La corre el cron diario /api/cron/boxful y el botón "Traer de Boxful" de
// Liquidaciones; el diagnóstico la corre en simulación (sin guardar nada).
//
// Una liquidación ya está en Kairo si hay un archivo con su número de
// confirmación en el nombre (el Excel descargado de Boxful) o si la mayoría de
// sus guías ya está en otra liquidación. Solo se importa la que cuadra
// (lib/boxful-settlements.ts, cuadreDe).
import { getDB } from "./db";
import { BoxfulApiError, boxfulConfig, boxfulLogin, boxfulSettlements, faltanEnvBoxful } from "./boxful";
import {
  compararConExcel,
  cuadreDe,
  esLaMismaLiquidacion,
  fechaLocal,
  filasDeLiquidacion,
  nombreDeLiquidacion,
  type BoxfulSettlement,
} from "./boxful-settlements";
import { importSettlement } from "./settlement-import";
import { LiquidacionDuplicadaError } from "./settlement-duplicates";
import { listSettlementImports, listSettlementRows } from "./finance";
import { loadOrdersForMatching, type MatchableShopifyOrder } from "./finance-matching";
import { buildShopifyMatchIndex, findOrderForSettlementRow } from "./order-matching";
import type { FinanceStoreConfig } from "./stores";

export const BOXFUL_SYNC_DAYS = 45;
/** Tramo de cada lectura del historial: un mes de Boxful pesa ~7 MB. */
export const BOXFUL_WINDOW_DAYS = 30;
/** Lo más viejo que se puede pedir (la cuenta de Honduras empezó el 11/12/2025). */
export const BOXFUL_DESDE_MINIMO = "2025-01-01";

/** Tramos [inicio, fin) de BOXFUL_WINDOW_DAYS desde `desde` hasta `hasta`, del más viejo al más nuevo. */
export function tramos(desde: Date, hasta: Date, dias = BOXFUL_WINDOW_DAYS): Array<[Date, Date]> {
  const out: Array<[Date, Date]> = [];
  for (let t = desde.getTime(); t < hasta.getTime(); t += dias * 86_400_000)
    out.push([new Date(t), new Date(Math.min(t + dias * 86_400_000, hasta.getTime()))]);
  return out;
}

export type EstadoLiquidacion =
  | "ya_estaba"
  | "importada"
  | "por_importar"
  | "no_cuadra"
  | "otra_tienda"
  | "error"
  | "sin_tiempo";

/**
 * Con al menos tantos envíos y ninguno que cruce con un pedido de la tienda,
 * la liquidación no es de esta tienda (09/12/2026): p. ej. BOXFUL_CR con el
 * mismo correo que Honduras traería las liquidaciones de Honduras a Costa Rica.
 */
export const MIN_ENVIOS_OTRA_TIENDA = 3;

export interface LiquidacionBoxful {
  confirmacion: string;
  fecha: string | null;
  envios: number;
  pagado: number;
  estado: EstadoLiquidacion;
  detalle: string;
  /** Solo en simulación, contra la liquidación ya subida a mano. */
  comparacion?: ReturnType<typeof compararConExcel>;
}

export interface BoxfulSyncSummary {
  tienda: string;
  ok: boolean;
  error?: string;
  simulacion: boolean;
  liquidaciones: LiquidacionBoxful[];
  importadas: number;
  /** Desde qué día se leyó (los últimos 45 días o el `desde` pedido). */
  desde: string;
  /** Tramos que no se alcanzaron a leer por tiempo: volver a pulsar sigue desde ahí. */
  tramosPendientes: number;
}

/** Guías de la tienda que ya están en alguna liquidación, entre las dadas. */
async function guiasYaLiquidadas(storeId: number, guias: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const unicas = Array.from(new Set(guias.filter(Boolean)));
  for (let i = 0; i < unicas.length; i += 200) {
    const { data, error } = await getDB()
      .from("settlement_rows")
      .select("guide_number")
      .eq("store_id", storeId)
      .in("guide_number", unicas.slice(i, i + 200));
    if (error) throw new Error(`guiasYaLiquidadas: ${error.message}`);
    for (const row of (data ?? []) as Array<{ guide_number: string | null }>)
      if (row.guide_number) out.add(row.guide_number.toUpperCase());
  }
  return out;
}

export async function syncBoxfulSettlements(
  store: Pick<FinanceStoreConfig, "id" | "code" | "timezone">,
  opts: {
    simulacion?: boolean;
    deadline?: number;
    fetcher?: typeof fetch;
    /** "YYYY-MM-DD": traer el historial desde ese día (por tramos de 30 días). */
    desde?: string;
  } = {},
): Promise<BoxfulSyncSummary> {
  const simulacion = Boolean(opts.simulacion);
  const end = new Date();
  const begin = opts.desde
    ? new Date(`${opts.desde}T06:00:00.000Z`)
    : new Date(end.getTime() - BOXFUL_SYNC_DAYS * 86_400_000);
  const base = {
    tienda: store.code,
    simulacion,
    liquidaciones: [] as LiquidacionBoxful[],
    importadas: 0,
    desde: begin.toISOString().slice(0, 10),
    tramosPendientes: 0,
  };
  const cfg = boxfulConfig(store.code);
  if (!cfg) {
    const faltan = faltanEnvBoxful(store.code);
    return {
      ...base,
      ok: false,
      error: faltan.length
        ? `Faltan las variables de Boxful de la tienda en Vercel: ${faltan.join(", ")}.`
        : "Faltan las variables de Boxful de la tienda",
    };
  }
  let token: string;
  try {
    token = (await boxfulLogin(cfg, opts.fetcher)).token;
  } catch (e) {
    return { ...base, ok: false, error: e instanceof BoxfulApiError ? e.message : "No se pudo leer Boxful" };
  }

  const imports = await listSettlementImports(store.id);
  // Los pedidos para el cruce se leen una vez, solo si hay algo que importar.
  let orders: MatchableShopifyOrder[] | null = null;
  let index: Map<string, MatchableShopifyOrder> | null = null;
  const out: LiquidacionBoxful[] = [];
  const vistas = new Set<string>();
  let importadas = 0;
  const lista = opts.desde ? tramos(begin, end) : [[begin, end] as [Date, Date]];
  for (let t = 0; t < lista.length; t++) {
    if (opts.deadline && Date.now() > opts.deadline) {
      return { ...base, ok: true, liquidaciones: out, importadas, tramosPendientes: lista.length - t };
    }
    let list: BoxfulSettlement[];
    try {
      list = (await boxfulSettlements(token, lista[t][0], lista[t][1], opts.fetcher)) as BoxfulSettlement[];
    } catch (e) {
      return {
        ...base,
        ok: false,
        error: e instanceof BoxfulApiError ? e.message : "No se pudo leer Boxful",
        liquidaciones: out,
        importadas,
        tramosPendientes: lista.length - t,
      };
    }
    const ya = await guiasYaLiquidadas(
      store.id,
      list.flatMap((s) => (s.shipments ?? []).map((x) => String(x.shipmentNumber ?? "").toUpperCase())),
    );
    // Las más viejas primero: si se acaba el tiempo, quedan las nuevas para la próxima.
    const ordenadas = [...list].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
    for (const s of ordenadas) {
      const confirmacion = String(s.confirmationNumber ?? "").trim();
      // Una liquidación en el borde de dos tramos llega dos veces.
      if (vistas.has(confirmacion)) continue;
      vistas.add(confirmacion);
      const fecha = fechaLocal(s.createdAt, store.timezone);
      const envios = s.shipments?.length ?? 0;
      const item: LiquidacionBoxful = { confirmacion, fecha, envios, pagado: Number(s.total ?? 0), estado: "por_importar", detalle: "" };
      out.push(item);
      const cuadre = cuadreDe(s);
      const filas = filasDeLiquidacion(s, cuadre.campos, store.timezone);
      const archivo = imports.find((i) => esLaMismaLiquidacion(i.file_name, confirmacion));
      const guiasYa = filas.filter((f) => ya.has(f.guide_number.toUpperCase())).length;
      if (archivo || (envios > 0 && guiasYa / envios >= 0.5)) {
        item.estado = "ya_estaba";
        item.detalle = archivo ? `En Kairo como «${archivo.file_name}»` : `${guiasYa} de ${envios} guías ya están en otra liquidación`;
        if (simulacion && archivo && cuadre.ok) {
          const guardadas = await listSettlementRows(archivo.id, store.id);
          item.comparacion = compararConExcel(filas, guardadas);
        }
        continue;
      }
      if (!cuadre.ok) {
        item.estado = "no_cuadra";
        item.detalle = cuadre.problemas.join("; ");
        continue;
      }
      if (simulacion) {
        item.detalle = "Cuadra con lo que Boxful pagó: se importaría";
        continue;
      }
      if (opts.deadline && Date.now() > opts.deadline) {
        item.estado = "sin_tiempo";
        item.detalle = "Queda para la próxima corrida";
        continue;
      }
      try {
        orders ??= await loadOrdersForMatching(null, store.id, { includeFreshShopify: false, fallbackToShopify: false });
        // Sin pedidos cargados no se puede saber: se importa como siempre.
        if (orders.length && filas.length >= MIN_ENVIOS_OTRA_TIENDA) {
          index ??= buildShopifyMatchIndex(orders);
          const cruzan = filas.filter((f) => findOrderForSettlementRow(f, index!)).length;
          if (cruzan === 0) {
            item.estado = "otra_tienda";
            item.detalle = `Ninguno de sus ${envios} envíos es un pedido de esta tienda: no se importó. ¿La cuenta de Boxful es de otro país?`;
            continue;
          }
        }
        const { settlementImport, matchedRows } = await importSettlement(store.id, {
          fileName: nombreDeLiquidacion(s),
          periodStart: null,
          periodEnd: fecha,
          periodLabel: fecha ? `Corte ${fecha}` : "",
          rows: filas,
          totalCollected: Number(s.codAmount ?? 0),
          totalToLiquidate: Number(s.total ?? 0),
          orders,
        });
        importadas += 1;
        item.estado = "importada";
        item.detalle = `Importada (#${settlementImport.id}): ${matchedRows} de ${envios} con pedido`;
        imports.push(settlementImport);
        for (const f of filas) ya.add(f.guide_number.toUpperCase());
      } catch (e) {
        // El control de duplicados del guardado (lib/settlement-duplicates.ts)
        // la encontró ya en Kairo: no es un error.
        item.estado = e instanceof LiquidacionDuplicadaError ? "ya_estaba" : "error";
        item.detalle = e instanceof Error ? e.message.slice(0, 200) : "No se pudo guardar";
      }
    }
  }
  return { ...base, ok: true, liquidaciones: out, importadas };
}
