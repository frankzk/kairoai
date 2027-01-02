import { NextResponse } from "next/server";
import { withCronRun } from "@/lib/cron-runs";
import { sincronizarMeta } from "@/lib/marketing-meta-sync";
import { SurfSinTabla } from "@/lib/marketing-surf-db";

export const runtime = "nodejs";
// Nunca pre-ejecutar en el build: un cron solo corre cuando lo llaman.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Cron (cada 15 minutos): guarda las métricas de Meta por hora y por día, el
// estado de campañas, conjuntos y anuncios, y el historial de cambios. Solo lee
// de Meta. Una cuenta con error no detiene a las demás; la corrida falla solo si
// ninguna cuenta se pudo leer. Sin la migración, responde ok y «pendiente».
async function handle() {
  try {
    const { cuentas } = await sincronizarMeta();
    const conError = cuentas.filter((c) => c.error);
    const ok = cuentas.length === 0 || conError.length < cuentas.length;
    return NextResponse.json(
      { ok, ...(ok ? {} : { error: `Ninguna cuenta de Meta se pudo leer completa. ${conError[0]?.error ?? ""}`.trim() }), cuentas },
      { status: ok ? 200 : 500 },
    );
  } catch (error) {
    if (error instanceof SurfSinTabla) return NextResponse.json({ ok: true, pendiente: error.message });
    throw error;
  }
}

export const GET = withCronRun("marketing-meta", handle);
export const POST = withCronRun("marketing-meta", handle);
