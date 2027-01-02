// Ventas de los pedidos reales por campaña, anuncio y producto, por día o por
// hora (02/01/2027). Puro: se prueba en tests/marketing-ventas.test.ts.
//
// Reparte el VALOR, las UNIDADES y los pedidos de varias unidades con la misma
// regla que ya reparte los pedidos (lib/marketing-real-cpa.ts): un pedido con UTM
// va entero a su campaña; el resto se reparte por producto según el gasto del
// día. Por eso las ventas y los pedidos de una campaña hablan de los mismos
// pedidos. Por hora, cada hora se reparte con el gasto de TODO el día: así las
// horas suman el día.
//
// El valor es el de lib/finance-orders.ts (order_value: lo que el cliente debe
// pagar), en la moneda de la tienda. Solo agregados: ningún pedido ni cliente.
import type { OrderProfitabilityRow } from "./finance-orders";
import type { IcomflyAdOrigin } from "./icomfly-ad-origin";
import { itemUnits } from "./marketing-channel-cpa";
import { inicioDelDia, momentoEn, sumarDias } from "./marketing-meta-metricas";
import { estimateCampaignRealOrders, type CampaignEstimates, type SpendRow } from "./marketing-real-cpa";
import { linkedOrigin, orderItemKey, type OrderSplit, type RealOrderDay } from "./marketing-real-orders";

export type GranoVentas = "dia" | "hora";
/** Cada cosa que se reparte, con la forma que entiende el estimador. */
export const MEDIDAS = ["pedidos", "valor", "unidades", "multi"] as const;
export type Medida = (typeof MEDIDAS)[number];

export interface VentaProducto {
  reales: number;
  creados: number;
  por_utm: number;
  valor: number;
  unidades: number;
  multi: number;
}
export interface CubetaTotal {
  /** "AAAA-MM-DD" o "AAAA-MM-DDTHH". */
  cubeta: string;
  creados: number;
  reales: number;
  con_campana: number;
  valor: number;
  unidades: number;
  multi: number;
  /** Reales sin precio guardado: suman 0 al valor. */
  sin_valor: number;
}
export interface VentasCuerpo {
  desde: string;
  hasta: string;
  grano: GranoVentas;
  zona: string;
  moneda: string;
  calculado: string;
  /** Cuándo se armó la tabla de pedidos. null = no se sabe. */
  pedidos_actualizados_a: string | null;
  origenes: "ok" | "sin_datos";
  totales: CubetaTotal[];
  medidas: Record<Medida, RealOrderDay[]>;
  /** cubeta → clave del catálogo → ventas de ese producto. */
  productos: Record<string, Record<string, VentaProducto>>;
}

const r4 = (v: number) => Math.round(v * 10_000) / 10_000;
/** Precio × cantidad del renglón. Un «Pack x3» con cantidad 1 son 3 unidades, pero un solo precio. */
const valorDeRenglon = (i: { price?: unknown; quantity?: unknown }) => (Number(i.price) || 0) * (Number(i.quantity) > 0 ? Number(i.quantity) : 1);
const esReal = (o: OrderProfitabilityRow) => o.tracking_status !== "annulled";

export interface MedidasDePedido {
  valor: number | null;
  unidades: number;
  multi: boolean;
}
export function medidasDe(o: Pick<OrderProfitabilityRow, "order_value" | "items">): MedidasDePedido {
  const unidades = o.items.reduce((n, i) => n + itemUnits(i), 0);
  return { valor: Number.isFinite(o.order_value) && o.order_value > 0 ? o.order_value : null, unidades, multi: unidades > 1 };
}

const reparto = (): OrderSplit => ({ byCampaign: {}, byAd: {}, unlinkedBySku: {} });
const dia = (date: string): RealOrderDay => ({ date, created: 0, real: 0, withCampaign: 0, unlinkedNoProduct: 0, ...reparto(), all: reparto() });

export function horasDelDia(fecha: string): string[] {
  return Array.from({ length: 24 }, (_, h) => `${fecha}T${String(h).padStart(2, "0")}`);
}

