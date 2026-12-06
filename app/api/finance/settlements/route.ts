import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { readWorkbook, sheetToJson } from "@/lib/xlsx";
import { buildShopifyMatchIndex, findOrderForSettlementRow } from "@/lib/order-matching";
import {
  getPersistedShopifyOrderForMatch,
  loadOrdersForMatching,
  settlementShopifyMatchFields,
  type MatchableShopifyOrder as ShopifySettlementOrder,
} from "@/lib/finance-matching";
import {
  createSettlementImport,
  deleteSettlementImport,
  insertSettlementRows,
  listSettlementImports,
  listSettlementRows,
  updateSettlementImportCutoff,
  updateSettlementImportMatchCounts,
  updateSettlementRowFields,
  upsertBoxfulFileControl,
  type InternalOrderStatus,
  type SettlementOrderItem,
  type SettlementRow,
} from "@/lib/finance";
import { toFriendlyErrorMessage } from "@/lib/api-errors";
import { columnasDeDineroFaltantes, montoDeCelda as money, montosDeFilaLiquidacion } from "@/lib/settlement-columns";
import { getRequiredStoreConfig, getRequiredStoreFromSearchParams } from "@/lib/stores";
import { refreshFinanceDatasetCache } from "@/app/api/finance/_shared/orders-dataset";

export const runtime = "nodejs";
export const maxDuration = 60;

const INSERT_BATCH_SIZE = 250;
const INSERT_CONCURRENCY = 4;

