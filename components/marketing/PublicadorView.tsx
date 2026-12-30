"use client";
// Marketing › Publicar (15/12/2026): crea anuncios en Meta a partir de los
// videos e imágenes de una carpeta de Drive. Un anuncio por archivo, todo EN
// PAUSA; activar es otro clic. La pantalla nunca decide nada sola: cada paso
// lo pide la persona y el servidor vuelve a comprobarlo todo
// (app/api/marketing/publicador/route.ts).
//
// Desde el 30/12/2026 los lotes los avanza el servidor (cron
// marketing-publicador): esta pantalla solo muestra cómo van, leyendo la base
// cada pocos segundos, y se puede cerrar. También se ven aquí los lotes que
// deja en la cola el conector MCP.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { palabrasDeBusqueda } from "@/lib/drive";
import {
  avisoDeVolumen,
  etiquetaWhatsapp,
  marcarPublicados,
  opcionesDeWhatsapp,
  presupuestoDeTexto,
  presupuestoEnTexto,
  problemaDePresupuesto,
  TEXTOS_MAX,
  USO_ALTO,
  USO_FRENAR,
  whatsappPorOmision,
  type AccesoMeta,
  type CupoCuenta,
  type VolumenPagina,
} from "@/lib/marketing-publicador";
import { marketingStoreInfo } from "@/lib/marketing-stores";
import { useMarketingStore } from "./MarketingStoreContext";
import s from "./publicador.module.css";

/* ------------------------------------------------------------------ Tipos */

interface Creativo {
  id: string;
  nombre: string;
  nombreAnuncio: string;
  tipo: "video" | "imagen";
  bytes: number | null;
  ancho: number | null;
  alto: number | null;
  duracionMs: number | null;
  proporcion: string | null;
  modificado: string | null;
  problemas: string[];
  publicado: { veces: number; ultimo: { fecha: string; anuncio: string; conjunto: string } } | null;
}
interface Cuenta {
  id: string;
  nombre: string;
  activa: boolean;
  moneda: string | null;
  /** El presupuesto diario más bajo que acepta Meta en la cuenta (unidad mínima), si lo dijo. */
  presupuestoMinimo: number | null;
}
interface Estado {
  drive: { listo: boolean; correo: string | null; motivo: string | null };
  meta: {
    listo: boolean;
    motivo: string | null;
    permiso: string;
    /** Variables de los tokens sin permiso para crear anuncios (nombres, nunca valores). */
    sinPermiso?: string[];
    /** Variables que le faltan a un segundo token a medias. */
    incompleto?: string[];
    cuentas: Cuenta[];
  };
  tabla: boolean;
  limites: { lote: number; porConjunto: number };
}
interface Campana {
  id: string;
  nombre: string;
  estado: string;
  cbo: boolean;
}
interface Conjunto {
  id: string;
  nombre: string;
  estado: string;
  destino: string;
  /** El número de WhatsApp al que llegan los chats (solo dígitos), si Meta lo dice. */
  whatsapp: string | null;
  /** Presupuesto diario propio (ABO), en la unidad mínima de la moneda. */
  presupuesto?: number | null;
  /** Usa un presupuesto total: no sirve de base para uno nuevo con presupuesto diario. */
  presupuestoTotal?: boolean;
}
interface Plantilla {
  tipo: "video" | "imagen";
  destino: "whatsapp" | "web" | "otro";
  enlace: string | null;
  boton: { type: string } | null;
  cuerpos: string[];
  titulos: string[];
  descripciones: string[];
  /** Opciones que la plantilla trae de más (Meta admite `TEXTOS_MAX` de cada tipo) y no se copian. */
  textosDeMas?: { cuerpos: number; titulos: number; descripciones: number } | null;
  miniatura: string | null;
}
/** La página y el Instagram con los que sale el anuncio (los de la plantilla). */
interface Identidad {
  pagina: { id: string; nombre: string | null };
  instagram: { id: string; usuario: string | null } | null;
  /** Si el usuario del sistema de Kairo puede anunciar con esa página. */
  acceso: "si" | "no" | "desconocido";
  /** Solo sin acceso: con qué usuario entra Kairo a Meta y qué le falta. */
  diagnostico?: {
    usuario: { id: string; nombre: string | null } | null;
    paginas: string[] | null;
    sinTareaDeAnuncios: boolean;
    faltan: string[] | null;
    variable: string;
  };
}
interface Anuncio {
  id: string;
  nombre: string;
  estado: string;
  conjuntoId: string;
  plantilla: Plantilla | null;
  motivo: string | null;
  identidad: Identidad | null;
}
interface Publicacion {
  id: number;
  lote: string;
  cuenta: string;
  campana: { id: string; nombre: string };
  /** `origen`: el conjunto del que se copió uno nuevo. Sin `id`, el servidor todavía no lo creó. */
  conjunto: { id: string | null; nombre: string; nuevo: boolean; origen: string | null };
  archivo: { id: string; nombre: string; tipo: "video" | "imagen" };
  anuncio: string;
  adId: string | null;
  estado: "pendiente" | "subiendo" | "procesando" | "creado" | "activo" | "error" | "cancelado";
  avance: number | null;
  error: string | null;
  conCreativo: boolean;
  /** Lo avanza el servidor. */
  enCola: boolean;
  enMeta: { clave: string; etiqueta: string; motivo: string | null } | null;
  creadoPor: string;
  creado: string;
  activacion?: string | null;
}
/** Lo que vale para todo un lote. */
interface InfoLote {
  lote: string;
  cuenta: string;
  /** La cuenta está en pausa hasta esa hora de este reloj: por el límite de Meta o porque pide autenticarla. */
  pausa: { motivo: "limite" | "autenticar"; hasta: number } | null;
  avisos: string[];
  minutosMinimos: number;
}
type Progreso = { publicaciones: Publicacion[]; lotes: Array<Omit<InfoLote, "pausa"> & { pausa: { motivo: "limite" | "autenticar"; espera: number } | null }> };
/** Cada cuánto se vuelve a leer la base mientras el servidor trabaja un lote. */
const SONDEO_MS = 5000;
/** Un lote más largo que esto llega plegado: primero el resumen y lo que pide atención. */
const FILAS_A_LA_VISTA = 20;
type Modo = "conjunto_nuevo" | "conjunto";

const ETIQUETA_ESTADO: Record<Publicacion["estado"], string> = {
  pendiente: "En cola",
  subiendo: "Subiendo a Meta",
  procesando: "Meta procesa el video",
  creado: "Creado en pausa",
  activo: "Activado",
  error: "Con error",
  cancelado: "Descartado",
};

/** Cómo llama Ads Manager a cada botón. Uno que no está aquí se muestra tal como viene. */
const BOTON: Record<string, string> = {
  WHATSAPP_MESSAGE: "Enviar mensaje de WhatsApp",
  SEE_DETAILS: "Ver detalles",
  LEARN_MORE: "Más información",
  SHOP_NOW: "Comprar",
  ORDER_NOW: "Pedir ahora",
  BUY_NOW: "Comprar ahora",
  GET_OFFER: "Obtener oferta",
  SIGN_UP: "Registrarte",
  CONTACT_US: "Contactarnos",
  MESSAGE_PAGE: "Enviar mensaje",
};

const duracion = (ms: number | null) => {
  if (ms == null) return null;
  const seg = Math.round(ms / 1000);
  return `${Math.floor(seg / 60)}:${String(seg % 60).padStart(2, "0")}`;
};
const peso = (bytes: number | null) => (bytes == null ? null : bytes >= 1048576 ? `${Math.round(bytes / 1048576)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const espera = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ddmm = (zona: string) => {
  const partes = new Intl.DateTimeFormat("es-CR", { timeZone: zona, day: "2-digit", month: "2-digit" }).formatToParts(new Date());
  return `${partes.find((p) => p.type === "day")?.value ?? ""}${partes.find((p) => p.type === "month")?.value ?? ""}`;
};
/* -------------------------------------------------------------- Progreso */

const sinTerminar = (p: Publicacion) => p.estado === "pendiente" || p.estado === "subiendo" || p.estado === "procesando";

interface ResumenLote {
  total: number;
  listos: number;
  enCurso: number;
  enCola: number;
  errores: number;
  /** Sin terminar y fuera de la cola del servidor (de antes de que existiera): piden «Continuar». */
  detenidos: number;
}

/** Cómo va el lote. */
function resumirLote(lote: Publicacion[]): ResumenLote {
  const r: ResumenLote = { total: 0, listos: 0, enCurso: 0, enCola: 0, errores: 0, detenidos: 0 };
  for (const p of lote) {
    if (p.estado === "cancelado") continue;
    r.total += 1;
    if (p.estado === "creado" || p.estado === "activo") r.listos += 1;
    else if (p.estado === "error") r.errores += 1;
    else if (!p.enCola) r.detenidos += 1;
    else if (p.estado === "pendiente") r.enCola += 1;
    else r.enCurso += 1;
  }
  return r;
}

const PARTES_RESUMEN: Array<[keyof ResumenLote, string, string]> = [
  ["enCurso", "en curso", "en curso"],
  ["enCola", "en cola", "en cola"],
  ["detenidos", "detenido", "detenidos"],
  ["errores", "con error", "con error"],
];

/** "4 de 13 creados · 2 en curso · 6 en cola · 1 con error". */
function textoResumen(r: ResumenLote): string {
  return [`${r.listos} de ${r.total} ${r.total === 1 ? "creado" : "creados"}`, ...PARTES_RESUMEN.filter(([k]) => r[k] > 0).map(([k, uno, varios]) => `${r[k]} ${r[k] === 1 ? uno : varios}`)].join(" · ");
}

/** La barra del lote: lo listo crece desde la izquierda; lo detenido y los errores se juntan a la derecha. */
function BarraLote({ r, chica = false }: { r: ResumenLote; chica?: boolean }) {
  const ancho = (n: number) => `${(n / Math.max(1, r.total)) * 100}%`;
  return (
    <span
      className={s.barraLote}
      data-chica={chica || undefined}
      {...(chica
        ? { "aria-hidden": true }
        : { role: "progressbar", "aria-label": "Avance del lote", "aria-valuemin": 0, "aria-valuemax": r.total, "aria-valuenow": r.listos, "aria-valuetext": textoResumen(r) })}
    >
      <span data-parte="listos" style={{ width: ancho(r.listos) }} />
      <span data-parte="curso" style={{ width: ancho(r.enCurso) }} />
      <span data-parte="cola" />
      <span data-parte="detenido" style={{ width: ancho(r.detenidos) }} />
      <span data-parte="error" style={{ width: ancho(r.errores) }} />
    </span>
  );
}

/**
 * Las etapas de un anuncio (subir, que Meta procese el video, crear) como
 * tramos: lo hecho lleno, lo que corre a medias o animado, lo que falta vacío.
 */
function Etapas({ p, quieto }: { p: Publicacion; quieto: boolean }) {
  const despues = (...estados: Publicacion["estado"][]) => estados.includes(p.estado);
  const etapas: Array<{ nombre: string; lleno: number | "andando" }> = [
    { nombre: "Subir a Meta", lleno: p.estado === "subiendo" ? (p.avance ?? (quieto ? 0 : "andando")) : despues("procesando", "creado", "activo") ? 1 : 0 },
    ...(p.archivo.tipo === "video"
      ? [{ nombre: "Meta procesa el video", lleno: p.estado === "procesando" ? (quieto ? 0 : ("andando" as const)) : despues("creado", "activo") ? 1 : 0 }]
      : []),
    { nombre: "Crear en pausa", lleno: despues("creado", "activo") ? 1 : 0 },
  ];
  return (
    <span className={s.etapas} aria-hidden="true">
      {etapas.map((e) => (
        <span
          key={e.nombre}
          className={s.etapa}
          title={e.nombre}
          data-andando={e.lleno === "andando" || undefined}
          style={{ "--lleno": e.lleno === "andando" ? 0 : e.lleno } as React.CSSProperties}
        />
      ))}
    </span>
  );
}

/** "@mireva_honduras", o qué pasa si la plantilla no lleva una cuenta de Instagram propia. */
const textoInstagram = (i: Identidad) =>
  !i.instagram ? "Sin cuenta propia (en Instagram sale con la página)" : i.instagram.usuario ? `@${i.instagram.usuario}` : `ID ${i.instagram.id}`;

/** "8 s", "1 min 05 s": cuánto lleva algo, sin prometer cuánto falta. */
/** «2:05» para una cuenta atrás. */
const restante = (ms: number) => {
  const seg = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seg / 60)}:${String(seg % 60).padStart(2, "0")}`;
};
/** Cuántas pausas seguidas por el límite de Meta se esperan al armar un lote o al activar. */
const PAUSAS_MAX = 6;

/** El cupo de Meta de una cuenta tal como lo ve la pantalla: con horas de este reloj, no segundos. */
interface CupoVisto {
  uso: number | null;
  /** Hasta cuándo Meta pidió no enviarle nada (null: no está frenada). */
  hasta: number | null;
  /** Cuándo vuelve a cero el uso de la cuenta, si Meta lo dijo. */
  renueva: number | null;
  acceso: AccesoMeta | null;
  /** Cuándo llegó el dato. */
  visto: number;
}
/** Cuánto sirve lo leído de Meta para elegir destino (campañas, conjuntos, anuncios). */
const LEIDO_MS = 5 * 60_000;

const transcurrido = (desde: number, ahora: number) => {
  const seg = Math.max(0, Math.floor((ahora - desde) / 1000));
  return seg < 60 ? `${seg} s` : `${Math.floor(seg / 60)} min ${String(seg % 60).padStart(2, "0")} s`;
};

