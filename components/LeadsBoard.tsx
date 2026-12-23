"use client";

import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Ban,
  Banknote,
  BarChart3,
  CalendarClock,
  CircleCheck,
  Flame,
  Hand,
  Lock,
  MessageCircle,
  Target,
  ChevronDown,
  CalendarRange,
  Check,
  Copy,
  MessageSquare,
  Phone,
  PhoneOff,
  RefreshCw,
  ShoppingCart,
  X,
  type LucideIcon,
} from "lucide-react";
import CreateOrderPanel from "@/components/CreateOrderPanel";
import ProductivityPanel from "@/components/ProductivityPanel";
import LeadsPresenceReporter from "@/components/LeadsPresenceReporter";
import CustomerPanel from "@/components/CustomerPanel";
import type { ClienteHistorial } from "@/lib/cliente-historial";
import { ClienteHistorialChip } from "@/components/ClienteHistorialChip";
import { HuellaRedLinea } from "@/components/HuellaRed";
import type { HuellaRed } from "@/lib/icomfly-huella";
import LeadChatPanel from "@/components/LeadChatPanel";
import {
  mezclarArchivo,
  mezclarCambios,
  REFRESCO_CONTEOS_MS,
  REFRESCO_LEADS_MS,
  siguienteDesde,
} from "@/lib/leads-cambios";
import LeadHoldModal from "@/components/LeadHoldModal";
import CallButton from "@/components/CallButton";
import { creaEnIcomfly } from "@/lib/icomfly-pedido-lead";
import TelefonoWeb from "@/components/TelefonoWeb";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { FINANCE_STORES, getFinanceStoreById, type FinanceStoreCode } from "@/lib/store-config";
import { useSelectedStore } from "@/lib/use-selected-store";
import { formatLeadPhone } from "@/lib/phone-cr";
import {
  BOARD_STAGE_PRIORITY,
  getStatusDef,
  isNoAnswerStatus,
  schedulesFollowup,
  type BoardStage,
} from "@/lib/leads-classify";
import {
  segmentCounts,
  SEGMENT_META,
  SEGMENT_ORDER,
  type LeadSegment,
  type LeadWorkState,
} from "@/lib/leads-segment";
import {
  buildWorkQueue,
  followupStateAt,
  groupQueueByBand,
  esDeSeguimiento,
  QUEUE_BAND_META,
  QUEUE_STAGES,
  vencidosEnCola,
} from "@/lib/leads-queue";
import { assignmentCounts, assignmentDetails } from "@/lib/leads-assignment";
import AsignacionDetalle from "@/components/AsignacionDetalle";
import {
  HOLD_EXPIRED_TEXT,
  heldByMeText,
  holdActive,
  holderFirstName,
  holdLostText,
  type BoardHold,
  type LeadHold,
} from "@/lib/lead-holds";
import { checkLeadHold, requestLeadHold } from "@/lib/lead-holds-client";
import { useLeadHoldInDrawer } from "@/lib/use-lead-hold";
import {
  buildUncalledLeadBuckets,
  isUncalledLeadOnDate,
  isUncalledLeadOlderThanWindow,
  matchesLocalDateRange,
} from "@/lib/leads-metrics";

const UNCALLED_CHART_DAYS = 14;

// Tarjetas por tanda. La asesora trabaja de arriba hacia abajo (la Cola ya
// viene en orden de atencion), asi que lo que importa es que la primera pantalla
// aparezca al instante; el resto se pide con "Mostrar mas".
const LEADS_PER_PAGE = 50;

// Fecha/hora del ultimo mensaje en hora CR (dd/mm hh:mm).
function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-CR", {
      timeZone: "America/Costa_Rica",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "—";
  }
}

// Formato de presentacion (+506 6123-4567): lib/phone-cr.ts, compartido con
// la lista de Productividad.
const formatPhone = formatLeadPhone;

function fmtDayLabel(dateKey: string, long = false): string {
  try {
    return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("es-CR", {
      timeZone: "UTC",
      weekday: long ? "long" : "short",
      day: "numeric",
      month: long ? "long" : undefined,
    });
  } catch {
    return dateKey;
  }
}

function PhoneWithCopy({ phone }: { phone: string }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(phone);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } catch {
        // Clipboard no disponible (contexto no seguro): ignora en silencio.
      }
    },
    [phone]
  );
  return (
    <span className="inline-flex items-center gap-1">
      <Phone className="h-3 w-3" />
      <span className="whitespace-nowrap tabular-nums">{formatPhone(phone)}</span>
      <button
        type="button"
        onClick={copy}
        title={copied ? "Copiado" : "Copiar numero"}
        aria-label="Copiar numero"
        // El area tactil es de 24x24 (h-6 w-6) aunque el icono siga siendo de
        // 12px: antes eran 16x16 y no llegaba al minimo de 24 CSS px que pide
        // WCAG 2.2. Es el control que la asesora usa para copiar el numero y
        // marcar, en cada una de las 50+ filas de la lista.
        //
        // El `-my-1` devuelve los 8px que crecio, asi que la fila no cambia de
        // alto: el area se agranda sin mover el diseno.
        //
        // Y lleva anillo de foco, como todo control interactivo del sistema
        // (ver el "Do" del anillo violeta en DESIGN.md). Sin el, quien navega
        // con teclado no ve donde esta parado.
        className="-my-1 inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
      </button>
    </span>
  );
}

type BadgeVariant = "default" | "secondary" | "destructive" | "outline" | "success" | "warning" | "info" | "muted";


// La fila de tabs responde UNA sola pregunta: que estoy mirando.
//
//   Hoy          lo que hay que llamar, ya ordenado (lib/leads-queue.ts)
//   Seguimiento  lo ya trabajado que no vence hoy: se busca y se filtra
//   Cerrado      adonde se fue lo que ya compro
//   Descartados  detras del toggle
//
// Antes habia SIETE tabs y varios se solapaban: Cola, Agenda y Por cerrar
// viven DENTRO de Sin llamar + En seguimiento, asi que ninguno de los numeros
// en pantalla contestaba "esto es lo que llamo hoy". Agenda y Por cerrar
// pasaron a ser los dos primeros grupos dentro de Hoy, que es donde se actuan.
// Íconos en lugar de emoji (los metadatos de lib/ siguen trayendo el emoji
// como clave estable): mismo trazo y tamaño que el resto del sistema.
const ICONO_DE: Record<string, LucideIcon> = {
  "🎯": Target,
  "💬": MessageCircle,
  "✅": CircleCheck,
  "🚫": Ban,
  "💰": Banknote,
  "📅": CalendarClock,
  "🔥": Flame,
  "🛒": ShoppingCart,
  "👋": Hand,
};
function IconoMeta({ emoji, className = "h-3.5 w-3.5" }: { emoji: string; className?: string }) {
  const Icono = ICONO_DE[emoji];
  return Icono ? <Icono className={`${className} shrink-0`} aria-hidden="true" /> : null;
}

type BoardTab = "hoy" | "seguimiento" | "cerrado" | "descartado";

const TAB_META: Record<BoardTab, { label: string; emoji: string; hint: string }> = {
  hoy: {
    label: "Hoy",
    emoji: "🎯",
    hint: "Pagos → recontactos vencidos → por cerrar → sin llamar (carrito primero)",
  },
  seguimiento: {
    label: "Seguimiento",
    emoji: "💬",
    hint: "Ya trabajados, sin recontacto pendiente para hoy",
  },
  cerrado: { label: "Cerrado", emoji: "✅", hint: "Ya tienen pedido" },
  descartado: { label: "Descartados", emoji: "🚫", hint: "Terminales" },
};

const TABS_VISIBLES: BoardTab[] = ["hoy", "seguimiento", "cerrado"];

/**
 * Color de la etiqueta segun cuanto convierte el segmento (ver la medicion en
 * lib/leads-segment.ts): carrito 41,4% · enganchado 15,8% · converso 1,5% ·
 * solo saludo 1,0%.
 *
 * `enganchado` estaba en `destructive`, o sea que "🔥 Enganchado" —un segmento
 * informativo y POSITIVO, del 15,8% de conversion— se pintaba del mismo rojo
 * que una promesa incumplida (`FollowupBadge`), a 12px de distancia en la
 * misma fila. La asesora escanea por color: cuando el rojo significa a la vez
 * "tu mejor lead" y "vas tarde", el escaneo deja de funcionar y hay que leer
 * cada fila.
 *
 * Ahora va en ambar, que en este sistema es "esto espera a alguien" — que es
 * exactamente lo que es un lead enganchado sin llamar. El rojo queda exclusivo
 * de lo vencido (La Regla del Canal Unico).
 */
const SEGMENT_VARIANT: Record<LeadSegment, BadgeVariant> = {
  carrito: "info",
  enganchado: "warning",
  converso: "secondary",
  solo_saludo: "muted",
};

/**
 * El anillo de foco del sistema: 2px violeta con separacion (el "Do" de
 * DESIGN.md).
 *
 * Se comparte porque estaba escrito a mano en tres controles, faltaba
 * entero en los otros diez, y los dos campos de fecha lo tenian en
 * `focus:ring-1` sin separacion: la mitad de grosor, pegado al borde del
 * campo, donde casi no se distingue. Una sola constante y no puede volver a
 * divergir.
 */
const ANILLO_FOCO =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

// Los campos de fecha lo llevan con :focus-within. El boton del calendario de
// un <input type="date"> es una parada de Tab propia, pero ahi el campo no
// cumple :focus ni :focus-visible (el foco esta DENTRO, en el icono): con el
// anillo de arriba, el foco desaparecia justo en esa parada. Medido en Chromium.
const ANILLO_FOCO_CAMPO =
  "focus-within:outline-none focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background";

/**
 * Chip de filtro: esquina RECTA.
 *
 * La Regla de los Dos Registros manda cuadrado por debajo de 32px, y el
 * redondo es EXCLUSIVO del badge de estado — eso es lo que hace que una
 * pildora signifique "estado" sin necesidad de leerla. Mientras las dos filas
 * de filtros eran pildoras y `LeadCard` pintaba hasta cinco pildoras reales,
 * la forma no distinguia filtro de estado en ninguna parte.
 *
 * `min-h-6` es el minimo tactil de 24 CSS px de WCAG 2.2.
 */
const CHIP_BASE = `inline-flex min-h-6 items-center gap-1.5 border px-2.5 py-1 text-xs transition-colors ${ANILLO_FOCO}`;
const CHIP_ACTIVO = "border-primary bg-primary/15 text-foreground";
const CHIP_INACTIVO = "border-border bg-card text-muted-foreground hover:bg-accent";

/** El contador que va dentro de un chip o de un tab. Cuadrado, por lo mismo. */
const CONTADOR_EN_CHIP = "bg-muted px-1.5 tabular-nums";

/**
 * Enlace de texto de las barras de filtros.
 *
 * Eran cuatro controles de ~16px de alto: por debajo del minimo tactil y sin
 * anillo de foco. `min-h-6` los sube a 24px y el `-my-1` devuelve lo que
 * crecieron, asi que la fila no cambia de alto.
 */
const ENLACE_FILTRO = `-my-1 inline-flex min-h-6 items-center text-xs text-muted-foreground underline-offset-2 hover:underline ${ANILLO_FOCO}`;

/**
 * Tab de vista. Es el patron que el sistema ya tiene escrito en Finanzas
 * (`app/admin/finance/page.tsx`): subrayado de 2px como UNICO indicador, sin
 * fondo y sin pildora.
 *
 * Antes el tab activo era una pildora violeta solida. Dos problemas a la vez:
 * redondo donde el sistema manda cuadrado, y relleno solido de marca donde
 * DESIGN.md especifica subrayado.
 */
