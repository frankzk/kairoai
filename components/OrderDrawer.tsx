"use client";

// Drawer de gestion del pedido: tres columnas con la MISMA estructura visual
// que el modal de Novedades, para que la asesora no tenga que reaprender la
// pantalla al cambiar de modulo.
//
//   1. Datos y contexto  -> quien es el cliente, que pidio, que alertas trae.
//   2. Gestion           -> llamada, decision, nota y bitacora.
//   3. Chat de WhatsApp  -> el mismo panel operativo de Leads.
//
// Se abre AL INSTANTE con los datos que la lista ya tiene y carga el detalle
// pesado (historial + chat + bitacora) en segundo plano: la gestion funciona
// aunque el detalle tarde o falle.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Ban,
  CalendarClock,
  CheckCircle2,
  History,
  Hourglass,
  Info,
  Loader2,
  MessageSquare,
  PackageCheck,
  PauseCircle,
  Phone,
  PhoneOff,
  Plus,
  RefreshCw,
  Voicemail,
  Wallet,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import LeadChatPanel from "@/components/LeadChatPanel";
import EntregaWyn from "@/components/EntregaWyn";
import CallButton from "@/components/CallButton";
import OrderUpsellPanel from "@/components/OrderUpsellPanel";
import { onResultadoLlamada, type SugerenciaLlamada } from "@/lib/telefonia-cliente";
import { useOrderUpsellAccess } from "@/lib/use-order-upsell-access";
import { getVendedoraId, setVendedoraId as persistVendedoraId, vendedoraBloqueada } from "@/lib/vendedora";
import type { ChatLeadSummary } from "@/lib/leads-types";
import type { CustomerOrder, CustomerSummary } from "@/lib/customer-history";
import type { OrderAlert } from "@/lib/order-risk";
import type { LlamadaHistorial } from "@/lib/llamadas-historial";
import GrabacionLlamada from "@/components/GrabacionLlamada";
import { fechaComentarioIso, type ComentarioIcomfly, type NotasIcomfly } from "@/lib/icomfly-comentarios";
import type { IcomflyAdOrigin } from "@/lib/icomfly-ad-origin";
import { decimalesDeMoneda, getFinanceStore } from "@/lib/store-config";
import type { DropResumen } from "@/lib/drop-pedidos";
import { DropFicha } from "@/components/DropPedido";
import {
  ORDER_EVENT_CANALES,
  ORDER_EVENT_OUTCOME_LABEL,
  type OrderEvent,
  type OrderEventCanal,
  type OrderEventKind,
} from "@/lib/order-events";
import {
  DIAS_ULTIMO_INTENTO,
  PLAZOS,
  SUBETAPA_LABEL,
  configDeTienda,
  cuandoVence,
  estadoConfirmacion,
  fechaLocal,
  requiereFechaPactada,
  tzDeTienda,
  type ConfigConfirmacion,
  type EstadoConfirmacion,
  type Plazo,
  type PedidoConfirmacion,
} from "@/lib/confirmacion";

export interface OrderDrawerTarget {
  order_name: string;
  guide_number: string;
  customer_name: string;
  phone: string;
  cod_amount: number;
  created_at: string | null;
  items_summary: string;
  /** Solo si es un pendiente: con esto la ficha calcula la cola igual que la tabla. */
  pedido_confirmacion?: PedidoConfirmacion | null;
  /** Lo que la tabla ya calculo: se muestra al instante, antes de cargar la bitacora. */
  confirmacion?: EstadoConfirmacion | null;
  /** El pedido en Drop (El Salvador): estado, guia, costos y rastreo. */
  drop?: DropResumen | null;
}

interface DetailResponse {
  orders?: CustomerOrder[];
  summary?: CustomerSummary | null;
  alerts?: OrderAlert[];
  events?: OrderEvent[];
  chat_lead?: ChatLeadSummary | null;
  confirmacion_config?: ConfigConfirmacion;
  /** Llamadas a este cliente (Zadarma y Telnyx), para la bitacora. */
  llamadas?: LlamadaHistorial[];
  /** Comentarios y etiquetas que le pusieron al pedido en iComfly. */
  notas_icomfly?: NotasIcomfly | null;
  ad_origin?: IcomflyAdOrigin | null;
  error?: string;
}

interface Staff {
  id: number;
  name: string;
  active?: boolean;
}

type ActionButton = {
  outcome: string;
  label: string;
  icon: typeof Phone;
  /** Color del icono; el boton se mantiene neutro como en Novedades. */
  iconTone?: string;
  /** Solo para las decisiones, que si van coloreadas enteras. */
  tone?: string;
};

