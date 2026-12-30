import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron-runs";
import { trabajarCola } from "@/lib/marketing-publicador-cola";
import { PublicadorSinTabla } from "@/lib/marketing-publicador-db";

export const runtime = "nodejs";
// Nunca pre-ejecutar en el build: un cron solo corre cuando lo llaman.
export const dynamic = "force-dynamic";
// Trabaja hasta CORRIDA_MS (110 s) y termina el paso que ya empezó.
export const maxDuration = 300;

// Cron (cada minuto): avanza los anuncios que el Publicador de Marketing tiene
// en la cola, venga el lote de la pantalla o del conector MCP. Todo se crea EN
// PAUSA. Si la corrida anterior sigue trabajando una cuenta, esta la salta.
// Sin nada en la cola (o sin la migración) es una sola consulta y responde ok.
async function handle() {
  try {
    const corrida = await trabajarCola();
    const ok = corrida.fallas.length === 0;
    // Un anuncio con error no es una falla del cron: se ve en su lote.
    return NextResponse.json({ ok, ...(ok ? {} : { error: corrida.fallas.join(" · ") }), ...corrida }, { status: ok ? 200 : 500 });
  } catch (error) {
    if (error instanceof PublicadorSinTabla) return NextResponse.json({ ok: true, pendiente: error.message });
    throw error;
  }
}

export const GET = withCronRun("marketing-publicador", handle);
export const POST = withCronRun("marketing-publicador", handle);
