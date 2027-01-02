// Ventas de los pedidos reales por campaña, anuncio y producto, por día o por
// hora (surf scaling, 02/01/2027). Solo agregados: ningún pedido, cliente ni
// teléfono sale de esta ruta.
import { NextRequest } from "next/server";
import { marketingAccess, marketingReply, MARKETING_NO_ACCESS } from "@/lib/marketing-access";
import { marketingPeriod } from "@/lib/marketing-dates";
import { momentoEn, zonaValida } from "@/lib/marketing-meta-metricas";
import { marketingStoreInfo } from "@/lib/marketing-stores";
import { pedidosActualizadosA } from "@/lib/marketing-surf-db";
import { tasaDeVenta } from "@/lib/marketing-tasa";
import { construirVentas, type VentasCuerpo } from "@/lib/marketing-ventas";
import { pedidosConOrigen } from "@/lib/marketing-ventas-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const allowed = marketingAccess(req);
  if (!allowed) return marketingReply({ error: MARKETING_NO_ACCESS }, 403);
  const p = req.nextUrl.searchParams;
  const zona = p.get("zona") || "America/Costa_Rica";
  const grano = p.get("grano") === "hora" ? "hora" : "dia";
  const periodo = marketingPeriod(p.get("from") || "", p.get("to") || "");
  const now = new Date();
  if (!zonaValida(zona) || !periodo || periodo.to > momentoEn(zona, now).fecha || (grano === "hora" && periodo.days > 2))
    return marketingReply({ error: "Indica un rango válido, sin fechas futuras (por hora, hasta 2 días), y una zona horaria conocida." }, 400);
  try {
    const [pedidos, cambio, actualizados] = await Promise.all([pedidosConOrigen(allowed.store, periodo.from, periodo.to, zona), tasaDeVenta(allowed.store), pedidosActualizadosA(allowed.store.id)]);
    const cuerpo: VentasCuerpo & { cambio: typeof cambio } = {
      desde: periodo.from,
      hasta: periodo.to,
      grano,
      zona,
      moneda: marketingStoreInfo(allowed.store.code).currency,
      calculado: now.toISOString(),
      pedidos_actualizados_a: actualizados,
      origenes: pedidos.origins ? "ok" : "sin_datos",
      cambio,
      ...construirVentas({ orders: pedidos.orders, origins: pedidos.origins, desde: periodo.from, hasta: periodo.to, grano, zona, now }),
    };
    return marketingReply(cuerpo);
  } catch {
    return marketingReply({ error: "No se pudieron leer los pedidos. Intenta en unos minutos." }, 503);
  }
}
