"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, ChevronRight } from "lucide-react";
import { DialogoProductividad, ErrorConReintento, FilasCargando } from "@/components/DialogoProductividad";
import { horaDeGestion } from "@/components/ProductivityLeadsModal";
import { formatLeadPhone } from "@/lib/phone-cr";
import { INCIDENT_STATUS_LABEL, type Incident } from "@/lib/incidents-types";
import {
  cerradas,
  resultadoEntrega,
  resumenResultados,
  resumenTiposNovedad,
  textoEfectividad,
  tasaEfectividad,
  type ConteoResultados,
  type NovedadDePersona,
  type ResultadoEntrega,
  type ResumenResultados as Resumen,
} from "@/lib/productividad-novedades";

export interface NovedadDeLista extends NovedadDePersona {
  incident: Incident | null;
}

export interface RespuestaNovedadesDePersona {
  total: number;
  acciones: number;
  incompleto: boolean;
  max_novedades: number;
  /**
   * Como terminaron TODAS sus novedades del periodo (tambien las que no traen
   * ficha). Lo calcula el servidor con la regla de la columna Efectividad.
   */
  resultados?: Resumen;
  novedades: NovedadDeLista[];
}

/** El telefono como en Leads (+506 8888-8888); uno local de 8 digitos, 8888-8888. */
export function telefonoNovedad(phone: string | null | undefined): string {
  const raw = String(phone ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11) return formatLeadPhone(digits);
  if (digits.length === 8) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return raw;
}

/** "2026-11-30" -> "30/11". */
function fechaCorta(dia: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dia);
  return m ? `${m[3]}/${m[2]}` : dia;
}

const ESTILO_RESULTADO: Record<ResultadoEntrega, string> = {
  entregado: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  devuelto: "border-red-500/30 bg-red-500/10 text-red-300",
  abierto: "border-border bg-muted/40 text-muted-foreground",
};

const pct = (n: number, total: number) => (total ? `${Math.round((n / total) * 100)}%` : "—");

function ResumenResultados({ todas, resueltas, recortada }: { todas: ConteoResultados; resueltas: ConteoResultados; recortada: boolean }) {
  if (!todas.total) return null;
  const tiles: Array<{ clave: ResultadoEntrega; label: string; n: number }> = [
    { clave: "entregado", label: todas.entregado === 1 ? "Entregada" : "Entregadas", n: todas.entregado },
    { clave: "devuelto", label: todas.devuelto === 1 ? "Devuelta" : "Devueltas", n: todas.devuelto },
    { clave: "abierto", label: todas.abierto === 1 ? "Sigue abierta" : "Siguen abiertas", n: todas.abierto },
  ];
  const nCerradas = cerradas(resueltas);
  const conTasa = tasaEfectividad(resueltas) != null;
  return (
    <section aria-label="Cómo terminaron los envíos" className="mx-4 mb-3">
      <p className="mb-1.5 text-[11px] text-muted-foreground">
        Cómo terminó el envío{recortada ? `, de las ${todas.total} que se muestran` : ""} (último estado del courier):
      </p>
      <dl className="grid grid-cols-3 gap-2">
        {tiles.map((t) => (
          <div key={t.clave} className="rounded-md border border-border bg-muted/20 px-2.5 py-2">
            <dt className="text-[11px] text-muted-foreground">{t.label}</dt>
            <dd className="mt-0.5 flex items-baseline gap-1.5">
              <span className={`text-lg font-semibold tabular-nums ${t.clave === "entregado" ? "text-emerald-300" : t.clave === "devuelto" ? "text-red-300" : "text-foreground"}`}>
                {t.n}
              </span>
              <span className="text-[11px] tabular-nums text-muted-foreground">{pct(t.n, todas.total)}</span>
            </dd>
          </div>
        ))}
      </dl>
      {resueltas.total ? (
        <p className="mt-2 text-xs leading-relaxed text-foreground/90">
          De las <span className="font-semibold tabular-nums">{resueltas.total}</span> que reprogramó o dio por resueltas (sin las descartadas):{" "}
          <span className="font-semibold tabular-nums text-emerald-300">{resueltas.entregado}</span> {resueltas.entregado === 1 ? "entregada" : "entregadas"}
          {" · "}
          <span className="tabular-nums">{resueltas.devuelto}</span> {resueltas.devuelto === 1 ? "devuelta" : "devueltas"}
          {" · "}
          <span className="tabular-nums">{resueltas.abierto}</span> {resueltas.abierto === 1 ? "abierta" : "abiertas"}.{" "}
          {conTasa ? (
            <>
              Efectividad <span className="font-semibold tabular-nums">{textoEfectividad(resueltas)}</span>{" "}
              <span className="text-muted-foreground">
                (<span className="tabular-nums">{resueltas.entregado}</span> de <span className="tabular-nums">{nCerradas}</span> cerradas)
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">
              Efectividad: — (<span className="tabular-nums">{nCerradas}</span> {nCerradas === 1 ? "cerrada" : "cerradas"}, muy pocas para un %)
            </span>
          )}
        </p>
      ) : null}
    </section>
  );
}

