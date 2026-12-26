"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Copy, Loader2, MapPin, Package, ShoppingCart } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getVendedoraId } from "@/lib/vendedora";
import { simboloDeMoneda } from "@/lib/store-config";
import LeadHistory from "@/components/LeadHistory";
import LeadOwners from "@/components/LeadOwners";
import type { TenenciaLead } from "@/lib/leads-duenas";
import GestionBar from "@/components/GestionBar";
import { ClienteHistorialChip } from "@/components/ClienteHistorialChip";
import { RiesgoEntregaAviso } from "@/components/RiesgoEntregaAviso";
import { HuellaRedAviso, HuellaRedLinea } from "@/components/HuellaRed";
import type { HuellaRed } from "@/lib/icomfly-huella";
import type { ClienteHistorial } from "@/lib/cliente-historial";
import {
  groupOrdersByState,
  type CustomerOrder,
  type CustomerOrderState,
  type CustomerSummary,
} from "@/lib/customer-history";

interface CartRow {
  id: string;
  source: "draft_order" | "checkout";
  name: string;
  products: string;
  total: number;
  currency: string;
  status: string;
  created_at: string;
  updated_at: string;
  checkout_url: string;
}

function fmtMoney(total: number, currency: string): string {
  return `${simboloDeMoneda(currency)}${Math.round(total).toLocaleString("es-CR")}`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("es-CR", {
      timeZone: "America/Costa_Rica",
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
    });
  } catch {
    return iso;
  }
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("es-CR", {
      timeZone: "America/Costa_Rica",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

type BadgeVariant = "success" | "warning" | "destructive" | "info" | "muted";

const STATE_BADGE: Record<CustomerOrderState, BadgeVariant> = {
  delivered: "success",
  in_transit: "info",
  returned: "destructive",
  cancelled: "muted",
  pending: "warning",
};

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          // Clipboard no disponible (contexto no seguro): ignora en silencio.
        }
      }}
      title={copied ? "Copiado" : label}
      aria-label={label}
      className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

