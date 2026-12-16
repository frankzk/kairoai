"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, ShoppingBag } from "lucide-react";
import { DialogoProductividad, ErrorConReintento, FilasCargando } from "@/components/DialogoProductividad";
import { getStatusDef } from "@/lib/leads-classify";
import { formatLeadPhone } from "@/lib/phone-cr";
import { resumenTipos } from "@/lib/leads-productividad-leads";

/** La ficha que viaja con cada lead: la misma forma que el tablero (LeadRow). */
export interface LeadParaAbrir {
  id: number;
  store_id: number;
  phone: string;
  name: string | null;
  status: string;
  labels: string[];
  has_order: boolean;
  [campo: string]: unknown;
}

export interface LeadDeLista {
  lead_id: number;
  gestiones: number;
  pedidos: number;
  primera: string | null;
  ultima: string | null;
  tipos: Record<string, number>;
  /** Número de cada pedido que creó (solo en la lista de pedidos). */
  ordenes?: string[];
  lead: LeadParaAbrir | null;
}

export interface RespuestaLeadsDeAsesora {
  total: number;
  gestiones: number;
  incompleto: boolean;
  max_leads: number;
  leads: LeadDeLista[];
}

/** Hora (o dia y hora si el periodo tiene mas de un dia) en la zona de la tienda. */
export function horaDeGestion(iso: string | null, timeZone: string, conDia: boolean): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-CR", {
      timeZone,
      ...(conDia ? { day: "2-digit", month: "2-digit" } : {}),
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "—";
  }
}

