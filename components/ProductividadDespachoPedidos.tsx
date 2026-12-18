"use client";

// La lista de pedidos detrás de un número de Productividad de despacho
// (Gestión), para seguimiento y auditoría (18/12/2026). Se pide UNA vez al
// abrirse; cada pedido abre su ficha de Gestión (OrderDrawer) por encima.

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { DialogoProductividad, ErrorConReintento, FilasCargando } from "@/components/DialogoProductividad";
import type { CeldaDespacho } from "@/lib/productividad-despacho";
import type { PedidoDeLaCelda } from "@/lib/productividad-despacho-pedidos";

export const TITULO_CELDA: Record<CeldaDespacho, string> = {
  despachados: "Pedidos que despachó",
  entregados: "Pedidos entregados que despachó",
  no_entregados: "Pedidos no entregados que despachó",
  confirmados: "Pedidos que confirmó",
  anulados: "Pedidos que anuló",
  excluidos: "Anulados que no cuentan",
  upsells: "Upsells que completó",
};

const QUE_CUENTA: Record<CeldaDespacho, string> = {
  despachados: "Por el día en que quedaron con guía.",
  entregados: "Despachados por esta persona en el período que hoy están entregados.",
  no_entregados: "Despachados por esta persona en el período que terminaron en devolución.",
  confirmados: "Por el día en que los confirmó.",
  anulados: "Por el día en que los anuló; cuentan para la tasa de confirmación.",
  excluidos: "Duplicados, número errado, agotado, lista negra, cambio en la orden, fraude, prueba o reemplazo por upsell.",
  upsells: "Por el día en que se completó la venta adicional desde Gestión.",
};

const ETIQUETA_FECHA: Record<CeldaDespacho, string> = {
  despachados: "Guía",
  entregados: "Guía",
  no_entregados: "Guía",
  confirmados: "Confirmado",
  anulados: "Anulado",
  excluidos: "Anulado",
  upsells: "Upsell",
};

export interface RespuestaPedidosDeCelda {
  total: number;
  max: number;
  pedidos: PedidoDeLaCelda[];
}

function fechaCorta(iso: string | null, timeZone: string): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-CR", { timeZone, day: "2-digit", month: "2-digit", hour: "numeric", minute: "2-digit" });
  } catch {
    return "—";
  }
}

