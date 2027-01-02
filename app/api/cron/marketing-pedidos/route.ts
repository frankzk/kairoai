import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron-runs";
import { guardarPedidos } from "@/lib/marketing-pedidos-guardar";
import { SurfSinTabla } from "@/lib/marketing-surf-db";

export const runtime = "nodejs";
// Nunca pre-ejecutar en el build: un cron solo corre cuando lo llaman.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Cron (cada hora, :56): guarda los pedidos con su valor, oferta y atribución
// (anónimos) y, una vez al día, costos y tasa de entrega por producto y campaña.
// Solo escribe lo que cambió. Sin la migración, responde ok y «pendiente».
async function handle() {
  try {
    const tiendas = await guardarPedidos();
    const ok = tiendas.every((t) => !("error" in t));
    return NextResponse.json({ ok, ...(ok ? {} : { error: "Alguna tienda no se pudo guardar." }), tiendas }, { status: ok ? 200 : 500 });
  } catch (error) {
    if (error instanceof SurfSinTabla) return NextResponse.json({ ok: true, pendiente: error.message });
    throw error;
  }
}

export const GET = withCronRun("marketing-pedidos", handle);
export const POST = withCronRun("marketing-pedidos", handle);
