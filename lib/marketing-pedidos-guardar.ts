// Guarda los pedidos con su valor, hora, oferta y atribución, y la rentabilidad
// por producto y campaña (surf scaling, 02/01/2027). Lo llama el cron
// marketing-pedidos una vez por hora. Los pedidos van ANÓNIMOS: ni nombre, ni
// teléfono, ni dirección. Las filas se arman con funciones puras
// (tests/marketing-ventas.test.ts).
import { createHash } from "node:crypto";
import { getDB } from "./db";
import { listProductCosts } from "./finance";
import type { OrderProfitabilityRow } from "./finance-orders";
import { etapaVentaIcomfly } from "./icomfly-estado-venta";
import { itemUnits } from "./marketing-channel-cpa";
import { matchChannelsToOrders } from "./marketing-channel-orders";
import { marketingDate } from "./marketing-dates";
import { sumarDias } from "./marketing-meta-metricas";
import { linkedOrigin, orderItemKey, orderMatcher } from "./marketing-real-orders";
import { MARKETING_STORE_CODES, marketingStoreInfo } from "./marketing-stores";
import { borrarPedidos, guardar, guardarSyncTienda, leerHuellas, leerSyncTienda, SurfSinTabla } from "./marketing-surf-db";
import { tasaDeVenta, type TasaDeVenta } from "./marketing-tasa";
import { medidasDe } from "./marketing-ventas";
import { pedidosConOrigen, type PedidosConOrigen } from "./marketing-ventas-server";
import { getStoreConfig } from "./stores";

/** Cuánto atrás se revisa: un pedido puede entregarse o devolverse semanas después. */
export const DIAS_DE_PEDIDOS = 45;
export const DIAS_DE_RENTABILIDAD = 30;

export type EstadoPedido = "creado" | "confirmado" | "anulado" | "entregado" | "devuelto";
/** El estado para Marketing. El courier manda; sin courier, lo que dice iComfly. */
export function estadoDePedido(tracking: string, icomfly: string | null): EstadoPedido {
  if (tracking === "annulled") return "anulado";
  if (tracking === "delivered") return "entregado";
  if (tracking === "returned" || tracking === "not_delivered") return "devuelto";
  if (tracking !== "pending") return "confirmado";
  return etapaVentaIcomfly(icomfly) === "confirmado" ? "confirmado" : "creado";
}

/** "2 Unidades + 1 Gratis (Total 3 und.)" → "2+1". Sin título, por las unidades. */
export function ofertaDe(titulo: string | null, unidades: number): string {
  const t = (titulo ?? "").trim();
  const combo = /(\d{1,2})[^\d+]*\+\s*(\d{1,2})/.exec(t);
  if (combo) return `${combo[1]}+${combo[2]}`;
  const packs = /(\d{1,2})/.exec(t);
  if (packs) return `${packs[1]} und`;
  return `${Math.max(1, Math.round(unidades))} und`;
}

export interface DatosIcomfly {
  estado: string | null;
  oferta: string | null;
}

export function filaDePedido(
  o: OrderProfitabilityRow,
  c: { storeId: number; zona: string; moneda: string; tasa: TasaDeVenta | null; origen: ReturnType<typeof linkedOrigin>; fuente: string | null; canal: "web" | "whatsapp" | null; icomfly: DatosIcomfly | null },
): Record<string, unknown> & { order_key: string; huella: string } {
  const m = medidasDe(o);
  const fila = {
    store_id: c.storeId,
    order_key: o.order_key,
    creado_en: new Date(o.created_at as string).toISOString(),
    zona_horaria: c.zona,
    estado: estadoDePedido(o.tracking_status, c.icomfly?.estado ?? null),
    total_local: m.valor,
    moneda: c.moneda,
    total_usd: m.valor !== null && c.tasa ? Math.round((m.valor / c.tasa.por_usd) * 100) / 100 : null,
    tipo_cambio: c.tasa?.por_usd ?? null,
    tipo_cambio_fuente: c.tasa ? `${c.tasa.fuente}${c.tasa.fecha ? ` (${c.tasa.fecha})` : ""}` : null,
    unidades: m.unidades,
    productos: o.items.map((i) => ({ clave: orderItemKey(i), nombre: String(i.title ?? "").slice(0, 200), cantidad: itemUnits(i), precio: Number(i.price) || null })),
    oferta: ofertaDe(c.icomfly?.oferta ?? null, m.unidades),
    plataforma: c.origen?.platform ?? null,
    utm_source: c.fuente,
    campaign_id: c.origen?.campaignId ?? null,
    adset_id: c.origen?.adsetId ?? null,
    ad_id: c.origen?.adId ?? null,
    canal: c.canal,
    atribucion: c.origen ? ("utm" as const) : ("reparto" as const),
  };
  // El tipo de cambio de cada día no cambia la huella: el pedido conserva el del día en que se guardó.
  const { total_usd: _u, tipo_cambio: _t, tipo_cambio_fuente: _f, ...estable } = fila;
  void _u, _t, _f;
  return { ...fila, huella: createHash("sha256").update(JSON.stringify({ ...estable, con_tasa: fila.total_usd !== null })).digest("hex").slice(0, 32) };
}

