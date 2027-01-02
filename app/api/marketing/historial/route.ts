// Historial de cambios de presupuesto y estado: los de las claves del conector,
// los de la pantalla de Kairo y los que registra Meta. Solo lee la base.
import { NextRequest } from "next/server";
import { getDB } from "@/lib/db";
import { marketingAccess, marketingReply, MARKETING_NO_ACCESS } from "@/lib/marketing-access";
import { marketingPeriod } from "@/lib/marketing-dates";
import { deClave, deMeta, dePantalla, unirHistorial, type CambioPantalla } from "@/lib/marketing-historial";
import { inicioDelDia, sumarDias } from "@/lib/marketing-meta-metricas";
import { leerCambiosClave, leerCambiosMeta, leerCuentas, SurfSinTabla } from "@/lib/marketing-surf-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAXIMO = 1000;

export async function GET(req: NextRequest) {
  const allowed = marketingAccess(req);
  if (!allowed) return marketingReply({ error: MARKETING_NO_ACCESS }, 403);
  const p = req.nextUrl.searchParams;
  const periodo = marketingPeriod(p.get("from") || "", p.get("to") || "");
  const ids = (p.get("ids") ?? "").split(",").filter(Boolean);
  if (!periodo || ids.length > 50 || ids.some((i) => !/^\d{1,40}$/.test(i))) return marketingReply({ error: "Indica un rango válido y hasta 50 ids." }, 400);
  const storeId = allowed.store.id;
  const sinTabla = <T>(error: unknown, valor: T): T => {
    if (error instanceof SurfSinTabla) return valor;
    throw error;
  };
  try {
    // Las fechas son de la zona de las cuentas (todas las de una tienda usan la misma hoy).
    const cuentas = await leerCuentas(storeId).catch((e) => sinTabla(e, []));
    const zona = cuentas.find((c) => c.zona_horaria)?.zona_horaria ?? "America/Costa_Rica";
    const rango = { storeId, desde: inicioDelDia(periodo.from, zona).toISOString(), hasta: inicioDelDia(sumarDias(periodo.to, 1), zona).toISOString(), ...(ids.length ? { ids } : {}) };
    const [clave, meta, pantalla] = await Promise.all([
      leerCambiosClave(rango),
      leerCambiosMeta(rango).catch((e) => sinTabla(e, null)),
      getDB()
        .from("marketing_campaign_changes")
        .select("account_id,campaign_id,campaign_name,kind,detail,changed_at,created_by")
        .eq("store_id", storeId)
        .eq("platform", "meta")
        .eq("kind", "presupuesto")
        .gte("changed_at", rango.desde)
        .lt("changed_at", rango.hasta)
        .order("changed_at", { ascending: false })
        .limit(MAXIMO),
    ]);
    if (pantalla.error) throw new Error("cambios de la pantalla");
    const deKairo = [
      ...clave.flatMap(deClave),
      ...((pantalla.data ?? []) as CambioPantalla[]).flatMap((c) => dePantalla(c) ?? []).filter((c) => !ids.length || ids.includes(c.objeto_id)),
    ];
    const cambios = unirHistorial(deKairo, deMeta(meta ?? []));
    return marketingReply({
      zona,
      cambios: cambios.slice(0, MAXIMO),
      total: cambios.length,
      // null = falta la migración, o Meta todavía no se ha leído.
      meta_actualizado_a: meta === null ? null : (cuentas.map((c) => c.cambios_at ?? "").sort()[0] || null),
    });
  } catch {
    return marketingReply({ error: "No se pudo leer el historial de cambios." }, 503);
  }
}