// Resultado del intento: lo que paso al marcar o escribir. "No contestó" y
// "Se deja mensaje" lo devuelven a la cola en 2 horas habiles.
const CALL_BUTTONS: ActionButton[] = [
  { outcome: "contesto", label: "Contestó", icon: Phone, iconTone: "text-emerald-500" },
  { outcome: "no_contesta", label: "No contestó", icon: PhoneOff, iconTone: "text-rose-500" },
  { outcome: "buzon", label: "Se deja mensaje", icon: Voicemail, iconTone: "text-muted-foreground" },
  { outcome: "numero_malo", label: "Número malo", icon: Ban, iconTone: "text-muted-foreground" },
];

// A que se comprometio el cliente. Los dos acuerdos piden la fecha pactada.
const RESULT_BUTTONS: ActionButton[] = [
  { outcome: "confirmado", label: "Confirmó", icon: CheckCircle2, iconTone: "text-emerald-500" },
  { outcome: "reagendar", label: "Volver a contactar", icon: CalendarClock, iconTone: "text-cyan-400" },
  { outcome: "pendiente_abono", label: "Pendiente de abono", icon: Wallet, iconTone: "text-amber-400" },
];

// Decision sobre el despacho: cierra la gestion.
const DECISION_BUTTONS: ActionButton[] = [
  {
    outcome: "autorizar_despacho",
    label: "Autorizar despacho",
    icon: PackageCheck,
    tone: "border-emerald-500/50 text-emerald-400 hover:bg-emerald-500/10",
  },
  {
    outcome: "retener",
    label: "Retener",
    icon: PauseCircle,
    tone: "border-amber-500/50 text-amber-400 hover:bg-amber-500/10",
  },
  {
    // Se agoto la gestion. No anula: eso lo decide una persona.
    outcome: "ultimo_intento",
    label: "Último intento",
    icon: Hourglass,
    tone: "border-orange-500/50 text-orange-400 hover:bg-orange-500/10",
  },
  {
    outcome: "anular",
    label: "Anular pedido",
    icon: Ban,
    tone: "border-destructive/50 text-destructive hover:bg-destructive/10",
  },
];

const KIND_LABEL: Record<OrderEventKind, string> = {
  contacto: "Contacto",
  nota: "Nota",
  decision: "Decisión",
};

const CANAL_LABEL: Record<string, string> = Object.fromEntries(ORDER_EVENT_CANALES.map((c) => [c.value, c.label]));
const PLAZO_LABEL: Record<Plazo, string> = Object.fromEntries(PLAZOS.map((p) => [p.value, p.label])) as Record<Plazo, string>;
const PLAZO_TEXTO: Record<Plazo, string> = { vencidos: "text-rose-300", hoy: "text-amber-300", proximos: "text-cyan-300" };

// Que dice la cola de este pedido, en una frase.
function fraseVence(c: EstadoConfirmacion, tz: string): string {
  const v = c.vence;
  if (!v) return "";
  if (v.tipo === "nunca") return "primera llamada pendiente";
  const cuando = cuandoVence(v, tz);
  if (v.tipo === "pactada") return `pactado para el ${cuando}`;
  if (v.tipo === "recordatorio") return `volver a llamar desde ${cuando}`;
  return `vuelve el ${cuando}`;
}