export interface FilaRentabilidad {
  store_id: number;
  fecha: string;
  tipo: "producto" | "campana";
  clave: string;
  nombre: string;
  moneda: string;
  costo_unitario: number | null;
  envio_promedio: number | null;
  comision_cod_promedio: number | null;
  fulfillment_promedio: number | null;
  pedidos_reales: number;
  pedidos_entregados: number;
  pedidos_abiertos: number;
  tasa_entrega: number | null;
}

/** Costos promedio de los pedidos liquidados y tasa de entrega (entregados ÷ reales). */
export function rentabilidad(
  orders: readonly OrderProfitabilityRow[],
  q: { storeId: number; fecha: string; moneda: string; costos: Map<string, number>; campanaDe: (o: OrderProfitabilityRow) => { clave: string; nombre: string } | null },
): FilaRentabilidad[] {
  interface Grupo {
    tipo: "producto" | "campana";
    clave: string;
    nombre: string;
    orders: OrderProfitabilityRow[];
  }
  const grupos = new Map<string, Grupo>();
  const meter = (tipo: Grupo["tipo"], clave: string, nombre: string, o: OrderProfitabilityRow) => {
    const k = `${tipo}|${clave}`;
    const g = grupos.get(k) ?? { tipo, clave, nombre, orders: [] };
    g.orders.push(o);
    grupos.set(k, g);
  };
  for (const o of orders) {
    if (o.tracking_status === "annulled") continue;
    const vistos = new Set<string>();
    for (const i of o.items) {
      const clave = orderItemKey(i);
      if (clave === "name:" || vistos.has(clave)) continue;
      vistos.add(clave);
      meter("producto", clave, String(i.title ?? "").slice(0, 200), o);
    }
    const campana = q.campanaDe(o);
    if (campana) meter("campana", campana.clave, campana.nombre, o);
  }
  const promedio = (filas: OrderProfitabilityRow[], valor: (o: OrderProfitabilityRow) => number) =>
    filas.length ? Math.round((filas.reduce((n, o) => n + Math.abs(valor(o) || 0), 0) / filas.length) * 100) / 100 : null;
  return Array.from(grupos.values()).map((g) => {
    const liquidados = g.orders.filter((o) => o.settlement_count > 0);
    const entregados = g.orders.filter((o) => o.tracking_status === "delivered");
    const abiertos = g.orders.filter((o) => !["delivered", "returned", "not_delivered"].includes(o.tracking_status)).length;
    return {
      store_id: q.storeId,
      fecha: q.fecha,
      tipo: g.tipo,
      clave: g.clave,
      nombre: g.nombre,
      moneda: q.moneda,
      costo_unitario: g.tipo === "producto" ? (q.costos.get(g.clave.replace(/^sku:/, "")) ?? null) : null,
      envio_promedio: promedio(liquidados, (o) => o.settlement_delivery_cost),
      // La comisión de contra entrega solo existe en lo entregado.
      comision_cod_promedio: promedio(liquidados.filter((o) => o.tracking_status === "delivered"), (o) => o.settlement_cod_commission),
      fulfillment_promedio: promedio(liquidados, (o) => o.settlement_pick_pack_cost + o.settlement_packaging_cost),
      pedidos_reales: g.orders.length,
      pedidos_entregados: entregados.length,
      pedidos_abiertos: abiertos,
      tasa_entrega: g.orders.length ? Math.round((entregados.length / g.orders.length) * 10_000) / 10_000 : null,
    };
  });
}

/** Estado y oferta de iComfly de esos pedidos. Solo esas dos columnas: nada del cliente. */
async function leerIcomfly(storeId: number, ids: readonly string[]): Promise<Map<string, DatosIcomfly>> {
  const salida = new Map<string, DatosIcomfly>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await getDB()
      .from("icomfly_order_payloads")
      .select("icomfly_order_id,estado:payload->>status,oferta:payload->>quantity_offer_title")
      .eq("store_id", storeId)
      .in("icomfly_order_id", ids.slice(i, i + 200) as string[]);
    if (error) throw new Error("No se pudo leer la oferta de los pedidos");
    for (const f of (data ?? []) as unknown as Array<{ icomfly_order_id: string; estado: string | null; oferta: string | null }>) salida.set(f.icomfly_order_id, { estado: f.estado, oferta: f.oferta });
  }
  return salida;
}

