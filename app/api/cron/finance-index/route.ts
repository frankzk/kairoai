import { NextRequest, NextResponse } from "next/server";
import { tiendasActivas } from "@/lib/icomfly";
import { getStoreConfig } from "@/lib/stores";
import { EN_COLA, refreshFinanceDatasetCache } from "@/app/api/finance/_shared/orders-dataset";
import { withCronRun } from "@/lib/cron-runs";

export const runtime = "nodejs";
// Armar el dataset de una tienda en frio (Micro) puede tardar; con varias tiendas
// seguidas se pasaba de 60s. 300s (max de Vercel Pro) da margen. Para precalentar
// a mano sin timeout, se puede pasar ?store=mireva-cr y hacer una tienda por vez.
export const maxDuration = 300;
// El handler no usa la request ni APIs dinamicas, asi que Next lo prerenderizaria
// como estatico y el cron serviria una respuesta cacheada sin reconstruir nada.
// force-dynamic garantiza que cada invocacion ejecute refreshFinanceDatasetCache.
export const dynamic = "force-dynamic";

// Cron de Palanca 1: reconstruye la cache durable del dataset de finanzas por
// tienda (tabla finance_dataset_cache) en background, para que el "cold build"
// no caiga en el path del request del dashboard. Se ejecuta cada ~10 min (ver
// vercel.json) y las mutaciones tambien refrescan tras cada cambio.
async function run(storeFilter: string | null) {
  // Solo las tiendas encendidas: El Salvador entra cuando su iComfly esta configurado.
  const activas = tiendasActivas();
  const targets = storeFilter
    ? activas.filter((publicStore) => publicStore.code === storeFilter)
    : activas;
  const results: Array<{ store: string; row_count: number; error?: string; en_cola?: boolean }> = [];

  for (const publicStore of targets) {
    const store = getStoreConfig(publicStore.code);
    try {
      // Ya NO reescribe el indice por pedido (finance_order_index): nadie lo lee
      // y hacerlo cada hora saturaba la base (ver writeFinanceOrderIndex en
      // orders-dataset.ts). Queda como la reconstruccion horaria de respaldo.
      const rowCount = await refreshFinanceDatasetCache(store);
      // EN_COLA: otra reconstruccion corria; la hace finance-pendientes.
      results.push({ store: store.code, row_count: rowCount === EN_COLA ? 0 : rowCount, ...(rowCount === EN_COLA ? { en_cola: true } : {}) });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Error";
      results.push({ store: store.code, row_count: 0, error: message });
    }
  }

  return NextResponse.json({ ok: true, results });
}

async function handleGet(req: NextRequest) {
  return run(req.nextUrl.searchParams.get("store"));
}

export const GET = withCronRun("finance-index", handleGet);
