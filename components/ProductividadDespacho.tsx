"use client";

// Ventana "Productividad" de Gestion (boton en la tabla de Pedidos): quien
// despacha (genera la guia en iComfly) y quien confirma, por persona y por
// dia. Los datos salen de /api/finance/productividad
// (lib/productividad-despacho.ts). El marco y el titulo los pone la ventana.

import { useCallback, useEffect, useState } from "react";
import type { CeldaDespacho, PersonaDespacho } from "@/lib/productividad-despacho";
import type { PedidoDeLaCelda } from "@/lib/productividad-despacho-pedidos";
import OrderDrawer, { type OrderDrawerTarget } from "@/components/OrderDrawer";
import ProductividadDespachoPedidos, { TITULO_CELDA } from "@/components/ProductividadDespachoPedidos";
import { getCurrencySymbol, getFinanceStore } from "@/lib/store-config";
import { tasaConfirmacionPersona, tasaEntregaDespacho, tasaEntregaCerrados } from "@/lib/productividad-despacho";
import { NombrePersona, pct, SelectorPeriodo, TablaPorDia, usePeriodo } from "@/components/productividad-comun";

interface Respuesta {
  range_label: string;
  /** El periodo exacto: la lista de cada número se pide con el mismo. */
  from: string;
  to: string;
  personas: PersonaDespacho[];
  dias: string[];
  despachados: number;
  entregados: number;
  no_entregados: number;
  confirmados: number;
  anulados: number;
  anuladosExcluidos: number;
  upsells: number;
}

/**
 * Un número de la tabla que abre sus pedidos (18/12/2026). En 0, o sin
 * periodo todavía, es solo texto.
 */