// Lo que agrega un evento a su resultado: el canal y la fecha que dejo.
function detalleEvento(e: OrderEvent, tz: string): string {
  return [
    e.canal ? CANAL_LABEL[e.canal] ?? e.canal : "",
    e.fecha_pactada ? `pactado ${cuandoVence({ tipo: "pactada", fecha: e.fecha_pactada }, tz)}` : "",
    e.recordatorio_at ? `recordatorio ${cuandoVence({ tipo: "recordatorio", fecha: e.recordatorio_at }, tz)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

// Si la gestion se copio a la nota del pedido en iComfly (lib/icomfly-nota-kairo.ts).
function EstadoCopiaIcomfly({ evento }: { evento: OrderEvent }) {
  const copia = (evento.metadata ?? {}).icomfly_nota as { estado?: string; error?: string } | undefined;
  if (copia?.estado === "copiado") {
    return (
      <span className="whitespace-nowrap text-sky-300" title="Copiado a la nota del pedido en iComfly">
        ✓ iComfly
      </span>
    );
  }
  if (copia?.estado === "error") {
    return (
      <span className="whitespace-nowrap text-amber-300" title={copia.error ?? "No se pudo copiar a iComfly"}>
        no se copió a iComfly
      </span>
    );
  }
  return null;
}

// `decimales`: 2 en dolares (El Salvador, $29.90); 0 en colones y lempiras.
function money(value: number, symbol: string, decimales = 0): string {
  return `${symbol}${(Number(value) || 0).toLocaleString("es-CR", {
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales,
  })}`;
}

function whenCR(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  return new Intl.DateTimeFormat("es-CR", {
    timeZone: "America/Costa_Rica",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(t));
}

// Fila etiquetada de acciones: la etiqueta a la izquierda alinea los botones
// entre si, igual que "Llamada / Reprogramar / Cierre" en Novedades. Los
// botones van en su propio contenedor para que, al no caber, la segunda linea
// quede debajo de la primera y no debajo de la etiqueta.
function ActionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="w-20 shrink-0 pt-2 text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <span className="text-muted-foreground">{label}:</span> {children}
    </div>
  );
}

function AlertRow({ alert }: { alert: OrderAlert }) {
  const tone =
    alert.level === "alta"
      ? "border-destructive/40 bg-destructive/10"
      : alert.level === "media"
        ? "border-amber-500/40 bg-amber-500/10"
        : "border-emerald-500/40 bg-emerald-500/10";
  const Icon = alert.level === "alta" ? AlertTriangle : alert.level === "media" ? Info : CheckCircle2;
  const iconTone =
    alert.level === "alta"
      ? "text-destructive"
      : alert.level === "media"
        ? "text-amber-400"
        : "text-emerald-400";

  return (
    <div className={`flex items-start gap-2 rounded-md border px-2.5 py-2 ${tone}`}>
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconTone}`} />
      <div className="min-w-0 space-y-0.5">
        <div className="text-sm font-medium">{alert.title}</div>
        <div className="text-[11px] leading-relaxed text-muted-foreground">{alert.detail}</div>
        <div className="text-[11px] font-medium">{alert.action}</div>
      </div>
    </div>
  );
}

