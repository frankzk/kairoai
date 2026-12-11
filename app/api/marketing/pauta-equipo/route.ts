import { NextRequest } from "next/server";
import { marketingReply, marketingStoreFromParams } from "@/lib/marketing-access";
import { periodFromParams } from "@/lib/marketing-dates";
import {
  accionesDe,
  diasEntre,
  rangoDeHistorial,
  resumirPorPersona,
  type PautaDetalleResultado,
  type PautaEquipoResultado,
} from "@/lib/marketing-pauta";
import { esPersona, leerPautaDeTienda } from "@/lib/marketing-pauta-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POR QUE EXISTE (11/12/2026): productividad diaria del equipo de pauta
// (Marketing › Detalle › Equipo de pauta). Lee el historial de cambios de las
// cuentas de Meta de la tienda: quién creó anuncios, cambió presupuestos,
// pausó o eliminó, y a qué hora. Solo lectura. Con ?actor=<id>&dia=YYYY-MM-DD
// devuelve el detalle de esa persona ese día (sale del mismo caché de 5 min).
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const store = marketingStoreFromParams(params);
  if (!store) return marketingReply({ error: "store=mireva-cr, mireva-hn o mireva-sv requerido y autorizado." }, 400);
  const period = periodFromParams(params);
  if (!period) return marketingReply({ error: "Indica un rango válido de hasta 93 días." }, 400);
  const rango = rangoDeHistorial(period.from, period.to);
  try {
    const pauta = await leerPautaDeTienda(store.code, rango.from, rango.to);
    const personas = pauta.acciones.filter(esPersona);
    const actor = params.get("actor");
    const dia = params.get("dia");
    if (actor && dia) {
      if (!/^\d{1,40}$/.test(actor) || !/^\d{4}-\d{2}-\d{2}$/.test(dia))
        return marketingReply({ error: "actor o dia inválido." }, 400);
      const detalle: PautaDetalleResultado = { actorId: actor, date: dia, acciones: accionesDe(personas, actor, dia) };
      return marketingReply(detalle);
    }
    const dias = diasEntre(rango.from, rango.to);
    const resultado: PautaEquipoResultado = {
      configured: pauta.configured,
      ...(pauta.mensaje ? { mensaje: pauta.mensaje } : {}),
      from: rango.from,
      to: rango.to,
      recortado: rango.recortado,
      dias,
      personas: resumirPorPersona(personas, dias),
      cuentas: pauta.cuentas.length,
      noLeidas: pauta.noLeidas,
    };
    return marketingReply(resultado);
  } catch {
    return marketingReply({ error: "No se pudo leer el historial de cambios de Meta." }, 502);
  }
}
