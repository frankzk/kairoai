import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { readWorkbook, sheetToJson } from "@/lib/xlsx";
import { getPersistedShopifyOrderForMatch, settlementShopifyMatchFields } from "@/lib/finance-matching";
import {
  deleteSettlementImport,
  listSettlementImports,
  listSettlementRows,
  updateSettlementImportCutoff,
  updateSettlementImportMatchCounts,
  updateSettlementRowFields,
} from "@/lib/finance";
import { toFriendlyErrorMessage } from "@/lib/api-errors";
import { importSettlement, mapSettlementStatus, type ParsedSettlementRow } from "@/lib/settlement-import";
import { LiquidacionDuplicadaError } from "@/lib/settlement-duplicates";
import { columnasDeDineroFaltantes, montoDeCelda as money, montosDeFilaLiquidacion } from "@/lib/settlement-columns";
import { getRequiredStoreConfig, getRequiredStoreFromSearchParams } from "@/lib/stores";
import { marcarDatasetPendiente } from "@/app/api/finance/_shared/orders-dataset";

export const runtime = "nodejs";
export const maxDuration = 60;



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
    const { settlementImport, matchedRows, statusSummary } = await importSettlement(store.id, {
      fileName: file.name,
      periodStart,
      periodEnd,
      periodLabel,
      rows: settlementRows,
      totalCollected: consolidated.total_collected,
      totalToLiquidate: consolidated.total_to_liquidate,
    });

    // El import muto settlement_rows: la tienda queda pendiente de reconstruir (cron finance-pendientes).
    // Defensivo: nunca debe romper el import si la cache falla.
    await marcarDatasetPendiente(store).catch((cacheErr) =>
      console.warn("[finance/settlements POST cache]", cacheErr)
    );

    return NextResponse.json({
      import: settlementImport,
      matched_rows: matchedRows,
      unmatched_rows: settlementRows.length - matchedRows,
      status_summary: statusSummary,
    });
  } catch (err) {
    if (err instanceof LiquidacionDuplicadaError) {
      return NextResponse.json({ error: err.message, duplicada: true }, { status: 409 });
    }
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
    await marcarDatasetPendiente(store).catch((cacheErr) =>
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
      await marcarDatasetPendiente(store).catch((cacheErr) =>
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
      await marcarDatasetPendiente(store).catch((cacheErr) =>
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
    await marcarDatasetPendiente(store).catch((cacheErr) =>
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



