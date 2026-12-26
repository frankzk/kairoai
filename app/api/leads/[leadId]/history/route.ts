import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { getLeadHistory } from "@/lib/leads";
import { readLeadOwners } from "@/lib/leads-duenas-db";

export const runtime = "nodejs";
export const maxDuration = 20;

// GET: historial de gestiones (lead_calls) de un lead, para el timeline del
// drawer, y a nombre de quién ha estado (duenas).
export async function GET(req: NextRequest, ctx: { params: { leadId: string } }) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) {
    return NextResponse.json({ error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" }, { status: 400 });
  }
  const leadId = Number(ctx.params.leadId);
  if (!Number.isFinite(leadId)) {
    return NextResponse.json({ error: "leadId invalido" }, { status: 400 });
  }
  try {
    const history = await getLeadHistory(store.id, leadId);
    // Las dueñas acompañan: si fallan, el historial de gestiones sale igual.
    const duenas = await readLeadOwners(store.id, leadId, history).catch((err) => {
      console.warn(`[leads] historial sin dueñas: ${err instanceof Error ? err.message : err}`);
      return [];
    });
    return NextResponse.json({ history, duenas });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al leer el historial";
    return NextResponse.json({ history: [], error: message }, { status: 500 });
  }
}