/** La lista, sin efectos (se renderiza en los tests y en la vista previa). */
export function ListaLeadsDeAsesora({
  data,
  esperado,
  modo = "leads",
  timeZone,
  conDia,
  abriendo,
  onOpen,
  rowRefs,
}: {
  data: RespuestaLeadsDeAsesora;
  /** El numero que se apreto en la tabla. */
  esperado: number;
  /** "pedidos": la lista de la columna Pedidos (el numero es de pedidos, no de leads). */
  modo?: "leads" | "pedidos";
  timeZone: string;
  conDia: boolean;
  abriendo: number | null;
  onOpen: (lead: LeadParaAbrir) => void;
  rowRefs?: React.MutableRefObject<Map<number, HTMLButtonElement>>;
}) {
  const recortada = data.total > data.leads.length;
  const pedidos = modo === "pedidos";
  // En la lista de pedidos el numero de la tabla es de pedidos: un cliente puede tener dos.
  const contado = pedidos ? data.gestiones : data.total;
  return (
    <>
      {contado !== esperado ? (
        <p role="status" className="mx-4 mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          La tabla decía {esperado} y ahora hay {contado}: se registraron o deshicieron {pedidos ? "pedidos" : "gestiones"} desde que se cargó. Usa Actualizar en Productividad.
        </p>
      ) : null}
      {data.incompleto ? (
        <p role="status" className="mx-4 mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          El período tiene demasiadas gestiones: se muestran las más recientes. Acorta el rango para verlas todas.
        </p>
      ) : null}
      {recortada ? (
        <p className="mx-4 mb-2 text-xs text-muted-foreground">
          Se muestran los {data.leads.length} de gestión más reciente, de {data.total}.
        </p>
      ) : null}
      {data.leads.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">
          {pedidos ? "Sin pedidos suyos en este período." : "Sin gestiones suyas en este período."}
        </p>
      ) : (
        <ul className="divide-y divide-border/60 border-t border-border/60">
          {data.leads.map((item) => {
            const lead = item.lead;
            const nombre = lead?.name?.trim() || "Sin nombre";
            const estado = lead ? getStatusDef(lead.status)?.label ?? lead.status : null;
            const tipos = resumenTipos(item.tipos);
            const mismaHora = item.primera === item.ultima;
            const cuerpo = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="truncate text-sm font-medium text-foreground">{lead ? nombre : `Lead #${item.lead_id}`}</span>
                    {lead ? <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{formatLeadPhone(lead.phone)}</span> : null}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {estado ? <span className="rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-foreground/90">{estado}</span> : null}
                    {(item.ordenes ?? []).map((orden) => (
                      <span key={orden} className="inline-flex items-center gap-1 rounded-sm border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-medium tabular-nums text-emerald-300">
                        <ShoppingBag className="h-3 w-3" aria-hidden="true" /> Pedido {orden}
                      </span>
                    ))}
                    {pedidos && item.pedidos > (item.ordenes ?? []).length ? (
                      <span className="rounded-sm border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                        {item.pedidos} {item.pedidos === 1 ? "pedido" : "pedidos"}
                      </span>
                    ) : null}
                    {!pedidos && lead?.has_order ? (
                      <span className="inline-flex items-center gap-1 rounded-sm border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                        <ShoppingBag className="h-3 w-3" aria-hidden="true" /> Con pedido
                      </span>
                    ) : null}
                    {(lead?.labels ?? []).slice(0, 2).map((label) => (
                      <span key={label} className="rounded-sm border border-border px-1.5 py-0.5 text-muted-foreground">{label}</span>
                    ))}
                    {!lead ? <span className="text-muted-foreground">Ya no está en la tienda</span> : null}
                  </span>
                  <span className="mt-1 block text-[11px] text-muted-foreground">
                    <span className="tabular-nums">
                      {mismaHora
                        ? horaDeGestion(item.ultima, timeZone, conDia)
                        : `${horaDeGestion(item.primera, timeZone, conDia)} a ${horaDeGestion(item.ultima, timeZone, conDia)}`}
                    </span>
                    {tipos ? <> · {tipos}</> : null}
                  </span>
                </span>
                {lead ? (
                  <span className="flex shrink-0 items-center gap-1 self-center text-xs text-muted-foreground">
                    {abriendo === lead.id ? "Abriendo…" : <span className="hidden sm:inline">Abrir</span>}
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </span>
                ) : null}
              </>
            );
            return (
              <li key={item.lead_id}>
                {lead ? (
                  <button
                    type="button"
                    ref={(el) => {
                      if (!rowRefs) return;
                      if (el) rowRefs.current.set(lead.id, el);
                      else rowRefs.current.delete(lead.id);
                    }}
                    onClick={() => onOpen(lead)}
                    aria-label={`Abrir ${nombre}, ${formatLeadPhone(lead.phone)}${estado ? `, ${estado}` : ""}`}
                    className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {cuerpo}
                  </button>
                ) : (
                  <div className="flex w-full items-start gap-3 px-4 py-3">{cuerpo}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/**
 * Los leads detras del numero "Leads" de una asesora en Productividad.
 *
 * Se pide UNA vez al abrirse (nunca al cargar la pagina). Cada fila abre la
 * ficha del tablero por el mismo camino que una tarjeta (`onOpenLead`), asi
 * que la reserva de 10 minutos y el aviso de "lead ocupado" siguen mandando.
 * Mientras la ficha (o el aviso) esta abierta, esta ventana se esconde sin
 * perder la lista, y al cerrarla vuelve con el foco en el lead que se abrio.
 */
export default function ProductivityLeadsModal({
  store,
  staffId,
  nombre,
  esperado,
  modo = "leads",
  fromIso,
  toIso,
  periodoLabel,
  timeZone,
  suspendido,
  onOpenLead,
  onClose,
}: {
  store: string;
  staffId: number;
  nombre: string;
  esperado: number;
  /** "pedidos": los clientes de la columna Pedidos, con el número de cada pedido. */
  modo?: "leads" | "pedidos";
  fromIso: string;
  toIso: string;
  periodoLabel: string;
  timeZone: string;
  /** La ficha o el aviso de reserva estan abiertos encima. */
  suspendido: boolean;
  onOpenLead?: (lead: LeadParaAbrir) => void;
  onClose: () => void;
}) {
  const rowRefs = useRef(new Map<number, HTMLButtonElement>());
  const ultimoAbierto = useRef<number | null>(null);
  const [data, setData] = useState<RespuestaLeadsDeAsesora | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [abriendo, setAbriendo] = useState<number | null>(null);
  const conDia = Date.parse(toIso) - Date.parse(fromIso) > 86_400_000 + 60_000;

  const cargar = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ store, staff: String(staffId), from: fromIso, to: toIso });
      if (modo === "pedidos") params.set("solo", "pedidos");
      const res = await fetch(`/api/leads/productivity/leads?${params}`, { cache: "no-store", signal });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "No se pudieron cargar los leads.");
      if (!Array.isArray(body.leads)) throw new Error("Respuesta incompleta.");
      setData(body as RespuestaLeadsDeAsesora);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "No se pudieron cargar los leads.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [store, staffId, fromIso, toIso, modo]);

  useEffect(() => {
    const controller = new AbortController();
    void cargar(controller.signal);
    return () => controller.abort();
  }, [cargar]);

  useEffect(() => {
    if (suspendido) setAbriendo(null);
  }, [suspendido]);

  const abrir = (lead: LeadParaAbrir) => {
    if (!onOpenLead) return;
    ultimoAbierto.current = lead.id;
    setAbriendo(lead.id);
    onOpenLead(lead);
  };

  return (
    <DialogoProductividad
      titulo={modo === "pedidos" ? <>Pedidos que creó {nombre}</> : <>Leads que gestionó {nombre}</>}
      descripcion={
        modo === "pedidos" ? (
          <>
            {periodoLabel} · {data
              ? `${data.gestiones} ${data.gestiones === 1 ? "pedido" : "pedidos"} en ${data.total} ${data.total === 1 ? "cliente" : "clientes"}`
              : `${esperado} ${esperado === 1 ? "pedido" : "pedidos"}`}.
            {" "}Cuenta cada pedido que creó desde Leads en el período.
          </>
        ) : (
          <>
            {periodoLabel} · {data ? `${data.total} ${data.total === 1 ? "lead" : "leads"}, ${data.gestiones} ${data.gestiones === 1 ? "gestión" : "gestiones"}` : `${esperado} ${esperado === 1 ? "lead" : "leads"}`}.
            {" "}Cuenta cada lead con al menos una gestión suya (resultado, WhatsApp o pedido); abrir la ficha sin registrar nada no cuenta.
          </>
        )
      }
      suspendido={suspendido}
      cargando={loading}
      onClose={onClose}
      focoAlVolver={() => (ultimoAbierto.current != null ? rowRefs.current.get(ultimoAbierto.current) : null)}
    >
      {loading && !data ? (
        <FilasCargando esperado={esperado} />
      ) : error ? (
        <ErrorConReintento error={error} onRetry={() => void cargar()} />
      ) : data ? (
        <ListaLeadsDeAsesora
          data={data}
          esperado={esperado}
          modo={modo}
          timeZone={timeZone}
          conDia={conDia}
          abriendo={abriendo}
          onOpen={abrir}
          rowRefs={rowRefs}
        />
      ) : null}
    </DialogoProductividad>
  );
}