function Celda({ n, persona, celda, onAbrir, className = "" }: {
  n: number;
  persona: string;
  celda: CeldaDespacho;
  onAbrir?: (persona: string, celda: CeldaDespacho, n: number) => void;
  className?: string;
}) {
  if (!onAbrir || n <= 0) return <span className={`pr-2 ${className}`}>{n}</span>;
  const etiqueta = `Ver ${n === 1 ? "el pedido" : `los ${n} pedidos`}: ${TITULO_CELDA[celda].toLowerCase()} ${persona}`;
  return (
    <button
      type="button"
      onClick={() => onAbrir(persona, celda, n)}
      aria-label={etiqueta}
      title={etiqueta}
      aria-haspopup="dialog"
      className={`inline-flex min-h-7 min-w-7 items-center justify-end rounded-md px-2 text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:bg-primary/10 hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
    >
      {n}
    </button>
  );
}

export default function ProductividadDespacho({ storeCode }: { storeCode: string }) {
  const periodo = usePeriodo();
  const query = periodo.query(storeCode);
  const [data, setData] = useState<Respuesta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/finance/productividad?${query}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Error al cargar la productividad");
      setData(json as Respuesta);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al cargar la productividad");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    load();
  }, [load]);

  const personas = data?.personas ?? [];
  // La lista abierta (persona + columna) y, encima, la ficha del pedido elegido.
  const [lista, setLista] = useState<{ persona: string; celda: CeldaDespacho; n: number; from: string; to: string; label: string } | null>(null);
  const [ficha, setFicha] = useState<OrderDrawerTarget | null>(null);
  const abrirLista = data ? (persona: string, celda: CeldaDespacho, n: number) =>
    setLista({ persona, celda, n, from: data.from, to: data.to, label: data.range_label }) : undefined;
  const abrirFicha = (p: PedidoDeLaCelda) =>
    setFicha({
      order_name: p.pedido,
      guide_number: p.guia ?? "",
      customer_name: p.cliente,
      phone: p.telefono,
      cod_amount: Number(p.total ?? 0),
      created_at: p.creado,
      items_summary: p.productos,
    });

  // Esc con la ficha abierta cierra solo la ficha, no toda la ventana de Productividad.
  useEffect(() => {
    if (!ficha) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setFicha(null);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [ficha]);

  return (
    <div className="space-y-5">
      <div>
        <SelectorPeriodo periodo={periodo} onActualizar={load} loading={loading} nombre="Productividad de despacho" />
        <p className="mb-3 text-xs text-muted-foreground">
          <strong className="font-medium text-foreground/80">Despachados</strong>: pedidos a los que esa persona les generó la guía en
          iComfly, por el día en que quedaron con guía. <strong className="font-medium text-foreground/80">Confirmados</strong>: pedidos
          que confirmó, por el día en que los confirmó. <strong className="font-medium text-foreground/80">Upsells</strong>: pedidos
          con venta adicional completada desde Gestión, por la asesora y el día en que se completó.
        </p>
        <p className="mb-3 text-xs text-muted-foreground">
          <strong className="font-medium text-foreground/80">Tasa de entrega</strong>: entregados actualmente en iComfly ÷ despachados
          por esa persona en el período. <strong className="font-medium text-foreground/80">Tasa de cerrados</strong>: entregados ÷
          (entregados + no entregados). Los no entregados son devoluciones cerradas; esta tasa excluye pedidos en ruta, novedades abiertas y cancelados.
        </p>
        <p className="mb-3 text-xs text-muted-foreground">
          <strong className="font-medium text-foreground/80">Confirmados vs. anulados</strong>: confirmados ÷ (confirmados + anulados) de
          esa persona en el período. <strong className="font-medium text-foreground/80">No cuentan</strong> los anulados por duplicado,
          número errado, producto agotado, lista negra (o 2 devoluciones), cambio en la orden (error en el pedido), fraude, prueba o
          reemplazo por upsell: se muestran aparte.
        </p>
        <p className="mb-3 text-xs text-muted-foreground">
          Aprieta un número para ver esos pedidos con su cliente y abrir la ficha de cada uno.
        </p>

        {error ? (
          <p className="py-4 text-center text-sm text-destructive">{error}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Persona</th>
                  <th className="py-2 pr-4 text-right font-medium">Despachados</th>
                  <th className="py-2 pr-4 text-right font-medium">Entregados</th>
                  <th className="py-2 pr-4 text-right font-medium">No entregados</th>
                  <th className="py-2 pr-4 text-right font-medium" title="Entregados ÷ despachados de la misma persona y período">Tasa de entrega</th>
                  <th className="py-2 pr-4 text-right font-medium" title="Entregados ÷ (entregados + no entregados) de los despachos de la misma persona y período">Tasa de cerrados</th>
                  <th className="py-2 pr-4 text-right font-medium">% del total</th>
                  <th className="py-2 pr-4 text-right font-medium">Confirmados</th>
                  <th className="py-2 pr-4 text-right font-medium" title="Anulados que cuentan para la tasa de confirmación">Anulados</th>
                  <th className="py-2 pr-4 text-right font-medium" title="Confirmados ÷ (confirmados + anulados que cuentan) de cada persona. No es la tasa de confirmación de Gestión (confirmados ÷ generados): por persona no hay pedidos generados.">Confirmados vs. anulados</th>
                  <th className="py-2 pr-4 text-right font-medium" title="Anulados por duplicado, lista negra, cambio en la orden, upsell…: no afectan la tasa">No cuentan</th>
                  <th className="py-2 text-right font-medium">Upsells</th>
                </tr>
              </thead>
              <tbody>
                {personas.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="py-4 text-center text-muted-foreground">
                      {loading ? "Cargando..." : "Sin despachos, confirmaciones ni upsells en este periodo."}
                    </td>
                  </tr>
                ) : (
                  personas.map((p) => (
                    <tr key={p.nombre} className={`border-b border-border/50 ${p.esIa ? "text-muted-foreground" : ""}`}>
                      <td className="py-2 pr-4">
                        <NombrePersona nombre={p.nombre} esIa={p.esIa} />
                      </td>
                      <td className="py-1 pr-2 text-right font-semibold tabular-nums"><Celda n={p.despachados} persona={p.nombre} celda="despachados" onAbrir={abrirLista} /></td>
                      <td className="py-1 pr-2 text-right tabular-nums"><Celda n={p.entregados} persona={p.nombre} celda="entregados" onAbrir={abrirLista} /></td>
                      <td className="py-1 pr-2 text-right tabular-nums"><Celda n={p.no_entregados} persona={p.nombre} celda="no_entregados" onAbrir={abrirLista} /></td>
                      <td className="py-2 pr-4 text-right font-semibold tabular-nums">{tasaEntregaDespacho(p.entregados, p.despachados)}</td>
                      <td className="py-2 pr-4 text-right font-semibold tabular-nums">{tasaEntregaCerrados(p.entregados, p.no_entregados)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{pct(p.despachados, data?.despachados ?? 0)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums"><Celda n={p.confirmados} persona={p.nombre} celda="confirmados" onAbrir={abrirLista} /></td>
                      <td className="py-1 pr-2 text-right tabular-nums"><Celda n={p.anulados} persona={p.nombre} celda="anulados" onAbrir={abrirLista} /></td>
                      <td className="py-2 pr-4 text-right font-semibold tabular-nums">{tasaConfirmacionPersona(p.confirmados, p.anulados)}</td>
                      <td className="py-1 pr-2 text-right tabular-nums text-muted-foreground"><Celda n={p.anuladosExcluidos} persona={p.nombre} celda="excluidos" onAbrir={abrirLista} /></td>
                      <td className="py-1 text-right tabular-nums"><Celda n={p.upsells} persona={p.nombre} celda="upsells" onAbrir={abrirLista} /></td>
                    </tr>
                  ))
                )}
              </tbody>
              {data && personas.length > 0 && (
                <tfoot>
                  <tr className="font-semibold">
                    <td className="py-2 pr-4">Total</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{data.despachados}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{data.entregados}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{data.no_entregados}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{tasaEntregaDespacho(data.entregados, data.despachados)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{tasaEntregaCerrados(data.entregados, data.no_entregados)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{data.despachados ? "100%" : "—"}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{data.confirmados}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{data.anulados}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{tasaConfirmacionPersona(data.confirmados, data.anulados)}</td>
                    <td className="py-2 pr-4 text-right tabular-nums text-muted-foreground">{data.anuladosExcluidos}</td>
                    <td className="py-2 text-right tabular-nums">{data.upsells}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>

      {lista ? (
        <ProductividadDespachoPedidos
          key={`${lista.persona}:${lista.celda}:${lista.from}:${lista.to}`}
          store={storeCode}
          persona={lista.persona}
          celda={lista.celda}
          esperado={lista.n}
          fromIso={lista.from}
          toIso={lista.to}
          periodoLabel={lista.label}
          timeZone={getFinanceStore(storeCode).timezone}
          moneda={getCurrencySymbol(storeCode)}
          suspendido={ficha != null}
          onAbrir={abrirFicha}
          onClose={() => setLista(null)}
        />
      ) : null}
      {ficha ? (
        <OrderDrawer
          target={ficha}
          storeCode={storeCode}
          currencySymbol={getCurrencySymbol(storeCode)}
          onClose={() => setFicha(null)}
        />
      ) : null}

      {!error && data && (
        <TablaPorDia titulo="Despachados por día" dias={data.dias} filas={personas.filter((p) => p.despachados > 0)} />
      )}
    </div>
  );
}