const TAB_BASE = `inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${ANILLO_FOCO}`;
const TAB_ACTIVO = "border-primary text-primary";
const TAB_INACTIVO = "border-transparent text-muted-foreground hover:text-foreground";

interface LeadRow {
  id: number;
  store_id: number;
  phone: string;
  name: string | null;
  status: string;
  category: string;
  status_source: "auto" | "manual";
  auto_reason: string | null;
  board_stage: BoardStage;
  work_state: LeadWorkState;
  segment: LeadSegment;
  in_call_queue: boolean;
  labels: string[];
  last_message_text: string | null;
  last_message_sender: string | null;
  unread_count: number;
  chatbot_disabled: boolean;
  last_interaction_at: string | null;
  next_followup_at: string | null;
  needs_attention: boolean;
  has_order: boolean;
  cart_value: number | null;
  cart_item_count: number | null;
  cart_summary: string | null;
  shopify_cart_open: boolean;
  shopify_draft_cart_count: number;
  crm_conversation_id: string | null;
  first_seen_at: string | null;
  created_at: string;
  /** Dueña segun el reparto automatico (kairo_users.id). Se ignora apagado. */
  claimed_by: number | null;
  claimed_at?: string | null;
  /** Solo en el refresco automatico: paso a cerrado, descartado o con pedido. */
  en_archivo?: boolean;
}

interface BoardCounts {
  total: number;
  byStage: Record<BoardStage, number>;
}

/** Lo que la API dice del reparto automatico de leads (Configuracion). */
interface AssignmentInfo {
  enabled: boolean;
  users: Array<{ id: number; nombre: string }>;
  /** Usuario que mira el tablero (null = admin de contraseña compartida). */
  me: number | null;
  /** Supervision o productividad del equipo: ve a todas por defecto. */
  team: boolean;
}

/**
 * De quien son los leads que se miran, con el reparto encendido.
 *   mine        los mios (por defecto para una asesora)
 *   all         todos (por defecto para supervision)
 *   unassigned  sin dueña todavia
 *   number      los de esa persona (solo supervision)
 */
type OwnerFilter = "mine" | "all" | "unassigned" | number;

/** Reservas de otras personas que manda GET /api/leads, por lead. */
function holdsMap(raw: unknown): Map<number, BoardHold> {
  const m = new Map<number, BoardHold>();
  if (!Array.isArray(raw)) return m;
  for (const h of raw as Array<Partial<BoardHold>>) {
    const id = Number(h?.lead_id);
    if (!Number.isSafeInteger(id) || typeof h?.expires_at !== "string") continue;
    m.set(id, { lead_id: id, holder_name: String(h.holder_name ?? ""), expires_at: h.expires_at });
  }
  return m;
}