// Columna derecha del drawer: todo lo que NO es el chat, apilado en un solo
// scroll (sin acordeones) para que la asesora vea el historial de un vistazo.
export default function CustomerPanel({
  leadId,
  store,
  historyKey,
  onGestionDone,
  onHistorial,
  onHuella,
}: {
  leadId: number;
  store: string;
  historyKey: number;
  onGestionDone: () => void;
  /**
   * Historial de entrega del cliente (regla de Gestion), cuando llega. Lo usa
   * "Crear pedido" para avisar antes de crear: viaja en la MISMA llamada que
   * los pedidos, asi la ficha no pide nada de mas.
   */
  onHistorial?: (historial: ClienteHistorial | null) => void;
  /** Huella del cliente en la red de iComfly (otras tiendas), cuando llega. */
  onHuella?: (huella: HuellaRed | null) => void;
}) {
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [summary, setSummary] = useState<CustomerSummary | null>(null);
  const [historial, setHistorial] = useState<ClienteHistorial | null>(null);
  // En un ref: la carga avisa al terminar, y un callback nuevo del padre no es
  // motivo para volver a pedir los pedidos.
  const [duenas, setDuenas] = useState<TenenciaLead[]>([]);
  const onHistorialRef = useRef(onHistorial);
  onHistorialRef.current = onHistorial;
  const onHuellaRef = useRef(onHuella);
  onHuellaRef.current = onHuella;
  const [huella, setHuella] = useState<HuellaRed | null>(null);
  const [lastAddress, setLastAddress] = useState("");
  const [loading, setLoading] = useState(true);
  const [carts, setCarts] = useState<CartRow[]>([]);
  const [cartsUnavailable, setCartsUnavailable] = useState<string | null>(null);
  // Generar el pedido desde el borrador: primero se confirma en la tarjeta.
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [generando, setGenerando] = useState<string | null>(null);
  const [avisoCarrito, setAvisoCarrito] = useState<{ id: string; ok: boolean; texto: string } | null>(null);

  async function generarPedido(cart: CartRow) {
    const vendedoraId = getVendedoraId();
    if (!vendedoraId) {
      setAvisoCarrito({ id: cart.id, ok: false, texto: "Selecciona quién eres (asesora) antes de generar el pedido." });
      return;
    }
    setGenerando(cart.id);
    setAvisoCarrito(null);
    try {
      const res = await fetch(`/api/leads/${leadId}/carts/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store, draft_id: cart.id.replace(/^draft-/, ""), vendedora_id: vendedoraId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAvisoCarrito({ id: cart.id, ok: false, texto: data.error ?? "No se pudo generar el pedido." });
        return;
      }
      setCarts((prev) => prev.filter((c) => c.id !== cart.id));
      setAvisoCarrito({ id: cart.id, ok: true, texto: `Pedido ${data.order_name} generado desde ${cart.name}.` });
      onGestionDone();
    } finally {
      setGenerando(null);
      setConfirmando(null);
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/leads/${leadId}/orders?store=${store}`);
      const data = await res.json();
      setOrders(data.orders ?? []);
      setSummary(data.summary ?? null);
      setLastAddress(data.last_address ?? "");
      setHistorial(data.historial ?? null);
      onHistorialRef.current?.(data.historial ?? null);
    } catch {
      setOrders([]);
      setSummary(null);
      setHistorial(null);
      onHistorialRef.current?.(null);
    } finally {
      setLoading(false);
    }
  }, [leadId, store]);

  useEffect(() => {
    load();
  }, [load, historyKey]);

  // La huella en la red de iComfly va aparte y solo si el cliente ya tiene un
  // pedido en la tienda: iComfly no responde por otros teléfonos y cuenta las
  // consultas. Si no llega, la ficha se ve igual.
  const tienePedidos = (summary?.orders ?? 0) > 0 || (historial?.total ?? 0) > 0;
  useEffect(() => {
    if (!tienePedidos) {
      setHuella(null);
      onHuellaRef.current?.(null);
      return;
    }
    let alive = true;
    fetch(`/api/leads/${leadId}/huella?store=${store}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { huella?: HuellaRed | null } | null) => {
        if (!alive) return;
        setHuella(data?.huella ?? null);
        onHuellaRef.current?.(data?.huella ?? null);
      })
      .catch(() => {
        /* sin huella la ficha se ve igual */
      });
    return () => {
      alive = false;
    };
  }, [leadId, store, tienePedidos, historyKey]);

  // Los carritos van aparte: dependen de un scope de Shopify que puede faltar
  // y no deben retrasar el historial de pedidos.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/leads/${leadId}/carts?store=${store}`);
        const data = await res.json();
        if (!alive) return;
        setCarts(data.carts ?? []);
        setCartsUnavailable(data.unavailable ?? null);
      } catch {
        if (alive) setCarts([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [leadId, store]);

  const groups = groupOrdersByState(orders);
  // Con el historial de entrega (regla de Gestion) el aviso sale de su riesgo;
  // sin el, queda el aviso de siempre (2 o mas devueltos en la lista).
  const isRepeatReturner = !historial && (summary?.returned ?? 0) >= 2;

  return (
    <div className="h-full space-y-4 overflow-y-auto p-4">
      {/* Resumen del cliente */}
      <section>
        <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
          Resumen del cliente
        </h3>
        {loading ? (
          <p className="text-xs text-muted-foreground">Cargando…</p>
        ) : (!summary || summary.orders === 0) && !historial?.total ? (
          <p className="text-xs text-muted-foreground">Sin pedidos previos. Es un cliente nuevo.</p>
        ) : !summary || summary.orders === 0 ? null : (
          <>
            <div className="grid grid-cols-4 gap-2">
              <div className="rounded-md border border-border bg-background px-2 py-1.5">
                <p className="text-[11px] text-muted-foreground">Gastado</p>
                <p className="font-mono text-sm font-semibold">
                  {fmtMoney(summary.total_spent, summary.currency)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-background px-2 py-1.5">
                <p className="text-[11px] text-muted-foreground">Pedidos</p>
                <p className="font-mono text-sm font-semibold">{summary.orders}</p>
              </div>
              <div className="rounded-md border border-border bg-background px-2 py-1.5">
                <p className="text-[11px] text-muted-foreground">Entregados</p>
                <p className="font-mono text-sm font-semibold text-emerald-400">{summary.delivered}</p>
              </div>
              <div
                className={`rounded-md border px-2 py-1.5 ${
                  isRepeatReturner ? "border-red-500/50 bg-red-500/10" : "border-border bg-background"
                }`}
              >
                <p className="text-[11px] text-muted-foreground">Devueltos</p>
                <p className={`font-mono text-sm font-semibold ${summary.returned ? "text-red-300" : ""}`}>
                  {summary.returned}
                </p>
              </div>
            </div>
            {isRepeatReturner && (
              <p className="mt-1.5 flex items-center gap-1 text-[11px] text-red-300">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                Devolvió {summary.returned} pedidos: confirmá bien antes de despachar.
              </p>
            )}
          </>
        )}
        {/* Tasa de entrega del cliente con la regla de Gestion › Pedidos (el
            mismo chip): entregados, devueltos, en camino y por transportadora. */}
        {!loading && historial && historial.total > 0 && (
          <div className="mt-2">
            <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
              <span className="text-muted-foreground">Entregas:</span>
              <ClienteHistorialChip historial={historial} delCliente className="mt-0 inline-block" />
              {historial.tasa != null && (
                <span className="tabular-nums text-muted-foreground">· tasa {historial.tasa.toLocaleString("es")} %</span>
              )}
            </div>
            <RiesgoEntregaAviso historial={historial} className="mt-1.5" />
          </div>
        )}
        {/* Lo que pasó con este teléfono en otras tiendas de iComfly: Kairo solo
            cuenta los pedidos de esta. */}
        {!loading && (
          <>
            <HuellaRedLinea huella={huella} className="mt-2" />
            <HuellaRedAviso huella={huella} className="mt-1.5" />
          </>
        )}
      </section>

      {/* Direccion del ultimo pedido, lista para reusar */}
      {lastAddress && (
        <section>
          <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
            Última dirección
          </h3>
          <div className="flex items-start gap-1.5 rounded-md border border-border bg-background px-2.5 py-2">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <p className="min-w-0 flex-1 text-xs">{lastAddress}</p>
            <CopyButton value={lastAddress} label="Copiar dirección" />
          </div>
        </section>
      )}

      {/* Pedidos agrupados por lo que REALMENTE paso */}
      <section>
        <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
          Pedidos {orders.length > 0 && `(${orders.length})`}
        </h3>
        {loading ? (
          <p className="text-xs text-muted-foreground">Cargando pedidos…</p>
        ) : orders.length === 0 ? (
          <p className="text-xs text-muted-foreground">Este cliente no tiene pedidos registrados.</p>
        ) : (
          <div className="space-y-3">
            {groups.map((group) => (
              <div key={group.state}>
                <p className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <Package className="h-3 w-3" />
                  {group.label} ({group.orders.length})
                </p>
                <div className="space-y-1.5">
                  {group.orders.map((order) => (
                    <div
                      key={order.name}
                      className="rounded-md border border-border bg-background p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold">{order.name}</span>
                        <Badge variant={STATE_BADGE[order.state]} className="shrink-0 text-[11px]">
                          {order.state_label}
                        </Badge>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-muted-foreground">
                        <span className="font-mono text-foreground">
                          {fmtMoney(order.total, order.currency)}
                        </span>
                        <span>·</span>
                        <span>{fmtDate(order.created_at)}</span>
                        {order.state_at && (
                          <>
                            <span>·</span>
                            <span title="Última actualización del courier">
                              act. {fmtDateTime(order.state_at)}
                            </span>
                          </>
                        )}
                      </div>
                      {order.items.length > 0 && (
                        <p className="mt-1 text-muted-foreground">
                          {order.items
                            .map((i) => (i.quantity > 1 ? `${i.quantity}× ${i.title}` : i.title))
                            .join(", ")}
                        </p>
                      )}
                      {order.guide && (
                        <div className="mt-1 flex items-center gap-1 text-muted-foreground">
                          <span className="text-[11px]">
                            {order.courier}: <span className="font-mono">{order.guide}</span>
                          </span>
                          <CopyButton value={order.guide} label="Copiar guía" />
                        </div>
                      )}
                      {order.address && (
                        <div className="mt-1 flex items-start gap-1 text-muted-foreground">
                          <MapPin className="mt-0.5 h-3 w-3 shrink-0" />
                          <span className="min-w-0 flex-1">{order.address}</span>
                          <CopyButton value={order.address} label="Copiar dirección" />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Gestion de la llamada: va justo despues de los pedidos porque es lo
          que la asesora registra apenas termina de hablar. */}
      <section>
        <div className="-mx-4 border-y border-border">
          <GestionBar leadId={leadId} store={store} onDone={onGestionDone} />
        </div>
      </section>

      {/* Carritos abandonados */}
      <section>
        <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
          Carritos abandonados {carts.length > 0 && `(${carts.length})`}
        </h3>
        {cartsUnavailable && (
          <p className="mb-1.5 text-[11px] text-amber-300">{cartsUnavailable}</p>
        )}
        {avisoCarrito?.ok && (
          <p role="status" className="mb-1.5 flex items-center gap-1 text-[11px] text-emerald-300">
            <Check className="h-3 w-3 shrink-0" />
            {avisoCarrito.texto}
          </p>
        )}
        {carts.length === 0 ? (
          <p className="text-xs text-muted-foreground">Sin carritos abiertos.</p>
        ) : (
          <div className="space-y-1.5">
            {carts.map((cart) => (
              <div key={cart.id} className="rounded-md border border-border bg-background p-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1 font-semibold">
                    <ShoppingCart className="h-3 w-3" />
                    <span className="truncate">
                      {cart.source === "draft_order" ? cart.name : "Checkout"}
                    </span>
                  </span>
                  <Badge
                    variant={cart.source === "draft_order" ? "info" : "muted"}
                    className="shrink-0 text-[11px]"
                  >
                    {cart.source === "draft_order" ? "Borrador" : "Abandonado"}
                  </Badge>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold">
                    {fmtMoney(cart.total, cart.currency)}
                  </span>
                  <span className="text-muted-foreground">
                    {fmtDate(cart.updated_at || cart.created_at)}
                  </span>
                </div>
                {cart.products && <p className="mt-1 text-muted-foreground">{cart.products}</p>}
                {cart.checkout_url && (
                  <div className="mt-1 flex items-center gap-1">
                    <span className="truncate text-[11px] text-muted-foreground">
                      Link de pago listo
                    </span>
                    <CopyButton value={cart.checkout_url} label="Copiar link de pago" />
                  </div>
                )}
                {/* El cliente confirmo pero el pedido no se creo: se genera
                    desde SU borrador, con su direccion y precio. */}
                {cart.source === "draft_order" &&
                  (confirmando === cart.id ? (
                    <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2">
                      <p className="text-[11px]">
                        Se crea un pedido contra entrega de {fmtMoney(cart.total, cart.currency)} con los datos del
                        borrador {cart.name}. Va a despacho.
                      </p>
                      <div className="mt-1.5 flex gap-1.5">
                        <Button size="sm" className="h-7 text-xs" disabled={generando === cart.id} onClick={() => generarPedido(cart)}>
                          {generando === cart.id && <Loader2 className="mr-1 h-3 w-3 animate-spin" aria-hidden="true" />}
                          Generar pedido
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          disabled={generando === cart.id}
                          onClick={() => setConfirmando(null)}
                        >
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-2 h-7 w-full text-xs"
                      onClick={() => {
                        setAvisoCarrito(null);
                        setConfirmando(cart.id);
                      }}
                    >
                      Generar pedido desde este borrador
                    </Button>
                  ))}
                {avisoCarrito && !avisoCarrito.ok && avisoCarrito.id === cart.id && (
                  <p role="alert" className="mt-1.5 text-[11px] text-red-300">
                    {avisoCarrito.texto}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <LeadOwners duenas={duenas} />

      {/* Gestiones (llamadas, cambios de estado, mensajes enviados) */}
      <section>
        <h3 className="mb-1 text-xs font-semibold text-muted-foreground">
          Gestiones
        </h3>
        {/* Tope con scroll propio: el historial no debe empujar fuera de vista
            al resumen y los pedidos, que es lo que mas se consulta. */}
        <div className="max-h-64 overflow-y-auto pr-1">
          <LeadHistory leadId={leadId} store={store} refreshKey={historyKey} alwaysOpen onDuenas={setDuenas} />
        </div>
      </section>
    </div>
  );
}
