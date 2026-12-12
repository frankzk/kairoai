// Formas de datos del modulo financiero, compartidas entre el servidor
// (lib/finance.ts, rutas) y el cliente (page de finanzas). Sin imports.

export type ExpenseType = "ads" | "payroll" | "misc";
export type InternalOrderStatus =
  | "delivered"
  | "not_delivered"
  | "returned"
  | "annulled"
  | "pending"
  | "unmatched";

export interface ProductCost {
  id: number;
  store_id: number;
  sku: string;
  product_name: string;
  unit_cost: number;
  packaging_cost: number;
  currency: string;
  effective_from: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductCostVersion {
  id: number;
  store_id: number;
  sku: string;
  product_name: string;
  unit_cost: number;
  packaging_cost: number;
  currency: string;
  effective_from: string;
  created_at: string;
}

export interface BusinessExpense {
  id: number;
  store_id: number;
  type: ExpenseType;
  expense_date: string;
  month: string;
  platform: string;
  category: string;
  description: string;
  amount: number;
  currency: string;
  notes: string;
  created_at: string;
  updated_at: string;
  /** Viene de un abono de planilla: solo lectura en Gastos (lo marca la API). */
  from_payroll?: boolean;
}

export interface SettlementImport {
  id: number;
  store_id: number;
  file_name: string;
  period_label: string;
  period_start: string | null;
  period_end: string | null;
  total_rows: number;
  matched_rows: number;
  unmatched_rows: number;
  total_collected: number;
  total_to_liquidate: number;
  status_summary: Record<string, { count: number; amount_to_liquidate: number }>;
  created_at: string;
  // ─── Cobro: el doble check de que la plata llego (ver 0035) ───────────────
  // `total_to_liquidate` es lo que Boxful DICE que va a pagar, en colones; esto
  // es lo que entro a Mercury, en dolares. La diferencia contra la tasa de
  // mercado es la perdida por tipo de cambio, que antes no figuraba en ninguna
  // parte. Todo nullable: las liquidaciones viejas no lo tienen.
  received_usd: number | null;
  received_at: string | null;
  /** Tasa de mercado del dia del cobro (moneda local por 1 USD). */
  reference_rate: number | null;
  /** Ruta del comprobante en el bucket privado `settlement-receipts`. */
  receipt_path: string | null;
  received_note: string | null;
  received_by: string | null;
  received_recorded_at: string | null;
}

export interface SettlementOrderItem {
  sku: string;
  title: string;
  quantity: number;
  price: number;
}

export interface SettlementRow {
  id: number;
  store_id: number;
  import_id: number;
  guide_number: string;
  order_name: string;
  store_order_number: string;
  customer_name: string;
  first_name?: string;
  last_name?: string;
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
  match_status: "matched" | "unmatched";
  shopify_order_id: string;
  shopify_order_name: string;
  shopify_financial_status: string;
  shopify_fulfillment_status: string;
  shopify_total: number;
  shopify_created_at: string | null;
  order_items: SettlementOrderItem[];
  // true = vínculo con el pedido Shopify fijado a mano (match manual). El
  // re-emparejar automático y la re-importación lo respetan (no lo revierten).
  manual_match?: boolean;
  // Guardado al importar; las lecturas lo omiten para no inflar la respuesta.
  raw_row?: Record<string, unknown>;
  created_at: string;
}

export interface LogisticsPackageItem {
  title: string;
  quantity: number;
  price: number;
}

export interface LogisticsImport {
  id: number;
  store_id: number;
  file_name: string;
  period_label: string;
  period_start: string | null;
  period_end: string | null;
  total_rows: number;
  matched_rows: number;
  unmatched_rows: number;
  status_summary: Record<string, { count: number }>;
  created_at: string;
}

export interface LogisticsRow {
  id: number;
  store_id: number;
  import_id: number;
  guide_number: string;
  order_name: string;
  store_order_number: string;
  customer_name: string;
  first_name?: string;
  last_name?: string;
  customer_phone: string;
  created_on: string | null;
  courier: string;
  boxful_status: string;
  internal_status: InternalOrderStatus;
  match_status: "matched" | "unmatched";
  service_type: string;
  cod_amount: number;
  cod_commission: number;
  delivery_cost: number;
  total_cost: number;
  liquidated_on: string | null;
  finalized_on: string | null;
  label_url: string;
  package_items: LogisticsPackageItem[];
  shopify_order_id: string;
  shopify_order_name: string;
  shopify_order_number: number | null;
  shopify_financial_status: string;
  shopify_fulfillment_status: string;
  shopify_cancelled_at: string | null;
  shopify_total: number;
  shopify_created_at: string | null;
  // Guardado al importar; las lecturas lo omiten para no inflar la respuesta.
  raw_row?: Record<string, unknown>;
  created_at: string;
}

export interface PersistedShopifyOrder {
  id: number;
  store_id: number;
  shopify_order_id: string;
  order_number: number | null;
  name: string;
  customer_name: string;
  first_name?: string;
  last_name?: string;
  phone: string | null;
  email: string | null;
  financial_status: string;
  fulfillment_status: string;
  cancelled_at: string | null;
  total_price: number;
  currency: string;
  line_items: Array<{ sku: string; title: string; quantity: number; price: number }>;
  note?: string;
  note_attributes?: Array<{ name?: string | null; value?: string | null }>;
  tracking_number?: string;
  tracking_company?: string;
  raw_order: Record<string, unknown>;
  shopify_created_at: string | null;
  shopify_updated_at: string | null;
  synced_at: string;
}

export interface FinanceClaim {
  id: number;
  store_id: number;
  anomaly_key: string;
  order_name: string;
  guide_number: string;
  type: string;
  status: "pendiente" | "reclamado" | "resuelto" | "descartado";
  amount: number;
  source_file: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface BoxfulFileControl {
  id: number;
  store_id: number;
  file_name: string;
  file_type: "logistica" | "liquidacion";
  cutoff_date: string | null;
  status: "esperado" | "importado" | "faltante" | "ignorado";
  import_id: number | null;
  notes: string;
  imported_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProfitabilitySummary {
  cod_collected: number;
  cod_commission: number;
  card_commission: number;
  delivery_cost: number;
  pick_pack_cost: number;
  settlement_packaging_cost: number;
  settlement_charged_costs: number;
  settlement_total: number;
  product_costs: number;
  ads: number;
  payroll: number;
  misc: number;
  net_profit: number;
  delivered_orders: number;
  not_delivered_orders: number;
  unmatched_orders: number;
  matched_orders: number;
  missing_cost_skus: string[];
}

export interface PayrollStaff {
  id: number;
  name: string;
  role: string;
  active: boolean;
  // Enlace con la identidad de iComfly (migracion 0010). Nullable: una persona
  // de la planilla puede no tener todavia su match con iComfly.
  email?: string | null;
  icomfly_user_id?: number | null;
  // Extension de la centralita Zadarma (migracion 0028), p.ej. '499499-100'.
  // Nullable: quien no llama por telefono no necesita extension.
  zadarma_sip?: string | null;
  created_at: string;
  updated_at: string;
}

// Pedido de iComfly persistido con su estado de despacho y atribucion (0010).
export interface IcomflyOrderRecord {
  store_id: number;
  icomfly_order_id: string;
  order_number: string;
  shopify_display_number: string;
  status: string;
  carrier_name: string;
  tracking_number: string;
  shipped_at: string | null;
  icomfly_created_at: string | null;
  dispatch_state: "pendiente" | "despacho_solicitado" | "despachado";
  is_standby: boolean;
  confirmed_by_user_id: number | null;
  confirmed_by_name: string;
  confirmed_by_email: string;
  confirmed_at: string | null;
  confirmed_by_staff_id: number | null;
  requested_by_user_id: number | null;
  requested_by_name: string;
  requested_by_email: string;
  requested_at: string | null;
  requested_by_staff_id: number | null;
  guide_final_at: string | null;
  guide_final_source: string;
  raw_attribution: Record<string, unknown>;
  /** Migracion 20261103180000: cuando y por que se anulo en iComfly. */
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  synced_at: string;
}

export interface IcomflyAgentRecord {
  store_id: number;
  user_id: number;
  name: string;
  email: string;
  staff_id: number | null;
  metrics: Record<string, unknown>;
  synced_at: string;
}

export interface MoovinTrackingRow {
  id_package: string;
  last_name: string;
  tracking_number: string;
  latest_status: string;
  latest_code: string;
  latest_group: string;
  latest_at: string | null;
  has_incident: boolean;
  incident_reason: string;
  delivery_address: string;
  events: Array<{ code: string; group: string; title: string; description: string; date: string | null; note: string }>;
  checked_at: string;
}

/**
 * Lo que la pantalla de Finanzas usa de una guia para pintar el estado del
 * courier. Va SIN `events`: el historial es casi todo el peso de la tabla
 * (12/12/2026: 55 MB de 57 en Moovin) y solo hace falta al abrir una guia o al
 * exportar. Ver lib/courier-tracking-resumen.ts.
 */
export type MoovinTrackingResumen = Pick<
  MoovinTrackingRow,
  "id_package" | "latest_status" | "latest_group" | "latest_at" | "has_incident"
>;

export interface ForzaTrackingRow {
  store_id: number;
  guide_number: string;
  tracking_number: string;
  latest_status: string;
  latest_code: string;
  latest_group: string;
  latest_at: string | null;
  has_incident: boolean;
  incident_reason: string;
  delivery_address: string;
  receiver_name: string;
  events: Array<{ code: string; group: string; title: string; description: string; date: string | null; note: string }>;
  /** Eventos del historial completo de Forza (migracion 0048); false = los 5 hitos de antes. */
  historial?: boolean;
  checked_at: string;
}

/** Igual que MoovinTrackingResumen, para Forza. */
export type ForzaTrackingResumen = Pick<
  ForzaTrackingRow,
  "guide_number" | "tracking_number" | "latest_status" | "latest_group" | "latest_at" | "has_incident"
>;

/**
 * Rastreo de los couriers de Honduras que Kairo lee de su pagina publica
 * (Cargo Expreso y c807 Xpress), guardado en courier_shipments con su
 * courier_code. Misma forma que WYN; los grupos son los de Moovin y Forza
 * (delivered / failed / returned / in_progress / pending), que es lo que
 * entiende la deteccion de novedades.
 */
export type ShipmentTrackingRow = WynTrackingRow;

export interface WynTrackingRow {
  store_id: number;
  guide_number: string;
  tracking_number: string;
  latest_status: string;
  latest_code: string;
  latest_group: string;
  latest_at: string | null;
  has_incident: boolean;
  incident_reason: string;
  delivery_address: string;
  receiver_name: string;
  events: Array<{ code: string; group: string; title: string; description: string; date: string | null; note: string }>;
  checked_at: string;
}
