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
import { BoxfulApiError, boxfulConfig, boxfulLogin, boxfulSettlements } from "./boxful";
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
import { listSettlementImports, listSettlementRows } from "./finance";
import type { FinanceStoreConfig } from "./stores";

export const BOXFUL_SYNC_DAYS = 45;

export type EstadoLiquidacion = "ya_estaba" | "importada" | "por_importar" | "no_cuadra" | "error" | "sin_tiempo";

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
  opts: { simulacion?: boolean; deadline?: number; fetcher?: typeof fetch } = {},
): Promise<BoxfulSyncSummary> {
  const simulacion = Boolean(opts.simulacion);
  const base = { tienda: store.code, simulacion, liquidaciones: [] as LiquidacionBoxful[], importadas: 0 };
  const cfg = boxfulConfig(store.code);
  if (!cfg) return { ...base, ok: false, error: "Faltan las variables de Boxful de la tienda" };
  let list: BoxfulSettlement[];
  try {
    const { token } = await boxfulLogin(cfg, opts.fetcher);
    const end = new Date();
    const begin = new Date(end.getTime() - BOXFUL_SYNC_DAYS * 86_400_000);
    list = (await boxfulSettlements(token, begin, end, opts.fetcher)) as BoxfulSettlement[];
  } catch (e) {
    return { ...base, ok: false, error: e instanceof BoxfulApiError ? e.message : "No se pudo leer Boxful" };
  }

  const imports = await listSettlementImports(store.id);
  const ya = await guiasYaLiquidadas(
    store.id,
    list.flatMap((s) => (s.shipments ?? []).map((x) => String(x.shipmentNumber ?? "").toUpperCase())),
  );
  // Las más viejas primero: si se acaba el tiempo, quedan las nuevas para la próxima.
  const ordenadas = [...list].sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
  const out: LiquidacionBoxful[] = [];
  let importadas = 0;
  for (const s of ordenadas) {
    const confirmacion = String(s.confirmationNumber ?? "").trim();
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
      const { settlementImport, matchedRows } = await importSettlement(store.id, {
        fileName: nombreDeLiquidacion(s),
        periodStart: null,
        periodEnd: fecha,
        periodLabel: fecha ? `Corte ${fecha}` : "",
        rows: filas,
        totalCollected: Number(s.codAmount ?? 0),
        totalToLiquidate: Number(s.total ?? 0),
      });
      importadas += 1;
      item.estado = "importada";
      item.detalle = `Importada (#${settlementImport.id}): ${matchedRows} de ${envios} con pedido`;
      imports.push(settlementImport);
    } catch (e) {
      item.estado = "error";
      item.detalle = e instanceof Error ? e.message.slice(0, 200) : "No se pudo guardar";
    }
  }
  return { ...base, ok: true, liquidaciones: out, importadas };
}
