// Diagnóstico de la conexión con Drop (02/12/2026), solo administración
// (lib/permisos.ts: /api/drop/diagnostico, como /api/platform). Después del
// deploy dice si la clave de El Salvador funciona y, sobre todo, si GET
// /orders ve los pedidos que crea iComfly (la API solo lista los que "originó
// este partner", e iComfly los crea con esta misma clave) y con qué dato de
// iComfly coincide externalOrderId: su id o su número de pedido.
//
// Solo lectura y sin datos de clientes: números de pedido, estados, guías
// recortadas y conteos. Nunca la clave ni el secreto.
import { NextRequest, NextResponse } from "next/server";
import { getDB } from "@/lib/db";
import {
  DropApiError,
  dropConfig,
  dropPing,
  faltanEnvDrop,
  listDropOrdersPage,
  listDropProductsPage,
  tieneDrop,
  type DropOrder,
} from "@/lib/drop";
import { DROP_ORDERS_TABLE, isMissingRelation } from "@/lib/drop-db";
import { claveGuiaDrop, dropStatusConocido } from "@/lib/drop-pedidos";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const NO_STORE = { "Cache-Control": "no-store" };

type Paso<T> = { ok: true; ms: number; data: T } | { ok: false; ms: number; error: string; status?: number; code?: string | null };

async function paso<T>(fn: () => Promise<T>): Promise<Paso<T>> {
  const t = Date.now();
  try {
    return { ok: true, ms: Date.now() - t, data: await fn() };
  } catch (e) {
    const ms = Date.now() - t;
    if (e instanceof DropApiError) return { ok: false, ms, error: e.message, status: e.status, code: e.code };
    return { ok: false, ms, error: e instanceof Error ? e.message.slice(0, 200) : "Error" };
  }
}

/** "FD47221183" -> "FD4722…": basta para reconocerla sin listar guías completas. */
const recortar = (g: string | null) => (g ? `${g.slice(0, 6)}…` : null);

/**
 * Con qué dato de iComfly coinciden los pedidos de la muestra: su id, su
 * número (order_number) o la guía. Lee icomfly_order_payloads de la tienda.
 */
async function cruceConIcomfly(storeId: number, orders: DropOrder[]) {
  const externos = Array.from(new Set(orders.map((o) => o.externalOrderId).filter((x): x is string => Boolean(x))));
  const guias = Array.from(new Set(orders.map((o) => o.shipmentNumber).filter((x): x is string => Boolean(x))));
  const guiasVariantes = Array.from(new Set(guias.flatMap((g) => [g, g.toUpperCase(), claveGuiaDrop(g), `FD${claveGuiaDrop(g)}`])));
  // Cada conteo por separado: uno que falla (p. ej. un id no numérico contra
  // una columna numérica) dice su error sin tapar a los otros.
  const contar = async (columna: string, valores: string[]): Promise<number | string> => {
    if (!valores.length) return 0;
    const { data, error } = await getDB()
      .from("icomfly_order_payloads")
      .select("icomfly_order_id")
      .eq("store_id", storeId)
      .in(columna, valores.slice(0, 100))
      .limit(200);
    if (error) return `error: ${error.message.slice(0, 120)}`;
    return (data ?? []).length;
  };
  const [porId, porNumero, porGuia] = await Promise.all([
    contar("icomfly_order_id", externos.filter((x) => /^\d+$/.test(x))),
    contar("payload->>order_number", externos),
    contar("payload->>tracking_number", guiasVariantes),
  ]);
  return {
    externos_en_muestra: externos.length,
    coinciden_con_id_icomfly: porId,
    coinciden_con_numero_icomfly: porNumero,
    guias_en_muestra: guias.length,
    coinciden_por_guia: porGuia,
  };
}

export async function GET(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return NextResponse.json({ error: "store requerido: usa mireva-sv" }, { status: 400, headers: NO_STORE });
  if (!tieneDrop(store.code)) {
    return NextResponse.json({ error: `${store.label} no despacha por Drop.` }, { status: 404, headers: NO_STORE });
  }
  const config = dropConfig(store.code);
  if (!config) {
    return NextResponse.json(
      { store: store.code, configurado: false, faltan: faltanEnvDrop(store.code) },
      { headers: NO_STORE },
    );
  }

  const ping = await paso(() => dropPing(config));
  const pedidos = await paso(() => listDropOrdersPage(config, { page: 1, limit: 20 }));
  const productos = await paso(() => listDropProductsPage(config, { page: 1, limit: 20, active: true }));

  const muestra = pedidos.ok ? pedidos.data.data : [];
  const cruce = muestra.length ? await paso(() => cruceConIcomfly(store.id, muestra)) : null;
  const guardados = await paso(async () => {
    const { count, error } = await getDB()
      .from(DROP_ORDERS_TABLE)
      .select("drop_id", { count: "exact", head: true })
      .eq("store_id", store.id);
    if (error) {
      if (isMissingRelation(error)) return "falta la migración 20261202120000_drop_orders.sql";
      throw new Error(error.message);
    }
    const { data: estado } = await getDB()
      .from("drop_sync_state")
      .select("cursor_at,window_since,next_page,last_run_at,last_ok_at,last_error")
      .eq("store_id", store.id)
      .maybeSingle();
    return { pedidos: count ?? 0, sync: estado ?? null };
  });

  return NextResponse.json(
    {
      store: store.code,
      configurado: true,
      api: config.baseUrl,
      ping: ping.ok ? { ok: true, ms: ping.ms, clientIp: ping.data.clientIp ?? null } : ping,
      pedidos: pedidos.ok
        ? {
            ok: true,
            ms: pedidos.ms,
            en_pagina: muestra.length,
            total: pedidos.data.total,
            hay_mas: pedidos.data.hasMore,
            estados_desconocidos: Array.from(new Set(muestra.map((o) => o.status).filter((s) => !dropStatusConocido(s)))),
            muestra: muestra.slice(0, 10).map((o) => ({
              numero: o.orderNumber,
              externo: o.externalOrderId,
              status: o.status,
              etiqueta: o.statusLabel,
              guia: recortar(o.shipmentNumber),
              courier: o.courierName,
              envio: o.shippingCost,
              actualizado: o.updatedAt,
            })),
          }
        : pedidos,
      cruce_icomfly: cruce ? (cruce.ok ? cruce.data : cruce) : "sin pedidos en la muestra",
      productos: productos.ok
        ? {
            ok: true,
            ms: productos.ms,
            en_pagina: productos.data.data.length,
            total: productos.data.total,
            muestra: productos.data.data.slice(0, 10).map((p) => ({
              nombre: p.name,
              sku: p.sku,
              stock: p.stock,
              costo: p.cost,
              precio: p.price,
              moneda: p.currency,
            })),
          }
        : productos,
      kairo: guardados.ok ? guardados.data : guardados,
    },
    { headers: NO_STORE },
  );
}
