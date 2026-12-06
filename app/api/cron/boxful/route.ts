import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron-runs";
import { BOXFUL_ENV_PREFIX, boxfulConfig } from "@/lib/boxful";
import { syncBoxfulSettlements, type BoxfulSyncSummary } from "@/lib/boxful-sync";
import { getStoreConfig } from "@/lib/stores";
import type { FinanceStoreCode } from "@/lib/store-config";
import { refreshFinanceDatasetCache } from "@/app/api/finance/_shared/orders-dataset";

export const runtime = "nodejs";
// Nunca pre-ejecutar en el build: un cron solo corre cuando lo llaman.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// POR QUE EXISTE (06/12/2026): las liquidaciones de Boxful (Honduras) se
// subían a mano bajando el Excel de app.goboxful.com cada semana. Este cron
// lee la cuenta de la tienda (lib/boxful.ts, solo lectura) y guarda en
// Liquidaciones las de los últimos 45 días que falten, solo si cuadran con lo
// que Boxful pagó (lib/boxful-sync.ts). Sin las variables BOXFUL_<PAIS>_* la
// tienda no aparece. Un error de una tienda nunca corta la otra.
const TIME_BUDGET_MS = 200_000;

async function handleGet() {
  const deadline = Date.now() + TIME_BUDGET_MS;
  const codes = (Object.keys(BOXFUL_ENV_PREFIX) as FinanceStoreCode[]).filter((c) => boxfulConfig(c));
  const results: BoxfulSyncSummary[] = [];
  for (const code of codes) {
    const store = getStoreConfig(code);
    const summary = await syncBoxfulSettlements(store, { deadline });
    results.push(summary);
    if (summary.importadas > 0)
      await refreshFinanceDatasetCache(store).catch((e) => console.warn("[cron/boxful cache]", e instanceof Error ? e.name : e));
  }
  const errores = results.filter((r) => r.error).map((r) => `${r.tienda}: ${r.error}`);
  return NextResponse.json({
    results,
    ...(errores.length ? { ok: false, error: errores.join("; ") } : {}),
  });
}

export const GET = withCronRun("boxful", handleGet);
