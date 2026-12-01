import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { getNovedadesDePersona } from "@/lib/incidents";
import { identidadActual } from "@/lib/identidad";
import { periodoExacto } from "@/lib/leads-productividad-leads";
import { MAX_NOVEDADES_LISTA, nombreDeActor } from "@/lib/productividad-novedades";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Un nombre de persona razonable (los de kairo_users son cortos). */
const MAX_LARGO_PERSONA = 120;

// GET: las novedades que cuenta la columna "Novedades" de Productividad de
// Novedades para UNA persona: ?store=…&persona=<nombre como lo muestra la
// tabla>&from=<ISO>&to=<ISO>. El periodo es el EXACTO que devolvio
// /api/incidents/productividad (from/to), para que la lista tenga tantas
// novedades como el numero que se apreto.
//
// Permisos: los mismos que la tabla. La tabla la ve entera quien tiene
// "novedades" (el middleware ya lo exige para /api/incidents; aca se vuelve a
// mirar), y cada fila es de una persona de la tienda: la lista de cualquiera
// de esas filas no muestra nada que la bandeja no muestre ya. La tienda se
// valida contra las permitidas de la sesion. Solo se llama al apretar el
// numero: nunca al cargar la pagina.
export async function GET(req: NextRequest) {
  const yo = identidadActual();
  if (!yo) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!yo.permisos.includes("novedades")) {
    return NextResponse.json({ error: "No tienes acceso a Novedades." }, { status: 403 });
  }
  const sp = req.nextUrl.searchParams;
  const store = getRequiredStoreFromSearchParams(sp);
  if (!store) {
    return NextResponse.json({ error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" }, { status: 400 });
  }
  const persona = nombreDeActor(sp.get("persona"));
  if (!persona || persona.length > MAX_LARGO_PERSONA) {
    return NextResponse.json({ error: "persona requerida" }, { status: 400 });
  }
  const periodo = periodoExacto(sp.get("from"), sp.get("to"));
  if (!periodo) {
    return NextResponse.json({ error: "Periodo invalido." }, { status: 400 });
  }

  try {
    const r = await getNovedadesDePersona(store.id, persona, periodo.fromIso, periodo.toIso);
    return NextResponse.json(
      {
        persona,
        from: periodo.fromIso,
        to: periodo.toIso,
        total: r.total,
        acciones: r.acciones,
        incompleto: r.incompleto,
        max_novedades: MAX_NOVEDADES_LISTA,
        // Sobre TODAS sus novedades (no solo las que traen ficha): son los
        // mismos numeros que su celda de Efectividad en la tabla.
        resultados: r.resultados,
        novedades: r.novedades,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al leer las novedades";
    return NextResponse.json({ novedades: [], error: message }, { status: 500 });
  }
}
