// Guardar una liquidación en Kairo (settlement_imports + settlement_rows),
// venga del Excel subido a mano (app/api/finance/settlements) o de la lectura
// automática de Boxful (lib/boxful-sync.ts). Una sola forma de guardarla:
// mismo cruce con los pedidos, mismo control de archivos, mismo resumen.
import { buildShopifyMatchIndex, findOrderForSettlementRow } from "./order-matching";
import { loadOrdersForMatching, type MatchableShopifyOrder as ShopifySettlementOrder } from "./finance-matching";
import { getDB } from "./db";
import { LiquidacionDuplicadaError, motivoDeDuplicado } from "./settlement-duplicates";
import {
  createSettlementImport,
  listSettlementImports,
  deleteSettlementImport,
  insertSettlementRows,
  upsertBoxfulFileControl,
  type InternalOrderStatus,
  type SettlementImport,
  type SettlementOrderItem,
  type SettlementRow,
} from "./finance";

const INSERT_BATCH_SIZE = 250;
const INSERT_CONCURRENCY = 4;

export interface ParsedSettlementRow {
  raw: Record<string, unknown>;
  guide_number: string;
  order_name: string;
  store_order_number: string;
  customer_name: string;
  first_name: string;
  last_name: string;
  customer_phone: string;
  created_on: string | null;
  courier: string;
  service_type: string;
  cod_amount: number;
  cod_commission: number;
  card_commission: number;
  delivery_cost: number;
  pick_pack_cost: number;
  packaging_cost: number;
  amount_to_liquidate: number;
  settlement_status: string;
  internal_status: InternalOrderStatus;
}

export interface SettlementImportInput {
  /** Nombre del archivo de Boxful: identifica la liquidación (lib/finance-types.ts). */
  fileName: string;
  periodStart: string | null;
  periodEnd: string | null;
  periodLabel: string;
  rows: ParsedSettlementRow[];
  /** Totales del archivo (0 = sumar las filas). */
  totalCollected: number;
  totalToLiquidate: number;
  /**
   * Pedidos para el cruce ya leídos (varias liquidaciones seguidas, p. ej. el
   * historial de Boxful): sin esto, cada una los vuelve a leer.
   */
  orders?: ShopifySettlementOrder[];
}

export async function importSettlement(
  storeId: number,
  input: SettlementImportInput,
): Promise<{
  settlementImport: SettlementImport;
  matchedRows: number;
  statusSummary: Record<string, { count: number; amount_to_liquidate: number }>;
}> {
  const { fileName, periodStart, periodEnd, periodLabel } = input;
  const settlementRows = input.rows;
  // Una liquidación que ya está no entra dos veces (lib/settlement-duplicates.ts).
  const [existentes, guiasEnKairo] = await Promise.all([
    listSettlementImports(storeId),
    guiasYaLiquidadas(storeId, settlementRows.map((r) => r.guide_number)),
  ]);
  const duplicado = motivoDeDuplicado(
    { fileName, guias: settlementRows.map((r) => r.guide_number) },
    existentes,
    guiasEnKairo,
  );
  if (duplicado) throw new LiquidacionDuplicadaError(duplicado);
  const consolidated = { total_collected: input.totalCollected, total_to_liquidate: input.totalToLiquidate };
  const store = { id: storeId };
  const shopifyOrders =
    input.orders ??
    (await loadOrdersForMatching(
      periodStart ?? inferEarliestDate(settlementRows),
      store.id
    ));
    const matchIndex = buildShopifyMatchIndex(shopifyOrders);

    const statusSummary: Record<string, { count: number; amount_to_liquidate: number }> = {};
    let matchedRows = 0;

    const pendingRows = settlementRows.map((row) => {
      const shopify = findOrderForSettlementRow(
        { order_name: row.order_name, guide_number: row.guide_number },
        matchIndex
      );
      if (shopify) matchedRows++;

      const status = statusSummary[row.settlement_status] ?? {
        count: 0,
        amount_to_liquidate: 0,
      };
      status.count += 1;
      status.amount_to_liquidate = roundMoney(status.amount_to_liquidate + row.amount_to_liquidate);
      statusSummary[row.settlement_status] = status;

      return { row, shopify };
    });

    const settlementImport = await createSettlementImport(
      {
        file_name: fileName,
        period_label: periodLabel,
        period_start: periodStart,
        period_end: periodEnd,
        total_rows: settlementRows.length,
        matched_rows: matchedRows,
        unmatched_rows: settlementRows.length - matchedRows,
        total_collected: consolidated.total_collected || sum(settlementRows.map((r) => r.cod_amount)),
        total_to_liquidate:
          consolidated.total_to_liquidate || sum(settlementRows.map((r) => r.amount_to_liquidate)),
        status_summary: statusSummary,
      },
      store.id
    );
    try {
      await upsertBoxfulFileControl(
        {
          file_name: fileName,
          file_type: "liquidacion",
          cutoff_date: periodEnd,
          status: "importado",
          import_id: settlementImport.id,
          imported_at: settlementImport.created_at,
        },
        store.id
      );
    } catch (fileControlError) {
      console.warn("[finance/settlements file control]", fileControlError);
    }

    const rowsToInsert = pendingRows.map(({ row, shopify }) =>
      buildSettlementRow(settlementImport.id, row, store.id, shopify)
    );

    // Si las filas no entran, el import se revierte: un archivo nunca debe
    // quedar registrado con 0 filas.
    try {
      const batches: (typeof rowsToInsert)[] = [];
      for (let i = 0; i < rowsToInsert.length; i += INSERT_BATCH_SIZE) {
        batches.push(rowsToInsert.slice(i, i + INSERT_BATCH_SIZE));
      }
      for (let i = 0; i < batches.length; i += INSERT_CONCURRENCY) {
        await Promise.all(batches.slice(i, i + INSERT_CONCURRENCY).map(insertSettlementRows));
      }
    } catch (insertError) {
      await deleteSettlementImport(settlementImport.id, store.id).catch(() => undefined);
      const detail = insertError instanceof Error ? insertError.message : String(insertError);
      throw new Error(`No se pudieron guardar las filas (import revertido): ${detail}`);
    }

  return { settlementImport, matchedRows, statusSummary };
}