/** La lista, sin efectos (se renderiza en los tests). */
export function ListaPedidosDeCelda({
  data,
  esperado,
  celda,
  timeZone,
  moneda,
  onAbrir,
  rowRefs,
}: {
  data: RespuestaPedidosDeCelda;
  esperado: number;
  celda: CeldaDespacho;
  timeZone: string;
  moneda: string;
  onAbrir: (p: PedidoDeLaCelda) => void;
  rowRefs?: React.MutableRefObject<Map<string, HTMLButtonElement>>;
}) {
  const monto = (n: number | null) => (n == null ? null : `${moneda}${n.toLocaleString("es-CR", { maximumFractionDigits: 2 })}`);
  return (
    <>
      {data.total !== esperado ? (
        <p role="status" className="mx-4 mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          La tabla decía {esperado} y ahora hay {data.total}: cambió algo desde que se cargó. Usa Actualizar en Productividad.
        </p>
      ) : null}
      {data.total > data.pedidos.length ? (
        <p className="mx-4 mb-2 text-xs text-muted-foreground">Se muestran los {data.pedidos.length} más recientes, de {data.total}.</p>
      ) : null}
      {data.pedidos.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">Sin pedidos en este período.</p>
      ) : (
        <ul className="divide-y divide-border/60 border-t border-border/60">
          {data.pedidos.map((p) => (
            <li key={`${p.icomfly_order_id}:${p.fecha}`}>
              <button
                type="button"
                ref={(el) => {
                  if (!rowRefs) return;
                  if (el) rowRefs.current.set(p.icomfly_order_id, el);
                  else rowRefs.current.delete(p.icomfly_order_id);
                }}
                onClick={() => onAbrir(p)}
                aria-label={`Abrir ${p.pedido}${p.cliente ? `, ${p.cliente}` : ""}`}
                className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-sm font-semibold tabular-nums text-foreground">{p.pedido}</span>
                    <span className="truncate text-sm text-foreground">{p.cliente || "Sin nombre"}</span>
                    {p.telefono ? <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{p.telefono}</span> : null}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {p.estado ? <span className="rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-foreground/90">{p.estado}</span> : null}
                    {monto(p.total) ? <span className="tabular-nums text-foreground/90">{monto(p.total)}</span> : null}
                    {p.guia ? <span className="tabular-nums text-muted-foreground">Guía {p.guia}</span> : null}
                    {p.motivo ? <span className="rounded-sm border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-200">{p.motivo}</span> : null}
                  </span>
                  {p.upsell ? (
                    <span className="mt-1 block text-[11px] text-muted-foreground">
                      Original {p.upsell.original || "—"}
                      {p.upsell.nuevo ? <> → nuevo {p.upsell.nuevo}</> : null}
                      {monto(p.upsell.total) ? <> · total {monto(p.upsell.total)}</> : null}
                      {p.upsell.canal ? <> · {p.upsell.canal}</> : null}
                    </span>
                  ) : null}
                  {p.productos ? <span className="mt-1 block truncate text-[11px] text-muted-foreground">{p.productos}</span> : null}
                  <span className="mt-1 block text-[11px] tabular-nums text-muted-foreground">
                    {ETIQUETA_FECHA[celda]}: {fechaCorta(p.fecha, timeZone)}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 self-center text-xs text-muted-foreground">
                  <span className="hidden sm:inline">Abrir</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function ProductividadDespachoPedidos({
  store,
  persona,
  celda,
  esperado,
  fromIso,
  toIso,
  periodoLabel,
  timeZone,
  moneda,
  suspendido,
  onAbrir,
  onClose,
}: {
  store: string;
  persona: string;
  celda: CeldaDespacho;
  esperado: number;
  fromIso: string;
  toIso: string;
  periodoLabel: string;
  timeZone: string;
  moneda: string;
  /** La ficha del pedido está abierta encima. */
  suspendido: boolean;
  onAbrir: (p: PedidoDeLaCelda) => void;
  onClose: () => void;
}) {
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const ultimo = useRef<string | null>(null);
  const [data, setData] = useState<RespuestaPedidosDeCelda | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const cargar = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ store, persona, celda, from: fromIso, to: toIso });
      const res = await fetch(`/api/finance/productividad/pedidos?${params}`, { cache: "no-store", signal });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "No se pudieron cargar los pedidos.");
      if (!Array.isArray(body.pedidos)) throw new Error("Respuesta incompleta.");
      setData(body as RespuestaPedidosDeCelda);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "No se pudieron cargar los pedidos.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [store, persona, celda, fromIso, toIso]);

  useEffect(() => {
    const controller = new AbortController();
    void cargar(controller.signal);
    return () => controller.abort();
  }, [cargar]);

  return (
    <DialogoProductividad
      titulo={<>{TITULO_CELDA[celda]} {persona}</>}
      descripcion={
        <>
          {periodoLabel} · {data ? data.total : esperado} {(data ? data.total : esperado) === 1 ? "pedido" : "pedidos"}. {QUE_CUENTA[celda]}
        </>
      }
      suspendido={suspendido}
      cargando={loading}
      onClose={onClose}
      focoAlVolver={() => (ultimo.current != null ? rowRefs.current.get(ultimo.current) : null)}
    >
      {loading && !data ? (
        <FilasCargando esperado={esperado} />
      ) : error ? (
        <ErrorConReintento error={error} onRetry={() => void cargar()} />
      ) : data ? (
        <ListaPedidosDeCelda
          data={data}
          esperado={esperado}
          celda={celda}
          timeZone={timeZone}
          moneda={moneda}
          rowRefs={rowRefs}
          onAbrir={(p) => {
            ultimo.current = p.icomfly_order_id;
            onAbrir(p);
          }}
        />
      ) : null}
    </DialogoProductividad>
  );
}