export default function OrderDrawer({
  target,
  storeCode,
  currencySymbol,
  onClose,
  onRegistrado,
}: {
  target: OrderDrawerTarget;
  storeCode: string;
  currencySymbol: string;
  onClose: () => void;
  /** Tras cada gestion guardada: la tabla de atras se pone al dia. */
  onRegistrado?: () => void;
}) {
  const [detail, setDetail] = useState<DetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [staff, setStaff] = useState<Staff[]>([]);
  const [vendedoraId, setVendedoraId] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [upsellCompleted, setUpsellCompleted] = useState(false);
  const [upsellInProgress, setUpsellInProgress] = useState(false);
  const [canal, setCanal] = useState<Exclude<OrderEventCanal, "">>("llamada");
  // Acuerdo que espera su fecha pactada antes de guardarse.
  const [pactando, setPactando] = useState<string | null>(null);
  const [fechaPactada, setFechaPactada] = useState("");
  const tz = tzDeTienda(storeCode);
  const decimales = decimalesDeMoneda(getFinanceStore(storeCode).currency);
  const puedeUpsell = useOrderUpsellAccess();

  useEffect(() => { setUpsellCompleted(false); setUpsellInProgress(false); }, [storeCode, target.order_name]);

  // "Contestó" / "No contestó" premarcado por la llamada que se hizo desde esta
  // ficha (Telnyx). Solo resalta el boton: la asesora lo confirma con un clic.
  const [sugerida, setSugerida] = useState<SugerenciaLlamada | null>(null);
  useEffect(() => {
    setSugerida(null);
    return onResultadoLlamada((r) => {
      if (r.contexto.orderName === target.order_name) setSugerida(r.sugerencia);
    });
  }, [target.order_name]);
  const outcomeSugerido = sugerida === "contesto" ? "contesto" : sugerida === "no_contesto" ? "no_contesta" : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);


  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const qs = new URLSearchParams({
      store: storeCode,
      order: target.order_name,
      phone: target.phone ?? "",
      guide: target.guide_number ?? "",
    });
    if (target.created_at) qs.set("created_at", target.created_at);
    try {
      const res = await fetch(`/api/finance/order-detail?${qs.toString()}`, { cache: "no-store" });
      const body = (await res.json()) as DetailResponse;
      setDetail(body);
      if (body.error) setError(body.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo abrir el pedido");
    } finally {
      setLoading(false);
    }
  }, [storeCode, target.order_name, target.phone, target.guide_number, target.created_at]);

  useEffect(() => {
    load();
  }, [load]);

  // Al colgar una llamada hecha desde esta ficha, la bitacora la muestra: se
  // recarga cuando Telnyx ya aviso como termino (unos segundos despues).
  useEffect(
    () =>
      onResultadoLlamada((r) => {
        if (r.contexto.orderName === target.order_name) window.setTimeout(() => void load(), 4_000);
      }),
    [load, target.order_name]
  );

  // Misma vendedora que ya eligio en Leads: no se le vuelve a preguntar.
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`/api/finance/payroll-staff`);
        const data = await res.json();
        const list: Staff[] = (data.staff ?? []).filter((s: Staff) => s.active !== false);
        setStaff(list);
        const saved = getVendedoraId();
        if (saved && list.some((s) => s.id === saved)) setVendedoraId(saved);
      } catch {
        /* la bitacora funciona sin vendedora */
      }
    })();
  }, []);

  const selectVendedora = (id: number | null) => {
    setVendedoraId(id);
    // persistVendedoraId ademas avisa al telefono web, que necesita saber en
    // el acto con que extension registrarse.
    if (id !== null) persistVendedoraId(id);
  };

  async function registrar(kind: OrderEventKind, outcome: string, message = "", fecha = "") {
    if (kind !== "nota" && (upsellCompleted || upsellInProgress)) return;
    setSaving(outcome || kind);
    setError("");
    try {
      const res = await fetch(`/api/finance/order-detail?store=${encodeURIComponent(storeCode)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          order_name: target.order_name,
          guide_number: target.guide_number,
          kind,
          outcome,
          message,
          canal: kind === "contacto" ? canal : "",
          fecha_pactada: fecha || undefined,
          staff_id: vendedoraId,
          staff_name: staff.find((s) => s.id === vendedoraId)?.name ?? "",
        }),
      });
      const body = (await res.json()) as {
        event?: OrderEvent;
        error?: string;
        icomfly?: { estado: "copiado" | "sin_pedido" | "error"; error?: string };
      };
      if (body.error) {
        setError(body.error);
        return;
      }
      // Quedo en Kairo; solo avisa si no se pudo copiar a iComfly.
      if (body.icomfly?.estado === "error") {
        setError(`Quedó registrado en Kairo, pero no se copió a iComfly: ${body.icomfly.error ?? "error"}`);
      }
      if (body.event) {
        if (kind === "contacto") setSugerida(null);
        const nuevo: OrderEvent = body.icomfly
          ? { ...body.event, metadata: { ...(body.event.metadata ?? {}), icomfly_nota: body.icomfly } }
          : body.event;
        setDetail((cur) => ({ ...(cur ?? {}), events: [nuevo, ...(cur?.events ?? [])] }));
        if (kind === "nota") setNote("");
        setPactando(null);
        onRegistrado?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo registrar la gestión");
    } finally {
      setSaving(null);
    }
  }

  const alerts = detail?.alerts ?? [];
  const events = detail?.events ?? [];
  // Bitacora: las gestiones y las llamadas al cliente, de la mas nueva a la
  // mas vieja.
  // Los comentarios de iComfly van mezclados por fecha; los que no tienen
  // fecha, al final (son los mas viejos).
  const notasIcomfly = detail?.notas_icomfly ?? null;
  const adOrigin = detail?.ad_origin;
  const bitacora: Array<{
    key: string;
    at: string;
    evento: OrderEvent | null;
    llamada: LlamadaHistorial | null;
    comentario?: ComentarioIcomfly;
  }> = [
    ...events.map((e) => ({ key: `e${e.id}`, at: e.created_at, evento: e, llamada: null })),
    ...(detail?.llamadas ?? []).map((l) => ({ key: `l${l.id}`, at: l.at, evento: null, llamada: l })),
    ...(notasIcomfly?.comentarios ?? []).map((c, i) => ({
      key: `i${i}`,
      at: fechaComentarioIso(c.fecha, tz) ?? "",
      evento: null,
      llamada: null,
      comentario: c,
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const hoy = fechaLocal(new Date(), tz);
  // La cola del pedido, recalculada con la bitacora: lo que se registra aca se
  // ve al instante. Mientras carga, lo que ya calculo la tabla.
  const cola: EstadoConfirmacion | null = !target.pedido_confirmacion
    ? null
    : detail?.events
      ? estadoConfirmacion(
          target.pedido_confirmacion,
          detail.events.map((e) => ({
            kind: e.kind,
            outcome: e.outcome ?? "",
            created_at: e.created_at,
            fecha_pactada: e.fecha_pactada ?? null,
            recordatorio_at: e.recordatorio_at ?? null,
          })),
          detail.confirmacion_config ?? configDeTienda(storeCode, null),
          new Date()
        )
      : target.confirmacion ?? null;
  const summary = detail?.summary;
  const otherOrders = (detail?.orders ?? []).filter(
    (o) => o.name.trim().toUpperCase() !== target.order_name.trim().toUpperCase()
  );

  // Un boton de accion: icono + etiqueta, spinner mientras se guarda.
  const renderAction = (b: ActionButton, kind: OrderEventKind) => {
    const Icon = b.icon;
    return (
      <Button
        key={b.outcome}
        variant="outline"
        size="sm"
        className={`gap-2 ${b.tone ?? ""} ${pactando === b.outcome ? "border-violet-500 bg-violet-500/10" : ""} ${
          kind === "contacto" && outcomeSugerido === b.outcome ? "border-violet-500 bg-violet-500/10 ring-1 ring-violet-500" : ""
        }`}
        disabled={saving !== null || upsellCompleted || upsellInProgress}
        aria-pressed={pactando === b.outcome || undefined}
        onClick={() => {
          // Un acuerdo no se guarda sin la fecha pactada: primero se elige.
          if (kind === "contacto" && requiereFechaPactada(b.outcome)) {
            setPactando(pactando === b.outcome ? null : b.outcome);
            setFechaPactada((f) => (f && f >= hoy ? f : ""));
            return;
          }
          registrar(kind, b.outcome);
        }}
      >
        {saving === b.outcome ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Icon className={`h-3.5 w-3.5 ${b.iconTone ?? ""}`} />
        )}
        {b.label}
      </Button>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[rgb(15_15_30/0.36)] dark:bg-black/60 p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <Card className="my-1 flex h-[calc(100vh-1rem)] w-full max-w-[96rem] flex-col overflow-hidden rounded-xl shadow-xl sm:my-0 sm:h-[calc(100vh-2rem)]">
        {/* Cabecera minima: estado + pedido. El resto de los datos vive en la
            primera columna, como en Novedades. */}
        <div className="flex items-center justify-between border-b border-border p-4">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {upsellCompleted ? (
              <Badge variant="muted">Reemplazado</Badge>
            ) : target.guide_number ? (
              <Badge variant="muted">Guía {target.guide_number}</Badge>
            ) : (
              <Badge variant="warning">Sin despachar</Badge>
            )}
            <span className="whitespace-nowrap font-semibold">{target.order_name || "Pedido"}</span>
          </div>
          <div className="flex items-center gap-2">
            {/* El numero sale del pedido en la base, no de esta pantalla. */}
            <CallButton orderName={target.order_name} store={storeCode} />
            <Button variant="ghost" size="sm" onClick={onClose}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {error && (
          <div className="border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        <CardContent className="min-h-0 flex-1 overflow-y-auto p-0 xl:overflow-hidden">
          <div className="grid min-h-full xl:h-full xl:grid-cols-[minmax(0,0.92fr)_minmax(0,1fr)_minmax(20rem,1.08fr)]">

            {/* Columna 1: datos y contexto del pedido */}
            <div className="space-y-3 p-4 xl:overflow-y-auto">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
                <Field label="Cliente">{target.customer_name || "—"}</Field>
                <Field label="Telefono">
                  <span className="font-mono text-xs">{target.phone || "—"}</span>
                </Field>
                <Field label="Guia">
                  <span className="font-mono text-xs">{target.guide_number || "—"}</span>
                </Field>
                <Field label="Fecha">{whenCR(target.created_at)}</Field>
                <Field label="COD">
                  <span className="font-medium">{money(target.cod_amount, currencySymbol, decimales)}</span>
                </Field>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-muted-foreground">Pedidos del cliente:</span>
                  <span className="text-base font-bold tabular-nums">
                    {summary ? summary.orders : loading ? "…" : "—"}
                  </span>
                </div>
              </div>

              {target.items_summary && (
                <div className="text-sm">
                  <span className="text-muted-foreground">Producto:</span> {target.items_summary}
                </div>
              )}

              {target.drop && <DropFicha drop={target.drop} simbolo={currencySymbol} />}

              {/* Días de entrega de WYN de la zona del cliente (solo Costa Rica). */}
              <EntregaWyn store={storeCode} orderName={target.order_name} />

              <div className="space-y-2">
                <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                  <AlertTriangle className="h-3.5 w-3.5" /> Antes de despachar
                </p>
                {loading ? (
                  <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <RefreshCw className="h-3 w-3 animate-spin" /> Revisando el historial…
                  </p>
                ) : alerts.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-2 text-sm">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    Sin alertas: pedido reciente y cliente sin historial de devoluciones.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {alerts.map((a) => (
                      <AlertRow key={a.id} alert={a} />
                    ))}
                  </div>
                )}
              </div>

              {summary && (
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="muted">{money(summary.total_spent, currencySymbol, decimales)} gastados</Badge>
                  {summary.delivered > 0 && <Badge variant="success">{summary.delivered} entregados</Badge>}
                  {summary.returned > 0 && <Badge variant="destructive">{summary.returned} devueltos</Badge>}
                  {summary.in_transit > 0 && <Badge variant="warning">{summary.in_transit} en camino</Badge>}
                  {summary.cancelled > 0 && <Badge variant="muted">{summary.cancelled} anulados</Badge>}
                </div>
              )}
              {!summary && !loading && (
                <p className="text-xs text-muted-foreground">Sin historial para este teléfono.</p>
              )}

              {/* Plegable, igual que el historial del courier en Novedades. */}
              {otherOrders.length > 0 && (
                <details className="rounded-md border border-border">
                  <summary className="flex cursor-pointer select-none list-none items-center gap-2 px-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
                    <History className="h-4 w-4 text-muted-foreground" />
                    Otros pedidos del cliente
                    <Badge variant="muted" className="ml-auto">{otherOrders.length}</Badge>
                  </summary>
                  <ol className="max-h-64 divide-y divide-border overflow-y-auto border-t border-border">
                    {otherOrders.slice(0, 12).map((o) => (
                      <li key={o.name} className="space-y-0.5 px-3 py-2 text-xs">
                        <div className="flex items-start justify-between gap-3">
                          <span className="font-mono font-medium">{o.name}</span>
                          <span className="whitespace-nowrap text-muted-foreground">
                            {whenCR(o.created_at)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <Badge
                            variant={
                              o.state === "delivered"
                                ? "success"
                                : o.state === "returned"
                                  ? "destructive"
                                  : o.state === "in_transit"
                                    ? "warning"
                                    : "muted"
                            }
                          >
                            {o.state_label}
                          </Badge>
                          <span className="font-medium">{money(o.total, currencySymbol, decimales)}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </div>

            {/* Columna 2: gestion, nota y bitacora */}
            <div className="space-y-3 border-t border-border p-4 xl:overflow-y-auto xl:border-l xl:border-t-0">

              <ActionRow label="Vendedora">
                <select
                  className="h-8 rounded-md border border-input bg-card px-3 text-[13.5px] shadow-[0_1px_1px_rgb(20_20_31/0.04)]"
                  value={vendedoraId ?? ""}
                  // Una asesora fija (lib/vendedora.ts) no elige: queda a su nombre.
                  disabled={vendedoraBloqueada() !== null}
                  title={vendedoraBloqueada() !== null ? "Tus gestiones quedan a tu nombre" : undefined}
                  onChange={(e) => selectVendedora(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">Sin asignar</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </ActionRow>

              {cola && (
                <ActionRow label="Cola">
                  <div className="flex min-h-9 flex-wrap items-center gap-x-1.5 text-xs" data-testid="cola-pedido">
                    <span className="font-medium">{SUBETAPA_LABEL[cola.subetapa]}</span>
                    {cola.plazo && (
                      <span className={PLAZO_TEXTO[cola.plazo]}>
                        · {PLAZO_LABEL[cola.plazo]}, {fraseVence(cola, tz)}
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      · {cola.diasGestion}/{DIAS_ULTIMO_INTENTO} días de gestión
                    </span>
                  </div>
                </ActionRow>
              )}

              <div className="space-y-2">
                {/* Por donde se intento: queda en cada intento de la bitacora. */}
                <ActionRow label="Canal">
                  <div role="radiogroup" aria-label="Canal del intento" className="inline-flex rounded-md border border-input">
                    {ORDER_EVENT_CANALES.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        role="radio"
                        aria-checked={canal === c.value}
                        onClick={() => setCanal(c.value)}
                        className={`h-9 px-3 text-sm first:rounded-l-md last:rounded-r-md ${
                          canal === c.value ? "bg-violet-500/15 font-medium text-violet-200" : "text-muted-foreground hover:bg-muted/50"
                        }`}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </ActionRow>
                <ActionRow label="Intento">
                  {CALL_BUTTONS.map((b) => renderAction(b, "contacto"))}
                </ActionRow>
                {sugerida && (
                  <p className="text-[11px] text-violet-300">
                    {sugerida === "contesto"
                      ? "La llamada fue contestada: confirma con «Contestó»."
                      : "El cliente no contestó la llamada: confirma con «No contestó»."}
                  </p>
                )}
                <ActionRow label="Resultado">
                  {RESULT_BUTTONS.map((b) => renderAction(b, "contacto"))}
                </ActionRow>
                {pactando && (
                  <ActionRow label="Fecha">
                    <input
                      type="date"
                      min={hoy}
                      value={fechaPactada}
                      onChange={(e) => setFechaPactada(e.target.value)}
                      aria-label="Fecha pactada con el cliente"
                      className="h-8 rounded-md border border-input bg-card px-3 text-[13.5px] shadow-[0_1px_1px_rgb(20_20_31/0.04)]"
                    />
                    <Button
                      size="sm"
                      className="gap-2"
                      disabled={!fechaPactada || fechaPactada < hoy || saving !== null || upsellCompleted || upsellInProgress}
                      onClick={() => registrar("contacto", pactando, "", fechaPactada)}
                    >
                      {saving === pactando && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Guardar
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setPactando(null)}>
                      Cancelar
                    </Button>
                  </ActionRow>
                )}
                <ActionRow label="Decisión">
                  {DECISION_BUTTONS.map((b) => renderAction(b, "decision"))}
                </ActionRow>
                {vendedoraId === null && (
                  <p className="text-[11px] text-muted-foreground">
                    Elegí tu nombre para que la gestión quede registrada a tu nombre.
                  </p>
                )}
              </div>

              {puedeUpsell && !target.guide_number && (
                <OrderUpsellPanel
                  key={`${storeCode}:${target.order_name}`}
                  store={storeCode} orderName={target.order_name} symbol={currencySymbol}
                  advisorId={vendedoraId} canal={canal} disabled={saving !== null && saving !== "upsell"}
                  onBusy={(busy) => setSaving(busy ? "upsell" : null)}
                  onPending={setUpsellInProgress}
                  onComplete={() => { setUpsellCompleted(true); load(); onRegistrado?.(); }}
                />
              )}

              {/* Notas: se registran como eventos de la bitacora */}
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">Agregar nota</p>
                <textarea
                  className="min-h-[52px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Escribe una nota… (queda en la bitácora)"
                />
                <div className="mt-1 flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    disabled={!note.trim() || saving !== null}
                    onClick={() => registrar("nota", "", note)}
                  >
                    {saving === "nota" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" />
                    )}
                    Agregar nota
                  </Button>
                </div>
              </div>

              {/* Bitacora */}
              <div>
                <p className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground">
                  <History className="h-3.5 w-3.5" /> Bitácora
                  {bitacora.length > 0 && <span>({bitacora.length})</span>}
                </p>
                {notasIcomfly && (notasIcomfly.etiquetas.length > 0 || notasIcomfly.comentarios.length > 0) && (
                  <div className="mb-1 flex flex-wrap items-center gap-1 text-[11px]">
                    <span className="text-muted-foreground">Etiquetas en iComfly:</span>
                    {notasIcomfly.etiquetas.length ? (
                      notasIcomfly.etiquetas.map((t) => (
                        <span key={t} className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-sky-200">
                          {t}
                        </span>
                      ))
                    ) : (
                      <span className="text-muted-foreground">ninguna</span>
                    )}
                    {notasIcomfly.origen === "sincronizado" && (
                      <span className="text-muted-foreground" title="iComfly no respondió al abrir la ficha">
                        · de la última sincronización
                      </span>
                    )}
                  </div>
                )}
                {adOrigin && <details className="mb-3 border-y border-border py-2 text-xs"><summary className="cursor-pointer font-medium">Origen publicitario · {adOrigin.via === "whatsapp" ? "Anuncio de WhatsApp (Meta)" : adOrigin.platform || adOrigin.source || "UTM"}</summary><dl className="mt-2 space-y-1 break-words">{[
                  ["Campaña", adOrigin.campaignName], ["ID campaña", adOrigin.campaignId], ["Conjunto", adOrigin.adsetName], ["ID conjunto", adOrigin.adsetId], ["Anuncio", adOrigin.adName], ["ID anuncio", adOrigin.adId], ["Texto del anuncio", adOrigin.headline],
                  ["utm_source", adOrigin.source], ["utm_medium", adOrigin.medium], ["utm_campaign", adOrigin.campaign], ["utm_content", adOrigin.content], ["utm_term", adOrigin.term], ["Clic registrado", adOrigin.hasClick ? "Sí" : "No"],
                ].filter(([, value]) => value).map(([label, value]) => <div className="grid grid-cols-[7rem_1fr] gap-2" key={label}><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>)}</dl>{adOrigin.conflicts.length > 0 && <p className="mt-2 text-amber-300">Los ID son contradictorios; no se atribuye la venta automáticamente.</p>}{adOrigin.via === "whatsapp" && !adOrigin.campaignId && !adOrigin.conflicts.length && <p className="mt-2 text-muted-foreground">El chat empezó en este anuncio; Kairo todavía no confirma su campaña.</p>}<p className="mt-2 text-muted-foreground">{adOrigin.via === "whatsapp" ? "Según iComfly: el chat de WhatsApp del pedido empezó en este anuncio." : "Datos de origen guardados en Kairo."}</p></details>}
                <div className="max-h-72 space-y-1 overflow-y-auto">
                  {loading && bitacora.length === 0 ? (
                    <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                      <RefreshCw className="h-3 w-3 animate-spin" /> Cargando bitácora…
                    </p>
                  ) : bitacora.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Sin gestión registrada. Lo que anotes acá queda como respaldo de lo que se hizo.
                    </p>
                  ) : (
                    bitacora.map(({ key, evento: e, llamada: l, comentario: c }) =>
                      c ? (
                        // Comentario escrito en iComfly: se muestra tal cual, no se copia a Kairo.
                        <div key={key} className="flex gap-2 border-b border-border/30 py-1 text-xs">
                          <span className="whitespace-nowrap text-muted-foreground">
                            {c.fecha ? whenCR(fechaComentarioIso(c.fecha, tz) ?? c.fecha) : "—"}
                          </span>
                          <span className="whitespace-nowrap font-medium text-sky-300">Nota iComfly</span>
                          <span className="flex-1 whitespace-pre-line text-muted-foreground">{c.texto}</span>
                          {c.autor && <span className="whitespace-nowrap text-muted-foreground">{c.autor}</span>}
                        </div>
                      ) : l ? (
                        // Llamada de la centralita: lo que paso en la linea.
                        <div key={key} className="border-b border-border/30 py-1 text-xs">
                          <div className="flex gap-2">
                            <span className="whitespace-nowrap text-muted-foreground">{whenCR(l.at)}</span>
                            <span className="inline-flex items-center gap-1 font-medium">
                              <Phone className="h-3 w-3" /> Llamada
                            </span>
                            <span className="flex-1 text-muted-foreground">{l.descripcion}</span>
                            {l.asesora && <span className="whitespace-nowrap text-muted-foreground">{l.asesora}</span>}
                          </div>
                          {l.grabacion && (
                            <div className="mt-1">
                              <GrabacionLlamada callId={l.id} estado={l.grabacion} />
                            </div>
                          )}
                        </div>
                      ) : e ? (
                      <div key={key} className="flex gap-2 border-b border-border/30 py-1 text-xs">
                        <span className="whitespace-nowrap text-muted-foreground">
                          {whenCR(e.created_at)}
                        </span>
                        <span className="font-medium">{KIND_LABEL[e.kind] ?? e.kind}</span>
                        <span className="flex-1 text-muted-foreground">
                          {e.outcome ? ORDER_EVENT_OUTCOME_LABEL[e.outcome] ?? e.outcome : ""}
                          {e.outcome && detalleEvento(e, tz) ? ` · ${detalleEvento(e, tz)}` : ""}
                          {e.outcome && e.message ? ` — ${e.message}` : e.message}
                        </span>
                        {e.staff_name && (
                          <span className="whitespace-nowrap text-muted-foreground">{e.staff_name}</span>
                        )}
                        <EstadoCopiaIcomfly evento={e} />
                      </div>
                      ) : null
                    )
                  )}
                </div>
              </div>
            </div>

            {/* Columna 3: el mismo chat operativo del modulo de Leads. */}
            <div className="flex min-h-[34rem] flex-col border-t border-border xl:min-h-0 xl:border-l xl:border-t-0">
              {loading ? (
                <div className="flex flex-1 items-center justify-center p-6 text-center">
                  <p className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Buscando conversación de WhatsApp...
                  </p>
                </div>
              ) : detail?.chat_lead ? (
                <LeadChatPanel
                  lead={detail.chat_lead}
                  store={storeCode}
                  compact
                  title="Chat de WhatsApp"
                />
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                  <span className="rounded-md border border-border bg-muted/40 p-2 text-muted-foreground">
                    <MessageSquare className="h-5 w-5" />
                  </span>
                  <p className="text-sm font-medium">Chat no encontrado</p>
                  <p className="max-w-xs text-[11px] leading-relaxed text-muted-foreground">
                    No hay conversación de Leads para el teléfono ni para el número de este pedido.
                  </p>
                </div>
              )}
            </div>

          </div>
        </CardContent>
      </Card>
    </div>
  );
}
