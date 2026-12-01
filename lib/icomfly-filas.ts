// Lo que iComfly le agrega a cada fila de Gestion: el hito de despacho
// (iComfly + recoleccion de Moovin), quien pidio y confirmo el despacho, el
// estado de hoy en iComfly y por que se anulo.
//
// Vivia dentro del armado del dataset (app/api/finance/_shared/orders-dataset.ts).
// Se saco aca, sin cambios, para que el historial de entrega de un cliente en
// Leads (lib/customer-orders-db.ts) arme sus filas con exactamente la misma
// regla que Gestion.

import { anulacionExcluida } from "./anulacion-motivos";
import { resolveDispatchState } from "./dispatch";
import type { ShopifyOrderSummary, TrackableOrderRow } from "./finance-orders";
import type { IcomflyOrderRecord, MoovinTrackingRow } from "./finance-types";
import { nombrePedidoIcomfly } from "./icomfly-pedidos";
import { normalizeMatchKey } from "./order-matching";

/**
 * Completa `rows` EN SITIO con lo de iComfly. iComfly va keyed por #MCRC
 * (shopify_display_number); los pedidos que solo estan en iComfly van tambien
 * por el nombre que les dio pedidosDeIcomfly ("IC-W15" los de la web,
 * "IC-<numero>" los demas). Fuera de la tienda con iComfly el mapa no matchea
 * y el hito queda null.
 */
export function aplicarIcomflyAFilas(
  rows: TrackableOrderRow[],
  icomflyOrders: IcomflyOrderRecord[],
  soloIcomfly: Pick<ShopifyOrderSummary, "name" | "icomfly">[],
  moovinByPackage: Map<string, MoovinTrackingRow>
): void {
  const nombreSoloIcomfly = new Map(soloIcomfly.map((o) => [o.icomfly?.id ?? "", o.name]));
  const dispatchByKey = new Map<string, IcomflyOrderRecord>();
  for (const o of icomflyOrders) {
    const nombres = [
      o.shopify_display_number || "",
      nombreSoloIcomfly.get(String(o.icomfly_order_id)) ?? "",
      nombrePedidoIcomfly(o.order_number, o.icomfly_order_id),
    ];
    for (const nombre of nombres) {
      const key = normalizeMatchKey(nombre);
      if (key && !dispatchByKey.has(key)) dispatchByKey.set(key, o);
    }
  }
  for (const row of rows) {
    const rec = dispatchByKey.get(normalizeMatchKey(row.shopify_order_name || row.order_name || ""));
    row.dispatch_view = resolveDispatchState(
      rec,
      row.guide_number ? moovinByPackage.get(row.guide_number) : undefined,
      row.guide_number
    );
    if (rec) {
      row.dispatch_requested_by = rec.requested_by_name || "";
      row.dispatch_confirmed_by = rec.confirmed_by_name || "";
      // Estado de hoy en iComfly: decide si el pedido esta confirmado para la
      // tasa de confirmacion (lib/icomfly-estado-venta.ts).
      if (rec.status) row.icomfly_estado = rec.status;
      if (rec.icomfly_order_id) row.icomfly_id = String(rec.icomfly_order_id);
      // Por que se anulo en iComfly: decide si cuenta para las tasas.
      if (rec.cancellation_reason) {
        row.anulacion_motivo = rec.cancellation_reason;
        row.anulacion_excluida = anulacionExcluida(rec.cancellation_reason);
      }
    }
  }
}
