// "Traer de Boxful" en Liquidaciones: lo mismo que el cron diario
// (lib/boxful-sync.ts), a pedido. Permiso de finanzas (lib/permisos.ts, /api/finance).
import { NextRequest, NextResponse } from "next/server";
import { BOXFUL_ENV_PREFIX } from "@/lib/boxful";
import { BOXFUL_DESDE_MINIMO, syncBoxfulSettlements } from "@/lib/boxful-sync";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { refreshFinanceDatasetCache } from "@/app/api/finance/_shared/orders-dataset";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return NextResponse.json({ error: "Indica la tienda." }, { status: 400 });
  if (!BOXFUL_ENV_PREFIX[store.code])
    return NextResponse.json({ error: "Esta tienda no lee sus liquidaciones de Boxful." }, { status: 400 });
  // ?desde=YYYY-MM-DD: el historial desde ese día, por tramos. Lo que no
  // alcance en este pedido sigue en el próximo (lo ya importado se salta).
  const desde = req.nextUrl.searchParams.get("desde");
  if (desde && (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || desde < BOXFUL_DESDE_MINIMO || Number.isNaN(Date.parse(desde))))
    return NextResponse.json({ error: `«Desde» debe ser una fecha desde ${BOXFUL_DESDE_MINIMO}.` }, { status: 400 });
  const summary = await syncBoxfulSettlements(store, {
    deadline: Date.now() + 200_000,
    desde: desde && desde < new Date().toISOString().slice(0, 10) ? desde : undefined,
  });
  if (summary.importadas > 0)
    await refreshFinanceDatasetCache(store).catch((e) => console.warn("[finance/boxful-sync cache]", e instanceof Error ? e.name : e));
  return NextResponse.json(summary, { status: summary.ok ? 200 : 502 });
}
