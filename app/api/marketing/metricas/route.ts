// Las métricas de Meta que guarda el cron marketing-meta, con el estado, el
// presupuesto base y las subidas de hoy (surf scaling, 02/01/2027). Solo lee la
// base: no llama a Meta. Sin la migración responde {pendiente}.
import { NextRequest } from "next/server";
import { marketingAccess, marketingReply, MARKETING_NO_ACCESS } from "@/lib/marketing-access";
import { leerMetricas, vistaDe } from "@/lib/marketing-metricas-server";
import { SurfSinTabla } from "@/lib/marketing-surf-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const allowed = marketingAccess(req);
  if (!allowed) return marketingReply({ error: MARKETING_NO_ACCESS }, 403);
  const pedido = vistaDe(req.nextUrl.searchParams);
  if (!pedido) return marketingReply({ error: "Consulta inválida." }, 400);
  try {
    return marketingReply(await leerMetricas(allowed.store.id, pedido));
  } catch (error) {
    if (error instanceof SurfSinTabla) return marketingReply({ pendiente: error.message });
    return marketingReply({ error: "No se pudieron leer las métricas de Meta guardadas." }, 503);
  }
}
