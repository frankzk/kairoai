import { getDB } from "@/lib/db";
import { DEFAULT_FINANCE_STORE_ID, FINANCE_STORES } from "./store-config";
import { isC807Guide, normalizeC807Guide } from "./c807";
import { isCargoExpresoGuide, normalizeCargoExpresoGuide } from "./cargo-expreso";
import type { ShipmentTracking } from "./courier-tracking";
import { COLUMNAS_PEDIDO_ICOMFLY, corteIcomflyDe, nombreCliente, type PedidoIcomflyCrudo } from "./icomfly-pedidos";
import type { AtribucionPedido } from "./productividad-despacho";
import { normalizeForzaGuide } from "./forza";
import { planForzaSync, type ForzaOrderGuide, type ForzaTrackedGuide } from "./forza-sync-plan";
import { isDeliveryRecheckDue, planMoovinSync } from "./moovin-sync-plan";
import { normalizeMatchKey } from "./order-matching";
import { montosDeFilaLiquidacion, resumenPorEstado } from "./settlement-columns";
import { tieneDrop } from "./drop";
import { listDropOrdersByGuides } from "./drop-db";
import type { DropOrderRow } from "./drop-pedidos";
import { fuenteDePedido, type Fuente } from "./pedido-fuente";
import {
  deriveWynGroup,
  extractWynGuides,
  isWynGuide,
  isWynIncidentGroup,
  normalizeWynGuide,
  wynEventGroup,
} from "./wyn";

export * from "./finance-types";
import type {
  BoxfulFileControl,
  PayrollStaff,
  BusinessExpense,
  ExpenseType,
  FinanceClaim,
  ForzaTrackingRow,
  IcomflyAgentRecord,
  IcomflyOrderRecord,
  LogisticsImport,
  LogisticsRow,
  MoovinTrackingRow,
  PersistedShopifyOrder,
  ProductCost,
  ProductCostVersion,
  ProfitabilitySummary,
  SettlementImport,
  SettlementRow,
  ShipmentTrackingRow,
  WynTrackingRow,
} from "./finance-types";

export async function listProductCosts(storeId = DEFAULT_FINANCE_STORE_ID): Promise<ProductCost[]> {
  const { data, error } = await getDB()
    .from("product_costs")
    .select("*")
    .eq("store_id", storeId)
    .order("active", { ascending: false })
    .order("sku");
  if (shouldFallbackToLegacyStore(error, storeId)) return listLegacyProductCosts();
  if (error) throw new Error(`listProductCosts: ${error.message}`);
  return (data ?? []) as ProductCost[];
}

