// Una liquidación de Boxful (lista de /settlement/client, lib/boxful.ts) como
// la importa Kairo: las mismas filas y columnas que el Excel de Boxful.
//
// Los montos de cada envío no traen el nombre del Excel ("Tarifa",
// "Pick&Pack"…) y algunos vienen en dos versiones (moneda local y otra). Para
// no adivinar, cada columna se toma del campo cuya suma da el total que la
// misma liquidación declara (shipmentAmount, pickAndPackCostAmount…). Si
// ningún campo cuadra, o lo liquidado por fila no da lo pagado, la
// liquidación NO se importa: se informa "no cuadra" y queda la subida manual.
//
// Puro: se prueba en tests/boxful-settlements.test.ts.
import type { ParsedSettlementRow } from "./settlement-import";
import { mapSettlementStatus } from "./settlement-import";

export interface BoxfulShipment {
  shipmentNumber?: string | null;
  orderNumber?: string | null;
  storeOrderNumber?: string | null;
  customerName?: string | null;
  customerLastname?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  customerAddress?: string | null;
  createdAt?: string | null;
  statusDescription?: string | null;
  serviceType?: string | null;
  type?: string | null;
  cod?: boolean | null;
  Courier?: { name?: string | null } | null;
  [money: string]: unknown;
}

export interface BoxfulSettlement {
  id?: string;
  confirmationNumber?: string | null;
  createdAt?: string | null;
  codAmount?: number | null;
  comissionAmount?: number | null;
  shipmentAmount?: number | null;
  packingCostAmount?: number | null;
  pickAndPackCostAmount?: number | null;
  storageAmount?: number | null;
  extrasAmount?: number | null;
  loanAmount?: number | null;
  creditsAmount?: number | null;
  total?: number | null;
  shipments?: BoxfulShipment[] | null;
}

type Column = "cod_amount" | "cod_commission" | "delivery_cost" | "pick_pack_cost" | "packaging_cost";

/** Columna del Excel → total de la liquidación que debe dar su suma → campos candidatos del envío. */
export const BOXFUL_COLUMNS: Record<Column, { excel: string; total: keyof BoxfulSettlement; fields: string[] }> = {
  cod_amount: { excel: "Colectado", total: "codAmount", fields: ["codAmount", "initialCodAmount"] },
  cod_commission: { excel: "Com. Colectado", total: "comissionAmount", fields: ["codComissionAmount", "courierCodComissionAmount"] },
  delivery_cost: { excel: "Tarifa", total: "shipmentAmount", fields: ["shippingCost", "courierPrice", "total"] },
  pick_pack_cost: { excel: "Pick&Pack", total: "pickAndPackCostAmount", fields: ["pickAndPackLocalCost", "pickAndPackCost"] },
  packaging_cost: { excel: "Empaque", total: "packingCostAmount", fields: ["bagPerOrderLocalCost", "bagPerOrderCost"] },
};

const num = (value: unknown): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const texto = (value: unknown) => (value == null ? "" : String(value).trim());

/** Diferencia aceptada por redondeos: 1 de la moneda o 1 centavo por envío. */
export const tolerancia = (rows: number) => Math.max(1, rows * 0.01);

const entregado = (s: BoxfulShipment) => mapSettlementStatus(texto(s.statusDescription)) === "delivered";

/**
 * "Colectado" sacado de la propia fila: lo liquidado más lo que Boxful cobró
 * (comisión, tarifa, pick&pack, empaque). Es la cuenta del Excel, así que
 * vale para cualquier envío, también uno con un estado que Kairo no reconoce
 * o un cobro parcial. Visto el 06/12/2026: en la liquidación del 18/11 el
 * monto a cobrar de algún envío no daba lo colectado.
 */
export const COLECTADO_DERIVADO = "derivado";

/**
 * Lo colectado de un envío según el campo: un no entregado no colecta, aunque
 * el envío conserve el monto a cobrar (en el Excel, Colectado 0).
 */
