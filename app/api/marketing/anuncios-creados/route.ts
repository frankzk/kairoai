import { NextRequest } from "next/server";
import { marketingReply, marketingStoreFromParams } from "@/lib/marketing-access";
import { periodFromParams } from "@/lib/marketing-dates";
import { leerAnunciosCreados } from "@/lib/marketing-anuncios-creados-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POR QUE EXISTE (11/12/2026): la Tendencia del CPA muestra cuántos anuncios
// de Meta se crearon cada día, debajo del gasto. Solo lectura.
export async function GET(req: NextRequest) {
  const store = marketingStoreFromParams(req.nextUrl.searchParams);
  if (!store) return marketingReply({ error: "store=mireva-cr, mireva-hn o mireva-sv requerido y autorizado." }, 400);
  const period = periodFromParams(req.nextUrl.searchParams);
  if (!period) return marketingReply({ error: "Indica un rango válido de hasta 93 días." }, 400);
  try {
    return marketingReply(await leerAnunciosCreados(store.code, period.from, period.to));
  } catch {
    return marketingReply({ error: "No se pudieron leer los anuncios de Meta." }, 502);
  }
}