export default function LeadsBoard() {
  // La tienda se elige en el menú lateral (selector único).
  const [store] = useSelectedStore();
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [counts, setCounts] = useState<BoardCounts | null>(null);
  const [activeStage, setActiveStage] = useState<BoardTab>("hoy");
  // Eje 2 (cuanta intencion). null = "Todos": filtra DENTRO del tab activo.
  const [activeSegment, setActiveSegment] = useState<LeadSegment | null>(null);
  const [search, setSearch] = useState("");
  const [interactionFrom, setInteractionFrom] = useState("");
  const [interactionTo, setInteractionTo] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [showProductivity, setShowProductivity] = useState(false);
  const [includeOld, setIncludeOld] = useState(false);
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [syncingShopifyCarts, setSyncingShopifyCarts] = useState(false);
  const [cartSyncMessage, setCartSyncMessage] = useState<string | null>(null);
  const [drawerLead, setDrawerLead] = useState<LeadRow | null>(null);
  // Reserva del lead abierto (lib/lead-holds.ts): una asesora a la vez, maximo
  // 10 minutos. `hold` null: se abrio sin reserva (falla suave).
  const [drawerHold, setDrawerHold] = useState<{ hold: LeadHold | null; offsetMs: number } | null>(null);
  // Aviso "lead ocupado": otra persona lo tiene abierto.
  const [blocked, setBlocked] = useState<{
    lead: LeadRow;
    hold: LeadHold;
    canTakeOver: boolean;
    offsetMs: number;
    freed: boolean;
    busy: boolean;
  } | null>(null);
  // Leads que otra persona tiene abiertos (candado en la tarjeta). Llegan con
  // el tablero; no se sondean.
  const [boardHolds, setBoardHolds] = useState<Map<number, BoardHold>>(() => new Map());
  const [openingId, setOpeningId] = useState<number | null>(null);
  const openSeq = useRef(0);
  const [selectedUncalledBucket, setSelectedUncalledBucket] = useState<string | null>(null);
  // Cerrados y Descartados se cargan aparte: son mas de la mitad de la tabla y
  // nadie los trabaja, asi que traerlos de entrada solo desplazaba de la
  // pantalla a los leads que si hay que llamar. null = todavia no se pidieron.
  const [archive, setArchive] = useState<LeadRow[] | null>(null);
  const [archiveLoading, setArchiveLoading] = useState(false);
  // Reparto automatico. Apagado (o sin dato) el tablero es el de siempre.
  const [assignment, setAssignment] = useState<AssignmentInfo | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilter>("all");
  // Para que el filtro por defecto se elija una sola vez por tienda y no pise
  // lo que la persona elija despues al refrescar.
  const ownerFilterDe = useRef<string | null>(null);
  // Lo que devolvio el servidor para la busqueda actual. null = no se busco.
  const [searchResults, setSearchResults] = useState<LeadRow[] | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  // La busqueda exacta no encontro nada y lo que se muestra son telefonos
  // parecidos (un digito mal tecleado). Hay que decirlo o se leen como exactos.
  const [searchAproximado, setSearchAproximado] = useState(false);

  // El "ya lo pedi" vive en una ref, NO en el estado. Cuando dependia de
  // archiveLoading, ponerlo en true re-ejecutaba este efecto, su limpieza
  // cancelaba la peticion que acababa de salir, y la respuesta se descartaba
  // siempre: el archivo no llegaba nunca y la busqueda quedaba colgada.
  // `id` distingue la carga actual, para ignorar la respuesta de una peticion
  // vieja si mientras tanto se cambio de tienda o se refresco.
  const archivePedido = useRef({ id: 0, pedido: false });
  // Carga vigente del tablero (02/12/2026): al abrir, la tienda arranca en la
  // por defecto (Costa Rica) y enseguida cambia a la guardada. Si la respuesta
  // de Costa Rica, más pesada, llegaba después que la de la tienda elegida, la
  // pisaba y El Salvador u Honduras mostraban los leads de Costa Rica.
  const cargaVigente = useRef(0);
  // Refresco automatico (lib/leads-cambios.ts): "desde" de la proxima consulta
  // de cambios (hora del servidor de la ultima respuesta). null = todavia no
  // hay una carga completa sobre la cual mezclar.
  const cambiosDesde = useRef<string | null>(null);
  const conteosAt = useRef(0);
  const refrescando = useRef(false);

  /**
   * El reloj con el que se decide que es "hoy" y que esta "vencido".
   *
   * ESTABA CONGELADO al montar (`useState(() => new Date())` sin setter). Este
   * valor alimenta `isTrabajoDeHoy`, `isFollowupActionable`, los buckets del
   * histograma y TODOS los conteos de tab. La pantalla se trabaja ocho horas
   * seguidas, asi que:
   *
   *   - Un recontacto prometido para las 14:00 no aparecia en Hoy si la pagina
   *     se habia cargado a las 8:00. Se quedaba en Seguimiento, en silencio.
   *   - `Actualizar` refrescaba los DATOS pero no el reloj, asi que el remedio
   *     obvio no funcionaba: spinner, lista nueva, y la clasificacion seguia
   *     calculada contra las 8:00.
   *
   * Ahora avanza cada minuto y ademas en cada `load()`. Un minuto alcanza: la
   * unidad mas fina que se juzga es una cita con hora, no con segundos.
   *
   * Se declara ANTES de `load` a proposito: `load` lo adelanta.
   */
  const [chartNow, setChartNow] = useState(() => new Date());
  // De cuando son los datos que estan en pantalla. El reloj puede avanzar sin
  // que la lista cambie, y la asesora necesita saber cual de las dos cosas
  // esta vieja.
  const [dataAt, setDataAt] = useState<Date | null>(null);

  useEffect(() => {
    const t = setInterval(() => setChartNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  const load = useCallback(async () => {
    // Invalida el archivo de la carga anterior ANTES de pedir nada: lo que
    // venga en camino de la tienda vieja se descarta al llegar.
    archivePedido.current = { id: archivePedido.current.id + 1, pedido: false };
    setArchiveLoading(false);
    const carga = ++cargaVigente.current;
    const vigente = () => carga === cargaVigente.current;
    cambiosDesde.current = null;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/leads?store=${store}${includeOld ? "&all=1" : ""}`);
      const data = await res.json();
      if (!vigente()) return;
      if (!res.ok) throw new Error(data.error || "Error al cargar leads");
      setLeads(data.leads ?? []);
      setBoardHolds(holdsMap(data.holds));
      cambiosDesde.current = typeof data.ahora === "string" ? siguienteDesde(data.ahora) : null;
      conteosAt.current = Date.now();
      // Datos nuevos: el reloj con el que se clasifican tambien avanza. Antes
      // `Actualizar` traia la lista nueva y la seguia juzgando contra la hora
      // en que se habia abierto la pagina.
      setChartNow(new Date());
      setDataAt(new Date());
      setCounts(data.counts ?? null);
      const info = (data.assignment ?? null) as AssignmentInfo | null;
      setAssignment(info);
      if (!info?.enabled) {
        ownerFilterDe.current = null;
        setOwnerFilter("all");
      } else if (ownerFilterDe.current !== store) {
        ownerFilterDe.current = store;
        // La asesora arranca en sus leads; supervision, en todos.
        setOwnerFilter(!info.team && info.me != null ? "mine" : "all");
      }
      // Los contadores pueden fallar solos sin llevarse la lista (ver la ruta).
      // Se avisa, pero el tablero se sigue trabajando.
      setError(data.counts_error ? `Contadores no disponibles: ${data.counts_error}` : null);
      setArchive(null);
    } catch (err) {
      if (!vigente()) return;
      setError(err instanceof Error ? err.message : "Error al cargar leads");
      setLeads([]);
      setCounts(null);
      setArchive(null);
    } finally {
      if (vigente()) setLoading(false);
    }
  }, [store, includeOld]);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * Refresco automatico: cada 25 s pide SOLO los leads que cambiaron desde la
   * ultima vez y los mezcla con la lista (los nuevos arriba). Antes la pantalla
   * solo cargaba al abrirla o con "Actualizar", y un lead que ya estaba en
   * Kairo no se veia hasta entonces. En silencio: si una consulta falla, la
   * siguiente lo recoge, y "Actualizar" sigue haciendo la carga completa.
   */
  const refrescar = useCallback(async () => {
    const desde = cambiosDesde.current;
    if (!desde || refrescando.current || document.hidden) return;
    const carga = cargaVigente.current;
    refrescando.current = true;
    try {
      const conConteos = Date.now() - conteosAt.current >= REFRESCO_CONTEOS_MS;
      const res = await fetch(
        `/api/leads?store=${store}&desde=${encodeURIComponent(desde)}${includeOld ? "&all=1" : ""}${conConteos ? "&conteos=1" : ""}`,
        { cache: "no-store" }
      );
      if (!res.ok) return;
      const data = await res.json();
      if (carga !== cargaVigente.current || data.scope !== "cambios") return;
      const cambios = (Array.isArray(data.leads) ? data.leads : []) as LeadRow[];
      if (cambios.length) {
        setLeads((prev) => mezclarCambios(prev, cambios).lista);
        setArchive((prev) => (prev ? mezclarArchivo(prev, cambios) : prev));
      }
      setBoardHolds(holdsMap(data.holds));
      if (data.counts) {
        setCounts(data.counts);
        conteosAt.current = Date.now();
      }
      const siguiente = typeof data.ahora === "string" ? siguienteDesde(data.ahora) : null;
      if (siguiente) cambiosDesde.current = siguiente;
      setChartNow(new Date());
      setDataAt(new Date());
    } catch {
      // Sin red un momento: la proxima vuelta lo recoge.
    } finally {
      refrescando.current = false;
    }
  }, [store, includeOld]);

  useEffect(() => {
    const t = setInterval(() => void refrescar(), REFRESCO_LEADS_MS);
    // Al volver a la pestaña no se espera a la proxima vuelta.
    const alVolver = () => {
      if (!document.hidden) void refrescar();
    };
    document.addEventListener("visibilitychange", alVolver);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", alVolver);
    };
  }, [refrescar]);

  /**
   * Abrir un lead = pedir su reserva primero. Si otra persona lo tiene
   * abierto, NO se abre: sale el aviso con su nombre y hasta cuando. Si la
   * reserva no se pudo pedir (sin migracion, base o red caidas), se abre
   * como siempre: nunca se deja a la asesora sin trabajar.
   */
  const openLead = useCallback(
    async (lead: LeadRow, takeover = false) => {
      const seq = ++openSeq.current;
      const leadStore = getFinanceStoreById(lead.store_id)?.code ?? store;
      setOpeningId(lead.id);
      const r = await requestLeadHold(lead.id, leadStore, takeover);
      if (seq !== openSeq.current) return; // otro clic la reemplazo
      setOpeningId(null);
      if (r.kind === "blocked") {
        setBlocked({ lead, hold: r.hold, canTakeOver: r.canTakeOver, offsetMs: r.offsetMs, freed: false, busy: false });
        setBoardHolds((m) =>
          new Map(m).set(lead.id, { lead_id: lead.id, holder_name: r.hold.holder_name, expires_at: r.hold.expires_at })
        );
        return;
      }
      setBlocked(null);
      setBoardHolds((m) => {
        if (!m.has(lead.id)) return m;
        const n = new Map(m);
        n.delete(lead.id);
        return n;
      });
      setDrawerHold({ hold: r.hold, offsetMs: r.offsetMs });
      setDrawerLead(lead);
    },
    [store]
  );

  // El aviso llego a la hora de liberacion: UNA consulta (no se sondea).
  const recheckBlocked = useCallback(async () => {
    const actual = blocked;
    if (!actual) return;
    const leadStore = getFinanceStoreById(actual.lead.store_id)?.code ?? store;
    const r = await checkLeadHold(actual.lead.id, leadStore);
    setBlocked((b) => {
      if (!b || b.lead.id !== actual.lead.id) return b;
      // Otra persona lo volvio a abrir: se muestra su reserva y se espera esa.
      if (r.status === "other") return { ...b, hold: r.hold, offsetMs: r.offsetMs, freed: false };
      return { ...b, freed: true };
    });
    if (r.status !== "other") {
      setBoardHolds((m) => {
        if (!m.has(actual.lead.id)) return m;
        const n = new Map(m);
        n.delete(actual.lead.id);
        return n;
      });
    }
  }, [blocked, store]);

  useEffect(() => {
    setSelectedUncalledBucket(null);
    setCartSyncMessage(null);
  }, [store]);

  const syncShopifyCarts = useCallback(async () => {
    setSyncingShopifyCarts(true);
    setCartSyncMessage(null);
    setError(null);
    try {
      const response = await fetch(`/api/shopify/draft-orders?store=${store}`, {
        method: "POST",
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Error al sincronizar Borradores de Shopify");
      }
      setCartSyncMessage(
        `${data.drafts_open ?? 0} borradores abiertos, ${data.leads_with_open_drafts ?? 0} clientes`
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Error al sincronizar Borradores de Shopify"
      );
    } finally {
      setSyncingShopifyCarts(false);
    }
  }, [load, store]);

  const matchesSearch = useCallback(
    (l: LeadRow, q: string) =>
      q
        ? (l.name ?? "").toLowerCase().includes(q) ||
          l.phone.includes(q) ||
          (l.last_message_text ?? "").toLowerCase().includes(q)
        : true,
    []
  );

  const q = search.trim().toLowerCase();
  const searching = q.length > 0;
  const hasInteractionRange = interactionFrom.length > 0 || interactionTo.length > 0;

  // El archivo se trae la primera vez que hace falta de verdad: al abrir
  // Cerrados o Descartados, o al buscar (el buscador promete "en todas las
  // etapas", y sin esto solo miraba lo cargado).
  // El archivo ya NO se pide para buscar: la busqueda la resuelve Postgres
  // (ver el efecto de abajo). Solo hace falta para mirar esas dos pestañas.
  const needsArchive = activeStage === "cerrado" || activeStage === "descartado";

  /** El archivo hace falta y todavia no llego. La lista NO se bloquea por esto. */
  const esperandoArchivo = needsArchive && archive === null;

  // Busqueda contra toda la tabla de la tienda. El filtro en memoria sigue
  // existiendo y da resultados al instante sobre lo ya cargado; esto agrega lo
  // que no esta en pantalla: cerrados, descartados y cualquier cosa fuera de la
  // ventana de 30 dias. Antes eso exigia bajarse el archivo entero.
  useEffect(() => {
    if (!searching) {
      setSearchResults(null);
      setSearchAproximado(false);
      setSearchLoading(false);
      return;
    }
    const busqueda = q;
    let cancelado = false;
    setSearchLoading(true);
    // Espera a que la asesora termine de escribir el telefono.
    const t = setTimeout(() => {
      fetch(`/api/leads?store=${store}&q=${encodeURIComponent(busqueda)}`)
        .then(async (res) => {
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "Error al buscar");
          if (!cancelado) {
            setSearchResults(data.leads ?? []);
            setSearchAproximado(Boolean(data.aproximado));
            setBoardHolds(holdsMap(data.holds));
          }
        })
        .catch((err) => {
          if (!cancelado) {
            setError(err instanceof Error ? err.message : "Error al buscar");
            setSearchResults([]);
            setSearchAproximado(false);
          }
        })
        .finally(() => {
          if (!cancelado) setSearchLoading(false);
        });
    }, 300);
    return () => {
      cancelado = true;
      clearTimeout(t);
    };
  }, [searching, q, store]);

  useEffect(() => {
    if (!needsArchive || archivePedido.current.pedido) return;
    const { id } = archivePedido.current;
    archivePedido.current = { id, pedido: true };
    const vigente = () => archivePedido.current.id === id;
    setArchiveLoading(true);
    fetch(`/api/leads?store=${store}&scope=archivo${includeOld ? "&all=1" : ""}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Error al cargar cerrados");
        if (vigente()) setArchive(data.leads ?? []);
      })
      .catch((err) => {
        if (vigente()) {
          setError(err instanceof Error ? err.message : "Error al cargar cerrados");
          setArchive([]);
        }
      })
      .finally(() => {
        if (vigente()) setArchiveLoading(false);
      });
  }, [needsArchive, store, includeOld]);

  // Lo cargado + lo que sumen el archivo y la busqueda, sin repetir: un mismo
  // lead puede venir por dos caminos (esta en pantalla Y lo devolvio el
  // servidor), y se veria dos veces en la lista.
  const allLeads = useMemo(() => {
    const extra = [...(archive ?? []), ...(searchResults ?? [])];
    if (!extra.length) return leads;
    const porId = new Map(leads.map((l) => [l.id, l]));
    for (const lead of extra) if (!porId.has(lead.id)) porId.set(lead.id, lead);
    return Array.from(porId.values());
  }, [leads, archive, searchResults]);

  // Cuantas tarjetas se dibujan. Antes se dibujaban TODAS: con los contadores
  // arreglados la Cola pasa de unos cientos a 2.251 leads en Costa Rica y
  // Cerrados a 3.424, asi que el navegador se quedaba varios segundos armando
  // tarjetas que nadie iba a mirar y la lista no terminaba nunca de bajar.
  const [shownCount, setShownCount] = useState(LEADS_PER_PAGE);

  // El histograma de antiguedad arranca CERRADO. Mide un backlog — un numero
  // que solo puede crecer mientras la asesora esta al telefono — y ocupaba los
  // primeros ~260px de la pantalla con la letra mas grande de toda la vista,
  // por encima de la cola de llamadas. Sigue estando: es un filtro util para
  // ir a buscar lo mas viejo. Pero se abre cuando se lo pide, no por defecto.
  const [showBacklogChart, setShowBacklogChart] = useState(false);

  // Cada vez que cambia LO QUE se esta mirando, se vuelve a empezar por arriba:
  // si no, al saltar de una etapa larga a una corta quedaba abierta de mas.
  useEffect(() => {
    setShownCount(LEADS_PER_PAGE);
  }, [activeStage, q, store, interactionFrom, interactionTo, selectedUncalledBucket, sortDir]);

  // Si se filtra por una barra del histograma, se abre solo: si no, el filtro
  // activo quedaria aplicado con su control escondido.
  useEffect(() => {
    if (selectedUncalledBucket) setShowBacklogChart(true);
  }, [selectedUncalledBucket]);

  const matchesInteractionRange = useCallback(
    (lead: LeadRow) =>
      matchesLocalDateRange(lead.last_interaction_at, interactionFrom, interactionTo),
    [interactionFrom, interactionTo]
  );

  const rangeFilteredLeads = useMemo(
    () => (hasInteractionRange ? allLeads.filter(matchesInteractionRange) : allLeads),
    [hasInteractionRange, allLeads, matchesInteractionRange]
  );

  // Reparto encendido: de quien son los leads que se miran. La busqueda NO pasa
  // por aca: sigue buscando en todos los leads de la tienda.
  const repartoActivo = assignment?.enabled === true;
  const filtrandoPorDuena = repartoActivo && ownerFilter !== "all";
  const matchesOwner = useCallback(
    (lead: LeadRow) => {
      if (!filtrandoPorDuena) return true;
      // "Mis leads" = los suyos + los que todavia no tienen dueña: si nadie
      // estaba activa en el ultimo reparto, la cola no queda vacia.
      if (ownerFilter === "mine")
        return assignment?.me != null && (lead.claimed_by === assignment.me || lead.claimed_by == null);
      if (ownerFilter === "unassigned") return lead.claimed_by == null;
      return lead.claimed_by === ownerFilter;
    },
    [filtrandoPorDuena, ownerFilter, assignment]
  );
  const ownerScopedLeads = useMemo(
    () => (filtrandoPorDuena ? rangeFilteredLeads.filter(matchesOwner) : rangeFilteredLeads),
    [filtrandoPorDuena, rangeFilteredLeads, matchesOwner]
  );

  // Leads abiertos (Hoy + Seguimiento) por dueña: los numeros del filtro y la
  // columna "Asignados" de Productividad. Misma definicion que usa el reparto.
  const asignados = useMemo(
    () => (repartoActivo ? assignmentCounts(leads, chartNow) : null),
    [repartoActivo, leads, chartNow]
  );
  // Los botones de Asignacion cuentan lo MISMO que las pestanas: con un rango
  // de ultima interaccion, solo los leads de ese rango. Antes "Leonor 3.302"
  // era todo lo abierto a su nombre aunque el filtro dijera 17/11 y Hoy 75.
  // Productividad sigue recibiendo el total (asignados).
  const asignadosVista = useMemo(
    () => (repartoActivo ? (hasInteractionRange ? assignmentCounts(rangeFilteredLeads, chartNow) : asignados) : null),
    [repartoActivo, hasInteractionRange, rangeFilteredLeads, chartNow, asignados]
  );
  // Las frases de "Qué tiene cada persona": de los mismos leads que los botones.
  // La asesora ve lo suyo; supervision, a todas o a la persona elegida.
  const detallesAsignacion = useMemo(() => {
    if (!repartoActivo) return [];
    const todos = assignmentDetails(hasInteractionRange ? rangeFilteredLeads : leads, chartNow);
    if (typeof ownerFilter === "number") return todos.filter((d) => d.userId === ownerFilter);
    if (ownerFilter === "unassigned") return todos.filter((d) => d.userId == null);
    if (ownerFilter === "mine" || !assignment?.team)
      return todos.filter((d) => d.userId == null || d.userId === assignment?.me);
    return todos;
  }, [repartoActivo, hasInteractionRange, rangeFilteredLeads, leads, chartNow, ownerFilter, assignment]);
  const nombreDe = useCallback(
    (userId: number) =>
      assignment?.users.find((u) => u.id === userId)?.nombre ?? `Usuario ${userId}`,
    [assignment]
  );
  // Primer nombre de quien tiene abierto el lead ahora (otra persona), o null.
  // Se juzga contra el reloj del tablero: al vencer, el candado desaparece.
  const abiertoPor = (leadId: number): string | null => {
    const h = boardHolds.get(leadId);
    return h && holdActive(h, chartNow.getTime()) ? holderFirstName(h.holder_name) : null;
  };

  /** "ti", el nombre de la dueña, o null (apagado o sin dueña). */
  const etiquetaDuena = (lead: LeadRow): string | null => {
    if (!repartoActivo || lead.claimed_by == null) return null;
    return lead.claimed_by === assignment?.me ? "ti" : nombreDe(lead.claimed_by);
  };

  /**
   * Los ids que el servidor devolvio para esta busqueda.
   *
   * POR QUE EXISTE: el servidor busca con los digitos normalizados
   * (`phone.ilike.%50684288896%`) y, si no encuentra nada exacto, cae al plan B
   * de similitud por trigramas. El cliente volvia a filtrar ESOS resultados con
   * `l.phone.includes(q)` sobre el texto crudo, y eso descartaba justo lo que
   * el servidor habia encontrado:
   *
   *   1. Un telefono con formato. Buscar "+506 8428-8896" hace que el servidor
   *      encuentre el lead guardado como "50684288896", y el cliente lo tira
   *      porque la cadena cruda no esta contenida en el numero.
   *   2. TODA coincidencia aproximada. Un match por similitud, por definicion,
   *      no contiene lo que se tecleo. Se filtraban los 8 de 8, la lista
   *      quedaba en cero, salia "Sin resultados" y el banner ambar —que vive en
   *      la rama NO vacia— no llegaba a renderizarse nunca.
   *
   * O sea: la red de seguridad que se construyo para el caso real del
   * 5068428896 no podia dispararse desde la interfaz.
   */
  const idsDelServidor = useMemo(
    () => new Set((searchResults ?? []).map((l) => l.id)),
    [searchResults]
  );

  // Al buscar, los resultados son de TODAS las etapas (busqueda global).
  //
  // El filtro local se mantiene como OR y no se borra: mientras el fetch va en
  // camino (hay debounce) es lo unico que da respuesta inmediata al tipear. Lo
  // que cambia es que ya no puede VETAR lo que el servidor encontro.
  const searchMatches = useMemo(
    () =>
      searching
        ? rangeFilteredLeads.filter((l) => idsDelServidor.has(l.id) || matchesSearch(l, q))
        : [],
    [rangeFilteredLeads, q, searching, matchesSearch, idsDelServidor]
  );

  const olderBucketKey = `older-than-${UNCALLED_CHART_DAYS}`;

  const matchesSelectedBucket = useCallback(
    (lead: LeadRow) => {
      if (selectedUncalledBucket == null) return true;
      if (selectedUncalledBucket === olderBucketKey) {
        return isUncalledLeadOlderThanWindow(lead, chartNow, UNCALLED_CHART_DAYS);
      }
      return isUncalledLeadOnDate(lead, selectedUncalledBucket);
    },
    [chartNow, olderBucketKey, selectedUncalledBucket]
  );

  const stagePriority = (stage: BoardStage) => {
    const i = BOARD_STAGE_PRIORITY.indexOf(stage);
    return i < 0 ? 99 : i;
  };

  const enHoy = activeStage === "hoy";
  const activeTabLabel = TAB_META[activeStage].label;

  // Eje 2: el segmento filtra DENTRO del tab activo, nunca lo reemplaza.
  const matchesSegment = useCallback(
    (lead: LeadRow) => activeSegment === null || lead.segment === activeSegment,
    [activeSegment]
  );

  // Que leads pertenecen al tab activo. "Hoy" no pasa por aca: lo arma
  // buildWorkQueue, que ademas los devuelve ya ordenados.
  const matchesTab = useCallback(
    (lead: LeadRow) =>
      activeStage === "seguimiento"
        ? esDeSeguimiento(lead, chartNow.getTime())
        : lead.board_stage === activeStage,
    [activeStage, chartNow]
  );

  const visibleLeads = useMemo(() => {
    if (searching) {
      return searchMatches
        .filter(matchesSelectedBucket)
        .filter(matchesSegment)
        .sort((a, b) => stagePriority(a.board_stage) - stagePriority(b.board_stage));
    }
    if (enHoy) {
      // Ya viene en orden de atencion: pagos -> recontactos vencidos -> por
      // cerrar -> sin llamar por segmento (carrito primero). Ver leads-queue.
      return buildWorkQueue(
        ownerScopedLeads.filter(matchesSelectedBucket).filter(matchesSegment),
        chartNow
      );
    }
    const byInteraction = (a: LeadRow, b: LeadRow) => {
      const cmp = (a.last_interaction_at ?? "").localeCompare(b.last_interaction_at ?? "");
      return sortDir === "desc" ? -cmp : cmp;
    };
    return ownerScopedLeads
      .filter(matchesTab)
      .filter(matchesSelectedBucket)
      .filter(matchesSegment)
      .sort(byInteraction);
  }, [
    ownerScopedLeads,
    enHoy,
    matchesTab,
    searching,
    searchMatches,
    sortDir,
    matchesSelectedBucket,
    matchesSegment,
    chartNow,
  ]);

  // La cola partida en bandas de prioridad. `buildWorkQueue` ya la devolvio
  // ordenada; agrupar es solo cortar donde cambia la banda, sin re-filtrar.
  //
  // Se agrupa la cola COMPLETA y no la tanda visible: asi el encabezado dice
  // cuantos leads tiene la banda de verdad, no cuantos alcanzo a dibujar.
  const bandasDeHoy = useMemo(
    () => (!searching && enHoy ? groupQueueByBand(visibleLeads, chartNow) : null),
    [searching, enHoy, visibleLeads, chartNow]
  );

  /**
   * La secuencia EXACTA de tarjetas dibujadas, en el orden en que se ven.
   *
   * Se deriva de `bandasDeHoy` cuando existe y no de `visibleLeads`, porque
   * `groupQueueByBand` descarta los leads sin banda: si se recorriera
   * `visibleLeads`, el cursor del teclado podria pararse en un lead que no
   * esta en pantalla y `j` se sentiria como que se salta filas.
   */
  const leadsEnPantalla = useMemo(() => {
    const fuente = bandasDeHoy ? bandasDeHoy.flatMap((b) => b.leads) : visibleLeads;
    return fuente.slice(0, shownCount);
  }, [bandasDeHoy, visibleLeads, shownCount]);

  /**
   * El cursor del teclado. Guarda el ID, NO el indice.
   *
   * `onGestionDone` refetchea el tablero entero con la ficha abierta y el lead
   * gestionado normalmente sale de Hoy, asi que la lista se re-ordena debajo.
   * Con un indice, el cursor habria quedado apuntando a otro cliente —el que
   * ocupo ese lugar— y `Enter` habria abierto una ficha equivocada. Con el ID,
   * si el lead se fue, el cursor se cae solo a null.
   */
  const [cursorId, setCursorId] = useState<number | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const cursorIndex = leadsEnPantalla.findIndex((l) => l.id === cursorId);

  // El cursor solo existe mientras su lead siga en pantalla.
  useEffect(() => {
    if (cursorId != null && !leadsEnPantalla.some((l) => l.id === cursorId)) {
      setCursorId(null);
    }
  }, [cursorId, leadsEnPantalla]);

  // Enfocar de verdad: el navegador trae la fila a la vista y el lector de
  // pantalla la lee. Tambien corre al cerrar la ficha, y asi el foco vuelve a
  // la tarjeta desde la que se abrio.
  useEffect(() => {
    if (cursorId == null || drawerLead) return;
    cursorRef.current?.focus({ preventScroll: true });
    cursorRef.current?.scrollIntoView({ block: "nearest" });
  }, [cursorId, drawerLead]);

  /**
   * Atajos de teclado. La pantalla se trabaja ocho horas seguidas y tenia cero.
   *
   * `j`/`k` (y las flechas) mueven el cursor, `Enter` abre la ficha, `Esc` la
   * cierra o suelta el cursor, `/` va al buscador. Son los de Gmail: quien
   * trabaja con teclado ya los tiene en los dedos.
   *
   * No se tocan las teclas cuando el foco esta escribiendo en un campo —si no,
   * buscar "jose" movia el cursor cuatro veces— ni cuando hay un modificador
   * apretado, que son atajos del navegador.
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // La ficha tiene su propio manejador (en captura): mientras este
      // abierta, el tablero de atras no responde al teclado.
      if (drawerLead || blocked) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        // `Esc` en el buscador si suelta el campo: es la salida esperada.
        if (e.key === "Escape") target.blur();
        return;
      }

      const mover = (paso: number) => {
        if (!leadsEnPantalla.length) return;
        e.preventDefault();
        const desde = cursorIndex;
        const siguiente =
          desde < 0
            ? paso > 0
              ? 0
              : leadsEnPantalla.length - 1
            : Math.min(leadsEnPantalla.length - 1, Math.max(0, desde + paso));
        setCursorId(leadsEnPantalla[siguiente].id);
      };

      if (e.key === "j" || e.key === "ArrowDown") return mover(1);
      if (e.key === "k" || e.key === "ArrowUp") return mover(-1);
      if (e.key === "Enter") {
        const lead = leadsEnPantalla[cursorIndex];
        if (lead) {
          e.preventDefault();
          void openLead(lead);
        }
        return;
      }
      if (e.key === "Escape") {
        setCursorId(null);
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [leadsEnPantalla, cursorIndex, drawerLead, blocked, openLead]);

  const chartContextLeads = useMemo(() => {
    if (searching) return searchMatches.filter(matchesSegment);
    if (enHoy) return buildWorkQueue(ownerScopedLeads.filter(matchesSegment), chartNow);
    return ownerScopedLeads.filter(matchesTab).filter(matchesSegment);
  }, [
    enHoy,
    matchesTab,
    matchesSegment,
    ownerScopedLeads,
    searchMatches,
    searching,
    chartNow,
  ]);

  const uncalledBuckets = useMemo(() => {
    return buildUncalledLeadBuckets(chartContextLeads, chartNow, UNCALLED_CHART_DAYS);
  }, [chartContextLeads, chartNow]);

  const maxUncalled = Math.max(1, ...uncalledBuckets.map((bucket) => bucket.count));
  const uncalledTotal = uncalledBuckets.reduce((total, bucket) => total + bucket.count, 0);

  const facetedLeads = useMemo(() => {
    let result = searching ? searchMatches : ownerScopedLeads;
    if (selectedUncalledBucket) result = result.filter(matchesSelectedBucket);
    return result;
  }, [matchesSelectedBucket, ownerScopedLeads, searchMatches, searching, selectedUncalledBucket]);

  // Conteo por etapa: refleja los resultados de busqueda cuando hay query.
  // Salta la faceta de segmento a proposito (regla de abajo).
  const stageCount = (stage: BoardStage) =>
    searching || selectedUncalledBucket || hasInteractionRange || filtrandoPorDuena
      ? facetedLeads.filter((l) => l.board_stage === stage).length
      : counts?.byStage[stage] ?? 0;

  // Los leads del tab activo SIN el filtro de intencion. Es el conjunto sobre
  // el que se cuentan los chips, para que sumen exactamente el total del tab y
  // el numero coincida con lo que uno recibe al hacer clic.
  //
  // Antes los chips se contaban sobre TODA la cola: parado en Hoy (619) decian
  // 2.580, que es Hoy + Seguimiento. "Carrito 196" filtraba a los carritos de
  // Hoy, muchos menos que 196.
  const leadsDelTab = useMemo(() => {
    if (searching) return facetedLeads;
    if (enHoy) return buildWorkQueue(facetedLeads, chartNow);
    return facetedLeads.filter(matchesTab);
  }, [searching, facetedLeads, enHoy, matchesTab, chartNow]);

  const facets = useMemo(() => segmentCounts(leadsDelTab), [leadsDelTab]);

  // Agenda: seguimientos programados y cuantos ya vencieron.
  const agenda = useMemo(() => {
    const now = Date.now();
    const scheduled = facetedLeads.filter((l) => l.next_followup_at != null);
    const due = scheduled.filter((l) => new Date(l.next_followup_at as string).getTime() <= now).length;
    return { total: scheduled.length, due };
  }, [facetedLeads]);

  const queueTotal = useMemo(
    () => facetedLeads.filter((l) => QUEUE_STAGES.includes(l.board_stage)).length,
    [facetedLeads]
  );

  // Vencidos globales (sin filtros): alimenta el banner rojo de recontactos.
  //
  // Son DOS trabajos distintos y el banner los contaba como uno solo, con el
  // nombre del que menos pesa: en Costa Rica, de 174 vencidos solo 15 eran
  // clientes que pidieron la llamada; los otros 159 eran "no contesto" a los
  // que el sistema les agendo el reintento de 24h. Decirle a la asesora que
  // 174 clientes le pidieron que los llamara era, sencillamente, falso.
  //
  // Y el TOTAL tambien mentia: contaba todo lo que tuviera fecha pasada,
  // incluidos recontactos de hace un mes que la cola ya no sube (regla de
  // STALE_FOLLOWUP_DAYS). El banner decia "213 recontactos vencidos — están
  // primero en Hoy" y la cola subia 7. Ahora el contador ES la banda de Hoy, y
  // con el reloj del tablero, no con `Date.now()`.
  const overdue = useMemo(() => {
    // Con rango de fecha, los vencidos del rango (como la banda de la lista).
    const base = hasInteractionRange ? rangeFilteredLeads : leads;
    const vencidos = vencidosEnCola(filtrandoPorDuena ? base.filter(matchesOwner) : base, chartNow);
    return {
      total: vencidos.length,
      // Prometio el cliente ("llamame el jueves"): es una cita, no un reintento.
      prometidos: vencidos.filter((l) => schedulesFollowup(l.status)).length,
      // Los agendo el sistema al marcar buzon / no responde / cuelga.
      reintentos: vencidos.filter((l) => isNoAnswerStatus(l.status)).length,
    };
  }, [leads, rangeFilteredLeads, hasInteractionRange, chartNow, filtrandoPorDuena, matchesOwner]);

  // Descartados solo aparece con el toggle; el resto son fijos.
  const tabs: BoardTab[] = showHidden ? [...TABS_VISIBLES, "descartado"] : TABS_VISIBLES;

  // Conteo de cada tab. "Hoy" y "Seguimiento" salen de la misma poblacion (la
  // cola de llamadas) partida por si es trabajo de hoy o no, asi que juntos
  // suman el total de la cola sin repetir a nadie.
  const tabCount = (tab: BoardTab): number | null => {
    if (tab === "hoy") return buildWorkQueue(facetedLeads, chartNow).length;
    if (tab === "seguimiento") {
      return facetedLeads.filter((l) => esDeSeguimiento(l, chartNow.getTime())).length;
    }
    // Filtrando por dueña, Cerrado y Descartados solo se pueden contar cuando
    // el archivo ya llego; el total del servidor seria de todas.
    if (filtrandoPorDuena && !searching && archive === null) return null;
    return searching || selectedUncalledBucket || hasInteractionRange || filtrandoPorDuena
      ? facetedLeads.filter((l) => l.board_stage === tab).length
      : counts?.byStage[tab] ?? 0;
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Telefono web (Zadarma o Telnyx, segun TELEFONIA): el navegador es el
          telefono de la asesora, para que "Llamar" suene aqui y no en un
          telefono aparte. */}
      <TelefonoWeb />
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">Leads de WhatsApp</h1>
            <p className="text-[13px] text-muted-foreground">Conversaciones por llamar y en seguimiento</p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {/* De cuando son los datos. Sin esto, "Hoy" y "vencido" eran
                juicios sin fecha: la pantalla se deja abierta todo el turno y
                nada decia si lo que se ve es de hace un minuto o de las 8am. */}
            {dataAt && (
              <span className="text-xs tabular-nums text-muted-foreground" title="Hora de los datos en pantalla">
                Actualizado{" "}
                {dataAt.toLocaleTimeString("es-CR", {
                  timeZone: "America/Costa_Rica",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
            )}
            <Button
              onClick={load}
              disabled={loading}
              size="sm"
              variant="outline"
              title="Los leads nuevos entran solos cada 25 segundos; esto vuelve a cargar la lista completa"
            >
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              {loading ? "Actualizando..." : "Actualizar"}
            </Button>
            <Button
              onClick={() => setShowProductivity((v) => !v)}
              size="sm"
              variant={showProductivity ? "default" : "outline"}
              title="Resumen de gestiones y pedidos por asesora"
            >
              <BarChart3 className="mr-2 h-4 w-4" />
              Productividad
            </Button>
          </div>
        </div>
      </header>

      <LeadsPresenceReporter key={store} store={store} />

      <main className="mx-auto max-w-6xl px-4 py-6">
        {error && (
          <Card className="mb-4 border-destructive/50">
            <CardContent className="py-3 text-sm text-destructive">{error}</CardContent>
          </Card>
        )}

        {showProductivity && (
          <ProductivityPanel
            key={store}
            store={store}
            asignados={asignados?.porUsuario ?? null}
            // La lista de leads de una asesora abre la ficha por el mismo
            // camino que una tarjeta: reserva y aviso de "lead ocupado".
            onOpenLead={(lead) => void openLead(lead as unknown as LeadRow)}
            fichaAbierta={Boolean(drawerLead || blocked)}
          />
        )}

        <Card className="mb-4 overflow-hidden border-border/80 bg-card/80">
          <CardContent className="p-0">
            <div className="flex flex-wrap items-start gap-3 border-b border-border/70 px-4 py-3">
              <div className="flex min-w-0 flex-1 basis-[18rem] items-start gap-3">
                <div className="mt-0.5 rounded-md border border-primary/25 bg-primary/10 p-2 text-primary">
                  <PhoneOff className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="font-medium">Leads sin llamar</h2>
                  <p className="text-xs text-muted-foreground">
                    Por antigüedad: acumulado anterior y detalle de los últimos {UNCALLED_CHART_DAYS} días
                    {searching ? " en esta búsqueda" : ` en ${activeTabLabel}`}
                    {activeSegment !== null && ` · ${SEGMENT_META[activeSegment].label}`}.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 text-right">
                <div>
                  <p className="text-xs text-muted-foreground">
                    sin llamar
                  </p>
                  <p className="text-base font-semibold tabular-nums text-foreground">{uncalledTotal}</p>
                  {uncalledTotal !== chartContextLeads.length && (
                    // `/70` no: a 3,4:1 no pasa AA, y esta linea es justamente
                    // la que aclara que el numero de al lado es un subconjunto.
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      de {chartContextLeads.length} {searching ? "en la búsqueda" : `en ${activeTabLabel}`}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setShowBacklogChart((v) => !v)}
                  aria-expanded={showBacklogChart}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {showBacklogChart ? "Ocultar" : "Por antigüedad"}
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${showBacklogChart ? "rotate-180" : ""}`}
                  />
                </button>
              </div>
            </div>

            <div className={`overflow-x-auto px-3 pb-3 pt-4 ${showBacklogChart ? "" : "hidden"}`}>
              <div
                className="grid min-w-[720px] grid-cols-[repeat(15,minmax(0,1fr))] gap-2"
                role="group"
                aria-label="Leads sin llamar por antigüedad"
              >
                {uncalledBuckets.map((bucket) => {
                  const selected = selectedUncalledBucket === bucket.key;
                  const barHeight = bucket.count === 0 ? 3 : Math.max(12, Math.round((bucket.count / maxUncalled) * 92));
                  const bucketLabel = bucket.kind === "older" ? `+${UNCALLED_CHART_DAYS} d` : fmtDayLabel(bucket.date as string);
                  const bucketAriaLabel = bucket.kind === "older"
                    ? `${bucket.count} lead${bucket.count === 1 ? "" : "s"} sin llamar con más de ${UNCALLED_CHART_DAYS} días de antigüedad`
                    : `${bucket.count} lead${bucket.count === 1 ? "" : "s"} sin llamar el ${fmtDayLabel(bucket.date as string, true)}`;
                  return (
                    <button
                      key={bucket.key}
                      type="button"
                      disabled={bucket.count === 0}
                      aria-pressed={selected}
                      aria-label={bucketAriaLabel}
                      onClick={() => setSelectedUncalledBucket(selected ? null : bucket.key)}
                      className={`group flex h-40 flex-col items-center justify-end rounded-md border px-1 pb-1.5 pt-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
                        selected
                          ? "border-primary bg-primary/10"
                          : bucket.count > 0
                            ? "border-transparent hover:border-primary/35 hover:bg-accent/60"
                            : "cursor-default border-transparent opacity-45"
                      }`}
                    >
                      <span className={`mb-1 text-xs font-medium tabular-nums ${selected ? "text-primary" : "text-muted-foreground"}`}>
                        {bucket.count}
                      </span>
                      <span className="flex h-[92px] w-full items-end justify-center">
                        <span
                          className={`block w-full max-w-7 rounded-t-sm transition-[height,background-color] duration-200 ${
                            selected ? "bg-primary" : "bg-primary/55 group-hover:bg-primary/80"
                          }`}
                          style={{ height: `${barHeight}px` }}
                        />
                      </span>
                      <span className={`mt-1 text-[11px] capitalize ${selected ? "text-foreground" : "text-muted-foreground"}`}>
                        {bucketLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedUncalledBucket && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-primary/5 px-4 py-2.5 text-xs">
                <span>
                  Mostrando <strong className="font-medium text-foreground">{visibleLeads.length}</strong> lead{visibleLeads.length === 1 ? "" : "s"} sin llamar
                  {selectedUncalledBucket === olderBucketKey
                    ? ` con más de ${UNCALLED_CHART_DAYS} días de antigüedad.`
                    : ` del ${fmtDayLabel(selectedUncalledBucket, true)}.`}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedUncalledBucket(null)}
                  className={`inline-flex min-h-6 items-center gap-1 rounded px-2 py-1 font-medium text-primary hover:bg-primary/10 ${ANILLO_FOCO}`}
                >
                  <X className="h-3.5 w-3.5" />
                  Quitar filtro
                </button>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Buscador + rango de última interacción */}
        <div className="mb-4">
          <div className="flex flex-col gap-2 lg:flex-row">
            <Input
              ref={searchRef}
              className="min-w-0 flex-1"
              placeholder="Buscar por nombre, teléfono o mensaje… (en todas las etapas · tecla /)"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="flex min-h-8 flex-wrap items-center gap-2 rounded-md border border-input bg-card px-2 py-1 lg:flex-nowrap shadow-[0_1px_1px_rgb(20_20_31/0.04)]">
              <CalendarRange className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>Desde</span>
                <input
                  type="date"
                  aria-label="Fecha inicial de última interacción"
                  value={interactionFrom}
                  max={interactionTo || undefined}
                  onChange={(e) => {
                    const next = e.target.value;
                    setInteractionFrom(next);
                    if (next && interactionTo && next > interactionTo) setInteractionTo(next);
                  }}
                  className={`h-7 w-[132px] rounded border border-input bg-card px-2 text-xs text-foreground ${ANILLO_FOCO_CAMPO}`}
                />
              </label>
              {/* El guion es lo que hace leer los dos campos como UN rango.
                  Al 50% de alfa daba ~2,5:1 y practicamente no estaba. */}
              <span className="text-muted-foreground" aria-hidden="true">—</span>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>Hasta</span>
                <input
                  type="date"
                  aria-label="Fecha final de última interacción"
                  value={interactionTo}
                  min={interactionFrom || undefined}
                  onChange={(e) => {
                    const next = e.target.value;
                    setInteractionTo(next);
                    if (next && interactionFrom && next < interactionFrom) setInteractionFrom(next);
                  }}
                  className={`h-7 w-[132px] rounded border border-input bg-card px-2 text-xs text-foreground ${ANILLO_FOCO_CAMPO}`}
                />
              </label>
              {hasInteractionRange && (
                <button
                  type="button"
                  onClick={() => {
                    setInteractionFrom("");
                    setInteractionTo("");
                  }}
                  aria-label="Quitar rango de última interacción"
                  title="Quitar rango"
                  // Eran 22x22 (p-1 sobre un icono de 14px). 24x24 es el piso.
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground ${ANILLO_FOCO}`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          {(searching || hasInteractionRange) && (
            <p className="mt-1 text-xs text-muted-foreground">
              {searching
                ? `${visibleLeads.length} resultado${visibleLeads.length === 1 ? "" : "s"} en todas las etapas`
                : "Rango aplicado sobre la fecha de última interacción"}
              {hasInteractionRange && searching ? " · rango de última interacción aplicado" : ""}
              {" · los números de cada etapa muestran las coincidencias"}
            </p>
          )}
        </div>

        {/* Recontactos vencidos: la promesa al cliente ("llamame el 1 de
            agosto") no puede depender de que alguien la recuerde. Ahora ya
            estan arriba de todo en Hoy, asi que el banner solo dice cuantos
            son y lleva ahi. */}
        {overdue.total > 0 && !enHoy && (
          <button
            type="button"
            onClick={() => setActiveStage("hoy")}
            className={`mb-4 flex w-full items-center gap-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-left text-sm text-destructive transition-colors hover:bg-destructive/20 ${ANILLO_FOCO}`}
          >
            <CalendarClock className="h-4 w-4 shrink-0" />
            <span>
              <strong>{overdue.total}</strong> recontacto{overdue.total === 1 ? "" : "s"} vencido
              {overdue.total === 1 ? "" : "s"} — están primero en Hoy.
            </span>
          </button>
        )}

        {/* Fila de tabs: que estoy mirando. Ver BoardTab.
            El riel de 1px debajo es lo que deja leer el subrayado del activo
            como una interrupcion de la linea, y no como una raya suelta.
            Sin `items-center` a proposito: los tabs tienen que estirarse al
            alto de la fila para que su `border-b-2` caiga EXACTAMENTE sobre el
            riel. Centrados, el subrayado queda flotando unos pixeles arriba.
            Es la misma forma que usan los tabs de Finanzas. */}
        <div className="mb-4 flex flex-wrap gap-2 border-b border-border">
          {tabs.map((tab) => {
            const meta = TAB_META[tab];
            const active = activeStage === tab && !searching;
            const count = tabCount(tab);
            const vencidosEnHoy = tab === "hoy" && overdue.total > 0 ? overdue.total : 0;
            return (
              <button
                key={tab}
                onClick={() => setActiveStage(tab)}
                title={meta.hint}
                // Es un boton que cambia la vista, no un `role="tab"`: un
                // tablist de verdad exige tabindex movil y navegacion con
                // flechas, y prometerlo sin eso deja al lector de pantalla
                // peor que antes. `aria-pressed` dice la verdad.
                aria-pressed={active}
                // La etiqueta se leia como cuatro fragmentos sueltos ("🎯",
                // "Hoy", "174 vencidos", "619"). Ahora es una frase.
                aria-label={`${meta.label}: ${count ?? "sin contar"} leads${
                  vencidosEnHoy ? `, ${vencidosEnHoy} con recontacto vencido` : ""
                }`}
                className={`${TAB_BASE} ${active ? TAB_ACTIVO : TAB_INACTIVO}`}
              >
                <IconoMeta emoji={meta.emoji} className="h-4 w-4" />
                <span>{meta.label}</span>
                {vencidosEnHoy > 0 && (
                  // Velo, no solido: era `bg-destructive` pleno mientras el
                  // banner del MISMO concepto, doce lineas arriba, ya usaba la
                  // forma correcta con alfa.
                  <span className="border border-destructive/50 bg-destructive/15 px-1.5 text-xs tabular-nums text-destructive">
                    {vencidosEnHoy} vencidos
                  </span>
                )}
                {count != null && <span className={`${CONTADOR_EN_CHIP} text-xs`}>{count}</span>}
              </button>
            );
          })}
          {/* `self-center`: los tabs se estiran, estos enlaces no. */}
          <button
            onClick={() => setShowHidden((s) => !s)}
            className={`ml-auto self-center ${ENLACE_FILTRO}`}
          >
            {showHidden ? "Ocultar descartados" : "Ver descartados"}
          </button>
          <button
            onClick={() => setIncludeOld((v) => !v)}
            className={`self-center ${ENLACE_FILTRO}`}
            title="Por defecto se ocultan leads con más de 30 días sin actividad"
          >
            {includeOld ? "Ocultar antiguos (+30 días)" : "Incluir antiguos (+30 días)"}
          </button>
        </div>

        {/* Reparto automatico encendido (Configuracion): de quien son los
            leads que se miran. Los numeros cuentan los leads abiertos (Hoy +
            Seguimiento) de cada una. La busqueda no se filtra por dueña. */}
        {repartoActivo && asignadosVista && !searching && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">
              Asignación
            </span>
            {(
              [
                ...(assignment?.me != null
                  ? [{
                      key: "mine" as OwnerFilter,
                      label: "Mis leads",
                      count: (asignadosVista.porUsuario[assignment.me] ?? 0) + asignadosVista.sinAsignar,
                    }]
                  : []),
                { key: "all" as OwnerFilter, label: "Todos", count: asignadosVista.total },
                ...(assignment?.team
                  ? [
                      { key: "unassigned" as OwnerFilter, label: "Sin asignar", count: asignadosVista.sinAsignar },
                      ...(assignment?.users ?? [])
                        .filter((u) => u.id !== assignment?.me)
                        .filter((u) => (asignadosVista.porUsuario[u.id] ?? 0) > 0 || ownerFilter === u.id)
                        .map((u) => ({
                          key: u.id as OwnerFilter,
                          label: u.nombre,
                          count: asignadosVista.porUsuario[u.id] ?? 0,
                        })),
                    ]
                  : []),
              ] as Array<{ key: OwnerFilter; label: string; count: number }>
            ).map((opcion) => {
              const active = ownerFilter === opcion.key;
              return (
                <button
                  key={String(opcion.key)}
                  type="button"
                  onClick={() => setOwnerFilter(opcion.key)}
                  aria-pressed={active}
                  aria-label={`${opcion.label}: ${opcion.count} leads abiertos`}
                  className={`${CHIP_BASE} ${active ? CHIP_ACTIVO : CHIP_INACTIVO}`}
                >
                  <span>{opcion.label}</span>
                  <span className={CONTADOR_EN_CHIP}>{opcion.count}</span>
                </button>
              );
            })}
            {!assignment?.team && ownerFilter === "all" && (
              <span className="text-xs text-muted-foreground">
                Ves los leads de todas. Los de otras asesoras son solo para consulta.
              </span>
            )}
          </div>
        )}

        {repartoActivo && !searching && (
          <AsignacionDetalle
            detalles={detallesAsignacion}
            yo={assignment?.me ?? null}
            nombreDe={nombreDe}
            conFechas={hasInteractionRange}
          />
        )}

        {/* Eje 2: intencion de compra. Filtra DENTRO del tab activo, no lo
            reemplaza — por eso los conteos suman el total del tab. Un lead con
            carrito abierto y ya contactado aparece en "En seguimiento" Y en
            "Carrito" a la vez, que era justo lo que el tablero viejo no podia
            representar. */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            Intención
          </span>
          <button
            onClick={() => setActiveSegment(null)}
            aria-pressed={activeSegment === null}
            className={`${CHIP_BASE} ${activeSegment === null ? CHIP_ACTIVO : CHIP_INACTIVO}`}
          >
            Todos
            <span className={CONTADOR_EN_CHIP}>
              {SEGMENT_ORDER.reduce((sum, s) => sum + facets[s], 0)}
            </span>
          </button>
          {SEGMENT_ORDER.map((seg) => {
            const meta = SEGMENT_META[seg];
            const count = facets[seg];
            const active = activeSegment === seg;
            // Distrito y Conversó siguen vacíos hasta que se pueble district e
            // inbound_count; no se muestran para no ofrecer un filtro que no
            // puede hacer nada.
            if (count === 0 && !active) return null;
            return (
              <button
                key={seg}
                onClick={() => setActiveSegment(active ? null : seg)}
                title={meta.hint}
                aria-pressed={active}
                aria-label={`${meta.label}: ${count} leads`}
                className={`${CHIP_BASE} ${active ? CHIP_ACTIVO : CHIP_INACTIVO}`}
              >
                <IconoMeta emoji={meta.emoji} className="h-4 w-4" />
                <span>{meta.label}</span>
                <span className={CONTADOR_EN_CHIP}>{count}</span>
              </button>
            );
          })}
          {activeSegment !== null && (
            <button onClick={() => setActiveSegment(null)} className={ENLACE_FILTRO}>
              Quitar filtro
            </button>
          )}
        </div>

        {!searching && activeSegment === "carrito" && (
          <div className="mb-4 flex flex-wrap items-center justify-end gap-2">
            {cartSyncMessage && (
              <span className="text-xs text-muted-foreground">{cartSyncMessage}</span>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={syncShopifyCarts}
              disabled={syncingShopifyCarts}
            >
              <RefreshCw
                className={`mr-2 h-4 w-4 ${syncingShopifyCarts ? "animate-spin" : ""}`}
              />
              {syncingShopifyCarts ? "Sincronizando..." : "Sincronizar Shopify"}
            </Button>
          </div>
        )}

        {/* El archivo (Cerrados + Descartados) pesa varios miles de leads y se
            trae aparte. Al buscar NO se espera: se muestra al instante lo que
            ya esta cargado y los cerrados se suman cuando llegan. Bloquear la
            lista mientras tanto dejaba el buscador "colgado" en cada busqueda,
            aunque el lead buscado ya estuviera a la vista. */}
        {/* El aviso de busqueda aproximada va FUERA de las dos ramas.
            Vivia dentro de la rama "hay resultados", que es justo la que no se
            renderiza cuando el arreglo hace falta: si la busqueda exacta no
            encontro nada y el servidor devolvio telefonos parecidos, cualquier
            cosa que los descarte deja la lista en cero, sale "Sin resultados"
            y el aviso —que explicaba por que esos numeros no son exactos— no
            llegaba a aparecer nunca. */}
        {searching && searchAproximado && !searchLoading && (
          <p className="mb-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            No hay ninguna coincidencia exacta con <strong>{search.trim()}</strong>. Estos números
            se parecen — revisá si alguno es el que buscabas.
          </p>
        )}
        {loading ? (
          <p className="py-12 text-center text-muted-foreground">Cargando...</p>
        ) : visibleLeads.length === 0 ? (
          <p className="py-12 text-center text-muted-foreground">
            {searching
              ? searchLoading
                ? "Buscando en toda la base..."
                : "Sin resultados para la búsqueda."
              : esperandoArchivo
                ? "Cargando..."
                : selectedUncalledBucket
                  ? "No hay leads sin llamar para la barra seleccionada en este filtro."
                  : hasInteractionRange
                    ? "No hay leads con última interacción en este rango y etapa."
                    : "No hay leads en esta etapa."}
          </p>
        ) : (
          <>
            {/* Los atajos existen: hay que decirlo una vez, en la pantalla.
                Toda la ayuda de este tablero vivia en atributos `title`, que
                no se alcanzan por teclado — justo quien necesita esta linea. */}
            <p className="mb-2 text-[11px] text-muted-foreground">
              <kbd className="border border-border px-1 font-sans">j</kbd>{" "}
              <kbd className="border border-border px-1 font-sans">k</kbd> se mueve ·{" "}
              <kbd className="border border-border px-1 font-sans">Enter</kbd> abre el chat ·{" "}
              <kbd className="border border-border px-1 font-sans">Esc</kbd> cierra ·{" "}
              <kbd className="border border-border px-1 font-sans">/</kbd> busca
            </p>
            {(esperandoArchivo || searchLoading) && (
              <p className="mb-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <RefreshCw className="h-3 w-3 animate-spin" />
                {searchLoading ? "Buscando en toda la base..." : "Cargando Cerrados y Descartados..."}
              </p>
            )}
            {!searching && !enHoy && (
              <div className="mb-2 flex justify-end">
                <button
                  onClick={() => setSortDir((d) => (d === "desc" ? "asc" : "desc"))}
                  className={`-my-1 inline-flex min-h-6 items-center gap-1 text-xs text-muted-foreground hover:text-foreground ${ANILLO_FOCO}`}
                  title="Ordenar por fecha del último mensaje"
                >
                  Última interacción {sortDir === "desc" ? "↓ reciente primero" : "↑ antiguo primero"}
                </button>
              </div>
            )}
            {/* La estructura de la cola se VE, no se explica.
                Antes esto era una frase en prosa ("Orden de atención: pagos →
                vencidos → ...") y un contador 1, 2, 3... El problema: la
                posición 37 no dice en qué banda estás, y un recontacto vencido
                —una promesa que ella hizo— y un carrito de un desconocido son
                dos llamadas distintas con dos aperturas distintas.
                La prosa sobra cuando la lista lleva encabezados. */}
            {bandasDeHoy ? (
              <div className="space-y-4">
                {(() => {
                  let dibujados = 0;
                  return bandasDeHoy.map(({ band, leads: deLaBanda }) => {
                    if (dibujados >= shownCount) return null;
                    const desde = dibujados;
                    const visibles = deLaBanda.slice(0, shownCount - dibujados);
                    dibujados += visibles.length;
                    const meta = QUEUE_BAND_META[band];
                    return (
                      <section key={band} aria-label={`${meta.label}: ${deLaBanda.length} leads`}>
                        {/* Pegajoso: en una banda de 196 carritos, saber en cuál
                            estás no puede depender de recordar el encabezado. */}
                        {/* Fondo SOLIDO, no un 95% con blur: el encabezado pasa
                            por encima de tarjetas mientras se scrollea, y el
                            texto detras tiene que desaparecer, no verse
                            difuminado. La profundidad la da el tono mas el
                            borde de 1px, como el resto del sistema. */}
                        <div className="sticky top-0 z-10 -mx-1 mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-border bg-background px-1 py-1.5">
                          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <IconoMeta emoji={meta.emoji} />
                            {meta.label}
                          </h3>
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {deLaBanda.length}
                          </span>
                          <span className="text-[11px] text-muted-foreground">{meta.hint}</span>
                        </div>
                        <div className="space-y-2">
                          {visibles.map((lead, i) => (
                            <LeadCard
                              key={lead.id}
                              ref={lead.id === cursorId ? cursorRef : undefined}
                              isCursor={lead.id === cursorId}
                              nowMs={chartNow.getTime()}
                              lead={lead}
                              onOpen={() => {
                                setCursorId(lead.id);
                                void openLead(lead);
                              }}
                              queuePosition={desde + i + 1}
                              asignadoA={etiquetaDuena(lead)}
                              abiertoPor={abiertoPor(lead.id)}
                              abriendo={openingId === lead.id}
                            />
                          ))}
                        </div>
                      </section>
                    );
                  });
                })()}
              </div>
            ) : (
              <div className="space-y-2">
                {leadsEnPantalla.map((lead) => (
                  <LeadCard
                    key={lead.id}
                    ref={lead.id === cursorId ? cursorRef : undefined}
                    isCursor={lead.id === cursorId}
                    nowMs={chartNow.getTime()}
                    lead={lead}
                    onOpen={() => {
                      setCursorId(lead.id);
                      void openLead(lead);
                    }}
                    asignadoA={etiquetaDuena(lead)}
                    abiertoPor={abiertoPor(lead.id)}
                    abriendo={openingId === lead.id}
                  />
                ))}
              </div>
            )}
            {visibleLeads.length > shownCount && (
              <div className="mt-3 flex flex-col items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShownCount((n) => n + LEADS_PER_PAGE)}
                >
                  Mostrar {Math.min(LEADS_PER_PAGE, visibleLeads.length - shownCount)} más
                </Button>
                <p className="text-xs text-muted-foreground">
                  Mostrando {shownCount} de {visibleLeads.length}
                </p>
              </div>
            )}
          </>
        )}
      </main>

      {drawerLead && (
        <LeadDrawer
          // key: otra ficha (u otra reserva) empieza de cero sus avisos.
          key={`${drawerLead.id}:${drawerHold?.hold?.acquired_at ?? "sin-reserva"}`}
          lead={drawerLead}
          store={store}
          hold={drawerHold?.hold ?? null}
          holdOffsetMs={drawerHold?.offsetMs ?? 0}
          onClose={() => {
            setDrawerLead(null);
            setDrawerHold(null);
          }}
          onRefresh={load}
        />
      )}

      {blocked && (
        <LeadHoldModal
          hold={blocked.hold}
          timeZone={getFinanceStoreById(blocked.lead.store_id)?.timezone ?? "America/Costa_Rica"}
          offsetMs={blocked.offsetMs}
          freed={blocked.freed}
          canTakeOver={blocked.canTakeOver}
          busy={blocked.busy}
          onClose={() => setBlocked(null)}
          onExpire={() => void recheckBlocked()}
          onOpen={() => {
            setBlocked((b) => (b ? { ...b, busy: true } : b));
            void openLead(blocked.lead);
          }}
          onTakeOver={() => {
            setBlocked((b) => (b ? { ...b, busy: true } : b));
            void openLead(blocked.lead, true);
          }}
        />
      )}
    </div>
  );
}

// `nowMs` viene del reloj del tablero, NO de `Date.now()`.
//
// Eran DOS relojes en la misma tarjeta: la cola clasificaba contra `chartNow`
// y este badge contra la hora real de cada render. Un badge podia decir
// "Seguir hoy" en una tarjeta que la cola habia colocado como no vencida.
//
// Tres estados, con la MISMA regla que la cola (followupStateAt). Antes un
// recontacto vencido hace un mes salia en rojo "Seguir hoy" en una tarjeta que
// la cola ya no subia: la tarjeta le pedia urgencia a algo que el orden de la
// lista habia decidido que no la tenia. Ahora el rojo queda para lo que de
// verdad toca hoy, y lo viejo dice cuando vencio, en gris.
function FollowupBadge({ iso, nowMs }: { iso: string; nowMs: number }) {
  const estado = followupStateAt(iso, nowMs);
  const fmt = (opts: Intl.DateTimeFormatOptions) => {
    try {
      return new Date(iso).toLocaleString("es-CR", { timeZone: "America/Costa_Rica", ...opts });
    } catch {
      return iso;
    }
  };
  if (estado === "viejo") {
    return (
      <Badge variant="muted" className="shrink-0 gap-1" title="La cola ya no lo sube: venció hace más de una semana">
        <CalendarClock className="h-3 w-3" />
        Venció el {fmt({ day: "2-digit", month: "2-digit" })}
      </Badge>
    );
  }
  const when = fmt({ day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const vencido = estado === "vencido";
  return (
    <Badge variant={vencido ? "destructive" : "warning"} className="shrink-0 gap-1">
      <CalendarClock className="h-3 w-3" />
      {vencido ? "Seguir hoy" : "Seguir"} · {when}
    </Badge>
  );
}

const LeadCard = forwardRef(function LeadCard(
  {
    lead,
    onOpen,
    queuePosition,
    nowMs,
    isCursor = false,
    asignadoA = null,
    abiertoPor = null,
    abriendo = false,
  }: {
    lead: LeadRow;
    onOpen: () => void;
    queuePosition?: number;
    nowMs: number;
    isCursor?: boolean;
    /** Dueña del lead con el reparto encendido ("ti" o su nombre). */
    asignadoA?: string | null;
    /** Primer nombre de quien lo tiene abierto ahora (otra persona). */
    abiertoPor?: string | null;
    /** Pidiendo la reserva para abrirlo. */
    abriendo?: boolean;
  },
  ref: React.Ref<HTMLDivElement>
) {
  // La etiqueta muestra el SEGMENTO, que es lo que decide el orden de la cola
  // y lo que dicen los chips de arriba.
  //
  // Antes mostraba el board_stage y se contradecia con el filtro: un lead con
  // 22 mensajes salia en el chip "Enganchado" pero con la etiqueta "Frío",
  // porque `status = frio` lo pone el bot por INACTIVIDAD, no por cuantos
  // mensajes escribio. Son dos cosas distintas y la tarjeta mostraba la que no
  // explicaba por que estaba ahi.
  const meta = SEGMENT_META[lead.segment];
  const isNext = queuePosition === 1;
  return (
    // `tabIndex={-1}`: la tarjeta no entra en el orden de tabulacion (serian
    // 50 paradas antes de cualquier control), pero SI se puede enfocar por
    // codigo, que es como `j`/`k` mueven el cursor. Enfocar de verdad —y no
    // pintar un borde— es lo que hace que el navegador la traiga a la vista y
    // que un lector de pantalla lea la fila en la que se esta.
    <Card
      ref={ref}
      tabIndex={-1}
      aria-current={isCursor ? "true" : undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.currentTarget === e.target) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`outline-none transition-colors hover:border-primary/50 ${
        isNext ? "border-primary/70 bg-primary/5" : ""
      } ${isCursor ? "ring-2 ring-ring ring-offset-2 ring-offset-background" : ""}`}
    >
      <CardContent className="flex items-center gap-3 py-3">
        {queuePosition != null && (
          // Cuadrado: el ultimo `rounded-full` que quedaba fuera del badge de
          // estado. La pildora significa "estado" en este sistema, y un numero
          // de posicion no es un estado — mientras esto tambien fuera redondo,
          // la forma seguia sin querer decir nada.
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-xs font-semibold tabular-nums ${
              isNext ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
            }`}
            title={isNext ? "Siguiente en la cola" : `Posición ${queuePosition} en la cola`}
          >
            {queuePosition}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 max-w-full truncate font-medium">{lead.name || "Sin nombre"}</span>
            <Badge variant={SEGMENT_VARIANT[lead.segment]} className="shrink-0" title={meta.hint}>
              <IconoMeta emoji={meta.emoji} className="h-3 w-3" />
              {meta.label}
            </Badge>
            {lead.status_source === "manual" && (
              // Que marco la asesora, no solo que la hubo. En Seguimiento la
              // diferencia entre "No responde" y "Volver a llamar" decide si
              // se vuelve a marcar hoy o no.
              <Badge variant="outline" className="shrink-0">
                {getStatusDef(lead.status)?.label ?? "gestión manual"}
              </Badge>
            )}
            {lead.unread_count > 0 && (
              <Badge variant="info" className="shrink-0">
                {lead.unread_count} sin leer
              </Badge>
            )}
            {lead.has_order && (
              <Badge variant="success" className="shrink-0" title="Ya tiene pedido: fuera de la cola de venta">
                ya tiene pedido
              </Badge>
            )}
            {lead.next_followup_at && (
              <FollowupBadge iso={lead.next_followup_at} nowMs={nowMs} />
            )}
            {abiertoPor && (
              <Badge variant="muted" className="shrink-0" title={`Lo tiene abierto ${abiertoPor}`}>
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span className="sr-only">Abierto por </span>
                {abiertoPor}
              </Badge>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            <PhoneWithCopy phone={lead.phone} />
            {asignadoA && (
              <span className="truncate" title="Reparto automático de leads">
                · Asignado a {asignadoA}
              </span>
            )}
          </div>
          {/* Sin el `/70`: medido, el modificador daba 3,43:1 sobre el fondo
              —falla AA— y esta es la frase que explica POR QUE el lead esta en
              la cola. El gris secundario pleno da 6,04:1 y ya marca la
              jerarquia por si solo (La Regla de la Etiqueta Gris). */}
          {lead.auto_reason && (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{lead.auto_reason}</p>
          )}
          {lead.board_stage === "carrito" && lead.cart_summary && (
            <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              {lead.shopify_cart_open && (
                <Badge variant="outline" className="shrink-0 text-[11px]">
                  Shopify {lead.shopify_draft_cart_count || 1}
                </Badge>
              )}
              <span className="truncate">{lead.cart_summary}</span>
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground" title="Fecha del último mensaje">
            {fmtDateTime(lead.last_interaction_at)}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={onOpen}
            disabled={abriendo}
            aria-label={`Ver chat de ${lead.name || "este lead"}`}
          >
            <MessageSquare className="h-4 w-4 sm:mr-1.5" aria-hidden="true" />
            <span className="hidden sm:inline">{abriendo ? "Abriendo…" : "Ver chat"}</span>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
});

function LeadDrawer({
  lead,
  store,
  hold,
  holdOffsetMs,
  onClose,
  onRefresh,
}: {
  lead: LeadRow;
  store: string;
  /** Reserva propia (lib/lead-holds.ts); null si se abrio sin reserva. */
  hold: LeadHold | null;
  holdOffsetMs: number;
  onClose: () => void;
  onRefresh: () => void;
}) {
  // Donde se crea el pedido abierto: Shopify o iComfly (Shopify se suspende el
  // 28/10/2026). null: el panel esta cerrado.
  const [pedidoEn, setPedidoEn] = useState<"shopify" | "icomfly" | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  // Historial de entrega del cliente (regla de Gestion). Lo trae el panel del
  // cliente con sus pedidos, en la misma llamada; "Crear pedido" lo usa para
  // avisar si el cliente devuelve seguido.
  const [historialEntregas, setHistorialEntregas] = useState<ClienteHistorial | null>(null);
  // Y cómo le fue en otras tiendas de la red de iComfly (lib/icomfly-huella.ts).
  const [huellaRed, setHuellaRed] = useState<HuellaRed | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);


  /**
   * Esta ficha tapa la pantalla entera: es un dialogo, y tenia que comportarse
   * como uno. No lo hacia.
   *
   * Sin `Escape`, sin retorno de foco y sin trampa: con el teclado se podia
   * tabular FUERA de la ficha hacia el tablero vivo que quedaba debajo de un
   * fondo opaco, y operar controles invisibles. Cerrar haciendo clic en el
   * fondo no tenia equivalente por teclado: no habia forma de salir.
   *
   * `capture: true` para que `Escape` se atienda aqui y no en el manejador del
   * tablero de atras.
   */
  useEffect(() => {
    const focoAnterior = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const seleccionables = () => {
      const panel = panelRef.current;
      if (!panel) return [] as HTMLElement[];
      return Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
        // `offsetParent === null` descarta lo que esta oculto, como el panel
        // de "Crear pedido" cuando no se ha abierto.
      ).filter((el) => el.offsetParent !== null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const lista = seleccionables();
      if (!lista.length) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const primero = lista[0];
      const ultimo = lista[lista.length - 1];
      const activo = document.activeElement as HTMLElement | null;
      if (!panel.contains(activo)) {
        e.preventDefault();
        (e.shiftKey ? ultimo : primero).focus();
      } else if (!e.shiftKey && activo === ultimo) {
        e.preventDefault();
        primero.focus();
      } else if (e.shiftKey && (activo === primero || activo === panel)) {
        e.preventDefault();
        ultimo.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      // Devolver el foco de donde vino. Si la tarjeta ya no existe —el lead
      // gestionado suele salir de Hoy— el tablero lo recoloca en su cursor.
      focoAnterior?.focus?.();
    };
  }, [onClose]);

  // El drawer opera SIEMPRE con la tienda del propio lead, no con la del
  // selector del tablero. Si al cambiar de tienda el tablero alcanza a mostrar
  // un lead de la tienda anterior (carrera de re-carga), los paneles (chat,
  // pedidos, carritos, crear pedido) usaban el store equivocado: los endpoints
  // filtran el lead por (store_id, id) y devolvian 404 ("lead no encontrado"),
  // y peor aun, "Crear pedido" habria escrito el pedido en la otra tienda.
  const leadStore = getFinanceStoreById(lead.store_id)?.code ?? store;
  const timeZone = getFinanceStoreById(lead.store_id)?.timezone ?? "America/Costa_Rica";
  const reserva = useLeadHoldInDrawer(lead.id, leadStore, hold, holdOffsetMs);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[rgb(15_15_30/0.36)] dark:bg-black/60" onClick={onClose}>
      {/* Drawer SIEMPRE ancho: columna izquierda solo chat, derecha el panel
          del cliente. "Crear pedido" se superpone sobre la derecha y al
          terminar vuelve al panel. */}
      {/* 70rem = dos columnas del ancho que tenia el chat (~35rem cada una).
          Mitad y mitad: ninguna necesita mas espacio que la otra. */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Ficha de ${lead.name || lead.phone}`}
        tabIndex={-1}
        className="flex h-full w-full max-w-[70rem] flex-col border-l border-border bg-card shadow-xl outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-border p-4">
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 break-words font-medium leading-snug">{lead.name || "Sin nombre"}</p>
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <PhoneWithCopy phone={lead.phone} />
              {/* Tasa de entrega del cliente, arriba y siempre a la vista: en la
                  columna del cliente pasaba desapercibida (y en teléfono queda
                  debajo del chat). Un cliente nuevo también lo dice. */}
              {historialEntregas && (
                <span className="inline-flex items-center gap-1.5">
                  <ClienteHistorialChip historial={historialEntregas} delCliente className="mt-0 inline-block" />
                  {historialEntregas.tasa != null && (
                    // En teléfono no cabe junto a los botones: el chip ya dice
                    // cuántos recibió y el detalle trae el porcentaje.
                    <span className="hidden whitespace-nowrap tabular-nums sm:inline">
                      · {historialEntregas.tasa.toLocaleString("es")} % de entrega
                    </span>
                  )}
                </span>
              )}
              <HuellaRedLinea huella={huellaRed} corta />
              {reserva.hold && reserva.fase === "mia" && (
                <span className="inline-flex items-center gap-1" title="Mientras la tengas, otra asesora no puede abrir este lead">
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  <span className="tabular-nums">{heldByMeText(reserva.hold, timeZone)}</span>
                </span>
              )}
            </div>
          </div>
          <CallButton leadId={lead.id} store={leadStore} />
          {/* Visible desde el 26/10/2026: el conector de iComfly ya crea
              pedidos visibles ("Manual #…"). Salvo en las tiendas de
              TIENDAS_SIN_CREAR_EN_ICOMFLY, cuyo conector todavia los deja
              ocultos. El interruptor general vive en el servidor
              (CREAR_EN_ICOMFLY_APAGADO, ver la ruta del pedido). */}
          {creaEnIcomfly(leadStore) && (
            <Button
              size="sm"
              variant={pedidoEn === "icomfly" ? "outline" : "default"}
              onClick={() => setPedidoEn((v) => (v === "icomfly" ? null : "icomfly"))}
            >
              <ShoppingCart className="mr-1.5 h-4 w-4 sm:mr-2" aria-hidden="true" />
              {pedidoEn === "icomfly" ? (
                "Ocultar pedido"
              ) : (
                <>
                  <span className="sm:hidden">Crear</span>
                  <span className="hidden sm:inline">Crear en iComfly</span>
                </>
              )}
            </Button>
          )}
          {/* 24x24 reales y con anillo de foco: es la unica salida de un
              dialogo que tapa la pantalla. 20px sin anillo la dejaba fuera del
              minimo tactil y muda por teclado. */}
          <button
            onClick={onClose}
            className="flex h-6 w-6 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            aria-label="Cerrar la ficha (Esc)"
            title="Cerrar (Esc)"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {reserva.fase !== "mia" && reserva.fase !== "sin" && (
          // Aviso que no bloquea: la ficha se sigue usando. Si otra persona ya
          // lo abrio, el servidor rechaza los cambios (409) y aqui se explica.
          <div role="status" className="border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">
            {reserva.fase === "perdida" && reserva.otra
              ? holdLostText(reserva.otra, timeZone)
              : `${HOLD_EXPIRED_TEXT}. Puedes seguir trabajando; para reservarlo de nuevo, ciérralo y ábrelo otra vez.`}
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Columna izquierda: SOLO el chat + composer */}
          <div className="flex min-h-0 flex-col md:w-1/2 md:border-r md:border-border">
            <LeadChatPanel
              lead={{
                id: lead.id,
                name: lead.name,
                phone: lead.phone,
                labels: lead.labels,
                hasConversation: Boolean(lead.crm_conversation_id),
              }}
              store={leadStore}
              fromLeads
              onActivity={() => {
                setHistoryKey((k) => k + 1);
              }}
            />
          </div>

          {/* Columna derecha: historial del cliente. "Crear pedido" se
              superpone encima y al crearse vuelve solo al panel. */}
          <div className="relative min-h-0 flex-1 border-t border-border md:border-t-0">
            <CustomerPanel
              leadId={lead.id}
              store={leadStore}
              historyKey={historyKey}
              onGestionDone={() => {
                onRefresh();
                setHistoryKey((k) => k + 1);
              }}
              onHistorial={setHistorialEntregas}
              onHuella={setHuellaRed}
            />
            {pedidoEn && (
              <div className="absolute inset-0 z-10 overflow-y-auto bg-card">
                <CreateOrderPanel
                  // key: al cambiar de Shopify a iComfly el formulario empieza de cero.
                  key={`${leadStore}:${lead.id}:${pedidoEn}`}
                  lead={{ id: lead.id, name: lead.name, phone: lead.phone }}
                  store={leadStore}
                  destino={pedidoEn}
                  historialEntregas={historialEntregas}
                  huellaRed={huellaRed}
                  onCreated={() => {
                    onRefresh();
                    setHistoryKey((k) => k + 1);
                    // Pedido creado: volver al historial, que ya lo incluye. El
                    // de iComfly se queda abierto: muestra el numero que
                    // devolvio iComfly (al historial llega con la sincronizacion).
                    if (pedidoEn !== "icomfly") setPedidoEn(null);
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