function valor(
  s: BoxfulShipment,
  column: Column,
  field: string,
  campos?: Partial<Record<Column, string | null>>,
): number {
  if (column === "cod_amount" && field === COLECTADO_DERIVADO) {
    const otro = (c: Column) => (campos?.[c] ? num(s[campos[c]!]) : 0);
    const derivado = r2(
      num(s.settlementAmount) + otro("cod_commission") + otro("delivery_cost") + otro("pick_pack_cost") + otro("packaging_cost"),
    );
    // Si el monto a cobrar del envío da lo mismo (± redondeo), se usa ese.
    const cobro = entregado(s) ? num(s.codAmount) : 0;
    return Math.abs(derivado - cobro) < 0.05 ? cobro : derivado;
  }
  if (column === "cod_amount" && !entregado(s)) return 0;
  return num(s[field]);
}

export interface Cuadre {
  ok: boolean;
  /** Campo elegido por columna (null = ninguno cuadra). */
  campos: Record<Column, string | null>;
  /** Liquidado de las filas, lo que Boxful pagó y lo que descuenta aparte (almacenamiento…). */
  liquidadoFilas: number;
  pagado: number;
  descuentosAparte: number;
  problemas: string[];
}

export function cuadreDe(s: BoxfulSettlement): Cuadre {
  const ships = s.shipments ?? [];
  const tol = tolerancia(ships.length);
  const problemas: string[] = [];
  const campos = {} as Record<Column, string | null>;
  // Colectado al final: su respaldo (COLECTADO_DERIVADO) usa las otras columnas.
  const orden = (Object.keys(BOXFUL_COLUMNS) as Column[]).sort((a, b) => Number(a === "cod_amount") - Number(b === "cod_amount"));
  for (const column of orden) {
    const def = BOXFUL_COLUMNS[column];
    const total = num(s[def.total]);
    const candidatos = column === "cod_amount" ? [...def.fields, COLECTADO_DERIVADO] : def.fields;
    const field =
      candidatos.find((f) => Math.abs(ships.reduce((acc, x) => acc + valor(x, column, f, campos), 0) - total) <= tol) ?? null;
    campos[column] = field;
    if (!field) problemas.push(`${def.excel}: ningún campo suma ${r2(total)}`);
  }
  const liquidadoFilas = r2(ships.reduce((acc, x) => acc + num(x.settlementAmount), 0));
  const pagado = r2(num(s.total));
  // Lo que Boxful descuenta de la liquidación y no reparte por envío.
  const descuentosAparte = r2(num(s.storageAmount) + num(s.extrasAmount) + num(s.loanAmount) + num(s.creditsAmount));
  if (Math.abs(liquidadoFilas - descuentosAparte - pagado) > tol)
    problemas.push(`Liquidado por envío ${liquidadoFilas} − ${descuentosAparte} aparte no da lo pagado ${pagado}`);
  if (!ships.length) problemas.push("sin envíos");
  if (!texto(s.confirmationNumber)) problemas.push("sin número de confirmación");
  return { ok: problemas.length === 0, campos, liquidadoFilas, pagado, descuentosAparte, problemas };
}

/** "2026-12-04T16:13:29Z" → "2026-12-04" en la hora de la tienda. */
export function fechaLocal(iso: string | null | undefined, timeZone: string): string | null {
  const t = Date.parse(texto(iso));
  if (!Number.isFinite(t)) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
}

const ddmmyyyy = (date: string | null) => (date ? date.split("-").reverse().join("/") : "");

/** Nombre con que Boxful identifica la liquidación (el del Excel que se descarga). */
export const nombreDeLiquidacion = (s: Pick<BoxfulSettlement, "confirmationNumber">) =>
  `Liquidación ${texto(s.confirmationNumber)}.xlsx`;

/** Si un archivo ya importado es esta liquidación ("… (1).xlsx" incluido). */
export function esLaMismaLiquidacion(fileName: string, confirmationNumber: string): boolean {
  const c = texto(confirmationNumber);
  if (!c) return false;
  const nombre = fileName.replace(/\.xlsx?$/i, "").replace(/\s*\(\d+\)\s*$/, "");
  return nombre.split(/\s+/).includes(c);
}