/** La lista, sin efectos (se renderiza en los tests y en la vista previa). */
export function ListaNovedadesDePersona({
  data,
  esperado,
  timeZone,
  conDia,
  onOpen,
  rowRefs,
}: {
  data: RespuestaNovedadesDePersona;
  /** El numero que se apreto en la tabla. */
  esperado: number;
  timeZone: string;
  conDia: boolean;
  onOpen?: (incident: Incident) => void;
  rowRefs?: React.MutableRefObject<Map<number, HTMLButtonElement>>;
}) {
  const recortada = data.total > data.novedades.length;
  // Lo del servidor cubre todas sus novedades (y es lo que dice su celda de
  // Efectividad); si no viniera, lo de las fichas que se muestran.
  const resumen = useMemo(
    () =>
      data.resultados ??
      resumenResultados(
        data.novedades
          .filter((n) => n.incident)
          .map((n) => ({ group: n.incident!.last_tracking_group, status: n.incident!.status, resolvio: n.resolvio }))
      ),
    [data.resultados, data.novedades]
  );
  return (
    <>
      {data.total !== esperado ? (
        <p role="status" className="mx-4 mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          La tabla decía {esperado} y ahora hay {data.total}: se registraron acciones desde que se cargó. Usa Actualizar en Productividad.
        </p>
      ) : null}
      {data.incompleto ? (
        <p role="status" className="mx-4 mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          El período tiene demasiadas acciones: se muestran las más recientes. Acorta el rango para verlas todas.
        </p>
      ) : null}
      <ResumenResultados todas={resumen.todas} resueltas={resumen.resueltas} recortada={recortada && !data.resultados} />
      {recortada ? (
        <p className="mx-4 mb-2 text-xs text-muted-foreground">
          Se muestran las {data.novedades.length} de acción más reciente, de {data.total}.
        </p>
      ) : null}
      {data.novedades.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">Sin acciones suyas en este período.</p>
      ) : (
        <ul className="divide-y divide-border/60 border-t border-border/60">
          {data.novedades.map((item) => {
            const inc = item.incident;
            const cliente = inc?.customer_name?.trim() || "Sin nombre";
            const telefono = inc ? telefonoNovedad(inc.customer_phone) : "";
            const estado = inc ? INCIDENT_STATUS_LABEL[inc.status] ?? inc.status : null;
            const resultado = inc ? resultadoEntrega(inc.last_tracking_group) : null;
            const pedido = inc?.order_name?.trim() || null;
            const tipos = resumenTiposNovedad(item.tipos);
            const mismaHora = item.primera === item.ultima;
            const abrible = Boolean(inc && onOpen);
            const cuerpo = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-sm font-medium tabular-nums text-foreground">{inc ? pedido ?? "Sin pedido" : `Novedad #${item.incident_id}`}</span>
                    {inc?.guide_number ? <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">Guía {inc.guide_number}</span> : null}
                    {inc?.courier ? <span className="whitespace-nowrap text-xs text-muted-foreground">{inc.courier}</span> : null}
                  </span>
                  {inc ? (
                    <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
                      <span className="truncate text-foreground/90">{cliente}</span>
                      {telefono ? <span className="whitespace-nowrap tabular-nums text-muted-foreground">{telefono}</span> : null}
                    </span>
                  ) : null}
                  <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {estado ? <span className="rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-foreground/90">{estado}</span> : null}
                    {resultado ? (
                      <span className={`rounded-sm border px-1.5 py-0.5 ${ESTILO_RESULTADO[resultado.clave]}`} title="Último estado del envío según el courier">
                        {resultado.label}
                      </span>
                    ) : null}
                    {inc?.reprogramada_para ? (
                      <span className="inline-flex items-center gap-1 rounded-sm border border-border px-1.5 py-0.5 text-muted-foreground">
                        <CalendarClock className="h-3 w-3" aria-hidden="true" /> Reprog. para {fechaCorta(inc.reprogramada_para)}
                      </span>
                    ) : null}
                    {!inc ? <span className="text-muted-foreground">Ya no está en la tienda</span> : null}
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
                {abrible ? (
                  <span className="flex shrink-0 items-center gap-1 self-center text-xs text-muted-foreground">
                    <span className="hidden sm:inline">Abrir</span>
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </span>
                ) : null}
              </>
            );
            return (
              <li key={item.incident_id}>
                {inc && onOpen ? (
                  <button
                    type="button"
                    ref={(el) => {
                      if (!rowRefs) return;
                      if (el) rowRefs.current.set(inc.id, el);
                      else rowRefs.current.delete(inc.id);
                    }}
                    onClick={() => onOpen(inc)}
                    aria-label={`Abrir la novedad ${pedido ?? `#${inc.id}`}, ${cliente}${estado ? `, ${estado}` : ""}${resultado ? `, ${resultado.label}` : ""}`}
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
 * Las novedades detras del numero "Novedades" de una persona en Productividad
 * de Novedades.
 *
 * Se pide UNA vez al abrirse (nunca al cargar la pagina). Cada fila abre el
 * detalle de la novedad por el mismo camino que la bandeja (`onOpenIncident`).
 * Mientras el detalle esta abierto, esta ventana se esconde sin perder la
 * lista, y al cerrarlo vuelve con el foco en la novedad que se abrio.
 */
export default function ProductividadNovedadesModal({
  store,
  persona,
  esperado,
  fromIso,
  toIso,
  periodoLabel,
  timeZone,
  suspendido,
  onOpenIncident,
  onClose,
}: {
  store: string;
  persona: string;
  esperado: number;
  fromIso: string;
  toIso: string;
  periodoLabel: string;
  timeZone: string;
  /** El detalle de una novedad esta abierto encima. */
  suspendido: boolean;
  onOpenIncident?: (incident: Incident) => void;
  onClose: () => void;
}) {
  const rowRefs = useRef(new Map<number, HTMLButtonElement>());
  const ultimoAbierto = useRef<number | null>(null);
  const [data, setData] = useState<RespuestaNovedadesDePersona | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const conDia = Date.parse(toIso) - Date.parse(fromIso) > 86_400_000 + 60_000;

  const cargar = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ store, persona, from: fromIso, to: toIso });
      const res = await fetch(`/api/incidents/productividad/novedades?${params}`, { cache: "no-store", signal });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "No se pudieron cargar las novedades.");
      if (!Array.isArray(body.novedades)) throw new Error("Respuesta incompleta.");
      setData(body as RespuestaNovedadesDePersona);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "No se pudieron cargar las novedades.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [store, persona, fromIso, toIso]);

  useEffect(() => {
    const controller = new AbortController();
    void cargar(controller.signal);
    return () => controller.abort();
  }, [cargar]);

  const abrir = onOpenIncident
    ? (incident: Incident) => {
        ultimoAbierto.current = incident.id;
        onOpenIncident(incident);
      }
    : undefined;

  const n = data?.total ?? esperado;
  return (
    <DialogoProductividad
      titulo={<>Novedades que gestionó {persona}</>}
      descripcion={
        <>
          {periodoLabel} · {n} {n === 1 ? "novedad" : "novedades"}
          {data ? `, ${data.acciones} ${data.acciones === 1 ? "acción" : "acciones"}` : ""}.
          {" "}Cuenta cada novedad con al menos una acción suya (llamada, reprogramación, nota, descarte, RTS o cambio de estado).
        </>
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
        <ListaNovedadesDePersona data={data} esperado={esperado} timeZone={timeZone} conDia={conDia} onOpen={abrir} rowRefs={rowRefs} />
      ) : null}
    </DialogoProductividad>
  );
}
