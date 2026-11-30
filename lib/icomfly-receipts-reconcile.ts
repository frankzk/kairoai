// Pedidos creados desde Leads que quedaron "pendientes de verificar" (30/11/2026).
//
// El botón «Crear en iComfly» de Leads crea el pedido, guarda su id en
// lead_icomfly_receipts y lo verifica en el listado de iComfly antes de marcar
// el lead como ganado y anotar la venta a la asesora (lead_calls kind "sale").
// Si la verificación falla (como el 30/11, cuando iComfly cambió `store_id` a
// un id público "st_…"), el pedido existe pero la venta no se le anota a nadie
// hasta que la asesora vuelva a tocar «Comprobar».
//
// Este paso, que corre en el cron de iComfly después de sincronizar, termina
// esa verificación con el pedido ya guardado en icomfly_order_payloads (sin
// llamar a iComfly): misma regla que la ruta (tienda correcta, pedido MANUAL-,
// y si se esperaba un total/líneas, que coincidan). Liviano: recibos de los
// últimos 3 días, por PK, con tope.
import { getDB } from "./db";
import { esDeLaTiendaIcomfly } from "./icomfly-tienda";
import { matchesExpectedIcomflyOrder, type ExpectedIcomflyOrder } from "./icomfly-manual-order";
import { nombrePedidoIcomfly } from "./icomfly-pedidos";
import { markLeadWonByAdvisor } from "./leads";

const DIAS = 3;
const TOPE = 50;

interface Pendiente {
  request_id: string;
  store_id: number;
  lead_id: number;
  advisor_id: number;
  icomfly_id: string;
  expected_order: ExpectedIcomflyOrder | null;
}

/** ¿El pedido guardado confirma el recibo? Puro (tests/icomfly-receipts-reconcile.test.ts). */
export function confirmaRecibo(
  payload: Record<string, unknown> | null | undefined,
  externalStoreId: number | null,
  expected: ExpectedIcomflyOrder | null,
): boolean {
  if (!payload) return false;
  if (!esDeLaTiendaIcomfly(payload.store_id, externalStoreId)) return false;
  if (!/^MANUAL-/.test(String(payload.order_number ?? ""))) return false;
  if (expected && !matchesExpectedIcomflyOrder(payload, expected)) return false;
  return true;
}

export async function reconciliarRecibosPendientes(
  storeId: number,
  externalStoreId: number | null,
): Promise<{ revisados: number; confirmados: number; errores: number }> {
  const out = { revisados: 0, confirmados: 0, errores: 0 };
  const db = getDB();
  const desde = new Date(Date.now() - DIAS * 86_400_000).toISOString();
  const { data, error } = await db
    .from("lead_icomfly_receipts")
    .select("request_id,store_id,lead_id,advisor_id,icomfly_id,expected_order")
    .eq("store_id", storeId)
    .is("confirmed_at", null)
    .not("icomfly_id", "is", null)
    .gte("created_at", desde)
    .order("created_at", { ascending: true })
    .limit(TOPE);
  if (error) throw new Error("No se pudieron leer los recibos pendientes.");
  const pendientes = (data ?? []) as Pendiente[];
  if (!pendientes.length) return out;
  const { data: payloads, error: e } = await db
    .from("icomfly_order_payloads")
    .select("icomfly_order_id,payload")
    .eq("store_id", storeId)
    .in("icomfly_order_id", pendientes.map((p) => String(p.icomfly_id)));
  if (e) throw new Error("No se pudieron leer los pedidos de iComfly.");
  const porId = new Map(
    ((payloads ?? []) as Array<{ icomfly_order_id: string; payload: Record<string, unknown> }>).map((r) => [
      String(r.icomfly_order_id),
      r.payload,
    ]),
  );
  for (const recibo of pendientes) {
    out.revisados += 1;
    const payload = porId.get(String(recibo.icomfly_id));
    if (!confirmaRecibo(payload, externalStoreId, recibo.expected_order)) continue;
    // Primero se toma el recibo (solo si sigue sin confirmar): si la asesora lo
    // comprueba a la vez desde Leads, la venta no se anota dos veces.
    const { data: tomado, error: c } = await db
      .from("lead_icomfly_receipts")
      .update({ confirmed_at: new Date().toISOString() })
      .eq("request_id", recibo.request_id)
      .eq("store_id", recibo.store_id)
      .is("confirmed_at", null)
      .select("request_id");
    if (c) {
      out.errores += 1;
      continue;
    }
    if (!tomado?.length) continue;
    try {
      const nombre = nombrePedidoIcomfly(null, recibo.icomfly_id);
      await markLeadWonByAdvisor({
        storeId: recibo.store_id,
        leadId: recibo.lead_id,
        vendedora: recibo.advisor_id,
        shopifyOrderName: nombre,
        note: `pedido ${nombre} verificado en iComfly (al sincronizar)`,
      });
      out.confirmados += 1;
    } catch {
      // Sin la venta anotada, el recibo vuelve a quedar pendiente para la próxima pasada.
      await db
        .from("lead_icomfly_receipts")
        .update({ confirmed_at: null })
        .eq("request_id", recibo.request_id)
        .eq("store_id", recibo.store_id);
      out.errores += 1;
    }
  }
  return out;
}