interface ParsedSettlementRow {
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

export async function GET(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return missingStoreResponse();
  try {
    const importId = Number(req.nextUrl.searchParams.get("import_id"));
    const [imports, rows] = await Promise.all([
      listSettlementImports(store.id),
      listSettlementRows(importId || undefined, store.id),
    ]);
    return NextResponse.json({ imports, rows });
  } catch (err) {
    const message = toFriendlyErrorMessage(err, "Error al leer liquidaciones");
    return NextResponse.json({ imports: [], rows: [], error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const store = getRequiredStoreConfig(form.get("store"));
    if (!store) return missingStoreResponse();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Archivo requerido" }, { status: 400 });
    }

    const periodStart = nullableDate(String(form.get("period_start") ?? ""));
    const periodEnd = nullableDate(String(form.get("period_end") ?? ""));
    const periodLabel =
      String(form.get("period_label") ?? "").trim() || (periodEnd ? `Corte ${periodEnd}` : "");

    const workbook = readWorkbook(await file.arrayBuffer());
    const settlementRows = parseSettlementRows(workbook);
    if (!settlementRows.length) {
      return NextResponse.json({ error: "No se encontraron filas en la hoja Envios" }, { status: 400 });
    }
    // Un Excel con otros titulos entraria con todos los montos en 0 sin avisar
    // (paso con el formato nuevo de Boxful, 05/11/2026). Mejor no importarlo.
    const faltantes = columnasDeDineroFaltantes(settlementRows[0].raw);
    if (faltantes.length) {
      return NextResponse.json(
        {
          error: `El archivo no trae las columnas de dinero que Kairo conoce (${faltantes.join("; ")}). No se importó: avisa para agregar el formato nuevo.`,
        },
        { status: 400 }
      );
    }

    const consolidated = parseConsolidated(workbook);
    const shopifyOrders = await loadOrdersForMatching(
      periodStart ?? inferEarliestDate(settlementRows),
      store.id
    );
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
        file_name: file.name,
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
          file_name: file.name,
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

    // El import muto settlement_rows: refresca la cache durable del dataset.
    // Defensivo: nunca debe romper el import si la cache falla.
    await refreshFinanceDatasetCache(store).catch((cacheErr) =>
      console.warn("[finance/settlements POST cache]", cacheErr)
    );

    return NextResponse.json({
      import: settlementImport,
      matched_rows: matchedRows,
      unmatched_rows: settlementRows.length - matchedRows,
      status_summary: statusSummary,
    });
  } catch (err) {
    const message = toFriendlyErrorMessage(err, "Error al importar liquidacion");
    console.error("[finance/settlements POST]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return missingStoreResponse();
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!id) return NextResponse.json({ error: "id requerido" }, { status: 400 });

  try {
    await deleteSettlementImport(id, store.id);
    await refreshFinanceDatasetCache(store).catch((cacheErr) =>
      console.warn("[finance/settlements DELETE cache]", cacheErr)
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = toFriendlyErrorMessage(err, "Error al eliminar liquidacion");
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// Match manual de una fila de liquidacion "sin match":
//   body { id, order }  -> vincula la fila al pedido Shopify (#MCRC / numero).
//   body { id, unmatch:true } -> deshace el vinculo manual (vuelve a sin match).
// Fija manual_match para que el re-emparejar automatico no lo revierta.
export async function PATCH(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return missingStoreResponse();
  const body = await req.json().catch(() => null);

  // Corregir la fecha de corte de una liquidacion: body { import_id, period_end }.
  if (body?.import_id != null) {
    const importId = Number(body.import_id);
    const periodEnd = fechaDeCorte(body.period_end);
    if (!Number.isInteger(importId) || importId <= 0) {
      return NextResponse.json({ error: "Liquidación no válida" }, { status: 400 });
    }
    if (!periodEnd) {
      return NextResponse.json({ error: "Indica una fecha de corte válida" }, { status: 400 });
    }
    try {
      const updated = await updateSettlementImportCutoff(importId, store.id, periodEnd);
      if (!updated) return NextResponse.json({ error: "Liquidación no encontrada" }, { status: 404 });
      await refreshFinanceDatasetCache(store).catch((cacheErr) =>
        console.warn("[finance/settlements PATCH cache]", cacheErr)
      );
      return NextResponse.json({ ok: true, import: updated });
    } catch (err) {
      const message = toFriendlyErrorMessage(err, "Error al corregir la fecha de corte");
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  const id = Number(body?.id);
  if (!id) return NextResponse.json({ error: "id de fila requerido" }, { status: 400 });

  try {
    if (body?.unmatch) {
      const row = await updateSettlementRowFields(store.id, id, {
        ...settlementShopifyMatchFields(null),
        manual_match: false,
      });
      if (!row) return NextResponse.json({ error: "Fila de liquidacion no encontrada" }, { status: 404 });
      await recomputeSettlementImportCounts(row.import_id, store.id);
      await refreshFinanceDatasetCache(store).catch((cacheErr) =>
        console.warn("[finance/settlements PATCH cache]", cacheErr)
      );
      return NextResponse.json({ ok: true, row });
    }

    const ref = String(body?.order ?? "").trim();
    if (!ref) return NextResponse.json({ error: "Indica el pedido (ej. #MCRC16498)" }, { status: 400 });
    const shopify = await getPersistedShopifyOrderForMatch(store.id, ref);
    if (!shopify) {
      return NextResponse.json(
        { error: `No encontramos el pedido "${ref}" en Shopify (${store.code}).` },
        { status: 404 }
      );
    }
    const row = await updateSettlementRowFields(store.id, id, {
      ...settlementShopifyMatchFields(shopify),
      manual_match: true,
    });
    if (!row) return NextResponse.json({ error: "Fila de liquidacion no encontrada" }, { status: 404 });
    await recomputeSettlementImportCounts(row.import_id, store.id);
    await refreshFinanceDatasetCache(store).catch((cacheErr) =>
      console.warn("[finance/settlements PATCH cache]", cacheErr)
    );
    return NextResponse.json({ ok: true, row });
  } catch (err) {
    const message = toFriendlyErrorMessage(err, "Error al vincular el pedido");
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// Recalcula los contadores match/sin-match del import tras un cambio manual.
async function recomputeSettlementImportCounts(importId: number, storeId: number): Promise<void> {
  const rows = await listSettlementRows(importId, storeId);
  const matched = rows.filter((row) => row.match_status === "matched").length;
  await updateSettlementImportMatchCounts(importId, storeId, matched, rows.length - matched);
}

function missingStoreResponse() {
  return NextResponse.json(
    { error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" },
    { status: 400 }
  );
}

function parseSettlementRows(workbook: XLSX.WorkBook): ParsedSettlementRow[] {
  const sheet = workbook.Sheets.Envios ?? workbook.Sheets[workbook.SheetNames[0]];
  const rows = sheetToJson<Record<string, unknown>>(sheet, {
    defval: "",
    raw: false,
  });

  return rows
    .map((raw) => {
      const firstName = text(raw.Nombre);
      const lastName = text(raw.Apellido);
      const settlementStatus = text(raw.Estado);
      return {
        raw,
        guide_number: text(raw["No. Guia"]),
        order_name: text(raw.Orden),
        store_order_number: text(raw["No. Orden tienda"]),
        customer_name: `${firstName} ${lastName}`.trim(),
        first_name: firstName,
        last_name: lastName,
        customer_phone: text(raw.Telefono),
        created_on: parseDate(text(raw["Creado en"])),
        courier: text(raw.Courier),
        // Boxful cambio los titulos de dinero: lib/settlement-columns.ts lee los dos formatos.
        ...montosDeFilaLiquidacion(raw),
        settlement_status: settlementStatus,
        internal_status: mapSettlementStatus(settlementStatus),
      };
    })
    .filter((row) => row.order_name || row.guide_number);
}

function parseConsolidated(workbook: XLSX.WorkBook): {
  total_collected: number;
  total_to_liquidate: number;
} {
  const sheet = workbook.Sheets.Consolidado;
  if (!sheet) return { total_collected: 0, total_to_liquidate: 0 };

  const rows = sheetToJson<Record<string, unknown>>(sheet, {
    header: ["description", "amount"],
    defval: "",
    raw: false,
  });

  let totalCollected = 0;
  let totalToLiquidate = 0;
  for (const row of rows) {
    const description = text(row.description).toLowerCase();
    if (description.includes("total colectado")) totalCollected = money(row.amount);
    if (description.includes("monto a liquidar") || description.includes("total a recibir")) {
      totalToLiquidate = money(row.amount);
    }
  }
  return { total_collected: totalCollected, total_to_liquidate: totalToLiquidate };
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

function mapSettlementStatus(status: string): InternalOrderStatus {
  const lower = status.toLowerCase();
  if (lower.includes("entregado") && !lower.includes("no entregado")) return "delivered";
  if (lower.includes("no entregado") || lower.includes("devuelto")) return "not_delivered";
  return "pending";
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function parseDate(value: string): string | null {
  if (!value) return null;
  const parts = value.split(/[/-]/).map(Number);
  if (parts.length === 3 && parts[2] > 1900) {
    const [day, month, year] = parts;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

/** "AAAA-MM-DD" de un dia que existe, entre 2020 y 2100; si no, null. */
function fechaDeCorte(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (year < 2020 || year > 2100) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? raw : null;
}

function nullableDate(value: string): string | null {
  return value ? value : null;
}

function inferEarliestDate(rows: ParsedSettlementRow[]): string | null {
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
