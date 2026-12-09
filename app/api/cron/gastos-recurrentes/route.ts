import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron-runs";
import { generarGastosRecurrentes } from "@/lib/gastos-recurrentes-db";

export const runtime = "nodejs";
// Nunca pre-ejecutar en el build: un cron solo corre cuando lo llaman.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POR QUE EXISTE (09/12/2026): los cobros fijos (iComfly, Shopify, Zadarma…)
// se cargaban a mano cada mes en Gastos › Varios y se olvidaban. Una vez al
// día crea el gasto del mes de cada recurrente al que ya le llegó su día, en la
// moneda de la tienda (lib/gastos-recurrentes.ts). Sin la tabla responde ok
// sin hacer nada.
async function handleGet() {
  const resultados = await generarGastosRecurrentes();
  const errores = resultados.filter((r) => r.estado === "error");
  return NextResponse.json({
    resultados,
    creados: resultados.filter((r) => r.estado === "creado").length,
    ...(errores.length ? { ok: false, error: errores.map((e) => `#${e.id} ${e.tienda}: ${e.detalle}`).join("; ") } : {}),
  });
}

export const GET = withCronRun("gastos-recurrentes", handleGet);
