import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron-runs";
import { tiendasConDrop } from "@/lib/drop";
import { syncDropOrders, type DropSyncSummary } from "@/lib/drop-db";

export const runtime = "nodejs";
// Nunca pre-ejecutar en el build: un cron solo corre cuando lo llaman.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POR QUE EXISTE (02/12/2026): El Salvador despacha por Drop (app.soydrop.com)
// y Kairo no sabia que pasaba con el pedido alla: si Drop ya genero la guia,
// cuanto cobro el envio o si lo cancelo. Este cron lee de la API oficial de
// Drop (solo lectura) lo que cambio desde la ultima corrida y lo guarda en
// drop_orders (lib/drop-db.ts). El webhook de Drop ya lo usa iComfly: por eso
// se consulta, no se escucha.
// Sin las variables DROP_<PAIS>_* la tienda no aparece; sin la migracion
// responde ok con `pendiente`. Un error de una tienda nunca corta la otra.
const TIME_BUDGET_MS = 45_000;

async function handleGet() {
  const deadline = Date.now() + TIME_BUDGET_MS;
  const tiendas = tiendasConDrop();
  const results: DropSyncSummary[] = [];
  for (let i = 0; i < tiendas.length; i += 1) {
    // El tiempo se reparte: cada tienda tiene su parte del presupuesto.
    const tope = Date.now() + Math.max(0, deadline - Date.now()) / (tiendas.length - i);
    results.push(await syncDropOrders(tiendas[i], tope));
  }
  const errores = results.filter((r) => r.error).map((r) => `${r.store}: ${r.error}`);
  return NextResponse.json({
    results,
    ...(errores.length ? { ok: false, error: errores.join("; ") } : {}),
  });
}

export const GET = withCronRun("drop", handleGet);