export async function listProductCostVersions(
  sku?: string,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<ProductCostVersion[]> {
  let query = getDB()
    .from("product_cost_versions")
    .select("*")
    .eq("store_id", storeId)
    .order("effective_from", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1000);
  if (sku) query = query.eq("sku", sku.trim().toLowerCase());
  const { data, error } = await query;
  if (shouldFallbackToLegacyStore(error, storeId)) return listLegacyProductCostVersions(sku);
  if (error) throw new Error(`listProductCostVersions: ${error.message}`);
  return (data ?? []) as ProductCostVersion[];
}

export async function upsertProductCost(
  input: Partial<ProductCost> & { sku: string },
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<ProductCost> {
  const payload = {
    store_id: storeId,
    sku: input.sku.trim().toLowerCase(),
    product_name: input.product_name?.trim() ?? "",
    unit_cost: Number(input.unit_cost ?? 0),
    packaging_cost: Number(input.packaging_cost ?? 0),
    currency: input.currency ?? "CRC",
    effective_from: input.effective_from ?? new Date().toISOString().slice(0, 10),
    active: input.active ?? true,
    updated_at: new Date().toISOString(),
  };

  // Upsert manual por sku: no depende de una restriccion UNIQUE en la tabla.
  // Algunas instancias se crearon sin ella (la tabla ya existia cuando 0002
  // declaro el UNIQUE), lo que rompia el ON CONFLICT (sku). Buscar-y-actualizar
  // funciona con o sin el indice unico.
  const db = getDB();
  const { data: existing, error: findError } = await db
    .from("product_costs")
    .select("id")
    .eq("store_id", storeId)
    .eq("sku", payload.sku)
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (findError) throw new Error(`upsertProductCost: ${findError.message}`);

  const writer = existing
    ? db
        .from("product_costs")
        .update(payload)
        .eq("id", (existing as { id: number }).id)
    : db.from("product_costs").insert(payload);
  const { data, error } = await writer.select().single();
  if (error) throw new Error(`upsertProductCost: ${error.message}`);

  const { error: versionError } = await getDB()
    .from("product_cost_versions")
    .insert({
      store_id: storeId,
      sku: payload.sku,
      product_name: payload.product_name,
      unit_cost: payload.unit_cost,
      packaging_cost: payload.packaging_cost,
      currency: payload.currency,
      effective_from: payload.effective_from,
    });
  if (versionError) {
    console.warn(`insertProductCostVersion: ${versionError.message}`);
  }

  return data as ProductCost;
}

export async function deleteProductCost(
  id: number,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<void> {
  const { error } = await getDB()
    .from("product_costs")
    .delete()
    .eq("id", id)
    .eq("store_id", storeId);
  if (error) throw new Error(`deleteProductCost: ${error.message}`);
}

export async function listExpenses(
  type?: ExpenseType,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<BusinessExpense[]> {
  let query = getDB()
    .from("business_expenses")
    .select("*")
    .eq("store_id", storeId)
    .order("expense_date", { ascending: false })
    .order("created_at", { ascending: false });
  if (type) query = query.eq("type", type);
  const { data, error } = await query;
  if (shouldFallbackToLegacyStore(error, storeId)) return listLegacyExpenses(type);
  if (error) throw new Error(`listExpenses: ${error.message}`);
  return (data ?? []) as BusinessExpense[];
}

export async function createExpense(
  input: Omit<BusinessExpense, "id" | "created_at" | "updated_at" | "store_id">,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<BusinessExpense> {
  const payload = {
    ...input,
    store_id: storeId,
    amount: Number(input.amount ?? 0),
    currency: input.currency || "CRC",
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await getDB()
    .from("business_expenses")
    .insert(payload)
    .select()
    .single();
  if (error) throw new Error(`createExpense: ${error.message}`);
  return data as BusinessExpense;
}

export async function updateExpense(
  id: number,
  updates: Partial<BusinessExpense>,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<void> {
  const { error } = await getDB()
    .from("business_expenses")
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("store_id", storeId);
  if (error) throw new Error(`updateExpense: ${error.message}`);
}

/** Tipo actual de un gasto de la tienda (null si no existe). */
export async function getExpenseType(id: number, storeId = DEFAULT_FINANCE_STORE_ID): Promise<ExpenseType | null> {
  const { data, error } = await getDB()
    .from("business_expenses")
    .select("type")
    .eq("id", id)
    .eq("store_id", storeId)
    .maybeSingle();
  if (error) throw new Error(`getExpenseType: ${error.message}`);
  return ((data as { type?: ExpenseType } | null)?.type ?? null);
}

export async function deleteExpense(
  id: number,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<void> {
  const { error } = await getDB()
    .from("business_expenses")
    .delete()
    .eq("id", id)
    .eq("store_id", storeId);
  if (error) throw new Error(`deleteExpense: ${error.message}`);
}

export async function listSettlementImports(
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<SettlementImport[]> {
  const { data, error } = await getDB()
    .from("settlement_imports")
    .select("*")
    .eq("store_id", storeId)
    .order("created_at", { ascending: false });
  if (shouldFallbackToLegacyStore(error, storeId)) return listLegacySettlementImports();
  if (error) throw new Error(`listSettlementImports: ${error.message}`);
  return (data ?? []) as SettlementImport[];
}

export async function deleteSettlementImport(
  id: number,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<void> {
  const { error } = await getDB()
    .from("settlement_imports")
    .delete()
    .eq("id", id)
    .eq("store_id", storeId);
  if (error) throw new Error(`deleteSettlementImport: ${error.message}`);
}

/**
 * Recupera los montos de las filas de liquidacion que entraron en 0 porque el
 * Excel traia los titulos nuevos de Boxful (lib/settlement-columns.ts). No hace
 * falta volver a subir el archivo: cada fila guarda su copia del Excel en
 * `raw_row`. Solo toca filas con todo en 0 que tienen la columna "Liquidado";
 * despues recalcula el resumen por estado de las liquidaciones afectadas (el
 * total del archivo no cambia: sale de la hoja Consolidado).
 * Lo corre "Re-emparejar". Devuelve cuantas filas corrigio.
 */
export async function releerMontosDeLiquidaciones(storeId: number): Promise<number> {
  const db = getDB();
  const PAGINA = 500;
  const pendientes: Array<{ id: number; import_id: number; raw_row: Record<string, unknown> | null }> = [];
  for (let from = 0; ; from += PAGINA) {
    const { data, error } = await db
      .from("settlement_rows")
      .select("id, import_id, raw_row")
      .eq("store_id", storeId)
      .eq("amount_to_liquidate", 0)
      .eq("cod_amount", 0)
      .eq("delivery_cost", 0)
      .not("raw_row->>Liquidado", "is", null)
      .order("id", { ascending: true })
      .range(from, from + PAGINA - 1);
    if (error) throw new Error(`releerMontosDeLiquidaciones: ${error.message}`);
    const page = (data ?? []) as typeof pendientes;
    pendientes.push(...page);
    if (page.length < PAGINA) break;
  }

  const imports = new Set<number>();
  let corregidas = 0;
  const LOTE = 25;
  for (let i = 0; i < pendientes.length; i += LOTE) {
    await Promise.all(
      pendientes.slice(i, i + LOTE).map(async (fila) => {
        const montos = montosDeFilaLiquidacion(fila.raw_row ?? {});
        const { service_type, ...dinero } = montos;
        // Una fila que de verdad vale 0 se deja como esta.
        if (!Object.values(dinero).some((n) => n !== 0)) return;
        const { error } = await db
          .from("settlement_rows")
          .update({ ...dinero, ...(service_type ? { service_type } : {}) })
          .eq("id", fila.id)
          .eq("store_id", storeId);
        if (error) throw new Error(`releerMontosDeLiquidaciones: ${error.message}`);
        imports.add(fila.import_id);
        corregidas += 1;
      })
    );
  }

  for (const importId of Array.from(imports)) {
    const { data, error } = await db
      .from("settlement_rows")
      .select("settlement_status, amount_to_liquidate")
      .eq("store_id", storeId)
      .eq("import_id", importId)
      .range(0, 9999);
    if (error) throw new Error(`releerMontosDeLiquidaciones: ${error.message}`);
    const status_summary = resumenPorEstado(
      (data ?? []) as Array<{ settlement_status: string; amount_to_liquidate: number }>
    );
    const upd = await db
      .from("settlement_imports")
      .update({ status_summary })
      .eq("id", importId)
      .eq("store_id", storeId);
    if (upd.error) throw new Error(`releerMontosDeLiquidaciones: ${upd.error.message}`);
  }
  return corregidas;
}

/**
 * Corrige la fecha de corte de una liquidacion ya importada (se escribe a mano
 * al subir el Excel y se puede teclear mal). Mueve tambien la etiqueta
 * "Corte AAAA-MM-DD" si era la automatica, y la fecha del control de archivos
 * de Boxful, que es un extra: si falla, la liquidacion ya quedo corregida.
 * Devuelve null si la liquidacion no es de esa tienda.
 */
export async function updateSettlementImportCutoff(
  id: number,
  storeId: number,
  periodEnd: string
): Promise<SettlementImport | null> {
  const db = getDB();
  const actual = await db
    .from("settlement_imports")
    .select("period_label")
    .eq("id", id)
    .eq("store_id", storeId)
    .maybeSingle();
  if (actual.error) throw new Error(`updateSettlementImportCutoff: ${actual.error.message}`);
  if (!actual.data) return null;
  const label = String((actual.data as { period_label?: string | null }).period_label ?? "");
  const cambios: { period_end: string; period_label?: string } = { period_end: periodEnd };
  if (!label || /^Corte \d{4}-\d{2}-\d{2}$/.test(label)) cambios.period_label = `Corte ${periodEnd}`;

  const { data, error } = await db
    .from("settlement_imports")
    .update(cambios)
    .eq("id", id)
    .eq("store_id", storeId)
    .select()
    .maybeSingle();
  if (error) throw new Error(`updateSettlementImportCutoff: ${error.message}`);
  if (!data) return null;

  const control = await db
    .from("boxful_file_controls")
    .update({ cutoff_date: periodEnd, updated_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .eq("import_id", id)
    .eq("file_type", "liquidacion");
  if (control.error) console.warn("[updateSettlementImportCutoff] control de archivos:", control.error.message);
  return data as SettlementImport;
}

/**
 * Lo que se conoce al importar el Excel. Los campos del cobro (received_usd,
 * reference_rate, receipt_path...) NO van aca: se llenan despues, cuando la
 * plata efectivamente entra a Mercury. Ver 0035_settlement_receipts.sql.
 */
export type NewSettlementImport = Omit<
  SettlementImport,
  | "id"
  | "created_at"
  | "store_id"
  | "received_usd"
  | "received_at"
  | "reference_rate"
  | "receipt_path"
  | "received_note"
  | "received_by"
  | "received_recorded_at"
>;

export async function createSettlementImport(
  input: NewSettlementImport,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<SettlementImport> {
  const { data, error } = await getDB()
    .from("settlement_imports")
    .insert({ ...input, store_id: storeId })
    .select()
    .single();
  if (error) throw new Error(`createSettlementImport: ${error.message}`);
  return data as SettlementImport;
}

export async function insertSettlementRows(
  rows: Omit<SettlementRow, "id" | "created_at">[]
): Promise<void> {
  if (!rows.length) return;
  const { error } = await getDB().from("settlement_rows").insert(rows);
  if (error) throw new Error(`insertSettlementRows: ${error.message}`);
}

// Re-emparejado: actualiza filas existentes por id. Se omite raw_row del payload
// a proposito (columna con DEFAULT '{}') para no pisar el original guardado al
// importar; el upsert solo toca las columnas presentes en cada fila.
export async function upsertSettlementRows(rows: SettlementRow[]): Promise<void> {
  if (!rows.length) return;
  const { error } = await getDB()
    .from("settlement_rows")
    .upsert(rows, { onConflict: "id" });
  if (error) throw new Error(`upsertSettlementRows: ${error.message}`);
}

// Actualiza campos puntuales de una fila de liquidacion (match manual) y
// devuelve la fila resultante. Acotado por store_id (aislamiento).
export async function updateSettlementRowFields(
  storeId: number,
  rowId: number,
  fields: Partial<SettlementRow>
): Promise<SettlementRow | null> {
  const { data, error } = await getDB()
    .from("settlement_rows")
    .update(fields)
    .eq("id", rowId)
    .eq("store_id", storeId)
    .select(SETTLEMENT_ROW_COLUMNS_BASE)
    .maybeSingle();
  if (error) throw new Error(`updateSettlementRowFields: ${error.message}`);
  return (data as SettlementRow | null) ?? null;
}

export async function updateSettlementImportMatchCounts(
  id: number,
  storeId: number,
  matchedRows: number,
  unmatchedRows: number
): Promise<void> {
  const { error } = await getDB()
    .from("settlement_imports")
    .update({ matched_rows: matchedRows, unmatched_rows: unmatchedRows })
    .eq("id", id)
    .eq("store_id", storeId);
  if (error) throw new Error(`updateSettlementImportMatchCounts: ${error.message}`);
}

const SETTLEMENT_ROW_COLUMNS_BASE =
  "id, store_id, import_id, guide_number, order_name, store_order_number, customer_name, customer_phone, created_on, courier, service_type, cod_amount, cod_commission, card_commission, delivery_cost, pick_pack_cost, packaging_cost, amount_to_liquidate, settlement_status, internal_status, match_status, shopify_order_id, shopify_order_name, shopify_financial_status, shopify_fulfillment_status, shopify_total, shopify_created_at, order_items, manual_match, created_at";
// first_name/last_name requieren la migracion 0005; si falta, se reintenta
// sin ellas.
let settlementNameColumnsMissing = false;
const LEGACY_SETTLEMENT_ROW_COLUMNS =
  "id, import_id, guide_number, order_name, store_order_number, customer_name, customer_phone, created_on, courier, service_type, cod_amount, cod_commission, card_commission, delivery_cost, pick_pack_cost, packaging_cost, amount_to_liquidate, settlement_status, internal_status, match_status, shopify_order_id, shopify_order_name, shopify_financial_status, shopify_fulfillment_status, shopify_total, shopify_created_at, order_items, created_at";

/**
 * Tope de filas de liquidación y de logística que se leen por tienda. Era
 * 20 000: el 09/12/2026 Costa Rica llegó a 20 550 filas de liquidación y las
 * 550 más viejas quedaban fuera (de «Liquidación CR.xlsx», 1119 filas, solo se
 * veían 573 y sus pedidos seguían «Sin liquidación»). Honduras ya tiene 17 177
 * de logística.
 */
export const MAX_FILAS_POR_TABLA = 100_000;

export async function listSettlementRows(
  importId?: number,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<SettlementRow[]> {
  // PostgREST recorta cada respuesta a max-rows (1000 en Supabase por
  // defecto); se pagina con range(). La primera pagina va en serie (detecta
  // columnas faltantes / fallback legacy) y el resto va en lotes concurrentes
  // para no encadenar hasta 20 viajes a Supabase en una sola carga.
  const pageSize = 1000;
  const concurrency = 5;
  const maxRows = MAX_FILAS_POR_TABLA;
  const fetchPage = (from: number, withNames: boolean) => {
    let query = getDB()
      .from("settlement_rows")
      .select(withNames ? `${SETTLEMENT_ROW_COLUMNS_BASE}, first_name, last_name` : SETTLEMENT_ROW_COLUMNS_BASE)
      .eq("store_id", storeId)
      .order("created_on", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, from + pageSize - 1);
    if (importId) query = query.eq("import_id", importId);
    return query;
  };

  let first = await fetchPage(0, !settlementNameColumnsMissing);
  if (shouldFallbackToLegacyStore(first.error, storeId)) return listLegacySettlementRows(importId);
  if (first.error && !settlementNameColumnsMissing && isMissingColumnError(first.error.message)) {
    settlementNameColumnsMissing = true;
    first = await fetchPage(0, false);
  }
  if (shouldFallbackToLegacyStore(first.error, storeId)) return listLegacySettlementRows(importId);
  if (first.error) throw new Error(`listSettlementRows: ${first.error.message}`);

  const withNames = !settlementNameColumnsMissing;
  const all: SettlementRow[] = [...((first.data ?? []) as unknown as SettlementRow[])];
  let done = (first.data?.length ?? 0) < pageSize;

  for (let base = pageSize; base < maxRows && !done; base += pageSize * concurrency) {
    const froms: number[] = [];
    for (let i = 0; i < concurrency; i++) {
      const from = base + i * pageSize;
      if (from >= maxRows) break;
      froms.push(from);
    }
    const results = await Promise.all(froms.map((from) => fetchPage(from, withNames)));
    for (const { data, error } of results) {
      if (error) throw new Error(`listSettlementRows: ${error.message}`);
      const page = (data ?? []) as unknown as SettlementRow[];
      all.push(...page);
      if (page.length < pageSize) done = true;
    }
  }
  return all;
}

export async function listLogisticsImports(
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<LogisticsImport[]> {
  const { data, error } = await getDB()
    .from("logistics_imports")
    .select("*")
    .eq("store_id", storeId)
    .order("created_at", { ascending: false });
  if (shouldFallbackToLegacyStore(error, storeId)) return listLegacyLogisticsImports();
  if (error) throw new Error(`listLogisticsImports: ${error.message}`);
  return (data ?? []) as LogisticsImport[];
}

export async function createLogisticsImport(
  input: Omit<LogisticsImport, "id" | "created_at" | "store_id">,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<LogisticsImport> {
  const { data, error } = await getDB()
    .from("logistics_imports")
    .insert({ ...input, store_id: storeId })
    .select()
    .single();
  if (error) throw new Error(`createLogisticsImport: ${error.message}`);
  return data as LogisticsImport;
}

export async function deleteLogisticsImport(
  id: number,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<void> {
  const { error } = await getDB()
    .from("logistics_imports")
    .delete()
    .eq("id", id)
    .eq("store_id", storeId);
  if (error) throw new Error(`deleteLogisticsImport: ${error.message}`);
}

export async function insertLogisticsRows(
  rows: Omit<LogisticsRow, "id" | "created_at">[]
): Promise<void> {
  if (!rows.length) return;
  const { error } = await getDB().from("logistics_rows").insert(rows);
  if (error) throw new Error(`insertLogisticsRows: ${error.message}`);
}

// Re-emparejado: ver nota en upsertSettlementRows. raw_row se omite a proposito.
export async function upsertLogisticsRows(rows: LogisticsRow[]): Promise<void> {
  if (!rows.length) return;
  const { error } = await getDB()
    .from("logistics_rows")
    .upsert(rows, { onConflict: "id" });
  if (error) throw new Error(`upsertLogisticsRows: ${error.message}`);
}

export async function updateLogisticsImportMatchCounts(
  id: number,
  storeId: number,
  matchedRows: number,
  unmatchedRows: number
): Promise<void> {
  const { error } = await getDB()
    .from("logistics_imports")
    .update({ matched_rows: matchedRows, unmatched_rows: unmatchedRows })
    .eq("id", id)
    .eq("store_id", storeId);
  if (error) throw new Error(`updateLogisticsImportMatchCounts: ${error.message}`);
}

const LOGISTICS_ROW_COLUMNS_BASE =
  "id, store_id, import_id, guide_number, order_name, store_order_number, customer_name, customer_phone, created_on, courier, boxful_status, internal_status, match_status, service_type, cod_amount, cod_commission, delivery_cost, total_cost, liquidated_on, finalized_on, label_url, package_items, shopify_order_id, shopify_order_name, shopify_order_number, shopify_financial_status, shopify_fulfillment_status, shopify_cancelled_at, shopify_total, shopify_created_at, created_at";
// Variante liviana para la descarga masiva del cliente: sin package_items (el
// array mas pesado) para que cada pagina sea chica y no se corte la carga; las
// filas con match toman los items del pedido de Shopify igual.
const LOGISTICS_ROW_COLUMNS_SLIM =
  "id, store_id, import_id, guide_number, order_name, store_order_number, customer_name, customer_phone, created_on, courier, boxful_status, internal_status, match_status, service_type, cod_amount, cod_commission, delivery_cost, total_cost, liquidated_on, finalized_on, label_url, shopify_order_id, shopify_order_name, shopify_order_number, shopify_financial_status, shopify_fulfillment_status, shopify_cancelled_at, shopify_total, shopify_created_at, created_at";
let logisticsNameColumnsMissing = false;
const LEGACY_LOGISTICS_ROW_COLUMNS =
  "id, import_id, guide_number, order_name, store_order_number, customer_name, customer_phone, created_on, courier, boxful_status, internal_status, match_status, service_type, cod_amount, cod_commission, delivery_cost, total_cost, liquidated_on, finalized_on, label_url, package_items, shopify_order_id, shopify_order_name, shopify_order_number, shopify_financial_status, shopify_fulfillment_status, shopify_cancelled_at, shopify_total, shopify_created_at, created_at";

export async function listLogisticsRows(
  importId?: number,
  storeId = DEFAULT_FINANCE_STORE_ID,
  options: { slim?: boolean } = {}
): Promise<LogisticsRow[]> {
  // PostgREST recorta cada respuesta a max-rows (1000); se pagina con range().
  // La primera pagina va en serie (detecta columnas faltantes / fallback legacy)
  // y el resto en lotes concurrentes para no encadenar viajes a Supabase.
  const pageSize = 1000;
  const concurrency = 5;
  const maxRows = MAX_FILAS_POR_TABLA;
  const baseColumns = options.slim ? LOGISTICS_ROW_COLUMNS_SLIM : LOGISTICS_ROW_COLUMNS_BASE;
  const fetchPage = (from: number, withNames: boolean) => {
    let query = getDB()
      .from("logistics_rows")
      .select(withNames ? `${baseColumns}, first_name, last_name` : baseColumns)
      .eq("store_id", storeId)
      .order("created_on", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, from + pageSize - 1);
    if (importId) query = query.eq("import_id", importId);
    return query;
  };

  let first = await fetchPage(0, !logisticsNameColumnsMissing);
  if (shouldFallbackToLegacyStore(first.error, storeId)) return listLegacyLogisticsRows(importId);
  if (first.error && !logisticsNameColumnsMissing && isMissingColumnError(first.error.message)) {
    logisticsNameColumnsMissing = true;
    first = await fetchPage(0, false);
  }
  if (shouldFallbackToLegacyStore(first.error, storeId)) return listLegacyLogisticsRows(importId);
  if (first.error) throw new Error(`listLogisticsRows: ${first.error.message}`);

  const withNames = !logisticsNameColumnsMissing;
  const all: LogisticsRow[] = [...((first.data ?? []) as unknown as LogisticsRow[])];
  let done = (first.data?.length ?? 0) < pageSize;

  for (let base = pageSize; base < maxRows && !done; base += pageSize * concurrency) {
    const froms: number[] = [];
    for (let i = 0; i < concurrency; i++) {
      const from = base + i * pageSize;
      if (from >= maxRows) break;
      froms.push(from);
    }
    const results = await Promise.all(froms.map((from) => fetchPage(from, withNames)));
    for (const { data, error } of results) {
      if (error) throw new Error(`listLogisticsRows: ${error.message}`);
      const page = (data ?? []) as unknown as LogisticsRow[];
      all.push(...page);
      if (page.length < pageSize) done = true;
    }
  }
  return all;
}

export async function listLogisticsRowsPage(
  options: {
    importId?: number;
    storeId?: number;
    limit?: number;
    offset?: number;
    slim?: boolean;
  } = {}
): Promise<{ rows: LogisticsRow[]; hasMore: boolean; nextOffset: number | null }> {
  const importId = options.importId;
  const storeId = options.storeId ?? DEFAULT_FINANCE_STORE_ID;
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 1000), 1), 1000);
  const offset = Math.max(Math.floor(options.offset ?? 0), 0);
  const baseColumns = options.slim ? LOGISTICS_ROW_COLUMNS_SLIM : LOGISTICS_ROW_COLUMNS_BASE;

  const fetchPage = (withNames: boolean) => {
    let query = getDB()
      .from("logistics_rows")
      .select(withNames ? `${baseColumns}, first_name, last_name` : baseColumns)
      .eq("store_id", storeId)
      .order("created_on", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit);
    if (importId) query = query.eq("import_id", importId);
    return query;
  };

  let { data, error } = await fetchPage(!logisticsNameColumnsMissing);
  if (shouldFallbackToLegacyStore(error, storeId)) {
    const rows = (await listLegacyLogisticsRows(importId)).slice(offset, offset + limit);
    return {
      rows,
      hasMore: rows.length === limit,
      nextOffset: rows.length === limit ? offset + limit : null,
    };
  }
  if (error && !logisticsNameColumnsMissing && isMissingColumnError(error.message)) {
    logisticsNameColumnsMissing = true;
    ({ data, error } = await fetchPage(false));
  }
  if (shouldFallbackToLegacyStore(error, storeId)) {
    const rows = (await listLegacyLogisticsRows(importId)).slice(offset, offset + limit);
    return {
      rows,
      hasMore: rows.length === limit,
      nextOffset: rows.length === limit ? offset + limit : null,
    };
  }
  if (error) throw new Error(`listLogisticsRowsPage: ${error.message}`);

  const page = (data ?? []) as unknown as LogisticsRow[];
  const rows = page.slice(0, limit);
  const hasMore = page.length > limit;
  return {
    rows,
    hasMore,
    nextOffset: hasMore ? offset + limit : null,
  };
}

// Sin raw_order completo: las lineas y notas se resuelven aca para que la
// respuesta con miles de pedidos no se dispare de tamano.
// Camino rapido: columnas planas (requiere la migracion 0003). Extraer campos
// de raw_order detoastea el JSONB completo por fila y revienta el statement
// timeout de Postgres con 10k+ pedidos, asi que solo se usa como fallback
// mientras la migracion no este aplicada.
// Tier 0: columnas planas con nombre/apellido (requiere migraciones 0003 y 0005).
const PERSISTED_NAMES_BASE =
  "id, store_id, shopify_order_id, order_number, name, customer_name, first_name, last_name, phone, email, financial_status, fulfillment_status, cancelled_at, total_price, currency, line_items, shopify_created_at, shopify_updated_at, synced_at, note, note_attributes";

// Tier 0: todo plano, incluye tracking del fulfillment (requiere 0007).
const PERSISTED_ORDER_SUMMARY_COLUMNS_FAST = `${PERSISTED_NAMES_BASE}, tracking_number, tracking_company`;

// Tier 1: nombres pero sin tracking (0005 si, 0007 no). Sigue siendo rapido.
const PERSISTED_ORDER_SUMMARY_COLUMNS_NAMES = PERSISTED_NAMES_BASE;

// Tier 2: nota plana sin nombres ni tracking (0003 si, 0005 no).
const PERSISTED_ORDER_SUMMARY_COLUMNS_NOTE_ONLY =
  "id, store_id, shopify_order_id, order_number, name, customer_name, phone, email, financial_status, fulfillment_status, cancelled_at, total_price, currency, line_items, shopify_created_at, shopify_updated_at, synced_at, note, note_attributes";

// Tier 3: extraccion de raw_order (pre-0003). Lento; solo como ultimo recurso.
const PERSISTED_ORDER_SUMMARY_COLUMNS_LEGACY =
  "id, store_id, shopify_order_id, order_number, name, customer_name, first_name:raw_order->'customer'->>first_name, last_name:raw_order->'customer'->>last_name, phone, email, financial_status, fulfillment_status, cancelled_at, total_price, currency, line_items, shopify_created_at, shopify_updated_at, synced_at, note:raw_order->>note, note_attributes:raw_order->note_attributes, raw_line_items:raw_order->line_items";

const PERSISTED_TIERS = [
  PERSISTED_ORDER_SUMMARY_COLUMNS_FAST,
  PERSISTED_ORDER_SUMMARY_COLUMNS_NAMES,
  PERSISTED_ORDER_SUMMARY_COLUMNS_NOTE_ONLY,
  PERSISTED_ORDER_SUMMARY_COLUMNS_LEGACY,
];
let persistedTier = 0;

function isMissingColumnError(message: string): boolean {
  return /does not exist|42703/.test(message);
}

function isMissingRelationError(message: string): boolean {
  return /relation .* does not exist|42P01|schema cache/i.test(message);
}
const LEGACY_PERSISTED_ORDER_SUMMARY_COLUMNS =
  "id, shopify_order_id, order_number, name, customer_name, phone, email, financial_status, fulfillment_status, cancelled_at, total_price, currency, line_items, shopify_created_at, shopify_updated_at, synced_at, note:raw_order->>note, note_attributes:raw_order->note_attributes, raw_line_items:raw_order->line_items";

export interface PersistedShopifyOrderSummary
  extends Omit<PersistedShopifyOrder, "raw_order"> {
  note: string;
  note_attributes: Array<{ name?: string | null; value?: string | null }>;
}

/**
 * Lectura completa de shopify_orders guardada en memoria (25/11/2026).
 *
 * POR QUE: Shopify cerro el 28/10/2026 y la tabla no cambia desde el 04/11
 * (su unica escritura es la sincronizacion con Shopify, que responde
 * "Unavailable Shop"). Aun asi, el armado del dataset de Gestion y el cruce de
 * Novedades la releian ENTERA cada vez: ~2.000 lecturas de 1.000 filas en las
 * 3 horas antes de que la base (tamano Small) dejara de responder 2 h 20 min.
 * Ahora cada servidor la lee una vez cada 6 horas. upsertPersistedShopifyOrders
 * la invalida si alguna vez se vuelve a escribir.
 */
const SHOPIFY_FULL_READ_TTL_MS = 6 * 60 * 60 * 1000;
const shopifyFullReads = new Map<string, { at: number; rows: Promise<PersistedShopifyOrderSummary[]> }>();

/** Para pruebas y para cuando se escribe en shopify_orders. */
export function clearPersistedShopifyOrdersCache(): void {
  shopifyFullReads.clear();
}

export async function listPersistedShopifyOrders(
  limit = 1000,
  offset = 0,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<PersistedShopifyOrderSummary[]> {
  // Solo la lectura completa desde el principio (dataset y Novedades); las
  // paginas sueltas del GET de shopify-sync van directo.
  if (offset > 0 || limit < 5000) return readPersistedShopifyOrders(limit, offset, storeId);
  const key = `${storeId}:${limit}`;
  const cached = shopifyFullReads.get(key);
  if (cached && Date.now() - cached.at < SHOPIFY_FULL_READ_TTL_MS) return cached.rows;
  const rows = readPersistedShopifyOrders(limit, offset, storeId);
  shopifyFullReads.set(key, { at: Date.now(), rows });
  // Una lectura que fallo no se guarda: la proxima vuelve a intentar.
  rows.catch(() => {
    if (shopifyFullReads.get(key)?.rows === rows) shopifyFullReads.delete(key);
  });
  return rows;
}

async function readPersistedShopifyOrders(
  limit: number,
  offset: number,
  storeId: number
): Promise<PersistedShopifyOrderSummary[]> {
  type RawSummary = PersistedShopifyOrderSummary & {
    raw_line_items: Array<Record<string, unknown>> | null;
  };
  // PostgREST recorta cada respuesta a max-rows (1000 en Supabase por
  // defecto); se piden bloques de ese tamano hasta el limite pedido.
  const pageSize = 1000;
  const rows: RawSummary[] = [];
  const safeLimit = Math.max(Math.floor(limit), 0);
  const safeOffset = Math.max(Math.floor(offset), 0);
  // Lectura desde el principio (offset 0): paginacion por keyset sobre el id
  // (PK). Es el camino del rebuild del dataset (hasta 20k filas) y de la
  // cobertura. Un OFFSET profundo obliga a Postgres a reordenar toda la tabla
  // (arrastrando el JSONB de cada fila) y descartar miles de filas por pagina,
  // lo que reventaba el statement timeout -> FUNCTION_INVOCATION_TIMEOUT en
  // /api/finance/orders con la cache fria. El consumidor reordena por fecha, asi
  // que ordenar por id alcanza. Para offset>0 (uso puntual y acotado del GET de
  // shopify-sync) se mantiene range().
  const useKeyset = safeOffset === 0;
  let lastId: number | null = null;
  for (let fetched = 0; fetched < safeLimit; fetched += pageSize) {
    const batchSize = Math.min(pageSize, safeLimit - fetched);
    const fetchPage = (columns: string) => {
      let query = getDB().from("shopify_orders").select(columns).eq("store_id", storeId);
      if (useKeyset) {
        query = query.order("id", { ascending: false }).limit(batchSize);
        if (lastId !== null) query = query.lt("id", lastId);
      } else {
        const from = safeOffset + fetched;
        const to = safeOffset + Math.min(fetched + pageSize, safeLimit) - 1;
        query = query
          .order("shopify_created_at", { ascending: false, nullsFirst: false })
          .order("id", { ascending: false })
          .range(from, to);
      }
      return query;
    };

    let result = await fetchPage(PERSISTED_TIERS[persistedTier]);
    if (shouldFallbackToLegacyStore(result.error, storeId)) {
      return listLegacyPersistedShopifyOrders(limit, offset);
    }
    // Si falta una columna de una migracion no aplicada, baja al siguiente
    // tier (sigue siendo rapido hasta el ultimo, que ya extrae de raw_order).
    while (result.error && isMissingColumnError(result.error.message) && persistedTier < PERSISTED_TIERS.length - 1) {
      persistedTier += 1;
      result = await fetchPage(PERSISTED_TIERS[persistedTier]);
      if (shouldFallbackToLegacyStore(result.error, storeId)) {
        return listLegacyPersistedShopifyOrders(limit, offset);
      }
    }
    if (result.error) throw new Error(`listPersistedShopifyOrders: ${result.error.message}`);
    const page = (result.data ?? []) as unknown as RawSummary[];
    if (!page.length) break;
    rows.push(...page);
    lastId = Number((page[page.length - 1] as unknown as { id: number }).id);
    if (page.length < batchSize) break;
  }
  return rows.map(({ raw_line_items, ...order }) => ({
    ...order,
    note: order.note ?? "",
    note_attributes: order.note_attributes ?? [],
    // Filas sincronizadas antes de que existiera la columna line_items la
    // tienen vacia; el pedido crudo siempre trae las lineas.
    line_items: order.line_items?.length
      ? order.line_items
      : (raw_line_items ?? []).map((item) => ({
          sku: String(item.sku ?? ""),
          title: String(item.title ?? ""),
          quantity: Number(item.quantity ?? 0),
          price: Number(item.price ?? 0),
        })),
  }));
}

export interface PersistedShopifyCoverage {
  count: number;
  oldest: string | null;
  newest: string | null;
}

export async function getPersistedShopifyCoverage(
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<PersistedShopifyCoverage> {
  const db = getDB();
  const [countRes, oldestRes, newestRes] = await Promise.all([
    db.from("shopify_orders").select("id", { count: "estimated", head: true }).eq("store_id", storeId),
    db
      .from("shopify_orders")
      .select("shopify_created_at")
      .eq("store_id", storeId)
      .not("shopify_created_at", "is", null)
      .order("shopify_created_at", { ascending: true })
      .limit(1),
    db
      .from("shopify_orders")
      .select("shopify_created_at")
      .eq("store_id", storeId)
      .not("shopify_created_at", "is", null)
      .order("shopify_created_at", { ascending: false })
      .limit(1),
  ]);
  if (shouldFallbackToLegacyStore(countRes.error, storeId)) return getLegacyPersistedShopifyCoverage();
  if (countRes.error) throw new Error(`getPersistedShopifyCoverage: ${countRes.error.message}`);
  return {
    count: countRes.count ?? 0,
    oldest: (oldestRes.data?.[0]?.shopify_created_at as string | undefined) ?? null,
    newest: (newestRes.data?.[0]?.shopify_created_at as string | undefined) ?? null,
  };
}

export interface StuckShopifyOrderRef {
  id: number;
  shopify_order_id: string;
  name: string;
}

// Pedidos "en limbo": siguen como Pendiente en Kairo (financial_status=pending,
// sin anular, sin fulfillment ni guia). Si en Shopify ya se anularon, el refresh
// incremental por updated_at nunca los vuelve a traer una vez pasada la ventana,
// asi que quedan congelados en "no anulado". Este listado alimenta un re-chequeo
// puntual por id contra Shopify (status=any) para traer la verdad actual.
export async function listStuckShopifyOrderIds(
  storeId = DEFAULT_FINANCE_STORE_ID,
  opts: { limit?: number; minAgeDays?: number } = {}
): Promise<StuckShopifyOrderRef[]> {
  const cap = Math.max(1, Math.min(Math.floor(opts.limit ?? 5000), 20000));
  const minAgeDays = Math.max(0, opts.minAgeDays ?? 0);
  const createdBefore =
    minAgeDays > 0
      ? new Date(Date.now() - minAgeDays * 24 * 60 * 60 * 1000).toISOString()
      : null;
  const pageSize = 1000;
  const refs: StuckShopifyOrderRef[] = [];
  let lastId: number | null = null;
  while (refs.length < cap) {
    const batchSize = Math.min(pageSize, cap - refs.length);
    let query = getDB()
      .from("shopify_orders")
      .select("id, shopify_order_id, name")
      .eq("store_id", storeId)
      .eq("financial_status", "pending")
      .is("cancelled_at", null)
      // Sin fulfillment y sin guia de tracking (vacio o null en ambos).
      .or("fulfillment_status.is.null,fulfillment_status.eq.")
      .or("tracking_number.is.null,tracking_number.eq.")
      .order("id", { ascending: false })
      .limit(batchSize);
    if (lastId !== null) query = query.lt("id", lastId);
    if (createdBefore) query = query.lt("shopify_created_at", createdBefore);
    const { data, error } = await query;
    if (error) throw new Error(`listStuckShopifyOrderIds: ${error.message}`);
    const page = (data ?? []) as StuckShopifyOrderRef[];
    if (!page.length) break;
    for (const row of page) {
      if (row.shopify_order_id) refs.push(row);
    }
    lastId = Number(page[page.length - 1].id);
    if (page.length < batchSize) break;
  }
  return refs;
}

export async function upsertPersistedShopifyOrders(
  orders: Omit<PersistedShopifyOrder, "id" | "synced_at" | "store_id">[],
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<void> {
  if (!orders.length) return;
  clearPersistedShopifyOrdersCache();
  const payload = orders.map((order) => ({
    ...order,
    store_id: storeId,
    synced_at: new Date().toISOString(),
  }));
  let { error } = await getDB()
    .from("shopify_orders")
    .upsert(payload, { onConflict: "store_id,shopify_order_id" });
  if (error && isMissingColumnError(error.message)) {
    // Migraciones 0003/0005 no aplicadas aun: quita las columnas opcionales
    // (note/note_attributes/first_name/last_name) y reintenta.
    const legacyPayload = payload.map(
      ({
        note: _note,
        note_attributes: _attrs,
        first_name: _fn,
        last_name: _ln,
        tracking_number: _tn,
        tracking_company: _tc,
        ...rest
      }) => rest
    );
    ({ error } = await getDB()
      .from("shopify_orders")
      .upsert(legacyPayload, { onConflict: "store_id,shopify_order_id" }));
  }
  if (error) throw new Error(`upsertPersistedShopifyOrders: ${error.message}`);
}

export async function listFinanceClaims(
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<FinanceClaim[]> {
  const { data, error } = await getDB()
    .from("finance_claims")
    .select("*")
    .eq("store_id", storeId)
    .order("updated_at", { ascending: false });
  if (shouldFallbackToLegacyStore(error, storeId)) return listLegacyFinanceClaims();
  if (error) throw new Error(`listFinanceClaims: ${error.message}`);
  return (data ?? []) as FinanceClaim[];
}

export async function upsertFinanceClaim(
  input: Partial<FinanceClaim> & { anomaly_key: string },
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<FinanceClaim> {
  const payload = {
    store_id: storeId,
    anomaly_key: input.anomaly_key,
    order_name: input.order_name ?? "",
    guide_number: input.guide_number ?? "",
    type: input.type ?? "",
    status: input.status ?? "pendiente",
    amount: Number(input.amount ?? 0),
    source_file: input.source_file ?? "",
    notes: input.notes ?? "",
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await getDB()
    .from("finance_claims")
    .upsert(payload, { onConflict: "store_id,anomaly_key" })
    .select()
    .single();
  if (error) throw new Error(`upsertFinanceClaim: ${error.message}`);
  return data as FinanceClaim;
}

export async function listBoxfulFileControls(
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<BoxfulFileControl[]> {
  const { data, error } = await getDB()
    .from("boxful_file_controls")
    .select("*")
    .eq("store_id", storeId)
    .order("cutoff_date", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (shouldFallbackToLegacyStore(error, storeId)) return listLegacyBoxfulFileControls();
  if (error) throw new Error(`listBoxfulFileControls: ${error.message}`);
  return (data ?? []) as BoxfulFileControl[];
}

export async function upsertBoxfulFileControl(
  input: Partial<BoxfulFileControl> & { file_name: string; file_type: "logistica" | "liquidacion" },
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<BoxfulFileControl> {
  const payload = {
    store_id: storeId,
    file_name: input.file_name,
    file_type: input.file_type,
    cutoff_date: input.cutoff_date ?? null,
    status: input.status ?? "importado",
    import_id: input.import_id ?? null,
    notes: input.notes ?? "",
    imported_at: input.imported_at ?? null,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await getDB()
    .from("boxful_file_controls")
    .upsert(payload, { onConflict: "store_id,file_name,file_type" })
    .select()
    .single();
  if (error) throw new Error(`upsertBoxfulFileControl: ${error.message}`);
  return data as BoxfulFileControl;
}

export async function getProfitabilitySummary(
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<ProfitabilitySummary> {
  const [rows, costs, expenses] = await Promise.all([
    listSettlementRows(undefined, storeId),
    listProductCosts(storeId),
    listExpenses(undefined, storeId),
  ]);

  const costBySku = new Map<string, ProductCost>();
  for (const cost of costs.filter((item) => item.active)) {
    costBySku.set(cost.sku.toLowerCase(), cost);
    const titleKey = getProductCostKey({ title: cost.product_name });
    if (titleKey && !costBySku.has(titleKey)) costBySku.set(titleKey, cost);
  }
  const missingCostSkus = new Set<string>();

  const codCollected = sum(rows.map((row) => row.cod_amount));
  const codCommission = sum(rows.map((row) => row.cod_commission));
  const cardCommission = sum(rows.map((row) => row.card_commission));
  const deliveryCost = sum(rows.map((row) => row.delivery_cost));
  const pickPackCost = sum(rows.map((row) => row.pick_pack_cost));
  const settlementPackagingCost = sum(rows.map((row) => row.packaging_cost));
  const settlementChargedCosts =
    codCommission + deliveryCost + pickPackCost + settlementPackagingCost;
  const settlementTotal = sum(rows.map((row) => row.amount_to_liquidate));
  let productCosts = 0;

  for (const row of rows) {
    if (row.internal_status !== "delivered") continue;
    for (const item of row.order_items ?? []) {
      const costKey = getProductCostKey(item);
      if (!costKey) continue;
      const cost = costBySku.get(costKey);
      if (!cost) {
        missingCostSkus.add(costKey);
        continue;
      }
      productCosts += (cost.unit_cost + cost.packaging_cost) * Number(item.quantity || 0);
    }
  }

  const ads = sum(expenses.filter((e) => e.type === "ads").map((e) => e.amount));
  const payroll = sum(expenses.filter((e) => e.type === "payroll").map((e) => e.amount));
  const misc = sum(expenses.filter((e) => e.type === "misc").map((e) => e.amount));

  return {
    cod_collected: roundMoney(codCollected),
    cod_commission: roundMoney(codCommission),
    card_commission: roundMoney(cardCommission),
    delivery_cost: roundMoney(deliveryCost),
    pick_pack_cost: roundMoney(pickPackCost),
    settlement_packaging_cost: roundMoney(settlementPackagingCost),
    settlement_charged_costs: roundMoney(settlementChargedCosts),
    settlement_total: roundMoney(settlementTotal),
    product_costs: roundMoney(productCosts),
    ads: roundMoney(ads),
    payroll: roundMoney(payroll),
    misc: roundMoney(misc),
    net_profit: roundMoney(settlementTotal - productCosts - ads - payroll - misc),
    delivered_orders: rows.filter((r) => r.internal_status === "delivered").length,
    not_delivered_orders: rows.filter((r) => r.internal_status === "not_delivered" || r.internal_status === "returned").length,
    unmatched_orders: rows.filter((r) => r.match_status === "unmatched").length,
    matched_orders: rows.filter((r) => r.match_status === "matched").length,
    missing_cost_skus: Array.from(missingCostSkus).slice(0, 100),
  };
}

function sum(values: number[]): number {
  return values.reduce((acc, value) => acc + Number(value || 0), 0);
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function getProductCostKey(item: { sku?: string | null; title?: string | null }): string {
  const sku = String(item.sku || "").trim().toLowerCase();
  if (sku) return sku;

  const cleanTitle = String(item.title || "")
    .replace(/^\s*\d+\s*x\s*/i, "")
    .trim();
  if (!cleanTitle || cleanTitle === "Producto sin registrar") return "";

  const slug = cleanTitle
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
  return slug ? `producto:${slug}` : "";
}

type StorePartitionError = {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
} | null;

function shouldFallbackToLegacyStore(error: StorePartitionError, storeId: number): boolean {
  if (!error || storeId !== DEFAULT_FINANCE_STORE_ID) return false;
  const text = [error.code, error.message, error.details, error.hint]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return text.includes("store_id") || text.includes("store id");
}

async function listLegacyProductCosts(): Promise<ProductCost[]> {
  const { data, error } = await getDB()
    .from("product_costs")
    .select("*")
    .order("active", { ascending: false })
    .order("sku");
  if (error) throw new Error(`listProductCosts: ${error.message}`);
  return (data ?? []) as ProductCost[];
}

async function listLegacyProductCostVersions(sku?: string): Promise<ProductCostVersion[]> {
  let query = getDB()
    .from("product_cost_versions")
    .select("*")
    .order("effective_from", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1000);
  if (sku) query = query.eq("sku", sku.trim().toLowerCase());
  const { data, error } = await query;
  if (error) throw new Error(`listProductCostVersions: ${error.message}`);
  return (data ?? []) as ProductCostVersion[];
}

async function listLegacyExpenses(type?: ExpenseType): Promise<BusinessExpense[]> {
  let query = getDB()
    .from("business_expenses")
    .select("*")
    .order("expense_date", { ascending: false })
    .order("created_at", { ascending: false });
  if (type) query = query.eq("type", type);
  const { data, error } = await query;
  if (error) throw new Error(`listExpenses: ${error.message}`);
  return (data ?? []) as BusinessExpense[];
}

async function listLegacySettlementImports(): Promise<SettlementImport[]> {
  const { data, error } = await getDB()
    .from("settlement_imports")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`listSettlementImports: ${error.message}`);
  return (data ?? []) as SettlementImport[];
}

async function listLegacySettlementRows(importId?: number): Promise<SettlementRow[]> {
  const pageSize = 1000;
  const all: SettlementRow[] = [];
  for (let from = 0; from < 20000; from += pageSize) {
    let query = getDB()
      .from("settlement_rows")
      .select(LEGACY_SETTLEMENT_ROW_COLUMNS)
      .order("created_on", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, from + pageSize - 1);
    if (importId) query = query.eq("import_id", importId);
    const { data, error } = await query;
    if (error) throw new Error(`listSettlementRows: ${error.message}`);
    const page = (data ?? []) as unknown as SettlementRow[];
    all.push(...page);
    if (page.length < pageSize) break;
  }
  return all;
}

async function listLegacyLogisticsImports(): Promise<LogisticsImport[]> {
  const { data, error } = await getDB()
    .from("logistics_imports")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`listLogisticsImports: ${error.message}`);
  return (data ?? []) as LogisticsImport[];
}

async function listLegacyLogisticsRows(importId?: number): Promise<LogisticsRow[]> {
  const pageSize = 1000;
  const all: LogisticsRow[] = [];
  for (let from = 0; from < 20000; from += pageSize) {
    let query = getDB()
      .from("logistics_rows")
      .select(LEGACY_LOGISTICS_ROW_COLUMNS)
      .order("created_on", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, from + pageSize - 1);
    if (importId) query = query.eq("import_id", importId);
    const { data, error } = await query;
    if (error) throw new Error(`listLogisticsRows: ${error.message}`);
    const page = (data ?? []) as unknown as LogisticsRow[];
    all.push(...page);
    if (page.length < pageSize) break;
  }
  return all;
}

async function listLegacyPersistedShopifyOrders(
  limit = 1000,
  offset = 0
): Promise<PersistedShopifyOrderSummary[]> {
  type RawSummary = PersistedShopifyOrderSummary & {
    raw_line_items: Array<Record<string, unknown>> | null;
  };
  const pageSize = 1000;
  const rows: RawSummary[] = [];
  const safeLimit = Math.max(Math.floor(limit), 0);
  const safeOffset = Math.max(Math.floor(offset), 0);
  for (let fetched = 0; fetched < safeLimit; fetched += pageSize) {
    const from = safeOffset + fetched;
    const to = safeOffset + Math.min(fetched + pageSize, safeLimit) - 1;
    const { data, error } = await getDB()
      .from("shopify_orders")
      .select(LEGACY_PERSISTED_ORDER_SUMMARY_COLUMNS)
      .order("shopify_created_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, to);
    if (error) throw new Error(`listPersistedShopifyOrders: ${error.message}`);
    const page = (data ?? []) as unknown as RawSummary[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows.map(({ raw_line_items, ...order }) => ({
    ...order,
    note: order.note ?? "",
    note_attributes: order.note_attributes ?? [],
    line_items: order.line_items?.length
      ? order.line_items
      : (raw_line_items ?? []).map((item) => ({
          sku: String(item.sku ?? ""),
          title: String(item.title ?? ""),
          quantity: Number(item.quantity ?? 0),
          price: Number(item.price ?? 0),
        })),
  }));
}

async function getLegacyPersistedShopifyCoverage(): Promise<PersistedShopifyCoverage> {
  const db = getDB();
  const [countRes, oldestRes, newestRes] = await Promise.all([
    db.from("shopify_orders").select("id", { count: "estimated", head: true }),
    db
      .from("shopify_orders")
      .select("shopify_created_at")
      .not("shopify_created_at", "is", null)
      .order("shopify_created_at", { ascending: true })
      .limit(1),
    db
      .from("shopify_orders")
      .select("shopify_created_at")
      .not("shopify_created_at", "is", null)
      .order("shopify_created_at", { ascending: false })
      .limit(1),
  ]);
  if (countRes.error) throw new Error(`getPersistedShopifyCoverage: ${countRes.error.message}`);
  return {
    count: countRes.count ?? 0,
    oldest: (oldestRes.data?.[0]?.shopify_created_at as string | undefined) ?? null,
    newest: (newestRes.data?.[0]?.shopify_created_at as string | undefined) ?? null,
  };
}

async function listLegacyFinanceClaims(): Promise<FinanceClaim[]> {
  const { data, error } = await getDB()
    .from("finance_claims")
    .select("*")
    .order("updated_at", { ascending: false });
  if (error) throw new Error(`listFinanceClaims: ${error.message}`);
  return (data ?? []) as FinanceClaim[];
}

async function listLegacyBoxfulFileControls(): Promise<BoxfulFileControl[]> {
  const { data, error } = await getDB()
    .from("boxful_file_controls")
    .select("*")
    .order("cutoff_date", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });
  if (error) throw new Error(`listBoxfulFileControls: ${error.message}`);
  return (data ?? []) as BoxfulFileControl[];
}

export async function listPayrollStaff(): Promise<PayrollStaff[]> {
  const { data, error } = await getDB()
    .from("payroll_staff")
    .select("*")
    .eq("active", true)
    .order("name");
  if (error) throw new Error(`listPayrollStaff: ${error.message}`);
  return (data ?? []) as PayrollStaff[];
}

export async function createPayrollStaff(input: { name: string; role: string; store_id?: number }): Promise<PayrollStaff> {
  const { data, error } = await getDB()
    .from("payroll_staff")
    .insert({
      name: input.name,
      role: input.role,
      ...(input.store_id ? { store_id: input.store_id } : {}),
      updated_at: new Date().toISOString(),
    })
    .select()
    .single();
  if (error) throw new Error(`createPayrollStaff: ${error.message}`);
  return data as PayrollStaff;
}

export async function deletePayrollStaff(id: number): Promise<void> {
  const { error } = await getDB().from("payroll_staff").delete().eq("id", id);
  if (error) throw new Error(`deletePayrollStaff: ${error.message}`);
}

/**
 * Asigna (o libera, con null) la extension de la centralita de una persona.
 * El indice unico parcial de la migracion 0028 impide que dos personas
 * compartan extension: dos navegadores registrados en la misma linea se roban
 * las llamadas entre si.
 */
export async function updatePayrollStaffZadarma(
  id: number,
  sip: string | null
): Promise<PayrollStaff> {
  const { data, error } = await getDB()
    .from("payroll_staff")
    .update({ zadarma_sip: sip, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) {
    if (/duplicate key|23505/.test(error.message)) {
      throw new Error("Esa extension ya esta asignada a otra persona.");
    }
    throw new Error(`updatePayrollStaffZadarma: ${error.message}`);
  }
  return data as PayrollStaff;
}

// Enriquecer el enlace de una persona de la planilla con su identidad de iComfly.
export async function updatePayrollStaffIcomfly(
  id: number,
  patch: { email?: string | null; icomfly_user_id?: number | null }
): Promise<void> {
  const payload: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.email !== undefined) payload.email = patch.email;
  if (patch.icomfly_user_id !== undefined) payload.icomfly_user_id = patch.icomfly_user_id;
  const { error } = await getDB().from("payroll_staff").update(payload).eq("id", id);
  if (error) throw new Error(`updatePayrollStaffIcomfly: ${error.message}`);
}

// ─── iComfly: pedidos con estado de despacho (migracion 0010) ────────────────

// Los mas nuevos primero, en un orden TOTAL. Antes ordenaba por requested_at,
// que iComfly dejo de mandar (24/10/2026: null en los 24.337 pedidos de Costa
// Rica): el orden quedaba librado a Postgres, las paginas de range() se
// pisaban y el tope devolvia 5.000 pedidos cualesquiera, no los ultimos.
export async function listIcomflyOrders(
  opts: { storeId?: number; limit?: number } = {}
): Promise<IcomflyOrderRecord[]> {
  const limit = Math.min(Math.max(opts.limit ?? 5000, 1), 200000);
  const pageSize = 1000;
  const all: IcomflyOrderRecord[] = [];
  for (let from = 0; from < limit; from += pageSize) {
    let query = getDB()
      .from("icomfly_orders")
      .select("*")
      .order("icomfly_created_at", { ascending: false, nullsFirst: false })
      .order("icomfly_order_id", { ascending: false })
      .range(from, Math.min(from + pageSize, limit) - 1);
    if (opts.storeId != null) query = query.eq("store_id", opts.storeId);
    const { data, error } = await query;
    if (error) throw new Error(`listIcomflyOrders: ${error.message}`);
    const page = (data ?? []) as IcomflyOrderRecord[];
    all.push(...page);
    if (page.length < pageSize) break;
  }
  return completarNumeroShopify(all, opts.storeId);
}

/**
 * iComfly no guardó el número de Shopify en muchos pedidos de agosto y
 * septiembre; los que se pudieron cruzar por teléfono y hora de creación
 * viven en icomfly_vinculos_shopify (la sincronización reescribe
 * icomfly_orders). Solo completa los que vienen vacíos. Best-effort: si la
 * tabla falla, los pedidos quedan como estaban.
 */
async function completarNumeroShopify(
  rows: IcomflyOrderRecord[],
  storeId: number | undefined
): Promise<IcomflyOrderRecord[]> {
  if (!rows.some((r) => !r.shopify_display_number)) return rows;
  let query = getDB().from("icomfly_vinculos_shopify").select("store_id, icomfly_order_id, shopify_name");
  if (storeId != null) query = query.eq("store_id", storeId);
  const { data, error } = await query;
  if (error || !data?.length) {
    if (error) console.warn("[listIcomflyOrders] vínculos Shopify:", error.message);
    return rows;
  }
  const porPedido = new Map(
    (data as Array<{ store_id: number; icomfly_order_id: string; shopify_name: string }>).map((v) => [
      `${v.store_id}:${v.icomfly_order_id}`,
      v.shopify_name,
    ])
  );
  return rows.map((r) => {
    if (r.shopify_display_number) return r;
    const nombre = porPedido.get(`${r.store_id}:${r.icomfly_order_id}`);
    return nombre ? { ...r, shopify_display_number: nombre } : r;
  });
}

export async function upsertIcomflyOrders(
  rows: Array<Omit<IcomflyOrderRecord, "synced_at">>
): Promise<void> {
  if (!rows.length) return;
  const payload = rows.map((row) => ({ ...row, synced_at: new Date().toISOString() }));
  const { error } = await getDB()
    .from("icomfly_orders")
    .upsert(payload, { onConflict: "store_id,icomfly_order_id" });
  if (error) throw new Error(`upsertIcomflyOrders: ${error.message}`);
}

/**
 * Guarda el pedido de iComfly completo (migracion 0050). Best-effort: lo llama
 * el sync DESPUES de guardar el despacho, y si falla solo se anota.
 */
export async function upsertIcomflyOrderPayloads(
  rows: Array<{ store_id: number; icomfly_order_id: string; payload: Record<string, unknown> }>
): Promise<void> {
  const LOTE = 100;
  const syncedAt = new Date().toISOString();
  for (let i = 0; i < rows.length; i += LOTE) {
    const { error } = await getDB()
      .from("icomfly_order_payloads")
      .upsert(
        rows.slice(i, i + LOTE).map((row) => ({ ...row, synced_at: syncedAt })),
        { onConflict: "store_id,icomfly_order_id" }
      );
    if (error) throw new Error(`upsertIcomflyOrderPayloads: ${error.message}`);
  }
}

/** Pedidos completos de iComfly creados desde `desde` (YYYY-MM-DD), para el dataset. */
export async function listIcomflyPedidosDesde(
  storeId: number,
  desde: string
): Promise<PedidoIcomflyCrudo[]> {
  const pageSize = 1000;
  const all: PedidoIcomflyCrudo[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await getDB()
      .from("icomfly_order_payloads")
      .select(COLUMNAS_PEDIDO_ICOMFLY)
      .eq("store_id", storeId)
      .gte("payload->>created_at", desde)
      .order("icomfly_order_id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`listIcomflyPedidosDesde: ${error.message}`);
    const page = (data ?? []) as unknown as PedidoIcomflyCrudo[];
    all.push(...page);
    if (page.length < pageSize) break;
  }
  return all;
}

// Quien genero la guia y quien confirmo cada pedido de iComfly con despacho o
// confirmacion en [desde, hasta): la ventana Productividad de Gestion
// (lib/productividad-despacho.ts). Dos consultas simples (por fecha de guia y
// por fecha de confirmacion) unidas por pedido; solo las columnas que hacen
// falta, paginado (PostgREST corta en 1.000).
export async function listAtribucionDespacho(
  storeId: number,
  desdeIso: string,
  hastaIso: string
): Promise<AtribucionPedido[]> {
  const pageSize = 1000;
  const porPedido = new Map<string, AtribucionPedido>();
  for (const columna of ["guide_final_at", "confirmed_at", "cancelled_at"] as const) {
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await getDB()
        .from("icomfly_orders")
        .select(
          "icomfly_order_id,guide_final_at,confirmed_at,cancelled_at,motivo_anulacion:cancellation_reason,estado_actual:status,guia_por:raw_attribution->genero_guia->>name,confirmo_por:raw_attribution->confirmo->>name,anulo_por:raw_attribution->cancelo->>name"
        )
        .eq("store_id", storeId)
        .gte(columna, desdeIso)
        .lt(columna, hastaIso)
        .order("icomfly_order_id", { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) throw new Error(`listAtribucionDespacho: ${error.message}`);
      const page = (data ?? []) as unknown as Array<AtribucionPedido & { icomfly_order_id: string }>;
      for (const fila of page) porPedido.set(String(fila.icomfly_order_id), { ...fila, icomfly_order_id: String(fila.icomfly_order_id) });
      if (page.length < pageSize) break;
    }
  }
  return Array.from(porPedido.values());
}

export async function listIcomflyAgents(storeId?: number): Promise<IcomflyAgentRecord[]> {
  let query = getDB().from("icomfly_agents").select("*").order("name");
  if (storeId != null) query = query.eq("store_id", storeId);
  const { data, error } = await query;
  if (error) throw new Error(`listIcomflyAgents: ${error.message}`);
  return (data ?? []) as IcomflyAgentRecord[];
}

export async function upsertIcomflyAgents(
  rows: Array<Omit<IcomflyAgentRecord, "synced_at">>
): Promise<void> {
  if (!rows.length) return;
  const payload = rows.map((row) => ({ ...row, synced_at: new Date().toISOString() }));
  const { error } = await getDB()
    .from("icomfly_agents")
    .upsert(payload, { onConflict: "store_id,user_id" });
  if (error) throw new Error(`upsertIcomflyAgents: ${error.message}`);
}

// Claves de pedido (normalizeMatchKey) que ya tienen guia en la data de Boxful
// importada (logistics_rows con guide_number). Senal de respaldo de guia final.
export async function getDispatchedBoxfulKeys(storeId?: number): Promise<Set<string>> {
  const keys = new Set<string>();
  const pageSize = 1000;
  for (let from = 0; from < 100000; from += pageSize) {
    let query = getDB()
      .from("logistics_rows")
      .select("order_name, guide_number")
      .range(from, from + pageSize - 1);
    if (storeId != null) query = query.eq("store_id", storeId);
    const { data, error } = await query;
    if (error) throw new Error(`getDispatchedBoxfulKeys: ${error.message}`);
    const page = (data ?? []) as Array<{ order_name: string | null; guide_number: string | null }>;
    for (const row of page) {
      if (!row.guide_number) continue;
      const key = normalizeMatchKey(row.order_name ?? "");
      if (key) keys.add(key);
    }
    if (page.length < pageSize) break;
  }
  return keys;
}

export async function listMoovinTracking(
  opts: { since?: string | null } = {}
): Promise<MoovinTrackingRow[]> {
  const pageSize = 1000;
  const concurrency = 5;
  const maxRows = 50000;
  const all: MoovinTrackingRow[] = [];
  let done = false;
  // Lee las paginas en lotes concurrentes (en vez de una por una en serie) para
  // no encadenar hasta 50 viajes a Supabase. Con `since` solo trae el tracking
  // re-chequeado despues de esa marca (modo incremental del cron de novedades).
  for (let base = 0; base < maxRows && !done; base += pageSize * concurrency) {
    const ranges: Array<[number, number]> = [];
    for (let i = 0; i < concurrency; i++) {
      const from = base + i * pageSize;
      if (from >= maxRows) break;
      ranges.push([from, from + pageSize - 1]);
    }
    const results = await Promise.all(
      ranges.map(([from, to]) => {
        let query = getDB()
          .from("moovin_tracking")
          .select("*")
          .order("checked_at", { ascending: false })
          .range(from, to);
        if (opts.since) query = query.gt("checked_at", opts.since);
        return query;
      })
    );
    for (const { data, error } of results) {
      if (error) throw new Error(`listMoovinTracking: ${error.message}`);
      const page = (data ?? []) as MoovinTrackingRow[];
      all.push(...page);
      if (page.length < pageSize) done = true;
    }
  }
  return all;
}

export async function upsertMoovinTracking(
  rows: Omit<MoovinTrackingRow, "checked_at">[]
): Promise<void> {
  if (!rows.length) return;
  const payload = rows.map((row) => ({ ...row, checked_at: new Date().toISOString() }));
  const { error } = await getDB()
    .from("moovin_tracking")
    .upsert(payload, { onConflict: "id_package" });
  if (error) throw new Error(`upsertMoovinTracking: ${error.message}`);
}

// Una fila de tracking de Moovin por su id_package (= la guia de la novedad).
// Para el detalle de una novedad: trae el historial completo (columna events).
export async function getMoovinTrackingByPackage(
  idPackage: string
): Promise<MoovinTrackingRow | null> {
  if (!idPackage) return null;
  const { data, error } = await getDB()
    .from("moovin_tracking")
    .select("*")
    .eq("id_package", idPackage)
    .limit(1);
  if (error) throw new Error(`getMoovinTrackingByPackage: ${error.message}`);
  return ((data ?? []) as MoovinTrackingRow[])[0] ?? null;
}

// Guias ya consultadas dentro de la ventana fresca (no hace falta reconsultar).
export async function getRecentlyCheckedMoovinPackages(maxAgeMinutes: number): Promise<Set<string>> {
  const since = new Date(Date.now() - maxAgeMinutes * 60 * 1000).toISOString();
  const fresh = new Set<string>();
  const pageSize = 1000;
  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await getDB()
      .from("moovin_tracking")
      .select("id_package")
      .gte("checked_at", since)
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`getRecentlyCheckedMoovinPackages: ${error.message}`);
    const page = (data ?? []) as Array<{ id_package: string }>;
    for (const row of page) fresh.add(row.id_package);
    if (page.length < pageSize) break;
  }
  return fresh;
}

export interface GuiaIcomfly {
  guide: string;
  createdAt: string;
  /** Nombre del cliente: Moovin lo pide para consultar la guia. */
  fullName: string;
}

/**
 * Guias de los pedidos de iComfly creados desde `desde` (ISO), sin cancelados
 * ni Testeos. Desde el 28/10/2026 los pedidos nuevos no pasan por Shopify y
 * sin esto ningun courier conoce sus guias. Son las MISMAS que llegaban a
 * shopify_orders (octubre de 2026 en Costa Rica: 1.723 de 1.727 iguales), asi
 * que no se rastrea nada dos veces. Best-effort: si falla, lista vacia y cada
 * courier sigue con sus fuentes de siempre.
 */
export async function listIcomflyGuides(storeId: number, desde: string): Promise<GuiaIcomfly[]> {
  const pageSize = 1000;
  const out: GuiaIcomfly[] = [];
  try {
    for (let from = 0; from < 50000; from += pageSize) {
      const { data, error } = await getDB()
        .from("icomfly_order_payloads")
        .select(
          "guide:payload->>tracking_number,created_at:payload->>created_at,status:payload->>status,full_name:payload->customer->>fullName,shipping_name:payload->>shipping_name"
        )
        .eq("store_id", storeId)
        .gte("payload->>created_at", desde)
        .neq("payload->>tracking_number", "")
        .order("icomfly_order_id")
        .range(from, from + pageSize - 1);
      if (error) throw new Error(error.message);
      const page = (data ?? []) as Array<{
        guide: string | null;
        created_at: string | null;
        status: string | null;
        full_name: string | null;
        shipping_name: string | null;
      }>;
      for (const row of page) {
        const guide = (row.guide ?? "").trim();
        if (!guide || /cancelad|testeo/i.test(row.status ?? "")) continue;
        out.push({ guide, createdAt: row.created_at ?? "", fullName: nombreCliente(row.shipping_name, row.full_name) });
      }
      if (page.length < pageSize) break;
    }
  } catch (err) {
    console.warn(`[listIcomflyGuides] tienda ${storeId}:`, err instanceof Error ? err.message : err);
    return [];
  }
  return out;
}

// Candidatos a sincronizar con Moovin desde el servidor (para el cron): guias
// Moovin que aun no estan en estado terminal (entregado/devuelto) en la cache
// y que no se consultaron dentro de la ventana fresca.
export async function listMoovinSyncCandidates(
  limit: number,
  freshWindowMinutes: number
): Promise<Array<{ idPackage: string; lastName: string; fullName: string }>> {
  // 1) Guias Moovin con guia, desde logistics_rows. Se trae tambien customer_name
  // para que fetchMoovinTracking pueda derivar los dos apellidos ticos si el
  // last_name (Apellido de Boxful) no resuelve por si solo.
  const byGuide = new Map<string, { lastName: string; fullName: string }>();
  const pageSize = 1000;
  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await getDB()
      .from("logistics_rows")
      .select("guide_number, last_name, customer_name, courier")
      .ilike("courier", "%moovin%")
      .neq("guide_number", "")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`listMoovinSyncCandidates: ${error.message}`);
    const page = (data ?? []) as Array<{
      guide_number: string;
      last_name: string | null;
      customer_name: string | null;
    }>;
    for (const row of page) {
      if (row.guide_number && !byGuide.has(row.guide_number)) {
        byGuide.set(row.guide_number, {
          lastName: row.last_name ?? "",
          fullName: row.customer_name ?? "",
        });
      }
    }
    if (page.length < pageSize) break;
  }

  // 1b) Guias del FULFILLMENT de Shopify (tracking_number) de la tienda Moovin,
  // recientes y no-WYN. Muchos pedidos se despachan en Shopify con guia Moovin
  // SIN pasar por un Excel de Boxful; sin esto la guia nunca entraba a la lista de
  // candidatos y su tracking quedaba congelado (bug real: la guia 2586380 mostraba
  // "Recolectado" del 18/07 mientras Moovin ya tenia "Incidencia en la entrega" del
  // 21/07, y la novedad nunca se creaba). Se limita a los ultimos 45 dias (los
  // viejos ya son terminales) y se excluyen las guias WYN (MLCR...). Estas guias
  // "solo-Shopify" son los puntos ciegos, asi que se priorizan al elegir candidatos.
  // Best-effort: si la consulta falla, se sigue con las guias de Boxful.
  const shopifyOnlyGuides: string[] = [];
  const icomflyOnlyGuides: string[] = [];
  const moovinStore = FINANCE_STORES.find((store) => store.logisticsProvider === "moovin");
  if (moovinStore) {
    const since = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
    for (let from = 0; from < 50000; from += pageSize) {
      const { data, error } = await getDB()
        .from("shopify_orders")
        .select("tracking_number, last_name, customer_name")
        .eq("store_id", moovinStore.id)
        .neq("tracking_number", "")
        .is("cancelled_at", null)
        .gte("shopify_created_at", since)
        .order("shopify_created_at", { ascending: false })
        .range(from, from + pageSize - 1);
      if (error) break;
      const page = (data ?? []) as Array<{
        tracking_number: string | null;
        last_name: string | null;
        customer_name: string | null;
      }>;
      for (const row of page) {
        const guide = (row.tracking_number ?? "").trim();
        if (!guide || isWynGuide(guide) || byGuide.has(guide)) continue;
        byGuide.set(guide, { lastName: row.last_name ?? "", fullName: row.customer_name ?? "" });
        shopifyOnlyGuides.push(guide);
      }
      if (page.length < pageSize) break;
    }

    // 1c) Guias de iComfly, con el mismo criterio que 1b: desde el 28/10/2026
    // los pedidos nuevos no llegan a Shopify y este es el unico lugar donde
    // aparecen. Sin apellido: Moovin lo saca del nombre completo.
    for (const g of await listIcomflyGuides(moovinStore.id, since)) {
      if (isWynGuide(g.guide) || byGuide.has(g.guide)) continue;
      byGuide.set(g.guide, { lastName: "", fullName: g.fullName });
      icomflyOnlyGuides.push(g.guide);
    }
  }

  // 2) Excluir terminales en cache (entregado/devuelto) y los frescos. La misma
  // pasada anota CUANDO se leyo por ultima vez cada guia viva, que es lo que
  // ordena la cola, y que entregas tienen pendiente la segunda lectura (ver
  // lib/moovin-sync-plan.ts).
  const terminal = new Set<string>();
  const lastCheckedAt = new Map<string, number>();
  const rechecks: Array<{ guide: string; deliveredAt: number }> = [];
  const nowMs = Date.now();
  const toMs = (value: string | null) => {
    const at = Date.parse(String(value ?? ""));
    return Number.isNaN(at) ? 0 : at;
  };
  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await getDB()
      .from("moovin_tracking")
      .select("id_package, latest_group, latest_at, checked_at")
      .range(from, from + pageSize - 1);
    if (error) break;
    const page = (data ?? []) as Array<{
      id_package: string;
      latest_group: string | null;
      latest_at: string | null;
      checked_at: string | null;
    }>;
    for (const row of page) {
      if (row.latest_group === "delivered" || row.latest_group === "returned") {
        terminal.add(row.id_package);
        const tracked = { group: row.latest_group, deliveredAt: toMs(row.latest_at), checkedAt: toMs(row.checked_at) };
        if (isDeliveryRecheckDue(tracked, nowMs)) {
          rechecks.push({ guide: row.id_package, deliveredAt: tracked.deliveredAt });
        }
        continue;
      }
      lastCheckedAt.set(row.id_package, toMs(row.checked_at));
    }
    if (page.length < pageSize) break;
  }
  const fresh = await getRecentlyCheckedMoovinPackages(freshWindowMinutes);

  // La cola va por ANTIGUEDAD DE LECTURA: primero lo que lleva mas tiempo sin
  // consultarse, y antes que todo lo que nunca se leyo (ahi caen las guias
  // "solo-Shopify" recien despachadas, que eran el punto ciego original).
  //
  // Antes el orden era fijo: las solo-Shopify mas nuevas y despues las de
  // Boxful. Como el tope por corrida es menor que la cantidad de guias vivas,
  // las mismas de siempre se llevaban el presupuesto y la cola de atras no se
  // leia en dias: un paquete ya entregado seguia saliendo como "Recolectado" en
  // el tablero (guia 2620536, entregada el 18/08 y leida hasta el 19/08).
  const pending: Array<{ guide: string; checkedAt: number }> = [];
  const seen = new Set<string>();
  for (const guide of [...shopifyOnlyGuides, ...icomflyOnlyGuides, ...Array.from(byGuide.keys())]) {
    if (seen.has(guide)) continue;
    if (terminal.has(guide) || fresh.has(guide)) continue;
    if (!byGuide.has(guide)) continue;
    seen.add(guide);
    pending.push({ guide, checkedAt: lastCheckedAt.get(guide) ?? 0 });
  }

  // Solo se puede releer lo que tiene nombre para la consulta a Moovin.
  const dueRechecks = rechecks.filter((r) => byGuide.has(r.guide) && !fresh.has(r.guide));

  return planMoovinSync({ live: pending, rechecks: dueRechecks, limit }).map((guide) => {
    const names = byGuide.get(guide) as { lastName: string; fullName: string };
    return { idPackage: guide, lastName: names.lastName, fullName: names.fullName };
  });
}

/**
 * Guias de Forza a consultar en una corrida del cron de Honduras, ya ordenadas
 * (ver planForzaSync).
 *
 * Dos fuentes:
 * - Las guias Forza (FD...) de pedidos de Shopify de los ultimos
 *   `discoveryDays` dias. El Excel de logistica de HN no se carga desde junio,
 *   asi que Shopify es la unica fuente de guias nuevas.
 * - Todo forza_tracking de la tienda, para re-leer lo que sigue en camino sin
 *   importar la antiguedad del pedido.
 *
 * Solo lee columnas chicas y paginado: corre cada hora contra la misma base que
 * dio 503 en septiembre.
 */
export async function listForzaSyncCandidates(
  storeId: number,
  opts: { limit: number; freshWindowMinutes: number; discoveryDays: number; nowMs?: number }
): Promise<string[]> {
  const nowMs = opts.nowMs ?? Date.now();
  const pageSize = 1000;
  const since = new Date(nowMs - opts.discoveryDays * 86_400_000).toISOString();

  const orderGuides: ForzaOrderGuide[] = [];
  for (let from = 0; from < 100000; from += pageSize) {
    const { data, error } = await getDB()
      .from("shopify_orders")
      .select("tracking_number, shopify_created_at")
      .eq("store_id", storeId)
      .ilike("tracking_number", "FD%")
      .is("cancelled_at", null)
      .gte("shopify_created_at", since)
      .order("id")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`listForzaSyncCandidates(shopify_orders): ${error.message}`);
    const page = (data ?? []) as Array<{ tracking_number: string | null; shopify_created_at: string | null }>;
    for (const row of page) {
      const orderedAt = Date.parse(String(row.shopify_created_at ?? ""));
      orderGuides.push({ guide: row.tracking_number ?? "", orderedAt: Number.isNaN(orderedAt) ? 0 : orderedAt });
    }
    if (page.length < pageSize) break;
  }
  // Desde el 28/10/2026 las guias nuevas solo estan en iComfly.
  const yaEstan = new Set(orderGuides.map((g) => g.guide.trim().toUpperCase()));
  for (const g of await listIcomflyGuides(storeId, since)) {
    const guide = g.guide.toUpperCase();
    if (!guide.startsWith("FD") || yaEstan.has(guide)) continue;
    yaEstan.add(guide);
    const orderedAt = Date.parse(g.createdAt);
    orderGuides.push({ guide: g.guide, orderedAt: Number.isNaN(orderedAt) ? 0 : orderedAt });
  }

  const tracked: ForzaTrackedGuide[] = [];
  for (let from = 0; from < 200000; from += pageSize) {
    const { data, error } = await getDB()
      .from("forza_tracking")
      .select("guide_number, latest_group, checked_at, historial")
      .eq("store_id", storeId)
      .order("guide_number")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`listForzaSyncCandidates(forza_tracking): ${error.message}`);
    const page = (data ?? []) as Array<{
      guide_number: string;
      latest_group: string | null;
      checked_at: string | null;
      historial: boolean | null;
    }>;
    for (const row of page) {
      const checkedAt = Date.parse(String(row.checked_at ?? ""));
      tracked.push({
        guide: row.guide_number,
        group: row.latest_group ?? "",
        checkedAt: Number.isNaN(checkedAt) ? 0 : checkedAt,
        historial: Boolean(row.historial),
      });
    }
    if (page.length < pageSize) break;
  }

  return planForzaSync({
    orderGuides,
    tracked,
    nowMs,
    limit: opts.limit,
    freshWindowMs: opts.freshWindowMinutes * 60_000,
  });
}

export async function listForzaTracking(
  storeId = DEFAULT_FINANCE_STORE_ID,
  opts: { since?: string | null } = {}
): Promise<ForzaTrackingRow[]> {
  const pageSize = 1000;
  const all: ForzaTrackingRow[] = [];
  for (let from = 0; from < 50000; from += pageSize) {
    let query = getDB()
      .from("forza_tracking")
      .select("*")
      .eq("store_id", storeId)
      .order("checked_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (opts.since) query = query.gt("checked_at", opts.since);
    const { data, error } = await query;
    if (error) throw new Error(`listForzaTracking: ${error.message}`);
    const page = (data ?? []) as ForzaTrackingRow[];
    all.push(...page);
    if (page.length < pageSize) break;
  }
  return all;
}

export async function upsertForzaTracking(
  rows: Omit<ForzaTrackingRow, "checked_at" | "store_id">[],
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<void> {
  if (!rows.length) return;
  const payload = rows.map((row) => ({ ...row, store_id: storeId, checked_at: new Date().toISOString() }));
  const { error } = await getDB()
    .from("forza_tracking")
    .upsert(payload, { onConflict: "store_id,guide_number" });
  if (error) throw new Error(`upsertForzaTracking: ${error.message}`);
}

export async function listWynTracking(
  storeId = DEFAULT_FINANCE_STORE_ID,
  opts: { since?: string | null } = {}
): Promise<WynTrackingRow[]> {
  const pageSize = 1000;
  const all: WynTrackingRow[] = [];
  for (let from = 0; from < 50000; from += pageSize) {
    let query = getDB()
      .from("courier_shipments")
      .select(
        "store_id,guide_number,normalized_status,raw_status,latest_at,has_incident,incident_reason,raw_payload,checked_at"
      )
      .eq("store_id", storeId)
      .eq("courier_code", "wyn")
      .order("checked_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (opts.since) query = query.gt("checked_at", opts.since);
    const { data, error } = await query;
    if (error && isMissingRelationError(error.message)) return [];
    if (error) throw new Error(`listWynTracking: ${error.message}`);
    const page = (data ?? []) as CourierShipmentTrackingRow[];
    all.push(...page.map(toWynTrackingRow));
    if (page.length < pageSize) break;
  }
  return all;
}

export type CourierShipmentTrackingRow = {
  store_id: number;
  guide_number: string;
  normalized_status: string;
  raw_status: string;
  latest_at: string | null;
  has_incident: boolean;
  incident_reason: string;
  raw_payload: Record<string, unknown> | null;
  checked_at: string;
};

// Las columnas normalized_status / has_incident guardan lo que la taxonomia
// decia el dia del sync, y el codigo del evento no cambia nunca: se reclasifica
// al leer para que una fila vieja no arrastre una clasificacion vencida. Hace
// falta de verdad porque listWynSyncCandidates no vuelve a consultar una guia en
// estado final, asi que un "Robado" guardado como entregado no se corregiria
// solo. Mismo criterio que deriveMoovinGroup.
export function toWynTrackingRow(row: CourierShipmentTrackingRow): WynTrackingRow {
  const raw = row.raw_payload && typeof row.raw_payload === "object" ? row.raw_payload : {};
  const cached = Array.isArray(raw.events) ? (raw.events as WynTrackingRow["events"]) : [];
  const events = cached.map((event) => ({
    ...event,
    group: wynEventGroup(String(event.code ?? ""), String(event.title ?? ""), String(event.description ?? "")),
  }));
  const latestGroup = deriveWynGroup(events, row.raw_status);
  const hasIncident = isWynIncidentGroup(latestGroup);
  return {
    store_id: row.store_id,
    guide_number: row.guide_number,
    tracking_number: typeof raw.tracking_number === "string" ? raw.tracking_number : row.guide_number,
    latest_status: row.raw_status,
    latest_code: typeof raw.latest_code === "string" ? raw.latest_code : "",
    latest_group: latestGroup,
    latest_at: row.latest_at,
    has_incident: hasIncident,
    incident_reason: hasIncident ? row.incident_reason : "",
    delivery_address: typeof raw.delivery_address === "string" ? raw.delivery_address : "",
    receiver_name: typeof raw.receiver_name === "string" ? raw.receiver_name : "",
    events,
    checked_at: row.checked_at,
  };
}

export async function listWynSyncCandidates(
  limit: number,
  freshWindowMinutes: number,
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<string[]> {
  const pageSize = 1000;
  const guides = new Set<string>();

  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await getDB()
      .from("shopify_orders")
      .select("tracking_number")
      .eq("store_id", storeId)
      .ilike("tracking_number", "%MLCR%")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`listWynSyncCandidates: ${error.message}`);

    const page = (data ?? []) as Array<{ tracking_number: string | null }>;
    for (const row of page) {
      for (const guide of extractWynGuides(row.tracking_number)) guides.add(guide);
    }
    if (page.length < pageSize) break;
  }
  // Desde el 28/10/2026 las guias nuevas solo estan en iComfly (lo anterior al
  // corte ya llego a Shopify).
  for (const g of await listIcomflyGuides(storeId, corteIcomflyDe(storeId))) {
    for (const guide of extractWynGuides(g.guide)) guides.add(guide);
  }

  if (!guides.size) return [];

  const cachedByGuide = new Map<string, WynTrackingRow>();
  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await getDB()
      .from("courier_shipments")
      .select(
        "store_id,guide_number,normalized_status,raw_status,latest_at,has_incident,incident_reason,raw_payload,checked_at"
      )
      .eq("store_id", storeId)
      .eq("courier_code", "wyn")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`listWynSyncCandidates: ${error.message}`);

    const page = (data ?? []) as CourierShipmentTrackingRow[];
    for (const row of page) {
      const tracking = toWynTrackingRow(row);
      cachedByGuide.set(tracking.guide_number, tracking);
    }
    if (page.length < pageSize) break;
  }

  const freshSince = Date.now() - freshWindowMinutes * 60 * 1000;
  const terminalGroups = new Set(["delivered", "returned", "not_delivered", "cancelled"]);
  const checkedAt = (guide: string): number => {
    const parsed = Date.parse(cachedByGuide.get(guide)?.checked_at ?? "");
    return Number.isFinite(parsed) ? parsed : 0;
  };

  return Array.from(guides)
    .filter((guide) => {
      const cached = cachedByGuide.get(guide);
      if (!cached) return true;
      if (terminalGroups.has(cached.latest_group)) return false;
      return checkedAt(guide) < freshSince;
    })
    .sort((left, right) => checkedAt(left) - checkedAt(right))
    .slice(0, Math.max(0, limit));
}

export async function upsertWynTracking(
  rows: Omit<WynTrackingRow, "checked_at" | "store_id">[],
  storeId = DEFAULT_FINANCE_STORE_ID
): Promise<void> {
  if (!rows.length) return;
  const now = new Date().toISOString();
  const payload = rows.map((row) => ({
    store_id: storeId,
    courier_code: "wyn",
    guide_number: row.guide_number,
    normalized_status: row.latest_group,
    raw_status: row.latest_status,
    latest_at: row.latest_at,
    has_incident: row.has_incident,
    incident_reason: row.incident_reason,
    raw_payload: {
      tracking_number: row.tracking_number,
      latest_code: row.latest_code,
      delivery_address: row.delivery_address,
      receiver_name: row.receiver_name,
      events: row.events,
    },
    checked_at: now,
    updated_at: now,
  }));
  const { error } = await getDB()
    .from("courier_shipments")
    .upsert(payload, { onConflict: "store_id,courier_code,guide_number" });
  if (error) throw new Error(`upsertWynTracking: ${error.message}`);
}

export async function getWynTrackingByGuide(
  storeId: number,
  guideNumber: string
): Promise<WynTrackingRow | null> {
  if (!guideNumber) return null;
  const { data, error } = await getDB()
    .from("courier_shipments")
    .select(
      "store_id,guide_number,normalized_status,raw_status,latest_at,has_incident,incident_reason,raw_payload,checked_at"
    )
    .eq("store_id", storeId)
    .eq("courier_code", "wyn")
    .eq("guide_number", guideNumber)
    .limit(1);
  if (error && isMissingRelationError(error.message)) return null;
  if (error) throw new Error(`getWynTrackingByGuide: ${error.message}`);
  const row = ((data ?? []) as CourierShipmentTrackingRow[])[0];
  return row ? toWynTrackingRow(row) : null;
}

// ---------------------------------------------------------------------------
// Couriers de Honduras que Kairo lee de su rastreo publico (Cargo Expreso y
// c807 Xpress): courier_shipments con su courier_code. Ver
// lib/courier-tracking.ts, lib/cargo-expreso.ts y lib/c807.ts.

export type ShipmentCourierCode = "cargoexpreso" | "c807";

const COURIER_SHIPMENT_COLUMNS =
  "store_id,guide_number,normalized_status,raw_status,latest_at,has_incident,incident_reason,raw_payload,checked_at";

/** Como reconocer las guias de cada courier en los pedidos de Shopify. */
const SHIPMENT_GUIDES: Record<
  ShipmentCourierCode,
  { pattern: string; normalize: (v?: string | null) => string; isGuide: (v?: string | null) => boolean }
> = {
  cargoexpreso: { pattern: "BH%", normalize: normalizeCargoExpresoGuide, isGuide: isCargoExpresoGuide },
  c807: { pattern: "%-%-%", normalize: normalizeC807Guide, isGuide: isC807Guide },
};

export function toShipmentTrackingRow(row: CourierShipmentTrackingRow): ShipmentTrackingRow {
  const raw = row.raw_payload && typeof row.raw_payload === "object" ? row.raw_payload : {};
  return {
    store_id: row.store_id,
    guide_number: row.guide_number,
    tracking_number: row.guide_number,
    latest_status: row.raw_status,
    latest_code: typeof raw.latest_code === "string" ? raw.latest_code : "",
    latest_group: row.normalized_status,
    latest_at: row.latest_at,
    has_incident: row.has_incident,
    incident_reason: row.incident_reason,
    delivery_address: typeof raw.delivery_address === "string" ? raw.delivery_address : "",
    receiver_name: typeof raw.receiver_name === "string" ? raw.receiver_name : "",
    events: Array.isArray(raw.events) ? (raw.events as ShipmentTrackingRow["events"]) : [],
    checked_at: row.checked_at,
  };
}

export async function listShipmentTracking(
  storeId: number,
  courierCode: ShipmentCourierCode,
  opts: { since?: string | null } = {}
): Promise<ShipmentTrackingRow[]> {
  const pageSize = 1000;
  const all: ShipmentTrackingRow[] = [];
  for (let from = 0; from < 50000; from += pageSize) {
    let query = getDB()
      .from("courier_shipments")
      .select(COURIER_SHIPMENT_COLUMNS)
      .eq("store_id", storeId)
      .eq("courier_code", courierCode)
      .order("checked_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (opts.since) query = query.gt("checked_at", opts.since);
    const { data, error } = await query;
    if (error) throw new Error(`listShipmentTracking(${courierCode}): ${error.message}`);
    const page = (data ?? []) as CourierShipmentTrackingRow[];
    all.push(...page.map(toShipmentTrackingRow));
    if (page.length < pageSize) break;
  }
  return all;
}

export async function getShipmentTrackingByGuide(
  storeId: number,
  courierCode: ShipmentCourierCode,
  guideNumber: string
): Promise<ShipmentTrackingRow | null> {
  if (!guideNumber) return null;
  const { data, error } = await getDB()
    .from("courier_shipments")
    .select(COURIER_SHIPMENT_COLUMNS)
    .eq("store_id", storeId)
    .eq("courier_code", courierCode)
    .eq("guide_number", guideNumber)
    .limit(1);
  if (error) throw new Error(`getShipmentTrackingByGuide(${courierCode}): ${error.message}`);
  const row = ((data ?? []) as CourierShipmentTrackingRow[])[0];
  return row ? toShipmentTrackingRow(row) : null;
}

export async function upsertShipmentTracking(
  rows: ShipmentTracking[],
  storeId: number,
  courierCode: ShipmentCourierCode
): Promise<void> {
  if (!rows.length) return;
  const now = new Date().toISOString();
  const payload = rows.map((t) => ({
    store_id: storeId,
    courier_code: courierCode,
    guide_number: t.guideNumber,
    normalized_status: t.latestGroup,
    raw_status: t.latestStatus,
    latest_at: t.latestAt,
    has_incident: t.hasIncident,
    incident_reason: t.incidentReason,
    raw_payload: {
      latest_code: t.latestCode,
      delivery_address: t.deliveryAddress,
      receiver_name: t.receiverName,
      events: t.events,
    },
    checked_at: now,
    updated_at: now,
  }));
  const { error } = await getDB()
    .from("courier_shipments")
    .upsert(payload, { onConflict: "store_id,courier_code,guide_number" });
  if (error) throw new Error(`upsertShipmentTracking(${courierCode}): ${error.message}`);
}

/**
 * Guias del courier a consultar: las de pedidos no cancelados de los ultimos
 * `discoveryDays` dias, sin las ya entregadas o devueltas ni las leidas hace
 * menos de `freshWindowMinutes`. Primero las nunca leidas, despues la que lleva
 * mas tiempo sin leerse.
 */
export async function listShipmentSyncCandidates(
  storeId: number,
  courierCode: ShipmentCourierCode,
  opts: { limit: number; freshWindowMinutes: number; discoveryDays: number }
): Promise<string[]> {
  const { pattern, normalize, isGuide } = SHIPMENT_GUIDES[courierCode];
  const pageSize = 1000;
  const since = new Date(Date.now() - opts.discoveryDays * 86_400_000).toISOString();
  const guides = new Set<string>();
  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await getDB()
      .from("shopify_orders")
      .select("tracking_number")
      .eq("store_id", storeId)
      .ilike("tracking_number", pattern)
      .is("cancelled_at", null)
      .gte("shopify_created_at", since)
      .order("id")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`listShipmentSyncCandidates(${courierCode}): ${error.message}`);
    const page = (data ?? []) as Array<{ tracking_number: string | null }>;
    for (const row of page) {
      const guide = normalize(row.tracking_number);
      if (isGuide(guide)) guides.add(guide);
    }
    if (page.length < pageSize) break;
  }
  // Desde el 28/10/2026 las guias nuevas solo estan en iComfly.
  for (const g of await listIcomflyGuides(storeId, since)) {
    const guide = normalize(g.guide);
    if (isGuide(guide)) guides.add(guide);
  }
  if (!guides.size) return [];

  const leidas = new Map<string, { group: string; checkedAt: number }>();
  for (const row of await listShipmentTracking(storeId, courierCode)) {
    const at = Date.parse(row.checked_at);
    leidas.set(row.guide_number, { group: row.latest_group, checkedAt: Number.isNaN(at) ? 0 : at });
  }
  const frescas = Date.now() - opts.freshWindowMinutes * 60_000;
  return Array.from(guides)
    .filter((guide) => {
      const leida = leidas.get(guide);
      if (!leida) return true;
      if (leida.group === "delivered" || leida.group === "returned") return false;
      return leida.checkedAt < frescas;
    })
    .sort((a, b) => (leidas.get(a)?.checkedAt ?? 0) - (leidas.get(b)?.checkedAt ?? 0))
    .slice(0, Math.max(0, opts.limit));
}

/** Eventos ya guardados de un lote de guias Forza (para no perder lo visto en lecturas anteriores). */
export async function getForzaEventsByGuides(
  storeId: number,
  guides: string[]
): Promise<Map<string, ForzaTrackingRow["events"]>> {
  const out = new Map<string, ForzaTrackingRow["events"]>();
  if (!guides.length) return out;
  const { data, error } = await getDB()
    .from("forza_tracking")
    .select("guide_number, events")
    .eq("store_id", storeId)
    .in("guide_number", guides);
  if (error) throw new Error(`getForzaEventsByGuides: ${error.message}`);
  for (const row of (data ?? []) as Array<Pick<ForzaTrackingRow, "guide_number" | "events">>) {
    out.set(row.guide_number, row.events ?? []);
  }
  return out;
}

// Una fila de tracking de Forza por (store_id, guide_number). Para el detalle de
// una novedad: trae el historial completo (columna events).
export async function getForzaTrackingByGuide(
  storeId: number,
  guideNumber: string
): Promise<ForzaTrackingRow | null> {
  if (!guideNumber) return null;
  const { data, error } = await getDB()
    .from("forza_tracking")
    .select("*")
    .eq("store_id", storeId)
    .eq("guide_number", guideNumber)
    .limit(1);
  if (error) throw new Error(`getForzaTrackingByGuide: ${error.message}`);
  return ((data ?? []) as ForzaTrackingRow[])[0] ?? null;
}

export async function getRecentlyCheckedForzaGuides(
  storeId: number,
  maxAgeMinutes: number
): Promise<Set<string>> {
  const since = new Date(Date.now() - maxAgeMinutes * 60 * 1000).toISOString();
  const fresh = new Set<string>();
  const pageSize = 1000;
  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await getDB()
      .from("forza_tracking")
      .select("guide_number")
      .eq("store_id", storeId)
      .gte("checked_at", since)
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`getRecentlyCheckedForzaGuides: ${error.message}`);
    const page = (data ?? []) as Array<{ guide_number: string }>;
    for (const row of page) {
      const normalized = normalizeForzaGuide(row.guide_number);
      if (!normalized) continue;
      fresh.add(normalized);
      fresh.add(normalized.replace(/^FD/i, ""));
    }
    if (page.length < pageSize) break;
  }
  return fresh;
}

/**
 * Fuente (web, WhatsApp, Leads, manual) de los pedidos de iComfly creados desde
 * `desde`, por id de iComfly y por numero de Shopify (los pedidos de antes del
 * 28/10 viven en Shopify). Solo las columnas que hacen falta, paginado.
 */
export async function listFuentesPedidosIcomfly(
  storeId: number,
  desde: string
): Promise<{ porIcomflyId: Map<string, Fuente>; porShopify: Map<string, Fuente> }> {
  const pageSize = 1000;
  const porIcomflyId = new Map<string, Fuente>();
  const porShopify = new Map<string, Fuente>();
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await getDB()
      .from("icomfly_order_payloads")
      .select("icomfly_order_id,numero:payload->>order_number,canal:payload->>sales_channel,creo:payload->atribucion->creo->>nombre,shopify:payload->>shopify_display_number")
      .eq("store_id", storeId)
      .gte("payload->>created_at", desde)
      .order("icomfly_order_id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`listFuentesPedidosIcomfly: ${error.message}`);
    const page = (data ?? []) as unknown as Array<{ icomfly_order_id: string | number; numero: string | null; canal: string | null; creo: string | null; shopify: string | null }>;
    for (const r of page) {
      const fuente = fuenteDePedido({ orderNumber: r.numero, salesChannel: r.canal, creo: r.creo });
      porIcomflyId.set(String(r.icomfly_order_id), fuente);
      if (r.shopify) porShopify.set(normalizeMatchKey(r.shopify), fuente);
    }
    if (page.length < pageSize) break;
  }
  return { porIcomflyId, porShopify };
}

// ---------------------------------------------------------------------------
// Lecturas puntuales para el historial de entrega de UN cliente (Leads).
//
// El dataset de Gestion lee las tablas enteras (lib/../orders-dataset.ts); el
// drawer de un lead necesita lo mismo pero solo para los pocos pedidos de un
// telefono. Cada consulta va por su llave/indice:
//   icomfly_orders     PK (store_id, icomfly_order_id)
//   logistics_rows     logistics_rows_store_order_name_idx (store_id, order_name)
//   moovin_tracking    PK (id_package)
//   forza_tracking     PK (store_id, guide_number)
//   courier_shipments  UNIQUE (store_id, courier_code, guide_number)
// Sin paginar: son a lo sumo unas decenas de llaves.
// ---------------------------------------------------------------------------

const MAX_LLAVES_PUNTUALES = 200;

function llavesUnicas(values: string[]): string[] {
  return Array.from(new Set(values.map((v) => String(v ?? "").trim()).filter(Boolean))).slice(0, MAX_LLAVES_PUNTUALES);
}

/** Registros de icomfly_orders de estos pedidos (estado, guia, motivo de anulacion). */
export async function listIcomflyOrdersByIds(storeId: number, ids: string[]): Promise<IcomflyOrderRecord[]> {
  const llaves = llavesUnicas(ids);
  if (!llaves.length) return [];
  const { data, error } = await getDB()
    .from("icomfly_orders")
    .select("*")
    .eq("store_id", storeId)
    .in("icomfly_order_id", llaves);
  if (error) throw new Error(`listIcomflyOrdersByIds: ${error.message}`);
  return (data ?? []) as IcomflyOrderRecord[];
}

/** Filas logisticas (Boxful) de estos pedidos, por su nombre de pedido. */
export async function listLogisticsRowsByOrderNames(storeId: number, names: string[]): Promise<LogisticsRow[]> {
  const llaves = llavesUnicas(names.flatMap((n) => [n, String(n ?? "").replace(/^#/, "")]));
  if (!llaves.length) return [];
  const { data, error } = await getDB()
    .from("logistics_rows")
    .select(LOGISTICS_ROW_COLUMNS_BASE)
    .eq("store_id", storeId)
    .in("order_name", llaves);
  if (error) throw new Error(`listLogisticsRowsByOrderNames: ${error.message}`);
  return (data ?? []) as unknown as LogisticsRow[];
}

export interface TrackingDeGuias {
  moovin: MoovinTrackingRow[];
  forza: ForzaTrackingRow[];
  wyn: WynTrackingRow[];
  /** c807 Xpress / Cargo Expreso. */
  envio: ShipmentTrackingRow[];
  /** Pedidos de Drop de esas guías (El Salvador). */
  drop?: DropOrderRow[];
}

/**
 * Variantes con las que una guia puede estar guardada en cada tabla de rastreo:
 * tal cual, en mayusculas, con y sin el "FD" de Forza, y normalizada para WYN,
 * c807 y Cargo Expreso (las mismas normalizaciones que usa el dataset).
 */
export function variantesDeGuia(guide: string): string[] {
  const g = String(guide ?? "").trim();
  if (!g) return [];
  const upper = g.toUpperCase();
  const sinFd = upper.replace(/^FD/, "");
  return llavesUnicas([g, upper, sinFd, `FD${sinFd}`, normalizeWynGuide(g), normalizeC807Guide(g), normalizeCargoExpresoGuide(g)]);
}

/**
 * Rastreo de UNAS guias en las cuatro tablas, para armar las filas de Gestion
 * de un solo cliente. Best-effort por tabla: si una falla, esa transportadora
 * queda sin rastreo y el estado cae a lo que diga iComfly, como en el dataset.
 */
export async function listTrackingForGuides(storeId: number, guides: string[]): Promise<TrackingDeGuias> {
  const llaves = llavesUnicas(guides.flatMap(variantesDeGuia));
  const vacio: TrackingDeGuias = { moovin: [], forza: [], wyn: [], envio: [] };
  if (!llaves.length) return vacio;
  const avisar = (tabla: string) => (err: unknown) => {
    console.warn(`[listTrackingForGuides] ${tabla}:`, err instanceof Error ? err.message : err);
    return [] as never[];
  };
  const conDrop = tieneDrop(FINANCE_STORES.find((st) => st.id === storeId)?.code);
  const [moovin, forza, shipments, drop] = await Promise.all([
    getDB()
      .from("moovin_tracking")
      .select("*")
      .in("id_package", llaves)
      .then(({ data, error }) => {
        if (error) throw new Error(error.message);
        return (data ?? []) as MoovinTrackingRow[];
      })
      .then(undefined, avisar("moovin_tracking")),
    getDB()
      .from("forza_tracking")
      .select("*")
      .eq("store_id", storeId)
      .in("guide_number", llaves)
      .then(({ data, error }) => {
        if (error) throw new Error(error.message);
        return (data ?? []) as ForzaTrackingRow[];
      })
      .then(undefined, avisar("forza_tracking")),
    getDB()
      .from("courier_shipments")
      .select(`courier_code,${COURIER_SHIPMENT_COLUMNS}`)
      .eq("store_id", storeId)
      .in("courier_code", ["wyn", "c807", "cargoexpreso"])
      .in("guide_number", llaves)
      .then(({ data, error }) => {
        if (error) throw new Error(error.message);
        return (data ?? []) as Array<CourierShipmentTrackingRow & { courier_code: string }>;
      })
      .then(undefined, avisar("courier_shipments")),
    // Drop (El Salvador): fail-soft, sin la tabla devuelve ninguno.
    conDrop ? listDropOrdersByGuides(storeId, guides) : Promise.resolve([] as DropOrderRow[]),
  ]);
  return {
    moovin,
    forza,
    wyn: shipments.filter((r) => r.courier_code === "wyn").map(toWynTrackingRow),
    envio: shipments.filter((r) => r.courier_code !== "wyn").map(toShipmentTrackingRow),
    ...(drop.length ? { drop } : {}),
  };
}