async function guardarTienda(codigo: (typeof MARKETING_STORE_CODES)[number], ahora: Date) {
  const store = getStoreConfig(codigo);
  const info = marketingStoreInfo(codigo);
  const previo = await leerSyncTienda(store.id);
  const hoy = marketingDate(ahora);
  const desde = sumarDias(hoy, -DIAS_DE_PEDIDOS);
  const zona = "America/Costa_Rica";
  const [pedidos, tasa]: [PedidosConOrigen, TasaDeVenta | null] = await Promise.all([pedidosConOrigen(store, desde, hoy, zona), tasaDeVenta(store)]);
  // Sin los orígenes no se guarda nada: todo quedaría como «reparto» hasta la hora siguiente.
  if (!pedidos.filas || !pedidos.origins) throw new Error("No se pudo leer el origen de los pedidos");
  const { orders, filas, origins } = pedidos;
  const match = orderMatcher(orders);
  const canales = matchChannelsToOrders(orders, filas);
  const ids = new Map<string, string>();
  for (const f of filas) {
    const clave = f.originSource === "upsell_original" ? null : match(f);
    if (clave && f.icomfly_order_id) ids.set(clave, f.icomfly_order_id);
  }
  const icomfly = await leerIcomfly(store.id, Array.from(ids.values()));
  const nuevas = orders.map((o) => {
    const origen = origins.get(o.order_key);
    const canal = canales.get(o.order_key)?.channel;
    return filaDePedido(o, {
      storeId: store.id,
      zona: info.timezone,
      moneda: info.currency,
      tasa,
      origen: linkedOrigin(origen),
      fuente: origen && origen !== "ambiguous" ? origen.source || null : null,
      canal: canal === "whatsapp" ? "whatsapp" : canal === "landing" ? "web" : null,
      icomfly: icomfly.get(ids.get(o.order_key) ?? "") ?? null,
    });
  });
  const guardadas = await leerHuellas(store.id, new Date(Date.parse(`${desde}T06:00:00Z`)).toISOString());
  const antes = new Map(guardadas.map((g) => [g.order_key, g.huella]));
  const cambiadas = nuevas.filter((n) => antes.get(n.order_key) !== n.huella).map((n) => ({ ...n, synced_at: ahora.toISOString() }));
  await guardar("marketing_pedidos", cambiadas, "store_id,order_key");
  const vivas = new Set(nuevas.map((n) => n.order_key));
  const sobran = guardadas.map((g) => g.order_key).filter((k) => !vivas.has(k));
  await borrarPedidos(store.id, sobran);

  let productos = 0;
  if (previo?.rentabilidad_fecha !== hoy) {
    const corte = sumarDias(hoy, -DIAS_DE_RENTABILIDAD);
    const costos = new Map((await listProductCosts(store.id)).filter((c) => c.active !== false && Number(c.unit_cost) > 0).map((c) => [String(c.sku).trim().toLowerCase(), Number(c.unit_cost)]));
    const filasR = rentabilidad(
      orders.filter((o) => marketingDate(new Date(o.created_at as string)) >= corte && marketingDate(new Date(o.created_at as string)) < hoy),
      {
        storeId: store.id,
        fecha: hoy,
        moneda: info.currency,
        costos,
        campanaDe: (o) => {
          const origen = linkedOrigin(origins.get(o.order_key));
          return origen ? { clave: `${origen.platform}:${origen.campaignId}`, nombre: (origen.campaignName || "").slice(0, 200) } : null;
        },
      },
    );
    await guardar("marketing_rentabilidad_diaria", filasR as unknown as Record<string, unknown>[], "store_id,fecha,tipo,clave");
    productos = filasR.length;
  }
  await guardarSyncTienda(store.id, { pedidos_at: ahora.toISOString(), rentabilidad_fecha: hoy, error: null });
  return { tienda: codigo, pedidos: orders.length, guardados: cambiadas.length, quitados: sobran.length, rentabilidad: productos };
}

/** Una tienda a la vez: cada una lee toda su tabla de pedidos. */
export async function guardarPedidos(ahora = new Date()) {
  const tiendas: Array<Awaited<ReturnType<typeof guardarTienda>> | { tienda: string; error: string }> = [];
  for (const codigo of MARKETING_STORE_CODES) {
    try {
      tiendas.push(await guardarTienda(codigo, ahora));
    } catch (error) {
      if (error instanceof SurfSinTabla) throw error;
      const texto = error instanceof Error ? error.message : "error";
      console.error(`[marketing-pedidos] ${codigo}:`, texto);
      await guardarSyncTienda(marketingStoreInfo(codigo).id, { error: texto.slice(0, 500) }).catch(() => undefined);
      tiendas.push({ tienda: codigo, error: texto.slice(0, 200) });
    }
  }
  return tiendas;
}