/** Guías (en mayúsculas) de la tienda que ya están en una liquidación → id de esa liquidación. */
async function guiasYaLiquidadas(storeId: number, guias: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const unicas = Array.from(new Set(guias.map((g) => String(g ?? "").trim()).filter(Boolean)));
  for (let i = 0; i < unicas.length; i += 200) {
    const { data, error } = await getDB()
      .from("settlement_rows")
      .select("guide_number,import_id")
      .eq("store_id", storeId)
      .in("guide_number", unicas.slice(i, i + 200));
    if (error) throw new Error(`guiasYaLiquidadas: ${error.message}`);
    for (const row of (data ?? []) as Array<{ guide_number: string | null; import_id: number }>)
      if (row.guide_number) out.set(row.guide_number.toUpperCase(), row.import_id);
  }
  return out;
}

export function mapSettlementStatus(status: string): InternalOrderStatus {
  const lower = status.toLowerCase();
  if (lower.includes("entregado") && !lower.includes("no entregado")) return "delivered";
  if (lower.includes("no entregado") || lower.includes("devuelto")) return "not_delivered";
  return "pending";
}

function buildSettlementRow(
  importId: number,
  row: ParsedSettlementRow,
  storeId: number,
  shopify?: ShopifySettlementOrder
): Omit<SettlementRow, "id" | "created_at"> {
  const orderItems: SettlementOrderItem[] = (shopify?.line_items ?? []).map((item) => ({
    sku: String(item.sku ?? "").toLowerCase(),
    title: String(item.title ?? ""),
    quantity: Number(item.quantity ?? 0),
    price: Number(item.price ?? 0),
  }));

  return {
    store_id: storeId,
    import_id: importId,
    guide_number: row.guide_number,
    order_name: row.order_name,
    store_order_number: row.store_order_number,
    customer_name: row.customer_name,
    first_name: row.first_name,
    last_name: row.last_name,
    customer_phone: row.customer_phone,
    created_on: row.created_on,
    courier: row.courier,
    service_type: row.service_type,
    cod_amount: row.cod_amount,
    cod_commission: row.cod_commission,
    card_commission: row.card_commission,
    delivery_cost: row.delivery_cost,
    pick_pack_cost: row.pick_pack_cost,
    packaging_cost: row.packaging_cost,
    amount_to_liquidate: row.amount_to_liquidate,
    settlement_status: row.settlement_status,
    match_status: shopify ? "matched" : "unmatched",
    internal_status: row.internal_status,
    shopify_order_id: shopify ? String(shopify.id) : "",
    shopify_order_name: shopify?.name ?? "",
    shopify_financial_status: shopify?.financial_status ?? "",
    shopify_fulfillment_status: shopify?.fulfillment_status ?? "",
    shopify_total: Number(shopify?.total_price ?? 0),
    // "" en timestamptz revienta el insert; solo fechas reales o null.
    shopify_created_at: shopify?.created_at || null,
    order_items: orderItems,
    raw_row: row.raw,
  };
}

export function inferEarliestDate(rows: ParsedSettlementRow[]): string | null {
  const dates = rows
    .map((row) => row.created_on)
    .filter((date): date is string => Boolean(date))
    .sort();
  return dates[0] ?? null;
}

function sum(values: number[]): number {
  return roundMoney(values.reduce((acc, value) => acc + Number(value || 0), 0));
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}
