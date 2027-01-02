// Los pedidos de la tienda con su origen y su canal, para las ventas por campaña
// y por hora (lib/marketing-ventas.ts) y para guardar marketing_pedidos. Solo
// servidor. Son los mismos pedidos que cuentan Gestión, Finanzas y Marketing
// (getOrdersDataset + buildFinanceControlCenter).
import { getOrdersDataset } from "../app/api/finance/_shared/orders-dataset";
import { buildFinanceControlCenter, type OrderProfitabilityRow } from "./finance-orders";
import type { IcomflyAdOrigin } from "./icomfly-ad-origin";
import { listMarketingOrigins } from "./marketing-attribution-db";
import type { MarketingOriginRow } from "./marketing-attribution";
import { matchOriginsToOrders } from "./marketing-real-orders";
import { inicioDelDia, sumarDias } from "./marketing-meta-metricas";
import type { FinanceStoreConfig } from "./stores";

const PEDIDOS_MS = 45_000;
const ORIGENES_MS = 20_000;

const conLimite = <T>(p: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("Tardó demasiado")), ms)))]).finally(() => clearTimeout(timer));
};

export interface PedidosConOrigen {
  orders: OrderProfitabilityRow[];
  /** null = no se pudo leer el origen: todo queda por reparto. */
  filas: MarketingOriginRow[] | null;
  origins: Map<string, IcomflyAdOrigin | "ambiguous"> | null;
}

/** Los pedidos creados entre esas fechas (las dos incluidas) en esa zona. */
export async function pedidosConOrigen(store: FinanceStoreConfig, desde: string, hasta: string, zona: string): Promise<PedidosConOrigen> {
  const inicio = inicioDelDia(desde, zona);
  const fin = inicioDelDia(sumarDias(hasta, 1), zona);
  const [dataset, filas] = await Promise.all([
    conLimite(getOrdersDataset(store, ["rows", "matchedSettlementRows", "imports", "settlementTraceByKey"]), PEDIDOS_MS),
    conLimite(listMarketingOrigins(store.id, inicio.toISOString(), fin.toISOString()), ORIGENES_MS).catch(() => null),
  ]);
  const orders = buildFinanceControlCenter(dataset.rows, dataset.matchedSettlementRows, dataset.imports, [], [], dataset.settlementTraceByKey).orders.filter((o) => {
    const t = Date.parse(o.created_at || "");
    return t >= inicio.getTime() && t < fin.getTime();
  });
  return { orders, filas, origins: filas ? matchOriginsToOrders(orders, filas) : null };
}
