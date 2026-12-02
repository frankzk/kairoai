// Historial de entrega de UN cliente (por telefono) con la MISMA regla que el
// chip de Gestion › Pedidos (components/ClienteHistorialChip.tsx).
//
// Gestion lo calcula sobre el dataset entero de la tienda (decenas de MB en
// cache). El drawer de un lead no puede cargar eso por cada ficha que se abre,
// asi que aca se arman las filas de Gestion SOLO con los pedidos de ese
// telefono, con las mismas funciones del dataset:
//
//   persistedOrderToSummary + completarShopifyConIcomfly + pedidosDeIcomfly
//   -> buildVisibleOrderRows -> aplicarIcomflyAFilas -> aplicarDropAFilas
//   -> getEffectiveTrackingStatus + mergeDispatchIntoTracking   (resolveRows)
//   -> historialPorFila (telefono normalizado de la tienda)       (el chip)
//
// La unica pieza del dataset que no se replica son las liquidaciones: solo
// cambian el estado de un pedido cuyo rastreo NO cerro pero que ya se liquido,
// y para eso el historial igual mira el estado de iComfly (Entregado /
// Devolucion), que es lo que muestra su globo de entregas.
//
// Puro (sin base de datos): las filas las lee lib/customer-orders-db.ts.

import {
  historialPorFila,
  estadoParaHistorial,
  resumirHistorial,
  type ClienteHistorial,
  type Estado,
} from "./cliente-historial";
import { mergeDispatchIntoTracking } from "./dispatch";
import {
  buildForzaTrackingMap,
  buildVisibleOrderRows,
  buildWynTrackingMap,
  getEffectiveTrackingStatus,
  persistedOrderToSummary,
  type TrackableOrderRow,
} from "./finance-orders";
import type {
  ForzaTrackingRow,
  IcomflyOrderRecord,
  LogisticsRow,
  MoovinTrackingRow,
  ShipmentTrackingRow,
  WynTrackingRow,
} from "./finance-types";
import { aplicarIcomflyAFilas } from "./icomfly-filas";
import { aplicarDropAFilas, buildDropIndex, type DropOrderRow } from "./drop-pedidos";
import { completarShopifyConIcomfly, corteIcomflyDe, pedidosDeIcomfly, type PedidoIcomflyCrudo } from "./icomfly-pedidos";
import { normalizeMatchKey } from "./order-matching";
import { normalizePhone, phoneConfigForStore } from "./phone-cr";
import type { FinanceStorePublic } from "./store-config";

export interface DatosHistorialTelefono {
  store: FinanceStorePublic;
  /** Telefono del cliente (el del lead). */
  phone: string;
  /** Filas de shopify_orders con las columnas de persistedOrderToSummary. */
  shopify: Record<string, unknown>[];
  /** Pedidos de iComfly (icomfly_order_payloads) con ese telefono. */
  icomflyCrudos: PedidoIcomflyCrudo[];
  /** icomfly_orders de esos pedidos (estado de hoy, guia, motivo de anulacion). */
  icomflyOrders: IcomflyOrderRecord[];
  /** Filas logisticas (Boxful) de esos pedidos. */
  logisticsRows: LogisticsRow[];
  tracking: {
    moovin: MoovinTrackingRow[];
    forza: ForzaTrackingRow[];
    wyn: WynTrackingRow[];
    envio: ShipmentTrackingRow[];
    /** Pedidos de Drop de sus guías (El Salvador). */
    drop?: DropOrderRow[];
  };
}

export interface HistorialTelefono {
  historial: ClienteHistorial;
  /** Cubeta de cada pedido del cliente, por nombre normalizado (normalizeMatchKey). */
  estadoPorPedido: Map<string, Exclude<Estado, null>>;
}

/** Los pedidos del cliente como pedidos de Gestion (antes del rastreo). */
export function pedidosDelCliente(
  store: FinanceStorePublic,
  shopify: Record<string, unknown>[],
  icomflyCrudos: PedidoIcomflyCrudo[],
  icomflyOrders: IcomflyOrderRecord[]
) {
  const deShopify = completarShopifyConIcomfly(shopify.map(persistedOrderToSummary), icomflyOrders);
  const soloIcomfly = pedidosDeIcomfly(icomflyCrudos, deShopify, {
    currency: store.currency,
    corte: corteIcomflyDe(store.id),
  });
  return { deShopify, soloIcomfly };
}

const CLAVE_CLIENTE = "__cliente__";

export function historialDeTelefono(datos: DatosHistorialTelefono): HistorialTelefono {
  const { store } = datos;
  const { deShopify, soloIcomfly } = pedidosDelCliente(store, datos.shopify, datos.icomflyCrudos, datos.icomflyOrders);
  const moovinByPackage = new Map(datos.tracking.moovin.map((row) => [row.id_package, row]));
  const rows = buildVisibleOrderRows(
    datos.logisticsRows,
    [...deShopify, ...soloIcomfly],
    store,
    moovinByPackage,
    buildForzaTrackingMap(datos.tracking.forza),
    buildWynTrackingMap(datos.tracking.wyn),
    new Map(datos.tracking.envio.map((row) => [row.guide_number, row]))
  );
  aplicarIcomflyAFilas(rows, datos.icomflyOrders, soloIcomfly, moovinByPackage);
  // Drop (El Salvador), como en el dataset de Gestion.
  aplicarDropAFilas(rows, buildDropIndex(datos.tracking.drop ?? []));

  // El estado de seguimiento de cada fila, como resolveRows de Gestion (sin
  // liquidaciones: ver arriba).
  const statusDe = new Map<string, string>();
  for (const row of rows) {
    statusDe.set(
      row.row_key,
      mergeDispatchIntoTracking(getEffectiveTrackingStatus(row, []), row.dispatch_view ?? null, row)
    );
  }
  const resolver = (cands: TrackableOrderRow[]) =>
    cands.map((row) => ({ row, status: statusDe.get(row.row_key) ?? "pending" }));

  // El cliente es una "fila" mas con su telefono: historialPorFila busca los
  // otros pedidos con el mismo telefono normalizado, igual que el chip de
  // Gestion. Como no es un pedido, no descuenta ninguno.
  const cfg = phoneConfigForStore(store.code);
  const normalizar = (phone: string | null | undefined) => normalizePhone(phone, cfg);
  const cliente = { row_key: CLAVE_CLIENTE, phone: datos.phone, guide_number: "", courier: "" } as TrackableOrderRow;
  const historial = historialPorFila([cliente], rows, normalizar, resolver).get(CLAVE_CLIENTE) ?? resumirHistorial([]);

  const tel = normalizar(datos.phone);
  const estadoPorPedido = new Map<string, Exclude<Estado, null>>();
  if (tel) {
    for (const { row, status } of resolver(rows.filter((r) => normalizar(r.phone) === tel))) {
      const estado = estadoParaHistorial(row, status);
      const key = normalizeMatchKey(row.shopify_order_name || row.order_name || "");
      if (estado && key && !estadoPorPedido.has(key)) estadoPorPedido.set(key, estado);
    }
  }
  return { historial, estadoPorPedido };
}