export function construirVentas(input: {
  orders: readonly OrderProfitabilityRow[];
  origins: Map<string, IcomflyAdOrigin | "ambiguous"> | null;
  desde: string;
  hasta: string;
  grano: GranoVentas;
  zona: string;
  now: Date;
}): Pick<VentasCuerpo, "totales" | "medidas" | "productos"> {
  const cubetas: string[] = [];
  for (let f = input.desde; f <= input.hasta; f = sumarDias(f, 1)) cubetas.push(...(input.grano === "hora" ? horasDelDia(f) : [f]));
  const totales = new Map<string, CubetaTotal>(cubetas.map((c) => [c, { cubeta: c, creados: 0, reales: 0, con_campana: 0, valor: 0, unidades: 0, multi: 0, sin_valor: 0 }]));
  const medidas = Object.fromEntries(MEDIDAS.map((m) => [m, new Map(cubetas.map((c) => [c, dia(c)]))])) as Record<Medida, Map<string, RealOrderDay>>;
  const productos: VentasCuerpo["productos"] = {};
  const inicio = inicioDelDia(input.desde, input.zona).getTime();
  const fin = Math.min(inicioDelDia(sumarDias(input.hasta, 1), input.zona).getTime(), input.now.getTime() + 1);

  for (const o of input.orders) {
    const t = Date.parse(o.created_at || "");
    if (!(t >= inicio && t < fin)) continue;
    const m = momentoEn(input.zona, t);
    const cubeta = input.grano === "hora" ? `${m.fecha}T${String(m.hora).padStart(2, "0")}` : m.fecha;
    const total = totales.get(cubeta);
    if (!total) continue;
    const real = esReal(o);
    const medida = medidasDe(o);
    const origen = linkedOrigin(input.origins?.get(o.order_key));
    const claves = Array.from(new Set(o.items.map(orderItemKey).filter((k) => k !== "name:")));
    total.creados++;
    const pesos: Record<Medida, number> = { pedidos: 1, valor: medida.valor ?? 0, unidades: medida.unidades, multi: medida.multi ? 1 : 0 };
    if (real) {
      total.reales++;
      total.valor += pesos.valor;
      total.unidades += pesos.unidades;
      total.multi += pesos.multi;
      if (medida.valor === null) total.sin_valor++;
      if (origen) total.con_campana++;
    }
    for (const nombre of MEDIDAS) {
      const d = medidas[nombre].get(cubeta) as RealOrderDay;
      const peso = pesos[nombre];
      d.created += peso;
      if (real) {
        d.real += peso;
        if (origen) d.withCampaign += peso;
        else if (!claves.length) d.unlinkedNoProduct += peso;
      }
      for (const s of real ? [d.all as OrderSplit, d] : [d.all as OrderSplit]) {
        if (origen) {
          const c = `${origen.platform}:${origen.campaignId}`;
          s.byCampaign[c] = (s.byCampaign[c] ?? 0) + peso;
          if (origen.adId) s.byAd[`${origen.platform}:${origen.adId}`] = (s.byAd[`${origen.platform}:${origen.adId}`] ?? 0) + peso;
        } else for (const k of claves) s.unlinkedBySku[k] = (s.unlinkedBySku[k] ?? 0) + peso / claves.length;
      }
    }
    // Por producto: cada renglón del pedido va a su producto, con su propio precio.
    const delDia = (productos[cubeta] ??= {});
    const suma = o.items.reduce((n, i) => n + valorDeRenglon(i), 0);
    for (const clave of claves) {
      const p = (delDia[clave] ??= { reales: 0, creados: 0, por_utm: 0, valor: 0, unidades: 0, multi: 0 });
      p.creados++;
      if (!real) continue;
      const suyos = o.items.filter((i) => orderItemKey(i) === clave);
      const unidades = suyos.reduce((n, i) => n + itemUnits(i), 0);
      const suyo = suyos.reduce((n, i) => n + valorDeRenglon(i), 0);
      p.reales++;
      if (origen) p.por_utm++;
      // Sin precios por renglón, el valor del pedido se reparte parejo.
      p.valor += pesos.valor * (suma > 0 ? suyo / suma : 1 / claves.length);
      p.unidades += unidades;
      if (unidades > 1) p.multi++;
    }
  }
  const redondear = (v: Record<string, number>) => Object.fromEntries(Object.entries(v).map(([k, n]) => [k, r4(n)]));
  const cerrar = (s: OrderSplit): OrderSplit => ({ byCampaign: redondear(s.byCampaign), byAd: redondear(s.byAd), unlinkedBySku: redondear(s.unlinkedBySku) });
  return {
    totales: Array.from(totales.values()).map((c) => ({ ...c, valor: r4(c.valor), unidades: r4(c.unidades) })),
    medidas: Object.fromEntries(MEDIDAS.map((m) => [m, Array.from(medidas[m].values()).map((d) => ({ ...d, ...cerrar(d), all: cerrar(d.all as OrderSplit) }))])) as VentasCuerpo["medidas"],
    productos,
  };
}

/** El gasto del día, repetido en cada hora: así cada hora se reparte con el día entero. */
export function gastoPorHora(gasto: readonly SpendRow[], fecha: string): SpendRow[] {
  return gasto.flatMap((g) => (g.date < fecha ? [g] : g.date === fecha ? horasDelDia(fecha).map((h) => ({ ...g, date: h })) : []));
}

export type EstimadosPorMedida = Record<Medida, CampaignEstimates>;
/** El mismo reparto, una vez por medida. */
export function estimarVentas(ventas: Pick<VentasCuerpo, "medidas">, spend: SpendRow[], members: Map<string, string[]>): EstimadosPorMedida {
  return Object.fromEntries(MEDIDAS.map((m) => [m, estimateCampaignRealOrders({ days: ventas.medidas[m], spend, members })])) as EstimadosPorMedida;
}

export interface VentaCampana {
  reales: number | null;
  creados: number | null;
  por_utm: number | null;
  por_reparto: number | null;
  valor: number | null;
  unidades: number | null;
  multi: number | null;
}
export const SIN_VENTAS: VentaCampana = { reales: null, creados: null, por_utm: null, por_reparto: null, valor: null, unidades: null, multi: null };

/** Lo de una campaña en esas cubetas. null = no se sabe (sin gasto leído), nunca 0. */
export function ventaDeCampana(e: EstimadosPorMedida, clave: string, cubetas: readonly string[]): VentaCampana {
  const suma = (m: Medida, campo: "total" | "created" | "utm" | "assigned"): number | null => {
    const dias = e[m].get(clave);
    if (!dias) return null;
    let n = 0;
    let sabidos = 0;
    for (const c of cubetas) {
      const d = dias.get(c);
      // Con el total desconocido, ninguna parte se cuenta: las columnas hablan de los mismos días.
      if (!d || d.total == null) continue;
      const v = d[campo];
      if (v == null) return null;
      n += v;
      sabidos++;
    }
    return sabidos ? r4(n) : null;
  };
  return {
    reales: suma("pedidos", "total"),
    creados: suma("pedidos", "created"),
    por_utm: suma("pedidos", "utm"),
    por_reparto: suma("pedidos", "assigned"),
    valor: suma("valor", "total"),
    unidades: suma("unidades", "total"),
    multi: suma("multi", "total"),
  };
}
