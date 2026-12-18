// Los pedidos detrás de cada número de Productividad de despacho (Gestión),
// para hacerles seguimiento y auditoría (18/12/2026).
//
// La regla de qué pedido cuenta en qué columna es la de la tabla
// (`pedidosDeLaCelda` y `upsellsDeLaPersona` en lib/productividad-despacho.ts):
// la lista siempre tiene tantos pedidos como el número que se apretó. Aquí
// solo se agregan los datos para reconocer cada pedido: número, cliente,
// teléfono, monto, productos, estado y guía.

import { getDB } from "./db";
import { listAtribucionDespacho } from "./finance";
import { COLUMNAS_PEDIDO_ICOMFLY, nombreCliente, nombrePedidoIcomfly, type PedidoIcomflyCrudo } from "./icomfly-pedidos";
import { pedidosDeLaCelda, upsellsDeLaPersona, type CeldaDespacho } from "./productividad-despacho";

/** Tope de pedidos con ficha en una lista (el total sigue siendo el de la tabla). */
export const MAX_PEDIDOS_LISTA = 500;
const LOTE = 150;

export interface PedidoDeLaCelda {
  icomfly_order_id: string;
  /** IC-… como en Gestión. */
  pedido: string;
  cliente: string;
  telefono: string;
  total: number | null;
  productos: string;
  estado: string | null;
  guia: string | null;
  /** La fecha que lo puso en esa columna: guía, confirmación, anulación o upsell. */
  fecha: string | null;
  motivo: string | null;
  creado: string | null;
  /** Solo en Upsells: el pedido original y el que lo reemplazó. */
  upsell?: { original: string; nuevo: string | null; canal: string | null; total: number | null };
}

export interface ListaDeLaCelda {
  total: number;
  pedidos: PedidoDeLaCelda[];
}

function numero(valor: unknown): number | null {
  const n = Number(valor);
  return valor != null && valor !== "" && Number.isFinite(n) ? n : null;
}

function productosDe(p: PedidoIcomflyCrudo | undefined): string {
  if (!p) return "";
  const items = Array.isArray(p.items) ? (p.items as Array<Record<string, unknown>>) : [];
  const nombres = items
    .map((i) => {
      const nombre = String(i.product_name ?? i.name ?? "").trim();
      const cantidad = Number(i.quantity);
      return nombre ? `${Number.isFinite(cantidad) && cantidad > 1 ? `${cantidad} × ` : ""}${nombre}` : "";
    })
    .filter(Boolean);
  if (nombres.length) return nombres.join(", ");
  return String(p.product_name ?? "").trim();
}

function clienteDe(p: PedidoIcomflyCrudo | undefined): { cliente: string; telefono: string } {
  if (!p) return { cliente: "", telefono: "" };
  const customer = (p.customer ?? {}) as Record<string, unknown>;
  return {
    cliente: nombreCliente(p.shipping_name, customer.fullName, customer.full_name, customer.name),
    telefono: String(p.shipping_phone ?? customer.phone ?? "").trim(),
  };
}

/** Los datos de cada pedido de iComfly, por id, en tandas. */
async function pedidosPorId(storeId: number, ids: string[]): Promise<Map<string, PedidoIcomflyCrudo & { tracking?: string | null }>> {
  const salida = new Map<string, PedidoIcomflyCrudo & { tracking?: string | null }>();
  const unicos = Array.from(new Set(ids.filter(Boolean)));
  for (let i = 0; i < unicos.length; i += LOTE) {
    const lote = unicos.slice(i, i + LOTE);
    const [payloads, ordenes] = await Promise.all([
      getDB().from("icomfly_order_payloads").select(`icomfly_order_id,${COLUMNAS_PEDIDO_ICOMFLY}`).eq("store_id", storeId).in("icomfly_order_id", lote).limit(lote.length),
      getDB().from("icomfly_orders").select("icomfly_order_id,tracking_number").eq("store_id", storeId).in("icomfly_order_id", lote).limit(lote.length),
    ]);
    if (payloads.error) throw new Error(`Productividad: no se pudieron leer los pedidos (${payloads.error.message}).`);
    if (ordenes.error) throw new Error(`Productividad: no se pudieron leer las guías (${ordenes.error.message}).`);
    const guias = new Map(((ordenes.data ?? []) as Array<{ icomfly_order_id: string; tracking_number: string | null }>).map((o) => [String(o.icomfly_order_id), o.tracking_number]));
    for (const fila of (payloads.data ?? []) as unknown as Array<PedidoIcomflyCrudo & { icomfly_order_id: string }>) {
      const id = String(fila.icomfly_order_id);
      salida.set(id, { ...fila, tracking: guias.get(id) ?? null });
    }
  }
  return salida;
}

