// Las guías detrás de una cifra del reporte "Efectividad por paquetería" de
// Gestión (05/12/2026): logística hace clic en "En ruta: 255" y ve cuáles son.
//
//   GET ?store=&period=&start=&end=&courier=wyn&status=en_route
//   status: un estado de Kairo, o "dispatched" (todos los despachados).
//
// Misma cohorte y mismos estados que /api/finance/kpis, así la lista coincide
// con la cifra. Devuelve guía, pedido, estado y fechas: ningún dato del cliente.
import { NextRequest, NextResponse } from "next/server";
import { toFriendlyErrorMessage } from "@/lib/api-errors";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { getKpiWindows, isCourierGuideFilter, listCourierGuides, type KpiRange } from "@/lib/finance-orders";
import { getOrdersDataset } from "../../_shared/orders-dataset";

export const runtime = "nodejs";
export const maxDuration = 60;

const KPI_RANGES: KpiRange[] = ["today", "yesterday", "7d", "30d", "month", "all", "custom"];
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const headers = { "Cache-Control": "private, no-store" };

const dateKey = (value: string | null) => {
  const trimmed = (value || "").trim();
  return DATE_KEY_RE.test(trimmed) ? trimmed : "";
};

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const store = getRequiredStoreFromSearchParams(params);
  if (!store) {
    return NextResponse.json({ error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" }, { status: 400, headers });
  }
  const period = KPI_RANGES.includes(params.get("period") as KpiRange) ? (params.get("period") as KpiRange) : "all";
  const start = dateKey(params.get("start"));
  const end = dateKey(params.get("end"));
  if (period === "custom" && (!start || !end || start > end)) {
    return NextResponse.json({ error: "period=custom requiere start y end (YYYY-MM-DD, start <= end)" }, { status: 400, headers });
  }
  const courier = (params.get("courier") || "").trim().slice(0, 120);
  const status = params.get("status");
  if (!courier || !isCourierGuideFilter(status)) {
    return NextResponse.json({ error: "Indica la paquetería y el estado que quieres ver." }, { status: 400, headers });
  }

  try {
    const { rows, settlementTraceByKey } = await getOrdersDataset(store, ["rows", "settlementTraceByKey"]);
    // Días en la hora de la tienda, igual que el reporte.
    const win = getKpiWindows(period, new Date(), { start, end }, store.timezone);
    const { label, guides } = listCourierGuides(rows, settlementTraceByKey, win, courier, status);
    return NextResponse.json({ courier: { id: courier, label }, status, total: guides.length, guides }, { headers });
  } catch (err) {
    return NextResponse.json(
      { error: toFriendlyErrorMessage(err, "No se pudieron leer las guías de esa paquetería") },
      { status: 500, headers }
    );
  }
}
