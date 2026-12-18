import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { periodoExacto } from "@/lib/leads-productividad-leads";
import { esCeldaDespacho } from "@/lib/productividad-despacho";
import { listPedidosDeLaCelda, MAX_PEDIDOS_LISTA } from "@/lib/productividad-despacho-pedidos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// GET: los pedidos detrás de un número de Productividad de despacho (Gestión),
// para seguimiento y auditoría (18/12/2026):
//   ?store=…&from=<ISO>&to=<ISO>&persona=<nombre de la fila>&celda=<columna>
// El periodo es el EXACTO que devolvió /api/finance/productividad, para que la
// lista tenga tantos pedidos como el número que se apretó. Mismos permisos que
// la tabla (el middleware protege /api/finance). Solo se llama al apretar.
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const store = getRequiredStoreFromSearchParams(sp);
  if (!store) {
    return NextResponse.json({ error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" }, { status: 400 });
  }
  const celda = sp.get("celda");
  if (!esCeldaDespacho(celda)) return NextResponse.json({ error: "Columna inválida." }, { status: 400 });
  const persona = (sp.get("persona") ?? "").trim();
  if (!persona || persona.length > 200) return NextResponse.json({ error: "Persona requerida." }, { status: 400 });
  const periodo = periodoExacto(sp.get("from"), sp.get("to"));
  if (!periodo) return NextResponse.json({ error: "Periodo inválido." }, { status: 400 });

  try {
    const r = await listPedidosDeLaCelda(store.id, periodo.fromIso, periodo.toIso, persona, celda);
    return NextResponse.json(
      { celda, persona, from: periodo.fromIso, to: periodo.toIso, max: MAX_PEDIDOS_LISTA, ...r },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    return NextResponse.json({ pedidos: [], error: err instanceof Error ? err.message : "Error al leer los pedidos" }, { status: 500 });
  }
}