/** La lista de pedidos de una persona en una columna de la tabla. */
export async function listPedidosDeLaCelda(
  storeId: number,
  desdeIso: string,
  hastaIso: string,
  persona: string,
  celda: CeldaDespacho
): Promise<ListaDeLaCelda> {
  if (celda === "upsells") {
    type Fila = {
      id: string; advisor_name: string | null; completed_at: string | null; original_id: string | null; original_name: string | null;
      replacement_id: string | null; replacement_name: string | null; canal: string | null; expected: Record<string, unknown> | null;
    };
    // Por páginas, como listUpsellsCompletados: PostgREST corta en 1.000 filas sin avisar.
    const filas: Fila[] = [];
    const pagina = 1000;
    for (let desde = 0; ; desde += pagina) {
      const { data, error } = await getDB()
        .from("order_upsell_replacements")
        .select("id,advisor_name,completed_at,original_id,original_name,replacement_id,replacement_name,canal,expected")
        .eq("store_id", storeId)
        .gte("completed_at", desdeIso)
        .lt("completed_at", hastaIso)
        .order("completed_at", { ascending: true })
        .order("id", { ascending: true })
        .range(desde, desde + pagina - 1);
      if (error) throw new Error("No se pudieron consultar los upsells completados.");
      const page = (data ?? []) as Fila[];
      filas.push(...page);
      if (page.length < pagina) break;
    }
    const ventas = upsellsDeLaPersona(filas, desdeIso, hastaIso, persona);
    const visibles = ventas.slice(0, MAX_PEDIDOS_LISTA);
    const datos = await pedidosPorId(storeId, visibles.flatMap((v) => [v.replacement_id ?? "", v.original_id ?? ""]));
    return {
      total: ventas.length,
      pedidos: visibles.map((v) => {
        const id = String(v.replacement_id || v.original_id || v.id);
        const p = datos.get(String(v.replacement_id ?? "")) ?? datos.get(String(v.original_id ?? ""));
        const nombre = v.replacement_name || (p ? nombrePedidoIcomfly(p.order_number, p.id, p.store_web_seq) : "") || v.original_name || id;
        return {
          icomfly_order_id: id,
          pedido: nombre,
          ...clienteDe(p),
          total: numero(p?.total),
          productos: productosDe(p),
          estado: p?.status != null ? String(p.status) : null,
          guia: p?.tracking ?? (p?.tracking_number != null ? String(p.tracking_number) : null),
          fecha: v.completed_at,
          motivo: null,
          creado: p?.created_at != null ? String(p.created_at) : null,
          upsell: { original: v.original_name ?? "", nuevo: v.replacement_name, canal: v.canal, total: numero(v.expected?.total) },
        };
      }),
    };
  }

  const filas = await listAtribucionDespacho(storeId, desdeIso, hastaIso);
  const enLaCelda = pedidosDeLaCelda(filas, desdeIso, hastaIso, persona, celda);
  const visibles = enLaCelda.slice(0, MAX_PEDIDOS_LISTA);
  const datos = await pedidosPorId(storeId, visibles.map((x) => x.icomfly_order_id));
  return {
    total: enLaCelda.length,
    pedidos: visibles.map(({ icomfly_order_id, fecha, fila }) => {
      const p = datos.get(icomfly_order_id);
      return {
        icomfly_order_id,
        pedido: p ? nombrePedidoIcomfly(p.order_number, p.id, p.store_web_seq) : `IC-${icomfly_order_id}`,
        ...clienteDe(p),
        total: numero(p?.total),
        productos: productosDe(p),
        estado: fila.estado_actual ?? (p?.status != null ? String(p.status) : null),
        guia: p?.tracking ?? null,
        fecha,
        motivo: celda === "anulados" || celda === "excluidos" ? fila.motivo_anulacion ?? null : null,
        creado: p?.created_at != null ? String(p.created_at) : null,
      };
    }),
  };
}