/** Las filas de la liquidación, con las columnas elegidas por el cuadre. */
export function filasDeLiquidacion(
  s: BoxfulSettlement,
  campos: Record<Column, string | null>,
  timeZone: string,
): ParsedSettlementRow[] {
  return (s.shipments ?? []).map((x) => {
    const m = (column: Column) => {
      const field = campos[column];
      return field ? r2(valor(x, column, field, campos)) : 0;
    };
    const status = texto(x.statusDescription);
    const created = fechaLocal(x.createdAt, timeZone);
    const first = texto(x.customerName);
    const last = texto(x.customerLastname);
    const money = {
      cod_amount: m("cod_amount"),
      cod_commission: m("cod_commission"),
      delivery_cost: m("delivery_cost"),
      pick_pack_cost: m("pick_pack_cost"),
      packaging_cost: m("packaging_cost"),
      amount_to_liquidate: r2(num(x.settlementAmount)),
    };
    const pago = x.cod || texto(x.serviceType).toLowerCase() === "cod" ? "PCE" : texto(x.serviceType);
    // La copia de la fila con los nombres del Excel: así la leen Re-emparejar
    // y los informes, igual que una fila subida a mano.
    const raw: Record<string, unknown> = {
      "No. Guia": texto(x.shipmentNumber),
      Orden: texto(x.orderNumber),
      "No. Orden tienda": texto(x.storeOrderNumber) || "-",
      Nombre: first,
      Apellido: last,
      Telefono: texto(x.customerPhone),
      Correo: texto(x.customerEmail),
      Direccion: texto(x.customerAddress),
      "Creado en": ddmmyyyy(created),
      Courier: texto(x.Courier?.name),
      Tipo: texto(x.type),
      Pago: pago,
      Colectado: money.cod_amount.toFixed(2),
      "Com. Colectado": money.cod_commission.toFixed(2),
      Tarifa: money.delivery_cost.toFixed(2),
      "Pick&Pack": money.pick_pack_cost.toFixed(2),
      Empaque: money.packaging_cost.toFixed(2),
      Liquidado: money.amount_to_liquidate.toFixed(2),
      Estado: status,
      Origen: "Boxful (lectura automática)",
    };
    return {
      raw,
      guide_number: texto(x.shipmentNumber),
      order_name: texto(x.orderNumber),
      store_order_number: texto(x.storeOrderNumber) || "-",
      customer_name: `${first} ${last}`.trim(),
      first_name: first,
      last_name: last,
      customer_phone: texto(x.customerPhone),
      created_on: created,
      courier: texto(x.Courier?.name),
      service_type: pago,
      ...money,
      card_commission: 0,
      settlement_status: status,
      internal_status: mapSettlementStatus(status),
    };
  });
}

/** Columnas comparadas contra una liquidación ya subida a mano (simulación). */
export const CAMPOS_COMPARADOS = [
  "cod_amount",
  "cod_commission",
  "delivery_cost",
  "pick_pack_cost",
  "packaging_cost",
  "amount_to_liquidate",
  "settlement_status",
] as const;

export function compararConExcel(
  nuevas: Array<Pick<ParsedSettlementRow, "guide_number" | (typeof CAMPOS_COMPARADOS)[number]>>,
  guardadas: Array<Pick<ParsedSettlementRow, "guide_number" | (typeof CAMPOS_COMPARADOS)[number]>>,
) {
  const porGuia = new Map(guardadas.map((g) => [texto(g.guide_number).toUpperCase(), g]));
  let enAmbas = 0;
  const distintas: Record<string, number> = {};
  for (const n of nuevas) {
    const g = porGuia.get(texto(n.guide_number).toUpperCase());
    if (!g) continue;
    enAmbas += 1;
    for (const campo of CAMPOS_COMPARADOS) {
      const a = n[campo];
      const b = g[campo];
      const igual = typeof a === "number" ? Math.abs(a - Number(b)) < 0.01 : texto(a) === texto(b);
      if (!igual) distintas[campo] = (distintas[campo] ?? 0) + 1;
    }
  }
  return { filas_boxful: nuevas.length, filas_excel: guardadas.length, en_ambas: enAmbas, distintas };
}
