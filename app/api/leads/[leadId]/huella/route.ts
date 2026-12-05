// Huella del cliente del lead en la red de iComfly (lib/icomfly-huella.ts):
// cómo le fue a ese teléfono con TODAS las tiendas de iComfly, no solo con esta.
// La ficha la pide aparte de los pedidos, y solo si el cliente ya tiene alguno
// en la tienda (iComfly no responde por otros y cuenta las consultas).
import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { getDB } from "@/lib/db";
import { huellaDeTelefono } from "@/lib/icomfly-huella";

export const runtime = "nodejs";
export const maxDuration = 15;
const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest, ctx: { params: { leadId: string } }) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) {
    return NextResponse.json({ error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" }, { status: 400, headers });
  }
  const leadId = Number(ctx.params.leadId);
  if (!Number.isFinite(leadId) || leadId <= 0) {
    return NextResponse.json({ error: "leadId invalido" }, { status: 400, headers });
  }
  try {
    // El teléfono sale del lead (de la base), nunca de la pantalla.
    const { data: lead, error } = await getDB().from("leads").select("id,phone").eq("store_id", store.id).eq("id", leadId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!lead) return NextResponse.json({ error: "lead no encontrado" }, { status: 404, headers });
    const huella = await huellaDeTelefono(store.code, String((lead as { phone: string }).phone));
    return NextResponse.json({ huella }, { headers });
  } catch {
    // Sin huella la ficha se ve igual: no es un error para la asesora.
    return NextResponse.json({ huella: null }, { headers });
  }
}