/** Si un elemento está en pantalla: el aviso fijo de abajo solo aparece cuando el progreso no se ve. */
function useEnPantalla() {
  const [visible, setVisible] = useState(true);
  const nodo = useRef<HTMLElement | null>(null);
  const observador = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    observador.current?.disconnect();
    observador.current = null;
    nodo.current = el;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    observador.current = new IntersectionObserver(([e]) => setVisible(e.isIntersecting));
    observador.current.observe(el);
  }, []);
  return { ref, visible, nodo };
}

/** Lo ya cargado más lo que trajo una búsqueda en Drive: sin repetir (gana lo nuevo) y por nombre. */
const sumarCreativos = (actual: Creativo[] | null, nuevos: Creativo[]): Creativo[] | null => {
  if (!actual) return actual;
  const porId = new Map(actual.map((c) => [c.id, c]));
  for (const c of nuevos) porId.set(c.id, c);
  return Array.from(porId.values()).sort((a, b) => a.nombre.localeCompare(b.nombre, "es", { numeric: true }));
};

/* ------------------------------------------------------------- Componente */

export function PublicadorView() {
  const store = useMarketingStore();
  const zona = marketingStoreInfo(store).timezone;
  const fecha = useMemo(() => new Intl.DateTimeFormat("es-CR", { timeZone: zona, day: "2-digit", month: "2-digit", hour: "numeric", minute: "2-digit" }), [zona]);
  const dia = useMemo(() => new Intl.DateTimeFormat("es-CR", { timeZone: zona, day: "2-digit", month: "2-digit" }), [zona]);

  /**
   * El cupo de Meta de cada cuenta: llega en cada respuesta de la ruta (las
   * cabeceras de uso de Meta) y dice si se puede seguir, si conviene ir despacio
   * o cuánto falta para que Meta suelte la cuenta.
   */
  const [cupos, setCupos] = useState<Record<string, CupoVisto>>({});
  const cuposRef = useRef<Record<string, CupoVisto>>({});
  const recibirCupo = useCallback((lista: unknown) => {
    if (!Array.isArray(lista) || !lista.length) return;
    const ahora = Date.now();
    const nuevos = { ...cuposRef.current };
    for (const c of lista as CupoCuenta[]) {
      if (!c || typeof c.cuenta !== "string") continue;
      nuevos[c.cuenta] = {
        uso: typeof c.uso === "number" ? c.uso : null,
        hasta: typeof c.espera === "number" && c.espera > 0 ? ahora + c.espera * 1000 : null,
        renueva: typeof c.reinicio === "number" && c.reinicio > 0 ? ahora + c.reinicio * 1000 : null,
        acceso: c.acceso ?? nuevos[c.cuenta]?.acceso ?? null,
        visto: ahora,
      };
    }
    cuposRef.current = nuevos;
    setCupos(nuevos);
  }, []);
  useEffect(() => {
    cuposRef.current = {};
    setCupos({});
  }, [store]);

  const api = useCallback(
    async <T,>(consulta: string, cuerpo?: Record<string, unknown>): Promise<{ ok: true; datos: T } | { ok: false; error: string; status: number; espera?: number }> => {
      try {
        const res = await fetch(`/api/marketing/publicador${consulta}${consulta.includes("?") ? "&" : "?"}store=${encodeURIComponent(store)}`, {
          method: cuerpo ? "POST" : "GET",
          cache: "no-store",
          ...(cuerpo ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...cuerpo, store }) } : {}),
        });
        const json = await res.json().catch(() => ({}));
        recibirCupo(json?.cupo);
        if (!res.ok)
          return {
            ok: false,
            error: typeof json.error === "string" ? json.error : "No se pudo completar.",
            status: res.status,
            // Con el límite de Meta, los segundos que hay que esperar.
            ...(typeof json.espera === "number" && json.espera > 0 ? { espera: json.espera } : {}),
          };
        return { ok: true, datos: json as T };
      } catch {
        return { ok: false, error: "Sin conexión con Kairo. Vuelve a intentarlo.", status: 0 };
      }
    },
    [store, recibirCupo],
  );

  /* Estado general */
  const [estado, setEstado] = useState<Estado | null>(null);
  const [sinAcceso, setSinAcceso] = useState("");
  useEffect(() => {
    let vivo = true;
    setEstado(null);
    setSinAcceso("");
    api<Estado>("").then((r) => {
      if (!vivo) return;
      if (r.ok) setEstado(r.datos);
      else setSinAcceso(r.error);
    });
    return () => {
      vivo = false;
    };
  }, [api]);

  /* Carpeta */
  const claveCarpeta = `kairo.publicador.carpeta.${store}`;
  const [enlace, setEnlace] = useState("");
  const [creativos, setCreativos] = useState<Creativo[] | null>(null);
  const [carpetaError, setCarpetaError] = useState("");
  const [cargandoCarpeta, setCargandoCarpeta] = useState(false);
  const [incompleta, setIncompleta] = useState(false);
  // La carpeta abierta: su enlace y una marca nueva en cada apertura, para
  // repetir las búsquedas en Drive al pulsar "Actualizar".
  const [abierta, setAbierta] = useState<{ enlace: string; vez: number } | null>(null);
  // Sube en cada apertura y al cambiar de tienda: una respuesta de Drive que
  // llega después se descarta en vez de mezclarse con otra carpeta.
  const generacion = useRef(0);
  // Búsquedas en Drive ya hechas en esta carpeta → si quedaron incompletas.
  const yaBuscadas = useRef(new Map<string, boolean>());
  const abrirCarpeta = useCallback(
    async (valor: string) => {
      if (!valor.trim()) return;
      const mia = ++generacion.current;
      setCargandoCarpeta(true);
      setCarpetaError("");
      const r = await api<{ creativos: Creativo[]; incompleta: boolean }>(`/carpeta?enlace=${encodeURIComponent(valor.trim())}`);
      if (mia !== generacion.current) return;
      setCargandoCarpeta(false);
      if (!r.ok) {
        setCarpetaError(r.error);
        return;
      }
      yaBuscadas.current.clear();
      setCreativos(r.datos.creativos);
      setIncompleta(r.datos.incompleta);
      setAbierta({ enlace: valor.trim(), vez: mia });
      setElegidos([]);
      try {
        window.localStorage.setItem(claveCarpeta, valor.trim());
      } catch {
        // Sin almacenamiento local: solo no se recuerda la carpeta.
      }
    },
    [api, claveCarpeta],
  );
  useEffect(() => {
    try {
      const guardada = window.localStorage.getItem(claveCarpeta) ?? "";
      setEnlace(guardada);
    } catch {
      setEnlace("");
    }
    generacion.current += 1;
    setCargandoCarpeta(false);
    setCreativos(null);
    setIncompleta(false);
    setAbierta(null);
  }, [claveCarpeta]);

  /* Lo publicado: el lote de esta pantalla y lo reciente de la tienda. */
  const [lote, setLote] = useState<Publicacion[]>([]);
  const [recientes, setRecientes] = useState<Publicacion[] | null>(null);
  // La carpeta se lee al abrirla y no se vuelve a leer sola: lo publicado
  // desde aquí después se marca con lo que la pantalla ya sabe.
  const conPublicados = useMemo(
    () => marcarPublicados(creativos ?? [], [...(recientes ?? []), ...lote]),
    [creativos, recientes, lote],
  );

  /* Cuadrícula */
  const [busqueda, setBusqueda] = useState("");
  const [tipo, setTipo] = useState<"todos" | "video" | "imagen">("todos");
  const [soloNuevos, setSoloNuevos] = useState(false);
  const [orden, setOrden] = useState<"nombre" | "reciente">("nombre");
  const [elegidos, setElegidos] = useState<string[]>([]);
  const [viendo, setViendo] = useState<Creativo | null>(null);
  const palabras = useMemo(() => palabrasDeBusqueda(busqueda), [busqueda]);
  const visibles = useMemo(() => {
    const filtrados = conPublicados.filter(
      (c) =>
        (tipo === "todos" || c.tipo === tipo) &&
        (!soloNuevos || !c.publicado) &&
        palabras.every((p) => c.nombre.toLowerCase().includes(p)),
    );
    return orden === "reciente" ? [...filtrados].sort((a, b) => (b.modificado ?? "").localeCompare(a.modificado ?? "")) : filtrados;
  }, [conPublicados, palabras, tipo, soloNuevos, orden]);

  // Una carpeta de más de 1.000 archivos llega con los primeros 1.000 por
  // nombre. El filtro, el tipo y "Más recientes" se piden entonces a Drive
  // sobre la carpeta entera, y lo que llega se suma a lo ya cargado.
  const [buscandoEnDrive, setBuscandoEnDrive] = useState(false);
  const [busquedaIncompleta, setBusquedaIncompleta] = useState(false);
  const [busquedaError, setBusquedaError] = useState("");
  const consultaDrive =
    incompleta && abierta && (palabras.length > 0 || tipo !== "todos" || orden === "reciente")
      ? new URLSearchParams({ buscar: palabras.join(" "), tipo, orden }).toString()
      : "";
  useEffect(() => {
    setBusquedaError("");
    if (!consultaDrive || !abierta) {
      setBuscandoEnDrive(false);
      setBusquedaIncompleta(false);
      return;
    }
    const hecha = yaBuscadas.current.get(consultaDrive);
    if (hecha !== undefined) {
      setBuscandoEnDrive(false);
      setBusquedaIncompleta(hecha);
      return;
    }
    const mia = generacion.current;
    let vigente = true;
    setBuscandoEnDrive(true);
    // Espera a que se deje de escribir antes de preguntar a Drive.
    const pausa = window.setTimeout(async () => {
      const r = await api<{ creativos: Creativo[]; incompleta: boolean }>(`/carpeta?enlace=${encodeURIComponent(abierta.enlace)}&${consultaDrive}`);
      if (!vigente || mia !== generacion.current) return;
      setBuscandoEnDrive(false);
      if (!r.ok) {
        setBusquedaError(r.error);
        return;
      }
      yaBuscadas.current.set(consultaDrive, r.datos.incompleta);
      setBusquedaIncompleta(r.datos.incompleta);
      setCreativos((actual) => sumarCreativos(actual, r.datos.creativos));
    }, 400);
    return () => {
      vigente = false;
      window.clearTimeout(pausa);
    };
  }, [consultaDrive, abierta, api]);
  const tope = estado?.limites.lote ?? 20;
  const alternar = (c: Creativo) => {
    if (c.problemas.length) return;
    setElegidos((actual) => (actual.includes(c.id) ? actual.filter((id) => id !== c.id) : actual.length >= tope ? actual : [...actual, c.id]));
  };
  const seleccion = useMemo(() => elegidos.map((id) => (creativos ?? []).find((c) => c.id === id)).filter((c): c is Creativo => Boolean(c)), [elegidos, creativos]);

  /**
   * Hasta cuándo pidió Meta no enviarle nada (límite de solicitudes de la cuenta).
   * Vale para lo que pide esta pantalla (armar un lote, activar, leer el
   * destino): espera y sigue sola al terminar. Los lotes en la cola llevan su
   * propia pausa, la del servidor.
   */
  const pausaRef = useRef(0);
  const [pausaHasta, setPausaHasta] = useState<number | null>(null);
  const pausarPor = useCallback((segundos: number) => {
    const hasta = Date.now() + segundos * 1000;
    if (hasta <= pausaRef.current) return;
    pausaRef.current = hasta;
    setPausaHasta(hasta);
  }, []);

  /**
   * Campañas, conjuntos y anuncios ya leídos, por unos minutos: volver a una
   * campaña ya vista no gasta cupo de Meta. Durante una pausa de Meta no se le
   * pide nada: la lectura vuelve con lo que falta esperar.
   */
  const leidos = useRef(new Map<string, { datos: unknown; hasta: number }>());
  const leerDestino = useCallback(
    async <T,>(consulta: string): Promise<{ ok: true; datos: T } | { ok: false; error: string; status: number; espera?: number }> => {
      const clave = `${store}${consulta}`;
      const guardado = leidos.current.get(clave);
      if (guardado && guardado.hasta > Date.now()) return { ok: true, datos: guardado.datos as T };
      const falta = pausaRef.current - Date.now();
      if (falta > 0) return { ok: false, error: "", status: 429, espera: Math.ceil(falta / 1000) };
      const r = await api<T>(consulta);
      if (r.ok) leidos.current.set(clave, { datos: r.datos, hasta: Date.now() + LEIDO_MS });
      return r;
    },
    [api, store],
  );
  const olvidarLeido = (consulta: string) => leidos.current.delete(`${store}${consulta}`);

  /* Destino */
  const cuentas = useMemo(() => (estado?.meta.cuentas ?? []).filter((c) => c.activa), [estado]);
  const [cuenta, setCuenta] = useState("");
  const [modo, setModo] = useState<Modo>("conjunto_nuevo");
  const [campanas, setCampanas] = useState<Campana[] | null>(null);
  const [campana, setCampana] = useState("");
  const [conjuntosLeidos, setConjuntosLeidos] = useState<Conjunto[] | null>(null);
  const [conjunto, setConjunto] = useState("");
  const [anuncios, setAnuncios] = useState<Anuncio[] | null>(null);
  const [plantillaId, setPlantillaId] = useState("");
  const [nombreConjunto, setNombreConjunto] = useState("");
  const [destinoError, setDestinoError] = useState("");
  /** Sube con «Reintentar» para volver a leer de Meta solo lo que no llegó. */
  const [intento, setIntento] = useState({ campanas: 0, conjuntos: 0, anuncios: 0 });
  /** Una lectura del destino quedó esperando la pausa de Meta: se repite sola al terminar. */
  const [destinoEnEspera, setDestinoEnEspera] = useState(false);
  const falloDeDestino = useCallback(
    (r: { error: string; espera?: number }) => {
      if (!r.espera) return setDestinoError(r.error);
      pausarPor(r.espera);
      setDestinoEnEspera(true);
    },
    [pausarPor],
  );

  useEffect(() => {
    if (cuentas.length && !cuentas.some((c) => c.id === cuenta)) setCuenta(cuentas[0].id);
  }, [cuentas, cuenta]);
  useEffect(() => {
    setCampanas(null);
    setCampana("");
    setDestinoError("");
    if (!cuenta) return;
    let vivo = true;
    leerDestino<{ campanas: Campana[] }>(`?ver=campanas&cuenta=${cuenta}`).then((r) => {
      if (!vivo) return;
      if (r.ok) setCampanas(r.datos.campanas);
      else falloDeDestino(r);
    });
    return () => {
      vivo = false;
    };
  }, [leerDestino, falloDeDestino, cuenta, intento.campanas]);
  // Activas arriba y en pausa abajo, cada tramo con su título y de la A a la Z: sin el título, la lista
  // parecía empezar dos veces el abecedario y una campaña activa se buscaba entre las pausadas.
  const opcionesDeCampana = useMemo(
    () =>
      [...(campanas ?? [])]
        .sort((a, b) => Number(b.estado === "ACTIVE") - Number(a.estado === "ACTIVE") || a.nombre.localeCompare(b.nombre, "es"))
        .map((c) => ({ id: c.id, nombre: c.nombre, detalle: modo === "conjunto_nuevo" ? (c.cbo ? "CBO" : "ABO") : null, grupo: c.estado === "ACTIVE" ? "Activas" : "En pausa" })),
    [campanas, modo],
  );
  useEffect(() => {
    setConjuntosLeidos(null);
    setConjunto("");
    if (!cuenta || !campana) return;
    let vivo = true;
    leerDestino<{ conjuntos: Conjunto[] }>(`?ver=conjuntos&cuenta=${cuenta}&campana=${campana}`).then((r) => {
      if (!vivo) return;
      if (r.ok) {
        setConjuntosLeidos(r.datos.conjuntos);
        if (r.datos.conjuntos.length === 1) setConjunto(r.datos.conjuntos[0].id);
      } else falloDeDestino(r);
    });
    return () => {
      vivo = false;
    };
  }, [leerDestino, falloDeDestino, cuenta, campana, intento.conjuntos]);
  /**
   * Lo leído de Meta más los conjuntos nuevos que Kairo creó en esta campaña
   * después de leerla: sin volver a consultar a Meta, el conjunto recién
   * publicado ya se puede elegir (antes había que recargar la página).
   */
  const conjuntos = useMemo(() => {
    if (!conjuntosLeidos) return null;
    const vistos = new Set(conjuntosLeidos.map((c) => c.id));
    const nuevos: Conjunto[] = [];
    for (const p of [...lote, ...(recientes ?? [])]) {
      const id = p.conjunto.id;
      if (!id || !p.conjunto.nuevo || p.cuenta !== cuenta || p.campana.id !== campana || p.estado === "cancelado" || vistos.has(id)) continue;
      vistos.add(id);
      const delMismo = [...lote, ...(recientes ?? [])].filter((q) => q.conjunto.id === id);
      nuevos.push({
        id,
        nombre: p.conjunto.nombre,
        estado: delMismo.some((q) => q.estado === "activo") ? "ACTIVE" : "PAUSED",
        // La copia lleva al mismo destino que el conjunto original.
        destino: conjuntosLeidos.find((c) => c.id === p.conjunto.origen)?.destino ?? "",
        // El número pudo cambiar al crearlo: hasta releer de Meta, no se sabe.
        whatsapp: null,
      });
    }
    return nuevos.length ? [...conjuntosLeidos, ...nuevos].sort((a, b) => a.nombre.localeCompare(b.nombre, "es")) : conjuntosLeidos;
  }, [conjuntosLeidos, lote, recientes, cuenta, campana]);
  /**
   * WhatsApp: en un conjunto nuevo se elige a qué número llegan los chats (de
   * entrada, el principal de la tienda en iComfly). Meta no deja cambiar el
   * número de un conjunto que ya existe: ahí solo se muestra.
   */
  const conjuntoElegido = useMemo(() => (conjuntos ?? []).find((c) => c.id === conjunto) ?? null, [conjuntos, conjunto]);
  const esWhatsapp = conjuntoElegido?.destino.toUpperCase() === "WHATSAPP";
  const opcionesWhatsapp = useMemo(() => opcionesDeWhatsapp(store, (conjuntos ?? []).map((c) => c.whatsapp)), [store, conjuntos]);
  const [whatsapp, setWhatsapp] = useState("");
  const whatsappDelOrigen = conjuntoElegido?.whatsapp ?? null;
  useEffect(() => setWhatsapp(whatsappPorOmision(store, whatsappDelOrigen) ?? ""), [store, conjunto, whatsappDelOrigen]);
  const nombreDeWhatsapp = (numero: string | null) => {
    if (!numero) return null;
    return etiquetaWhatsapp(opcionesWhatsapp.find((n) => n.numero === numero) ?? { numero, nombre: "" });
  };
  /**
   * ABO (el presupuesto está en los conjuntos): uno nuevo necesita su
   * presupuesto diario. En una CBO no se pide: usa el de la campaña.
   */
  const datosCuenta = cuentas.find((c) => c.id === cuenta) ?? null;
  const moneda = datosCuenta?.moneda ?? null;
  const campanaElegida = (campanas ?? []).find((c) => c.id === campana) ?? null;
  const pidePresupuesto = modo === "conjunto_nuevo" && campanaElegida != null && !campanaElegida.cbo;
  const [presupuestoTexto, setPresupuestoTexto] = useState("");
  useEffect(() => setPresupuestoTexto(""), [cuenta, campana]);
  const presupuesto = pidePresupuesto ? presupuestoDeTexto(presupuestoTexto, moneda) : null;
  const problemaPresupuesto = !pidePresupuesto
    ? ""
    : !presupuestoTexto.trim()
      ? "Escribe el presupuesto diario del conjunto nuevo."
      : presupuesto == null
        ? "El presupuesto diario debe ser un número, por ejemplo 15 o 15,50."
        : (problemaDePresupuesto({ cbo: false, presupuesto, minimo: datosCuenta?.presupuestoMinimo ?? null, moneda }) ?? "");
  // Los anuncios de toda la campaña: el conjunto elegido puede estar vacío (uno
  // recién creado) y los textos se copian igual de un anuncio de otro conjunto.
  useEffect(() => {
    setAnuncios(null);
    if (!cuenta || !campana) return;
    let vivo = true;
    leerDestino<{ anuncios: Anuncio[] }>(`?ver=anuncios&cuenta=${cuenta}&campana=${campana}`).then((r) => {
      if (!vivo) return;
      if (r.ok) setAnuncios(r.datos.anuncios);
      else falloDeDestino(r);
    });
    return () => {
      vivo = false;
    };
  }, [leerDestino, falloDeDestino, cuenta, campana, intento.anuncios]);
  /** Vuelve a pedir a Meta solo lo que faltó (las campañas, los conjuntos o los anuncios). */
  const reintentarDestino = useCallback(() => {
    setDestinoError("");
    setIntento((n) => ({
      campanas: n.campanas + (campanas ? 0 : 1),
      conjuntos: n.conjuntos + (campanas && campana && !conjuntosLeidos ? 1 : 0),
      anuncios: n.anuncios + (campanas && campana && !anuncios ? 1 : 0),
    }));
  }, [campanas, campana, conjuntosLeidos, anuncios]);
  // De entrada, el primer anuncio que sirve del conjunto elegido (los activos primero).
  // Si el conjunto no tiene ninguno, no se elige solo uno de otro conjunto.
  const plantillaSugerida = useMemo(() => (anuncios ?? []).find((a) => a.plantilla && a.conjuntoId === conjunto)?.id ?? "", [anuncios, conjunto]);
  useEffect(() => setPlantillaId(plantillaSugerida), [plantillaSugerida]);
  const opcionesDePlantilla = useMemo(() => {
    const propio = modo === "conjunto" ? "Este conjunto" : "El conjunto que copias";
    const nombres = new Map((conjuntos ?? []).map((c) => [c.id, c.nombre]));
    const grupoDe = (a: Anuncio) => (a.conjuntoId === conjunto ? propio : (nombres.get(a.conjuntoId) ?? "Otro conjunto"));
    const usables = (anuncios ?? []).filter((a) => a.plantilla);
    const conActivos = new Set(usables.filter((a) => a.estado === "ACTIVE").map((a) => a.conjuntoId));
    // El conjunto elegido arriba; después los que tienen anuncios activos, de la A a la Z.
    // Dentro de cada uno queda el orden del servidor: activos primero.
    return [...usables]
      .sort(
        (a, b) =>
          Number(b.conjuntoId === conjunto) - Number(a.conjuntoId === conjunto) ||
          Number(conActivos.has(b.conjuntoId)) - Number(conActivos.has(a.conjuntoId)) ||
          grupoDe(a).localeCompare(grupoDe(b), "es"),
      )
      .map((a) => ({ id: a.id, nombre: a.nombre, detalle: a.estado !== "ACTIVE" ? "en pausa" : null, grupo: grupoDe(a) }));
  }, [anuncios, conjuntos, conjunto, modo]);
  const noSirvenDelConjunto = useMemo(() => (anuncios ?? []).filter((a) => !a.plantilla && a.conjuntoId === conjunto), [anuncios, conjunto]);
  /**
   * Una plantilla de otro conjunto puede llevar a otro destino: un anuncio a
   * WhatsApp en un conjunto de sitio web (o al revés) Meta lo puede rechazar.
   * Solo se avisa cuando el conjunto dice claramente a dónde lleva.
   */
  const otroDestino = useMemo(() => {
    const elegido = (anuncios ?? []).find((a) => a.id === plantillaId);
    const destino = (conjuntos ?? []).find((c) => c.id === conjunto)?.destino.toUpperCase();
    if (!elegido?.plantilla || elegido.conjuntoId === conjunto || (destino !== "WHATSAPP" && destino !== "WEBSITE")) return null;
    const delConjunto = destino === "WHATSAPP" ? "whatsapp" : "web";
    if (elegido.plantilla.destino === delConjunto) return null;
    const a = (d: string) => (d === "whatsapp" ? "WhatsApp" : d === "web" ? "un sitio web" : "otro destino");
    return `Este anuncio lleva a ${a(elegido.plantilla.destino)} y el conjunto lleva a ${a(delConjunto)}: Meta puede rechazar los anuncios. Mejor elige uno que lleve al mismo destino.`;
  }, [anuncios, conjuntos, conjunto, plantillaId]);
  const plantilla = useMemo(() => (anuncios ?? []).find((a) => a.id === plantillaId)?.plantilla ?? null, [anuncios, plantillaId]);
  const identidad = useMemo(() => (anuncios ?? []).find((a) => a.id === plantillaId)?.identidad ?? null, [anuncios, plantillaId]);
  /**
   * Tras dar acceso en Meta: relee solo la página y el acceso de cada
   * plantilla. La plantilla elegida y los textos editados no se tocan.
   */
  const [revisando, setRevisando] = useState(false);
  const revisarDeNuevo = async () => {
    setRevisando(true);
    const consulta = `?ver=anuncios&cuenta=${cuenta}&campana=${campana}`;
    olvidarLeido(consulta);
    const r = await api<{ anuncios: Anuncio[] }>(consulta);
    setRevisando(false);
    if (!r.ok) return setDestinoError(r.error);
    const nuevas = new Map(r.datos.anuncios.map((a) => [a.id, a.identidad]));
    setAnuncios((actual) => (actual ? actual.map((a) => (nuevas.has(a.id) ? { ...a, identidad: nuevas.get(a.id) ?? null } : a)) : actual));
  };

  /* Textos (se parte de los de la plantilla) */
  const [cuerpos, setCuerpos] = useState<string[]>([]);
  const [titulos, setTitulos] = useState<string[]>([]);
  const [descripciones, setDescripciones] = useState<string[]>([]);
  const [enlaceWeb, setEnlaceWeb] = useState("");
  const [editando, setEditando] = useState(false);
  useEffect(() => {
    setCuerpos(plantilla?.cuerpos ?? []);
    setTitulos(plantilla?.titulos ?? []);
    setDescripciones(plantilla?.descripciones ?? []);
    setEnlaceWeb(plantilla?.destino === "web" ? (plantilla.enlace ?? "") : "");
    setEditando(false);
  }, [plantilla]);

  /* Nombres de los anuncios */
  const [nombres, setNombres] = useState<Record<string, string>>({});
  const nombreDe = (c: Creativo) => nombres[c.id] ?? c.nombreAnuncio;
  useEffect(() => {
    if (modo === "conjunto_nuevo" && !nombreConjunto) setNombreConjunto(`Creativos ${ddmm(zona)}`);
  }, [modo, nombreConjunto, zona]);

  /* Publicación */
  const [enviando, setEnviando] = useState(false);
  const [envioError, setEnvioError] = useState("");
  const [confirmar, setConfirmar] = useState<null | "crear" | { activar: number[] } | { detener: string; cuantos: number }>(null);

  const cargarRecientes = useCallback(async () => {
    const r = await api<{ publicaciones: Publicacion[] }>("?ver=recientes");
    if (r.ok) setRecientes(r.datos.publicaciones);
  }, [api]);

  /**
   * Los lotes que el servidor está trabajando (de esta pantalla, de otra
   * persona o del conector) más los que se siguen aquí. Sale de la base: no
   * gasta cupo de Meta.
   */
  const [infoLotes, setInfoLotes] = useState<InfoLote[]>([]);
  const seguidos = useRef<string[]>([]);
  /** Sube con cada cambio hecho desde aquí: una lectura que salió antes se descarta. */
  const cambios = useRef(0);
  const leerProgreso = useCallback(async () => {
    const version = cambios.current;
    const r = await api<Progreso>(`?ver=progreso&lotes=${seguidos.current.join(",")}`);
    if (!r.ok || version !== cambios.current) return;
    seguidos.current = Array.from(new Set([...r.datos.lotes.map((l) => l.lote), ...seguidos.current])).slice(0, 8);
    const recibido = Date.now();
    setInfoLotes(r.datos.lotes.map((l) => ({ ...l, pausa: l.pausa ? { motivo: l.pausa.motivo, hasta: recibido + l.pausa.espera * 1000 } : null })));
    setLote((actual) => {
      const antes = new Map(actual.map((p) => [p.id, p]));
      // El estado en Meta y el motivo por el que no se pudo activar no están en esta lectura: se conservan.
      return r.datos.publicaciones.map((p) => {
        const a = antes.get(p.id);
        return a ? { ...p, enMeta: p.enMeta ?? a.enMeta, error: p.error ?? (p.estado === "creado" ? a.error : null) } : p;
      });
    });
  }, [api]);
  useEffect(() => {
    cambios.current += 1;
    seguidos.current = [];
    setRecientes(null);
    setLote([]);
    setInfoLotes([]);
    cargarRecientes();
    leerProgreso();
  }, [cargarRecientes, leerProgreso]);
  /** Queda algo que el servidor va a avanzar: se vuelve a leer cada pocos segundos, salvo con la pestaña oculta. */
  const trabajando = lote.some((p) => sinTerminar(p) && p.enCola);
  useEffect(() => {
    if (!trabajando) return;
    const leer = () => {
      if (!document.hidden) leerProgreso();
    };
    const reloj = setInterval(leer, SONDEO_MS);
    document.addEventListener("visibilitychange", leer);
    return () => {
      clearInterval(reloj);
      document.removeEventListener("visibilitychange", leer);
    };
  }, [trabajando, leerProgreso]);
  // Al terminar, lo reciente se relee con su estado en Meta.
  const trabajaba = useRef(false);
  useEffect(() => {
    if (trabajaba.current && !trabajando) cargarRecientes();
    trabajaba.current = trabajando;
  }, [trabajando, cargarRecientes]);
  /** Que el servidor empiece ya, sin esperar al próximo minuto. No se espera la respuesta: el avance llega por la lectura. */
  const impulsar = useCallback(
    (cuentaDelLote: string) => {
      void api("", { accion: "impulsar", cuenta: cuentaDelLote });
    },
    [api],
  );
  /** Mientras Kairo arma el lote (plantilla, archivos): antes de que exista ningún anuncio. */
  const [armando, setArmando] = useState<{ desde: number; total: number; conjunto: string | null } | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());
  const hayPausaDeLote = infoLotes.some((l) => l.pausa);
  useEffect(() => {
    if (!armando && !pausaHasta && !hayPausaDeLote) return;
    setAhora(Date.now());
    const reloj = setInterval(() => setAhora(Date.now()), 1000);
    return () => clearInterval(reloj);
  }, [armando, pausaHasta, hayPausaDeLote]);
  useEffect(() => {
    if (pausaHasta && ahora >= pausaHasta) setPausaHasta(null);
  }, [ahora, pausaHasta]);
  const enPausa = pausaHasta != null && pausaHasta > ahora;
  useEffect(() => {
    if (!destinoEnEspera || enPausa) return;
    setDestinoEnEspera(false);
    reintentarDestino();
  }, [destinoEnEspera, enPausa, reintentarDestino]);
  const ponerError = useCallback((id: number, error: string) => {
    setLote((actual) => actual.map((x) => (x.id === id ? { ...x, error } : x)));
    setRecientes((actual) => (actual ? actual.map((x) => (x.id === id ? { ...x, error } : x)) : actual));
  }, []);
  const poner = useCallback((p: Publicacion) => {
    cambios.current += 1;
    setLote((actual) => actual.map((x) => (x.id === p.id ? { ...x, ...p } : x)));
    setRecientes((actual) => (actual ? actual.map((x) => (x.id === p.id ? { ...x, ...p } : x)) : actual));
  }, []);

  const textosCambiados = useMemo(() => {
    if (!plantilla) return {};
    const igual = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);
    const limpio = (lista: string[]) => lista.map((t) => t.trim()).filter(Boolean);
    return {
      ...(igual(limpio(cuerpos), plantilla.cuerpos) ? {} : { cuerpos: limpio(cuerpos) }),
      ...(igual(limpio(titulos), plantilla.titulos) ? {} : { titulos: limpio(titulos) }),
      ...(igual(limpio(descripciones), plantilla.descripciones) ? {} : { descripciones: limpio(descripciones) }),
      ...(plantilla.destino === "web" && enlaceWeb.trim() && enlaceWeb.trim() !== plantilla.enlace ? { enlace: enlaceWeb.trim() } : {}),
    };
  }, [plantilla, cuerpos, titulos, descripciones, enlaceWeb]);

  const falta = !seleccion.length
    ? "Elige al menos un creativo."
    : !cuenta
      ? "Elige la cuenta publicitaria."
      : !campana
        ? "Elige la campaña."
        : !conjunto
          ? modo === "conjunto_nuevo"
            ? "Elige el conjunto del que se copia la configuración."
            : "Elige el conjunto de destino."
          : !plantilla
            ? "Elige un anuncio plantilla."
            : modo === "conjunto_nuevo" && !nombreConjunto.trim()
              ? "Escribe el nombre del conjunto nuevo."
              : problemaPresupuesto
                ? problemaPresupuesto
              : seleccion.some((c) => !nombreDe(c).trim())
                ? "Cada anuncio necesita un nombre."
                : "";

  /** El último lote que falló, con su id: repetir el mismo pedido no puede crear otro. */
  const loteFallido = useRef<{ huella: string; lote: string } | null>(null);
  const crearLote = async () => {
    setConfirmar(null);
    setEnviando(true);
    setEnvioError("");
    setArmando({ desde: Date.now(), total: seleccion.length, conjunto: modo === "conjunto_nuevo" ? nombreConjunto.trim() : null });
    const datos = {
      accion: "lote",
      cuenta,
      destino:
        modo === "conjunto"
          ? { tipo: "conjunto", adsetId: conjunto }
          : {
              tipo: "conjunto_nuevo",
              campaignId: campana,
              adsetOrigen: conjunto,
              nombre: nombreConjunto.trim(),
              ...(esWhatsapp && whatsapp ? { whatsapp } : {}),
              ...(presupuesto != null ? { presupuesto } : {}),
            },
      plantillaAd: plantillaId,
      archivos: seleccion.map((c) => ({ id: c.id, nombre: nombreDe(c).trim() })),
      textos: textosCambiados,
    };
    const huella = JSON.stringify(datos);
    if (loteFallido.current?.huella !== huella) loteFallido.current = { huella, lote: crypto.randomUUID() };
    const pedido = { ...datos, lote: loteFallido.current.lote };
    // Si Meta frena, el lote espera la pausa y se arma solo: con el límite, Meta todavía no creó nada.
    let r = await api<{ lote: string; publicaciones: Publicacion[] }>("", pedido);
    for (let pausas = 0; !r.ok && r.espera && pausas < PAUSAS_MAX; pausas++) {
      pausarPor(r.espera);
      await espera(Math.max(0, pausaRef.current - Date.now()));
      r = await api<{ lote: string; publicaciones: Publicacion[] }>("", pedido);
    }
    setEnviando(false);
    setArmando(null);
    if (!r.ok) {
      setEnvioError(r.error);
      // Pudo guardarse y perderse solo la respuesta: si está en la cola, aparece.
      verLote(pedido.lote);
      return;
    }
    loteFallido.current = null;
    const nuevos = r.datos.publicaciones;
    cambios.current += 1;
    seguidos.current = [r.datos.lote, ...seguidos.current.filter((x) => x !== r.datos.lote)].slice(0, 8);
    setLote((actual) => [...actual.filter((p) => p.lote !== r.datos.lote), ...nuevos]);
    setElegidos([]);
    impulsar(cuenta);
  };

  /**
   * Antes de activar: cuántos anuncios activos o en revisión tiene cada página
   * contra su tope en Meta. Si no se puede leer, no se muestra nada.
   */
  const [volumen, setVolumen] = useState<VolumenPagina[] | null>(null);
  const pedidoDeVolumen = useRef(0);
  const abrirActivar = (ids: number[]) => {
    setConfirmar({ activar: ids });
    setVolumen(null);
    const pedido = ++pedidoDeVolumen.current;
    const cuentasDe = Array.from(new Set([...lote, ...(recientes ?? [])].filter((p) => ids.includes(p.id)).map((p) => p.cuenta)));
    Promise.all(cuentasDe.map((c) => api<{ paginas: VolumenPagina[] }>(`?ver=volumen&cuenta=${c}`))).then((rs) => {
      if (pedido !== pedidoDeVolumen.current) return;
      const paginas = new Map<string, VolumenPagina>();
      for (const r of rs) if (r.ok) for (const p of r.datos.paginas) paginas.set(p.id, p);
      setVolumen(Array.from(paginas.values()));
    });
  };
  /** Anuncios que se están activando: si Meta frena a mitad, esperan la pausa y se activan solos. */
  const [activando, setActivando] = useState<number[]>([]);
  const activar = async (ids: number[]) => {
    setConfirmar(null);
    setEnviando(true);
    setEnvioError("");
    let quedan = ids;
    let pausas = 0;
    setActivando(ids);
    while (quedan.length) {
      const falta = pausaRef.current - Date.now();
      if (falta > 0) await espera(falta);
      // Un lote grande va por tandas: la ruta activa hasta un lote normal por llamada.
      const tanda = quedan.slice(0, tope);
      const r = await api<{ publicaciones: Publicacion[]; espera?: number; pendientes?: number[] }>("", { accion: "activar", ids: tanda });
      if (!r.ok) {
        if (r.espera && pausas < PAUSAS_MAX) {
          pausas += 1;
          pausarPor(r.espera);
          continue;
        }
        setEnvioError(r.error);
        break;
      }
      r.datos.publicaciones.forEach((p) => poner(p.activacion ? { ...p, error: p.activacion } : p));
      const siguen = r.datos.espera ? (r.datos.pendientes ?? []) : [];
      quedan = [...siguen, ...quedan.slice(tope)];
      setActivando(quedan);
      if (!siguen.length) {
        pausas = 0;
        continue;
      }
      if (pausas >= PAUSAS_MAX) {
        siguen.forEach((id) => ponerError(id, "Meta sigue limitando las solicitudes de esta cuenta. Pulsa «Activar» más tarde."));
        break;
      }
      pausas += 1;
      pausarPor(r.datos.espera as number);
    }
    setActivando([]);
    setEnviando(false);
    cargarRecientes();
  };
  /** Devuelve a la cola del servidor uno con error o detenido. */
  const reintentar = async (p: Publicacion, simple: boolean) => {
    const r = await api<{ publicacion: Publicacion }>("", { accion: "reintentar", id: p.id, simple });
    if (!r.ok) return ponerError(p.id, r.error);
    poner(r.datos.publicacion);
    verLote(p.lote);
    impulsar(p.cuenta);
  };
  /** Trae un lote entero a la pantalla (para seguirlo o activarlo junto). */
  const verLote = (id: string) => {
    seguidos.current = [id, ...seguidos.current.filter((x) => x !== id)].slice(0, 8);
    void leerProgreso();
  };
  const detenerLote = async (id: string) => {
    setConfirmar(null);
    loteFallido.current = null;
    setEnvioError("");
    const r = await api<{ publicaciones: Publicacion[] }>("", { accion: "cancelar_lote", lote: id });
    if (!r.ok) return setEnvioError(r.error);
    r.datos.publicaciones.forEach(poner);
    void leerProgreso();
  };
  const descartar = async (p: Publicacion) => {
    const r = await api<{ publicacion: Publicacion }>("", { accion: "cancelar", id: p.id });
    if (r.ok) poner(r.datos.publicacion);
    else ponerError(p.id, r.error);
  };

  /* ------------------------------------------------------------- Progreso */

  const resumen = useMemo(() => resumirLote(lote), [lote]);
  const enMarcha = resumen.enCurso + resumen.enCola > 0;
  /** Los lotes a la vista, el más nuevo primero. */
  const grupos = useMemo(() => {
    const porLote = new Map<string, Publicacion[]>();
    for (const p of lote) porLote.set(p.lote, [...(porLote.get(p.lote) ?? []), p]);
    return Array.from(porLote.entries())
      .map(([id, filas]) => ({ id, filas: filas.filter((p) => p.estado !== "cancelado"), primero: filas[0] }))
      // Uno descartado entero se sigue mostrando si dejó algo que revisar en Meta.
      .filter((g) => g.filas.length || infoLotes.some((l) => l.lote === g.id && l.avisos.length))
      .sort((a, b) => b.primero.creado.localeCompare(a.primero.creado));
  }, [lote, infoLotes]);
  const [desplegados, setDesplegados] = useState<string[]>([]);
  const pausaDe = (id: string) => {
    const pausa = infoLotes.find((l) => l.lote === id)?.pausa;
    return pausa && pausa.hasta > ahora ? pausa : null;
  };
  const progresoArmando = useEnPantalla();
  const progresoLote = useEnPantalla();
  const progresoAncla = armando ? progresoArmando : progresoLote;
  const irAlProgreso = () => {
    const quieto = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    progresoAncla.nodo.current?.scrollIntoView({ behavior: quieto ? "auto" : "smooth", block: "center" });
  };

  // La pestaña dice cómo va aunque se mire otra: "(4/13) Kairo".
  const marcaTitulo = armando ? "(…)" : enMarcha ? `(${resumen.listos}/${resumen.total})` : "";
  const tituloBase = useRef<string | null>(null);
  useEffect(() => {
    if (!marcaTitulo) {
      if (tituloBase.current != null) document.title = tituloBase.current;
      tituloBase.current = null;
      return;
    }
    if (tituloBase.current == null) tituloBase.current = document.title;
    document.title = `${marcaTitulo} ${tituloBase.current}`;
  }, [marcaTitulo]);
  useEffect(
    () => () => {
      if (tituloBase.current != null) document.title = tituloBase.current;
    },
    [],
  );

  /* ---------------------------------------------------------------- Vista */

  if (sinAcceso) {
    return (
      <section className={s.view}>
        <h2 className={s.title}>Publicar anuncios</h2>
        <p className={s.aviso}>{sinAcceso}</p>
      </section>
    );
  }
  if (!estado) return <div className={s.cargando} role="status">Cargando el Publicador…</div>;

  const listo = estado.drive.listo && estado.meta.listo && estado.tabla;

  /** Lo que dice la etiqueta de un anuncio: su etapa, si espera o si se detuvo. */
  const etiquetaDe = (p: Publicacion): { texto: string; clave: string } => {
    if (p.estado === "creado" && activando.includes(p.id))
      return enPausa && pausaHasta ? { texto: `Se activa en ${restante(pausaHasta - ahora)}`, clave: "pendiente" } : { texto: "Activando…", clave: "subiendo" };
    if (!sinTerminar(p)) return { texto: ETIQUETA_ESTADO[p.estado], clave: p.estado };
    if (!p.enCola) return { texto: "Detenido", clave: "detenido" };
    if (pausaDe(p.lote)) return { texto: "Cuenta en pausa", clave: "pendiente" };
    if (p.error) return { texto: "Se reintenta solo", clave: "pendiente" };
    const pct = p.estado === "subiendo" && p.avance != null ? ` ${Math.round(p.avance * 100)} %` : "";
    return { texto: `${ETIQUETA_ESTADO[p.estado]}${pct}`, clave: p.estado };
  };

  const fila = (p: Publicacion, conLote: boolean) => {
    const etiqueta = etiquetaDe(p);
    const corre = p.enCola && p.estado !== "pendiente" && !pausaDe(p.lote);
    const detenido = etiqueta.clave === "detenido";
    return (
    <li key={p.id} className={s.fila} data-estado={p.estado}>
      <div className={s.filaNombre}>
        <strong>{p.anuncio}</strong>
        <span>
          {p.conjunto.nombre}
          {p.conjunto.nuevo ? " (conjunto nuevo)" : ""} · {p.campana.nombre}
        </span>
        {!conLote && (
          <span>
            {p.creadoPor} · {fecha.format(new Date(p.creado))}
          </span>
        )}
      </div>
      <div className={s.filaEstado}>
        <span className={s.estado} data-estado={etiqueta.clave}>
          {etiqueta.texto}
        </span>
        {p.enMeta && (p.estado === "creado" || p.estado === "activo") && (
          <span className={s.enMeta} data-clave={p.enMeta.clave}>
            Meta: {p.enMeta.etiqueta}
            {p.enMeta.motivo ? `. ${p.enMeta.motivo}` : ""}
          </span>
        )}
        {sinTerminar(p) && <Etapas p={p} quieto={!corre} />}
        {detenido && !p.error && <span className={s.nota}>Pulsa «Continuar» para seguir donde quedó: lo ya subido no se vuelve a subir.</span>}
        {p.error && <span className={s.error}>{p.error}</span>}
      </div>
      <div className={s.filaAcciones}>
        {p.estado === "error" && (
          <>
            <button type="button" className={s.boton} onClick={() => reintentar(p, false)}>
              Reintentar
            </button>
            {!p.conCreativo && (
              <button type="button" className={s.boton} onClick={() => reintentar(p, true)} title="Un solo texto y sin mejoras de Advantage+: la forma más básica que acepta Meta.">
                Reintentar con un solo texto
              </button>
            )}
            {!p.adId && (
              <button type="button" className={s.botonPlano} onClick={() => descartar(p)}>
                Descartar
              </button>
            )}
          </>
        )}
        {/* Quedó a medias antes de que el servidor llevara la cola: hay que devolverlo a ella. */}
        {detenido && (
          <>
            <button type="button" className={s.boton} onClick={() => reintentar(p, false)}>
              Continuar
            </button>
            {!p.adId && (
              <button type="button" className={s.botonPlano} onClick={() => descartar(p)}>
                Descartar
              </button>
            )}
          </>
        )}
        {p.estado === "creado" && !activando.includes(p.id) && (
          <button type="button" className={s.boton} disabled={enviando} onClick={() => abrirActivar([p.id])}>
            Activar
          </button>
        )}
        {!conLote && (
          <button type="button" className={s.botonPlano} onClick={() => verLote(p.lote)}>
            Ver su lote
          </button>
        )}
      </div>
    </li>
    );
  };

  return (
    <section className={s.view}>
      <header className={s.head}>
        <h2 className={s.title}>Publicar anuncios</h2>
        <p className={s.sub}>
          Un anuncio por cada video o imagen de tu carpeta de Drive. Todo se crea <strong>en pausa</strong>: lo revisas y lo activas tú. Hasta {tope} anuncios por lote.
        </p>
      </header>

      {estado.meta.listo && <CupoDeMeta cuentas={cuentas} cupos={cupos} actual={cuenta} />}

      {!listo && (
        <ul className={s.pendientes}>
          {!estado.drive.listo && <li>{estado.drive.motivo ?? "Drive: pendiente de configurar."}</li>}
          {!estado.meta.listo && <li>{estado.meta.motivo ?? "Meta: pendiente de configurar."}</li>}
          {!estado.tabla && <li>Pendiente: aplicar la migración del Publicador (tabla marketing_publicaciones).</li>}
        </ul>
      )}
      {estado.meta.listo && estado.meta.permiso === "no" && (
        <p className={s.aviso}>
          {estado.meta.sinPermiso?.length
            ? `El token de Meta ${estado.meta.sinPermiso.join(" y ")} no tiene permiso para crear anuncios (ads_management): sus cuentas no podrán publicar.`
            : "El token de Meta de esta tienda no tiene permiso para crear anuncios (ads_management)."}
        </p>
      )}
      {Boolean(estado.meta.incompleto?.length) && (
        <p className={s.aviso}>
          El segundo token de Meta está a medias: falta {estado.meta.incompleto?.join(", ")} en Vercel. Hasta completarlo, Kairo no usa las cuentas de ese portafolio.
        </p>
      )}

      {/* 1. Carpeta */}
      <section className={s.paso}>
        <h3>
          <span className={s.num}>1</span> Carpeta de Drive
        </h3>
        <form
          className={s.carpeta}
          onSubmit={(e) => {
            e.preventDefault();
            abrirCarpeta(enlace);
          }}
        >
          <input
            className={s.campo}
            type="url"
            inputMode="url"
            placeholder="Pega el enlace de la carpeta de Drive"
            aria-label="Enlace de la carpeta de Drive"
            value={enlace}
            onChange={(e) => setEnlace(e.target.value)}
            disabled={!estado.drive.listo}
          />
          <button type="submit" className={s.botonFuerte} disabled={!estado.drive.listo || cargandoCarpeta || !enlace.trim()}>
            {cargandoCarpeta ? "Abriendo…" : creativos ? "Actualizar" : "Abrir carpeta"}
          </button>
        </form>
        {estado.drive.correo && (
          <p className={s.nota}>
            La carpeta debe estar compartida, como lector, con <code>{estado.drive.correo}</code>.
          </p>
        )}
        {carpetaError && <p className={s.error}>{carpetaError}</p>}

        {creativos && (
          <>
            <div className={s.barraFiltros}>
              <input className={s.campo} type="search" placeholder="Filtrar por nombre (producto, fecha, iniciales…)" aria-label="Filtrar por nombre" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
              <div className={s.grupo} role="group" aria-label="Tipo de creativo">
                {(["todos", "video", "imagen"] as const).map((t) => (
                  <button key={t} type="button" className={s.chip} aria-pressed={tipo === t} onClick={() => setTipo(t)}>
                    {t === "todos" ? "Todos" : t === "video" ? "Videos" : "Imágenes"}
                  </button>
                ))}
              </div>
              <label className={s.casilla}>
                <input type="checkbox" checked={soloNuevos} onChange={(e) => setSoloNuevos(e.target.checked)} /> Ocultar los ya publicados
              </label>
              <label className={s.casilla}>
                Orden
                <select className={s.selectChico} value={orden} onChange={(e) => setOrden(e.target.value as "nombre" | "reciente")}>
                  <option value="nombre">Nombre</option>
                  <option value="reciente">Más recientes</option>
                </select>
              </label>
            </div>
            <div className={s.conteo}>
              <span>
                {visibles.length} de {incompleta ? "más de 1.000" : creativos.length} creativos · <strong>{elegidos.length}</strong> elegidos (máx. {tope})
                {buscandoEnDrive && " · buscando en toda la carpeta…"}
              </span>
              <span className={s.conteoAcciones}>
                <button
                  type="button"
                  className={s.botonPlano}
                  onClick={() =>
                    setElegidos((actual) => {
                      const suma = visibles.filter((c) => !c.problemas.length && !actual.includes(c.id)).map((c) => c.id);
                      return [...actual, ...suma].slice(0, tope);
                    })
                  }
                >
                  Elegir los visibles
                </button>
                <button type="button" className={s.botonPlano} onClick={() => setElegidos([])} disabled={!elegidos.length}>
                  Quitar selección
                </button>
              </span>
            </div>
            {incompleta && (
              <p className={s.nota}>
                La carpeta tiene más de 1.000 archivos: sin filtro se ven los primeros 1.000 por nombre. El filtro, el tipo y «Más recientes» buscan en toda la carpeta (por el inicio de cada palabra del nombre).
              </p>
            )}
            {busquedaIncompleta && palabras.length > 0 && <p className={s.nota}>Más de 1.000 archivos coinciden con el filtro: se muestran los primeros. Agrega otra palabra para acotar.</p>}
            {busquedaError && <p className={s.error}>No se pudo buscar en toda la carpeta: {busquedaError}</p>}
            {visibles.length === 0 ? (
              <p className={s.vacio}>
                {buscandoEnDrive
                  ? "Buscando en toda la carpeta…"
                  : creativos.length
                    ? "Ningún creativo coincide con el filtro."
                    : "Esta carpeta no tiene videos ni imágenes (las subcarpetas no se abren)."}
              </p>
            ) : (
              <ul className={s.cuadricula}>
                {visibles.map((c) => {
                  const elegido = elegidos.includes(c.id);
                  const bloqueado = c.problemas.length > 0 || (!elegido && elegidos.length >= tope);
                  return (
                    <li key={c.id} className={s.tarjeta} data-elegido={elegido} data-bloqueado={c.problemas.length > 0}>
                      <button type="button" className={s.tarjetaBoton} aria-pressed={elegido} disabled={bloqueado} onClick={() => alternar(c)} title={c.nombre}>
                        <span className={s.miniatura}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={`/api/marketing/publicador/miniatura?store=${encodeURIComponent(store)}&archivo=${c.id}`} alt="" loading="lazy" decoding="async" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
                          <span className={s.sello}>{c.tipo === "video" ? (duracion(c.duracionMs) ?? "Video") : "Imagen"}</span>
                          {c.proporcion && <span className={s.selloDer}>{c.proporcion}</span>}
                          {elegido && <span className={s.marca}>{elegidos.indexOf(c.id) + 1}</span>}
                        </span>
                        <span className={s.tarjetaNombre}>{c.nombre}</span>
                        <span className={s.tarjetaMeta}>
                          {[peso(c.bytes), c.ancho && c.alto ? `${c.ancho}×${c.alto}` : null].filter(Boolean).join(" · ")}
                        </span>
                        {c.publicado && (
                          <span className={s.yaPublicado} title={`${c.publicado.ultimo.anuncio} · ${c.publicado.ultimo.conjunto}`}>
                            Ya publicado el {dia.format(new Date(c.publicado.ultimo.fecha))}
                          </span>
                        )}
                        {c.problemas[0] && <span className={s.error}>{c.problemas[0]}</span>}
                      </button>
                      <button type="button" className={s.ver} onClick={() => setViendo(c)} aria-label={`Ver ${c.nombre}`}>
                        {c.tipo === "video" ? "▶ Ver" : "Ver"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>

      {/* 2. Destino */}
      {creativos && (
        <section className={s.paso}>
          <h3>
            <span className={s.num}>2</span> Dónde van
          </h3>
          <div className={s.grupo} role="radiogroup" aria-label="Destino">
            <button type="button" className={s.opcion} role="radio" aria-checked={modo === "conjunto_nuevo"} onClick={() => setModo("conjunto_nuevo")}>
              <strong>Conjunto nuevo</strong>
              <span>En una campaña CBO o ABO. Copia la configuración de un conjunto tuyo.</span>
            </button>
            <button type="button" className={s.opcion} role="radio" aria-checked={modo === "conjunto"} onClick={() => setModo("conjunto")}>
              <strong>Conjunto existente</strong>
              <span>Agrega los anuncios a un conjunto que ya tienes.</span>
            </button>
            <button type="button" className={s.opcion} role="radio" aria-checked={false} disabled>
              <strong>Campaña nueva</strong>
              <span>Todavía no disponible: llega en la siguiente entrega.</span>
            </button>
          </div>
          <div className={s.campos}>
            <label className={s.etiqueta}>
              Cuenta publicitaria
              <select className={s.campo} value={cuenta} onChange={(e) => setCuenta(e.target.value)}>
                {!cuentas.length && <option value="">Sin cuentas activas</option>}
                {cuentas.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nombre}
                  </option>
                ))}
              </select>
            </label>
            <Buscador
              etiqueta="Campaña"
              opciones={opcionesDeCampana}
              valor={campana}
              onChange={setCampana}
              disabled={!campanas}
              placeholder={campanas ? (campanas.length ? "Elige o escribe para buscar" : "Sin campañas") : destinoError ? "No llegaron de Meta" : destinoEnEspera ? "Esperando a Meta" : "Cargando…"}
            />
            <Buscador
              etiqueta={modo === "conjunto_nuevo" ? "Copiar la configuración de" : "Conjunto de anuncios"}
              opciones={(conjuntos ?? []).map((c) => ({ id: c.id, nombre: c.nombre, detalle: c.estado !== "ACTIVE" ? "en pausa" : null }))}
              valor={conjunto}
              onChange={setConjunto}
              disabled={!conjuntos}
              placeholder={campana ? (conjuntos ? (conjuntos.length ? "Elige o escribe para buscar" : "La campaña no tiene conjuntos") : destinoError ? "No llegaron de Meta" : destinoEnEspera ? "Esperando a Meta" : "Cargando…") : "Primero la campaña"}
            />
            {modo === "conjunto_nuevo" && (
              <label className={s.etiqueta}>
                Nombre del conjunto nuevo
                <input className={s.campo} value={nombreConjunto} maxLength={200} onChange={(e) => setNombreConjunto(e.target.value)} />
              </label>
            )}
            {pidePresupuesto && (
              <label className={s.etiqueta}>
                Presupuesto diario{moneda ? ` (${moneda})` : ""}
                <input
                  className={s.campo}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={datosCuenta?.presupuestoMinimo ? `Desde ${presupuestoEnTexto(datosCuenta.presupuestoMinimo, moneda)}` : undefined}
                  value={presupuestoTexto}
                  aria-invalid={Boolean(presupuestoTexto.trim() && problemaPresupuesto) || undefined}
                  onChange={(e) => setPresupuestoTexto(e.target.value)}
                />
              </label>
            )}
            {modo === "conjunto_nuevo" && esWhatsapp && opcionesWhatsapp.length > 0 && (
              <label className={`${s.etiqueta} ${s.etiquetaNumero}`}>
                Número de WhatsApp
                <select className={s.campo} value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)}>
                  {!opcionesWhatsapp.some((n) => n.numero === whatsapp) && <option value="">El del conjunto que copias</option>}
                  {opcionesWhatsapp.map((n) => (
                    <option key={n.numero} value={n.numero}>
                      {etiquetaWhatsapp(n)}
                      {n.principal ? " (principal en iComfly)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {pidePresupuesto && presupuestoTexto.trim() && problemaPresupuesto && <p className={s.error}>{problemaPresupuesto}</p>}
          {pidePresupuesto && (
            <p className={s.nota}>
              Esta campaña es ABO: el presupuesto va en cada conjunto y el nuevo lleva el suyo.
              {conjuntoElegido?.presupuesto ? ` El que copias usa ${presupuestoEnTexto(conjuntoElegido.presupuesto, moneda)} al día.` : ""}
              {conjuntoElegido?.presupuestoTotal ? " El que copias usa un presupuesto total y no sirve de base: elige otro con presupuesto diario." : ""}
            </p>
          )}
          {modo === "conjunto_nuevo" && conjunto && !esWhatsapp && (
            <p className={s.nota}>El conjunto nuevo hereda la segmentación, las exclusiones, el píxel y la puja del conjunto elegido. Queda en pausa hasta que actives sus anuncios.</p>
          )}
          {modo === "conjunto_nuevo" && conjunto && esWhatsapp && (
            <p className={s.nota}>
              El conjunto nuevo hereda la segmentación, las exclusiones, la puja y, si Meta la acepta, la atribución del conjunto elegido; los chats llegan al número que elijas
              {whatsappDelOrigen && whatsapp && whatsapp !== whatsappDelOrigen ? ` (el que copias usa ${nombreDeWhatsapp(whatsappDelOrigen)})` : ""}. Queda en pausa hasta
              que actives sus anuncios.
            </p>
          )}
          {modo === "conjunto" && esWhatsapp && whatsappDelOrigen && (
            <p className={s.nota}>
              Los chats de este conjunto llegan a {nombreDeWhatsapp(whatsappDelOrigen)}. Meta no deja cambiar el número de un conjunto que ya existe: para otro número, crea un
              conjunto nuevo.
            </p>
          )}
          {destinoEnEspera && enPausa && pausaHasta && (
            <p className={s.aviso} role="status">
              Meta pidió una pausa: la cuenta llegó a su límite de solicitudes. Kairo vuelve a leer solo en <span className={s.reloj}>{restante(pausaHasta - ahora)}</span>.
            </p>
          )}
          {destinoError && (
            <div className={s.errorConBoton} role="alert">
              <p className={s.error}>{destinoError}</p>
              {(!campanas || (campana && (!conjuntosLeidos || !anuncios))) && (
                <button type="button" className={s.botonPlano} onClick={reintentarDestino}>
                  Reintentar
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* 3. Plantilla */}
      {creativos && conjunto && (
        <section className={s.paso}>
          <h3>
            <span className={s.num}>3</span> Textos y botón
          </h3>
          <Buscador
            etiqueta="Copiar de este anuncio"
            opciones={opcionesDePlantilla}
            valor={plantillaId}
            onChange={setPlantillaId}
            disabled={!anuncios || !opcionesDePlantilla.length}
            placeholder={
              !anuncios
                ? "Cargando…"
                : !opcionesDePlantilla.length
                  ? "Ningún anuncio de esta campaña sirve de plantilla"
                  : opcionesDePlantilla[0].grupo === (modo === "conjunto" ? "Este conjunto" : "El conjunto que copias")
                    ? "Elige o escribe para buscar"
                    : noSirvenDelConjunto.length
                      ? "Ninguno de este conjunto sirve: elige uno de otro conjunto"
                      : "Este conjunto no tiene anuncios: elige uno de otro conjunto"
            }
          />
          {anuncios && noSirvenDelConjunto.length > 0 && (
            <p className={s.nota}>
              {noSirvenDelConjunto.length === 1
                ? `«${noSirvenDelConjunto[0].nombre}»: ${noSirvenDelConjunto[0].motivo ?? "no sirve de plantilla."}`
                : `${enLista([
                    ...noSirvenDelConjunto.slice(0, 3).map((a) => `«${a.nombre}»`),
                    ...(noSirvenDelConjunto.length > 3 ? [`${noSirvenDelConjunto.length - 3} más`] : []),
                  ])} no sirven de plantilla.`}
            </p>
          )}
          {otroDestino && (
            <p className={s.aviso} role="alert">
              {otroDestino}
            </p>
          )}
          {plantilla && (
            <div className={s.plantilla}>
              <dl className={s.datos}>
                <div>
                  <dt>Destino</dt>
                  <dd>{plantilla.destino === "whatsapp" ? "WhatsApp" : plantilla.destino === "web" ? "Sitio web" : "Otro"}</dd>
                </div>
                <div>
                  <dt>Botón</dt>
                  <dd>{plantilla.boton ? (BOTON[plantilla.boton.type] ?? plantilla.boton.type.replace(/_/g, " ").toLowerCase()) : "Sin botón"}</dd>
                </div>
                {identidad && (
                  <>
                    <div>
                      <dt>Página</dt>
                      <dd>{identidad.pagina.nombre ?? `ID ${identidad.pagina.id}`}</dd>
                    </div>
                    <div>
                      <dt>Instagram</dt>
                      <dd>{textoInstagram(identidad)}</dd>
                    </div>
                  </>
                )}
                <div>
                  <dt>Opciones de texto</dt>
                  <dd>
                    {cuerpos.filter((t) => t.trim()).length} textos · {titulos.filter((t) => t.trim()).length} títulos · {descripciones.filter((t) => t.trim()).length} descripciones
                  </dd>
                </div>
              </dl>
              {plantilla.textosDeMas && <p className={s.nota}>{textosRecortados(plantilla.textosDeMas)}</p>}
              {identidad?.acceso === "no" && (
                <div className={s.aviso} role="alert">
                  <p>Kairo no tiene acceso a la página «{identidad.pagina.nombre ?? identidad.pagina.id}» en Meta: los anuncios se quedarían en error al crearse.</p>
                  <QueFalta identidad={identidad} />
                  <button type="button" className={s.boton} onClick={revisarDeNuevo} disabled={revisando}>
                    {revisando ? "Revisando…" : "Volver a revisar"}
                  </button>
                </div>
              )}
              <div className={s.muestra}>
                <span>Primer texto que se publica</span>
                <p>{cuerpos[0] || "Sin texto principal."}</p>
                {titulos[0] && <strong>{titulos[0]}</strong>}
              </div>
              <button type="button" className={s.botonPlano} aria-expanded={editando} onClick={() => setEditando((v) => !v)}>
                {editando ? "Ocultar los textos" : "Ver y editar todos los textos"}
              </button>
              {editando && (
                <div className={s.editor}>
                  {plantilla.destino === "web" && (
                    <label className={s.etiqueta}>
                      Enlace del sitio
                      <input className={s.campo} type="url" value={enlaceWeb} onChange={(e) => setEnlaceWeb(e.target.value)} />
                    </label>
                  )}
                  <ListaTextos titulo="Textos principales" valores={cuerpos} onChange={setCuerpos} largo />
                  <ListaTextos titulo="Títulos" valores={titulos} onChange={setTitulos} />
                  <ListaTextos titulo="Descripciones" valores={descripciones} onChange={setDescripciones} />
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* 4. Nombres y publicar */}
      {creativos && seleccion.length > 0 && (
        <section className={s.paso}>
          <h3>
            <span className={s.num}>4</span> Nombres de los anuncios
          </h3>
          <ul className={s.nombres}>
            {seleccion.map((c, i) => (
              <li key={c.id}>
                <span className={s.orden}>{i + 1}</span>
                <input className={s.campo} value={nombreDe(c)} maxLength={200} aria-label={`Nombre del anuncio de ${c.nombre}`} onChange={(e) => setNombres((n) => ({ ...n, [c.id]: e.target.value }))} />
                <button type="button" className={s.botonPlano} onClick={() => alternar(c)} aria-label={`Quitar ${c.nombre}`}>
                  Quitar
                </button>
              </li>
            ))}
          </ul>
          <div className={s.cierre}>
            <button type="button" className={s.botonFuerte} disabled={Boolean(falta) || enviando || !listo} onClick={() => setConfirmar("crear")}>
              {armando ? (enPausa ? "Esperando a Meta…" : "Armando el lote…") : `Crear ${seleccion.length} ${seleccion.length === 1 ? "anuncio" : "anuncios"} en pausa`}
            </button>
            {falta && <span className={s.nota}>{falta}</span>}
            {!falta && enMarcha && !armando && <span className={s.nota}>Hay anuncios en la cola: estos se crean a continuación.</span>}
            {envioError && <span className={s.error}>{envioError}</span>}
          </div>
          {armando && (
            <div className={s.armando} role="status" ref={progresoArmando.ref}>
              <span className={s.andando} aria-hidden="true" />
              <p>
                <strong>Armando el lote</strong>
                <span className={s.reloj} aria-hidden="true">
                  {transcurrido(armando.desde, ahora)}
                </span>
              </p>
              {enPausa && pausaHasta ? (
                <p className={s.nota}>
                  Meta pidió una pausa: la cuenta llegó a su límite de solicitudes. Todavía no se creó nada; Kairo arma el lote solo en{" "}
                  <span className={s.reloj}>{restante(pausaHasta - ahora)}</span>.
                </p>
              ) : (
                <p className={s.nota}>
                  Kairo revisa la plantilla y {armando.total === 1 ? "el archivo" : `los ${armando.total} archivos`} en Drive. Después crea{" "}
                  {armando.conjunto ? `el conjunto «${armando.conjunto}» y los anuncios` : "los anuncios"} en pausa, uno a uno, y verás aquí el avance.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* Lotes en curso y los que se siguen desde aquí */}
      {grupos.map((g, i) => {
        const r = resumirLote(g.filas);
        const info = infoLotes.find((l) => l.lote === g.id);
        const pausa = pausaDe(g.id);
        const enServidor = r.enCurso + r.enCola;
        const largo = g.filas.length > FILAS_A_LA_VISTA && !desplegados.includes(g.id);
        const aLaVista = largo ? g.filas.filter((p) => p.error || p.estado === "subiendo" || p.estado === "procesando") : g.filas;
        const porActivar = g.filas.filter((p) => p.estado === "creado").map((p) => p.id);
        const activandoAqui = activando.some((id) => porActivar.includes(id));
        return (
          <section key={g.id} className={s.paso} aria-label={`Lote de ${g.primero.creadoPor}`}>
            <div className={s.loteCabeza} ref={i === 0 ? progresoLote.ref : undefined}>
              <h3>
                Lote del {fecha.format(new Date(g.primero.creado))} · {g.primero.creadoPor}
              </h3>
              <span className={s.loteCuenta} aria-live="polite">
                {r.total ? `${r.listos} de ${r.total} ${r.total === 1 ? "creado" : "creados"}` : "Descartado"}
              </span>
            </div>
            {r.total > 0 && <BarraLote r={r} />}
            <ul className={s.leyenda} aria-hidden="true">
              {(
                [
                  ["listos", r.listos, r.listos === 1 ? "creado" : "creados"],
                  ["curso", r.enCurso, "en curso"],
                  ["cola", r.enCola, "en cola"],
                  ["detenido", r.detenidos, r.detenidos === 1 ? "detenido" : "detenidos"],
                  ["error", r.errores, "con error"],
                ] as const
              )
                .filter(([, n]) => n > 0)
                .map(([clave, n, texto]) => (
                  <li key={clave} data-parte={clave}>
                    {n} {texto}
                  </li>
                ))}
            </ul>
            {info?.avisos.map((a) => (
              <p key={a} className={s.aviso}>
                {a}
              </p>
            ))}
            {pausa && enServidor > 0 && (
              <p className={s.aviso} role={pausa.motivo === "autenticar" ? "alert" : "status"}>
                {pausa.motivo === "autenticar" ? (
                  <>
                    <strong>Meta retuvo esta cuenta y pide autenticarla.</strong> Entra al Administrador de anuncios con la cuenta de Facebook que la administra y completa el
                    aviso «Autentica tu cuenta». Kairo vuelve a probar solo en <span className={s.reloj}>{restante(pausa.hasta - ahora)}</span>; no se pierde nada de lo hecho.
                  </>
                ) : (
                  <>
                    Meta pidió una pausa: la cuenta llegó a su límite de solicitudes. Kairo sigue solo en <span className={s.reloj}>{restante(pausa.hasta - ahora)}</span>, sin
                    perder lo ya subido.
                  </>
                )}
              </p>
            )}
            {aLaVista.length > 0 && <ul className={s.filas}>{aLaVista.map((p) => fila(p, true))}</ul>}
            {g.filas.length > FILAS_A_LA_VISTA && (
              <button
                type="button"
                className={s.botonPlano}
                aria-expanded={!largo}
                onClick={() => setDesplegados((actual) => (largo ? [...actual, g.id] : actual.filter((x) => x !== g.id)))}
              >
                {largo ? `Ver los ${g.filas.length} anuncios` : "Ver solo lo que pide atención"}
              </button>
            )}
            {r.total > 0 && <div className={s.cierre}>
              {porActivar.length > 0 && (
                <button type="button" className={s.botonFuerte} disabled={enviando} onClick={() => abrirActivar(porActivar)}>
                  {activandoAqui ? (enPausa ? "Esperando a Meta…" : "Activando…") : porActivar.length === 1 ? "Activar el creado" : `Activar los ${porActivar.length} creados`}
                </button>
              )}
              {enServidor > 0 && (
                <button type="button" className={s.botonPlano} onClick={() => setConfirmar({ detener: g.id, cuantos: enServidor })}>
                  Detener lo que falta
                </button>
              )}
              <span className={s.nota}>
                {enServidor > 0
                  ? `Kairo sigue aunque cierres esta pestaña.${info && info.minutosMinimos > 0 ? ` Faltan al menos ${info.minutosMinimos} min: crea los anuncios de a pocos para que Meta no frene la cuenta.` : ""}`
                  : "Meta revisa cada anuncio aunque esté en pausa."}
              </span>
            </div>}
          </section>
        );
      })}

      {/* Recientes */}
      <section className={s.paso}>
        <h3>Publicados recientemente</h3>
        {!recientes ? (
          <p className={s.nota}>Cargando…</p>
        ) : recientes.filter((p) => p.estado !== "cancelado" && !lote.some((l) => l.id === p.id)).length === 0 ? (
          <p className={s.vacio}>Todavía no se publicó nada desde Kairo en esta tienda.</p>
        ) : (
          <ul className={s.filas}>{recientes.filter((p) => p.estado !== "cancelado" && !lote.some((l) => l.id === p.id)).map((p) => fila(p, false))}</ul>
        )}
      </section>

      {/* Mientras corre y el progreso no se ve: un aviso fijo abajo con el resumen. */}
      {(armando || enMarcha) && !progresoAncla.visible && (
        <div className={s.muelle}>
          {armando ? (
            <>
              <span className={s.andando} aria-hidden="true" />
              <span className={s.muelleTexto}>
                Armando el lote · <span className={s.reloj}>{transcurrido(armando.desde, ahora)}</span>
              </span>
            </>
          ) : (
            <>
              <BarraLote r={resumen} chica />
              <span className={s.muelleTexto}>
                {textoResumen(resumen)}
                {grupos.some((g) => pausaDe(g.id)) && " · cuenta en pausa"}
              </span>
            </>
          )}
          <button type="button" className={s.botonPlano} onClick={irAlProgreso}>
            Ver el lote
          </button>
        </div>
      )}

      {/* Vista previa del creativo */}
      {viendo && (
        <div className={s.velo} role="dialog" aria-modal="true" aria-label={viendo.nombre} onClick={() => setViendo(null)}>
          <div className={s.visor} onClick={(e) => e.stopPropagation()}>
            {viendo.tipo === "video" ? (
              <video src={`/api/marketing/publicador/video?store=${encodeURIComponent(store)}&archivo=${viendo.id}`} controls autoPlay playsInline />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={`/api/marketing/publicador/video?store=${encodeURIComponent(store)}&archivo=${viendo.id}`} alt={viendo.nombre} />
            )}
            <div className={s.visorPie}>
              <span>{viendo.nombre}</span>
              <span>
                {!viendo.problemas.length && (
                  <button type="button" className={s.boton} onClick={() => alternar(viendo)}>
                    {elegidos.includes(viendo.id) ? "Quitar de la selección" : "Elegir"}
                  </button>
                )}
                <button type="button" className={s.botonPlano} onClick={() => setViendo(null)}>
                  Cerrar
                </button>
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Confirmación */}
      {confirmar && (
        <div className={s.velo} role="dialog" aria-modal="true" aria-label="Confirmar">
          <div className={s.dialogo}>
            {confirmar === "crear" ? (
              <>
                <h4>
                  Crear {seleccion.length} {seleccion.length === 1 ? "anuncio" : "anuncios"} en pausa
                </h4>
                <dl className={s.datos}>
                  <div>
                    <dt>Cuenta</dt>
                    <dd>{cuentas.find((c) => c.id === cuenta)?.nombre}</dd>
                  </div>
                  <div>
                    <dt>Campaña</dt>
                    <dd>{(campanas ?? []).find((c) => c.id === campana)?.nombre}</dd>
                  </div>
                  <div>
                    <dt>Conjunto</dt>
                    <dd>{modo === "conjunto_nuevo" ? `Nuevo: «${nombreConjunto.trim()}», copiado de «${(conjuntos ?? []).find((c) => c.id === conjunto)?.nombre}»` : (conjuntos ?? []).find((c) => c.id === conjunto)?.nombre}</dd>
                  </div>
                  {presupuesto != null && (
                    <div>
                      <dt>Presupuesto diario</dt>
                      <dd>{presupuestoEnTexto(presupuesto, moneda)} para el conjunto nuevo (campaña ABO)</dd>
                    </div>
                  )}
                  {esWhatsapp && (modo === "conjunto_nuevo" ? whatsapp || whatsappDelOrigen : whatsappDelOrigen) && (
                    <div>
                      <dt>WhatsApp</dt>
                      <dd>{nombreDeWhatsapp(modo === "conjunto_nuevo" ? whatsapp || whatsappDelOrigen : whatsappDelOrigen)}</dd>
                    </div>
                  )}
                  {identidad && (
                    <div>
                      <dt>Página e Instagram</dt>
                      <dd>
                        {identidad.pagina.nombre ?? `ID ${identidad.pagina.id}`} · {textoInstagram(identidad)}
                        {identidad.acceso === "no" && <span className={s.error}> Kairo no tiene acceso a esta página: los anuncios quedarían en error.</span>}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Textos y botón</dt>
                    <dd>
                      De «{(anuncios ?? []).find((a) => a.id === plantillaId)?.nombre}»{Object.keys(textosCambiados).length ? ", con tus cambios" : ""}
                    </dd>
                  </div>
                </dl>
                <p className={s.nota}>Se suben los archivos a Meta y se crean los anuncios en pausa. Nada empieza a gastar hasta que los actives.</p>
                <div className={s.dialogoPie}>
                  <button type="button" className={s.botonPlano} onClick={() => setConfirmar(null)}>
                    Volver
                  </button>
                  <button type="button" className={s.botonFuerte} onClick={crearLote}>
                    Crear en pausa
                  </button>
                </div>
              </>
            ) : "detener" in confirmar ? (
              <>
                <h4>
                  Descartar {confirmar.cuantos} {confirmar.cuantos === 1 ? "anuncio que falta" : "anuncios que faltan"}
                </h4>
                <p className={s.nota}>Los que ya se crearon en Meta se quedan como están. El que se esté creando ahora mismo puede terminar. Para publicar los demás tendrás que armar otro lote.</p>
                <div className={s.dialogoPie}>
                  <button type="button" className={s.botonPlano} onClick={() => setConfirmar(null)}>
                    Volver
                  </button>
                  <button type="button" className={s.botonFuerte} onClick={() => detenerLote(confirmar.detener)}>
                    Descartar lo que falta
                  </button>
                </div>
              </>
            ) : (
              <>
                <h4>
                  Activar {confirmar.activar.length} {confirmar.activar.length === 1 ? "anuncio" : "anuncios"}
                </h4>
                <p className={s.nota}>Empiezan a correr en cuanto Meta los apruebe y gastan el presupuesto de su campaña (CBO) o de su conjunto (ABO). Si el conjunto es nuevo, también se activa.</p>
                <VolumenDePaginas volumen={volumen} nuevos={confirmar.activar.length} />
                <div className={s.dialogoPie}>
                  <button type="button" className={s.botonPlano} onClick={() => setConfirmar(null)}>
                    Volver
                  </button>
                  <button type="button" className={s.botonFuerte} onClick={() => activar(confirmar.activar)}>
                    Activar
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------ Cupo de Meta */

/** «ahora», «hace 3 min», «hace 1 h»: qué tan fresco es lo que dijo Meta. */
const haceCuanto = (desde: number, ahora: number) => {
  const min = Math.floor((ahora - desde) / 60_000);
  return min < 1 ? "ahora" : min < 60 ? `hace ${min} min` : `hace ${Math.floor(min / 60)} h`;
};

/** Qué se puede hacer en una cuenta según su cupo: seguir, ir despacio o esperar a Meta. */
function estadoDelCupo(v: CupoVisto | undefined, ahora: number): { nivel: "sin" | "libre" | "alto" | "frenada"; cifra: string; texto: string; lleno: number } {
  if (!v) return { nivel: "sin", cifra: "—", texto: "Sin dato todavía", lleno: 0 };
  if (v.hasta && v.hasta > ahora)
    return { nivel: "frenada", cifra: v.uso != null ? `${v.uso} %` : "Tope", texto: `En pausa de Meta · Kairo sigue solo en ${restante(v.hasta - ahora)}`, lleno: 100 };
  // La pausa ya pasó: lo que Meta dijo entonces ya no vale hasta la próxima respuesta.
  if (v.hasta) return { nivel: "libre", cifra: "—", texto: "La pausa terminó: puedes seguir", lleno: 0 };
  if (v.uso == null) return { nivel: "sin", cifra: "—", texto: "Meta no dijo cuánto va", lleno: 0 };
  const renueva = v.renueva && v.renueva > ahora ? ` · vuelve a cero en ${restante(v.renueva - ahora)}` : "";
  if (v.uso >= USO_FRENAR) return { nivel: "alto", cifra: `${v.uso} %`, texto: `Al límite: Kairo va al mínimo para que Meta no la frene${renueva}`, lleno: v.uso };
  if (v.uso >= USO_ALTO) return { nivel: "alto", cifra: `${v.uso} %`, texto: `Cerca del límite: Kairo va más despacio${renueva}`, lleno: v.uso };
  return { nivel: "libre", cifra: `${v.uso} %`, texto: "Puedes seguir", lleno: v.uso };
}

/**
 * Cuánto cupo de solicitudes le queda a cada cuenta en Meta, con lo que Meta
 * contó en la última respuesta: si se puede seguir, si Kairo va despacio para
 * no llegar al tope o cuánto falta para que Meta suelte la cuenta.
 */
function CupoDeMeta({ cuentas, cupos, actual }: { cuentas: Cuenta[]; cupos: Record<string, CupoVisto>; actual: string }) {
  const titulo = useId();
  const [ahora, setAhora] = useState(() => Date.now());
  const conReloj = cuentas.some((c) => (cupos[c.id]?.hasta ?? 0) > ahora || (cupos[c.id]?.renueva ?? 0) > ahora);
  useEffect(() => {
    setAhora(Date.now());
    const reloj = setInterval(() => setAhora(Date.now()), conReloj ? 1000 : 20_000);
    return () => clearInterval(reloj);
  }, [conReloj, cupos]);
  if (!cuentas.length) return null;
  const acceso = cuentas.map((c) => cupos[c.id]?.acceso).find((a): a is AccesoMeta => Boolean(a)) ?? null;
  return (
    <section className={s.cupo} aria-labelledby={titulo}>
      <div className={s.cupoCabeza}>
        <h3 id={titulo}>Cupo de Meta</h3>
        {acceso && (
          <span className={s.cupoAcceso} data-acceso={acceso}>
            Acceso {acceso}
          </span>
        )}
      </div>
      <ul className={s.cupoLista}>
        {cuentas.map((c) => {
          const v = cupos[c.id];
          const e = estadoDelCupo(v, ahora);
          return (
            <li key={c.id} className={s.cupoFila} data-nivel={e.nivel} aria-current={c.id === actual ? "true" : undefined}>
              <span className={s.cupoNombre}>{c.nombre}</span>
              <span
                className={s.cupoBarra}
                role="meter"
                aria-label={`Cupo usado en ${c.nombre}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={e.lleno}
                aria-valuetext={e.cifra === "—" ? "sin dato" : e.cifra}
              >
                <span style={{ transform: `scaleX(${e.lleno / 100})` }} />
              </span>
              <span className={s.cupoCifra}>{e.cifra}</span>
              <span className={s.cupoTexto}>{e.texto}</span>
              <span className={s.cupoVisto}>{v ? haceCuanto(v.visto, ahora) : ""}</span>
            </li>
          );
        })}
      </ul>
      {acceso === "limitado" && (
        <p className={s.nota}>
          Con el acceso limitado, Meta frena cada cuenta tras pocas solicitudes seguidas. No hace falta hacer nada: Kairo espera y sigue solo. El acceso completo llega
          cuando Meta aprueba la app de Kairo.
        </p>
      )}
    </section>
  );
}

/* ------------------------------------------- Anuncios activos por página */

/** Cuántos anuncios activos o en revisión tiene la página y si con estos se pasa del tope de Meta. */
function VolumenDePaginas({ volumen, nuevos }: { volumen: VolumenPagina[] | null; nuevos: number }) {
  if (!volumen) return <p className={s.nota}>Revisando cuántos anuncios activos tiene la página…</p>;
  const aviso = avisoDeVolumen(volumen, nuevos);
  if (!aviso) return null;
  return (
    <div className={aviso.nivel === "ok" ? s.volumen : s.aviso} role={aviso.nivel === "pasa" ? "alert" : undefined}>
      {aviso.lineas.map((linea) => (
        <p key={linea}>{linea}</p>
      ))}
      {aviso.consejo && <p>{aviso.consejo}</p>}
    </div>
  );
}

/* ------------------------------------------------------- Sin acceso a la página */

const enLista = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`);

/** Qué arreglar en Meta cuando Kairo no puede anunciar con la página de la plantilla. */
function QueFalta({ identidad }: { identidad: Identidad }) {
  const d = identidad.diagnostico;
  if (!d) {
    return (
      <p>
        En la Configuración del negocio de Meta, asigna esa página al usuario del sistema de Kairo con permiso de anuncios. Si la página es de otro negocio, primero compártela con el negocio de Kairo.
      </p>
    );
  }
  const quien = d.usuario ? `«${d.usuario.nombre ?? d.usuario.id}»` : "el usuario del token";
  const vistas = d.paginas ?? [];
  const nombres = vistas.length > 6 ? [...vistas.slice(0, 5), `${vistas.length - 5} más`] : vistas;
  return (
    <>
      <p>
        {d.usuario ? (
          <>
            Kairo entra a Meta como <strong>{quien}</strong> (ID {d.usuario.id}).{" "}
          </>
        ) : (
          "Meta no dice con qué usuario entra Kairo. "
        )}
        {d.sinTareaDeAnuncios
          ? `Ese usuario ve la página, pero sin permiso para anunciar: dale «Anuncios» o control total sobre ella.`
          : d.paginas === null
            ? ""
            : vistas.length
              ? `Ve ${vistas.length === 1 ? "1 página" : `${vistas.length} páginas`} (${enLista(nombres)}) y esta no está entre ellas.`
              : "No ve ninguna página."}
      </p>
      {d.faltan && d.faltan.length > 0 ? (
        <p>
          A su token le faltan permisos de páginas: <strong>{enLista(d.faltan)}</strong>. Meta los pide para leer la página y anunciar con ella, aunque esté asignada. En la Configuración del negocio › Usuarios del sistema › {quien}, genera un token nuevo marcando esos permisos y reemplaza con él la variable {d.variable} de Kairo en Vercel.
        </p>
      ) : (
        <p>
          En la Configuración del negocio de Meta, asigna esa página a {quien} con permiso de anuncios. Si la página es de otro negocio, primero compártela con el negocio de Kairo.
        </p>
      )}
    </>
  );
}

/* ------------------------------------------------------------ Buscador */

interface OpcionBuscable {
  id: string;
  nombre: string;
  /** Texto apagado al lado del nombre: "en pausa". En la lista no se repite si es lo que ya dice el grupo. */
  detalle?: string | null;
  /** Título del tramo de la lista: «Activas», «En pausa». Los grupos salen en el orden en que aparecen. */
  grupo?: string;
}

/** Sin mayúsculas ni tildes: «cápsulas» encuentra «CAPSULAS». */
const normalizar = (texto: string) => texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * Una lista larga que se puede escribir para buscar (campañas, conjuntos).
 * Cada palabra escrita tiene que estar en el nombre, en cualquier parte y en
 * cualquier orden. Teclado: flechas, Enter para elegir, Esc para salir.
 */
function Buscador({
  etiqueta,
  opciones,
  valor,
  onChange,
  disabled = false,
  placeholder,
}: {
  etiqueta: string;
  opciones: OpcionBuscable[];
  valor: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  placeholder: string;
}) {
  const base = useId();
  const [abierto, setAbierto] = useState(false);
  const [consulta, setConsulta] = useState("");
  const [activa, setActiva] = useState(0);
  const campo = useRef<HTMLInputElement>(null);
  const elegida = opciones.find((o) => o.id === valor) ?? null;
  const visibles = useMemo(() => {
    const palabras = normalizar(consulta).split(/\s+/).filter(Boolean);
    const halladas = palabras.length ? opciones.filter((o) => palabras.every((p) => normalizar(o.nombre).includes(p))) : opciones;
    // Cada grupo junto, en el orden en que aparece: así el orden de la pantalla es el de las flechas.
    const orden = new Map<string, number>();
    for (const o of halladas) if (o.grupo && !orden.has(o.grupo)) orden.set(o.grupo, orden.size);
    return orden.size ? [...halladas].sort((a, b) => (orden.get(a.grupo ?? "") ?? -1) - (orden.get(b.grupo ?? "") ?? -1)) : halladas;
  }, [opciones, consulta]);
  const tramos = useMemo(() => {
    const salida: { grupo: string | null; desde: number; filas: OpcionBuscable[] }[] = [];
    visibles.forEach((o, i) => {
      const ultimo = salida[salida.length - 1];
      if (ultimo && ultimo.grupo === (o.grupo ?? null)) ultimo.filas.push(o);
      else salida.push({ grupo: o.grupo ?? null, desde: i, filas: [o] });
    });
    return salida;
  }, [visibles]);
  const idOpcion = (i: number) => `${base}-opcion-${i}`;

  const abrir = () => {
    if (abierto || disabled) return;
    setConsulta("");
    setActiva(Math.max(0, opciones.findIndex((o) => o.id === valor)));
    setAbierto(true);
  };
  const elegir = (o: OpcionBuscable) => {
    onChange(o.id);
    setAbierto(false);
  };
  useEffect(() => {
    if (abierto) document.getElementById(idOpcion(activa))?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto, activa]);

  const teclas = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!abierto) return abrir();
      const paso = e.key === "ArrowDown" ? 1 : -1;
      setActiva((i) => (visibles.length ? (i + paso + visibles.length) % visibles.length : 0));
    } else if (e.key === "Enter" && abierto) {
      e.preventDefault();
      if (visibles[activa]) elegir(visibles[activa]);
    } else if (e.key === "Escape" && abierto) {
      e.preventDefault();
      setAbierto(false);
    }
  };

  return (
    <div className={s.etiqueta}>
      <span id={`${base}-etiqueta`}>{etiqueta}</span>
      <div className={s.buscador} data-abierto={abierto || undefined}>
        <input
          ref={campo}
          className={s.campo}
          role="combobox"
          aria-labelledby={`${base}-etiqueta`}
          aria-expanded={abierto}
          aria-controls={`${base}-lista`}
          aria-autocomplete="list"
          aria-activedescendant={abierto && visibles[activa] ? idOpcion(activa) : undefined}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={abierto ? (elegida ? `Buscar (ahora: ${elegida.nombre})` : "Escribe para buscar…") : placeholder}
          value={abierto ? consulta : elegida ? `${elegida.nombre}${elegida.detalle ? ` (${elegida.detalle})` : ""}` : ""}
          // Al llegar con Tab, el nombre queda seleccionado: lo que se escriba lo reemplaza y abre la lista.
          onFocus={(e) => e.target.select()}
          onClick={abrir}
          onBlur={() => setAbierto(false)}
          onKeyDown={teclas}
          onChange={(e) => {
            setConsulta(e.target.value);
            setActiva(0);
            setAbierto(true);
          }}
        />
        {abierto && (
          // Un clic en la lista no le quita el foco al campo: así no se cierra antes de elegir.
          <div className={s.buscadorCaja} onMouseDown={(e) => e.preventDefault()}>
            <div id={`${base}-lista`} role="listbox" aria-labelledby={`${base}-etiqueta`} className={s.buscadorLista}>
              {tramos.map((tramo) => (
                <ul
                  key={`${tramo.grupo ?? ""}-${tramo.desde}`}
                  role={tramo.grupo ? "group" : "none"}
                  aria-labelledby={tramo.grupo ? `${base}-grupo-${tramo.desde}` : undefined}
                >
                  {tramo.grupo && (
                    <li role="presentation" id={`${base}-grupo-${tramo.desde}`} className={s.buscadorGrupo}>
                      {tramo.grupo} · {tramo.filas.length}
                    </li>
                  )}
                  {tramo.filas.map((o, j) => {
                    const i = tramo.desde + j;
                    return (
                      <li
                        key={o.id}
                        id={idOpcion(i)}
                        role="option"
                        aria-selected={i === activa}
                        data-elegida={o.id === valor || undefined}
                        onMouseEnter={() => setActiva(i)}
                        onClick={() => elegir(o)}
                      >
                        <span>{o.nombre}</span>
                        {o.detalle && normalizar(o.detalle) !== normalizar(o.grupo ?? "") && <span className={s.buscadorDetalle}>{o.detalle}</span>}
                      </li>
                    );
                  })}
                </ul>
              ))}
            </div>
            <p className={s.buscadorPie} role="status">
              {!visibles.length
                ? `Ninguna coincide con «${consulta.trim()}».`
                : consulta.trim()
                  ? `${visibles.length} de ${opciones.length}`
                  : `${opciones.length} · escribe para buscar`}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/** Por qué se ven menos textos que en la plantilla. */
function textosRecortados(deMas: NonNullable<Plantilla["textosDeMas"]>): string {
  const partes = [
    deMas.cuerpos ? `${TEXTOS_MAX + deMas.cuerpos} textos principales` : "",
    deMas.titulos ? `${TEXTOS_MAX + deMas.titulos} títulos` : "",
    deMas.descripciones ? `${TEXTOS_MAX + deMas.descripciones} descripciones` : "",
  ].filter(Boolean);
  return `La plantilla trae ${enLista(partes)}. Meta acepta hasta ${TEXTOS_MAX} de cada tipo, así que Kairo usa los ${TEXTOS_MAX} primeros.`;
}

function ListaTextos({ titulo, valores, onChange, largo = false }: { titulo: string; valores: string[]; onChange: (v: string[]) => void; largo?: boolean }) {
  const cambiar = (i: number, valor: string) => onChange(valores.map((v, j) => (j === i ? valor : v)));
  return (
    <fieldset className={s.lista}>
      <legend>
        {titulo} ({valores.filter((v) => v.trim()).length} de {TEXTOS_MAX})
      </legend>
      {valores.map((valor, i) => (
        <div key={i} className={s.listaFila}>
          {largo ? (
            <textarea className={s.campo} rows={4} value={valor} aria-label={`${titulo} ${i + 1}`} onChange={(e) => cambiar(i, e.target.value)} />
          ) : (
            <input className={s.campo} value={valor} aria-label={`${titulo} ${i + 1}`} onChange={(e) => cambiar(i, e.target.value)} />
          )}
          <button type="button" className={s.botonPlano} onClick={() => onChange(valores.filter((_, j) => j !== i))} aria-label={`Quitar ${titulo.toLowerCase()} ${i + 1}`}>
            Quitar
          </button>
        </div>
      ))}
      {valores.length < TEXTOS_MAX && (
        <button type="button" className={s.botonPlano} onClick={() => onChange([...valores, ""])}>
          Agregar opción
        </button>
      )}
    </fieldset>
  );
}
