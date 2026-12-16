"use client";
// Marketing › Publicar (15/12/2026): crea anuncios en Meta a partir de los
// videos e imágenes de una carpeta de Drive. Un anuncio por archivo, todo EN
// PAUSA; activar es otro clic. La pantalla nunca decide nada sola: cada paso
// lo pide la persona y el servidor vuelve a comprobarlo todo
// (app/api/marketing/publicador/route.ts).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { palabrasDeBusqueda } from "@/lib/drive";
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
}
interface Estado {
  drive: { listo: boolean; correo: string | null; motivo: string | null };
  meta: { listo: boolean; motivo: string | null; permiso: string; cuentas: Cuenta[] };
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
}
interface Plantilla {
  tipo: "video" | "imagen";
  destino: "whatsapp" | "web" | "otro";
  enlace: string | null;
  boton: { type: string } | null;
  cuerpos: string[];
  titulos: string[];
  descripciones: string[];
  miniatura: string | null;
}
interface Anuncio {
  id: string;
  nombre: string;
  estado: string;
  plantilla: Plantilla | null;
  motivo: string | null;
}
interface Publicacion {
  id: number;
  lote: string;
  campana: { id: string; nombre: string };
  conjunto: { id: string; nombre: string; nuevo: boolean };
  archivo: { id: string; nombre: string; tipo: "video" | "imagen" };
  anuncio: string;
  adId: string | null;
  estado: "pendiente" | "subiendo" | "procesando" | "creado" | "activo" | "error" | "cancelado";
  avance: number | null;
  error: string | null;
  conCreativo: boolean;
  enMeta: { clave: string; etiqueta: string; motivo: string | null } | null;
  creadoPor: string;
  creado: string;
  activacion?: string | null;
}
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

  const api = useCallback(
    async <T,>(consulta: string, cuerpo?: Record<string, unknown>): Promise<{ ok: true; datos: T } | { ok: false; error: string; status: number }> => {
      try {
        const res = await fetch(`/api/marketing/publicador${consulta}${consulta.includes("?") ? "&" : "?"}store=${encodeURIComponent(store)}`, {
          method: cuerpo ? "POST" : "GET",
          cache: "no-store",
          ...(cuerpo ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...cuerpo, store }) } : {}),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: typeof json.error === "string" ? json.error : "No se pudo completar.", status: res.status };
        return { ok: true, datos: json as T };
      } catch {
        return { ok: false, error: "Sin conexión con Kairo. Vuelve a intentarlo.", status: 0 };
      }
    },
    [store],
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

  /* Cuadrícula */
  const [busqueda, setBusqueda] = useState("");
  const [tipo, setTipo] = useState<"todos" | "video" | "imagen">("todos");
  const [soloNuevos, setSoloNuevos] = useState(false);
  const [orden, setOrden] = useState<"nombre" | "reciente">("nombre");
  const [elegidos, setElegidos] = useState<string[]>([]);
  const [viendo, setViendo] = useState<Creativo | null>(null);
  const palabras = useMemo(() => palabrasDeBusqueda(busqueda), [busqueda]);
  const visibles = useMemo(() => {
    const filtrados = (creativos ?? []).filter(
      (c) =>
        (tipo === "todos" || c.tipo === tipo) &&
        (!soloNuevos || !c.publicado) &&
        palabras.every((p) => c.nombre.toLowerCase().includes(p)),
    );
    return orden === "reciente" ? [...filtrados].sort((a, b) => (b.modificado ?? "").localeCompare(a.modificado ?? "")) : filtrados;
  }, [creativos, palabras, tipo, soloNuevos, orden]);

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

  /* Destino */
  const cuentas = useMemo(() => (estado?.meta.cuentas ?? []).filter((c) => c.activa), [estado]);
  const [cuenta, setCuenta] = useState("");
  const [modo, setModo] = useState<Modo>("conjunto_nuevo");
  const [campanas, setCampanas] = useState<Campana[] | null>(null);
  const [campana, setCampana] = useState("");
  const [conjuntos, setConjuntos] = useState<Conjunto[] | null>(null);
  const [conjunto, setConjunto] = useState("");
  const [anuncios, setAnuncios] = useState<Anuncio[] | null>(null);
  const [plantillaId, setPlantillaId] = useState("");
  const [nombreConjunto, setNombreConjunto] = useState("");
  const [destinoError, setDestinoError] = useState("");

  useEffect(() => {
    if (cuentas.length && !cuentas.some((c) => c.id === cuenta)) setCuenta(cuentas[0].id);
  }, [cuentas, cuenta]);
  useEffect(() => {
    setCampanas(null);
    setCampana("");
    setDestinoError("");
    if (!cuenta) return;
    let vivo = true;
    api<{ campanas: Campana[] }>(`?ver=campanas&cuenta=${cuenta}`).then((r) => {
      if (!vivo) return;
      if (r.ok) setCampanas(r.datos.campanas);
      else setDestinoError(r.error);
    });
    return () => {
      vivo = false;
    };
  }, [api, cuenta]);
  const campanasDelModo = useMemo(() => (campanas ?? []).filter((c) => modo === "conjunto" || c.cbo), [campanas, modo]);
  useEffect(() => {
    if (!campanasDelModo.some((c) => c.id === campana)) setCampana("");
  }, [campanasDelModo, campana]);
  useEffect(() => {
    setConjuntos(null);
    setConjunto("");
    if (!cuenta || !campana) return;
    let vivo = true;
    api<{ conjuntos: Conjunto[] }>(`?ver=conjuntos&cuenta=${cuenta}&campana=${campana}`).then((r) => {
      if (!vivo) return;
      if (r.ok) {
        setConjuntos(r.datos.conjuntos);
        if (r.datos.conjuntos.length === 1) setConjunto(r.datos.conjuntos[0].id);
      } else setDestinoError(r.error);
    });
    return () => {
      vivo = false;
    };
  }, [api, cuenta, campana]);
  useEffect(() => {
    setAnuncios(null);
    setPlantillaId("");
    if (!cuenta || !conjunto) return;
    let vivo = true;
    api<{ anuncios: Anuncio[] }>(`?ver=anuncios&cuenta=${cuenta}&conjunto=${conjunto}`).then((r) => {
      if (!vivo) return;
      if (r.ok) {
        setAnuncios(r.datos.anuncios);
        setPlantillaId(r.datos.anuncios.find((a) => a.plantilla)?.id ?? "");
      } else setDestinoError(r.error);
    });
    return () => {
      vivo = false;
    };
  }, [api, cuenta, conjunto]);
  const plantilla = useMemo(() => (anuncios ?? []).find((a) => a.id === plantillaId)?.plantilla ?? null, [anuncios, plantillaId]);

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
  const [lote, setLote] = useState<Publicacion[]>([]);
  const [recientes, setRecientes] = useState<Publicacion[] | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [envioError, setEnvioError] = useState("");
  const [confirmar, setConfirmar] = useState<null | "crear" | { activar: number[] }>(null);
  const corriendo = useRef(new Set<number>());

  const cargarRecientes = useCallback(async () => {
    const r = await api<{ publicaciones: Publicacion[] }>("?ver=recientes");
    if (r.ok) setRecientes(r.datos.publicaciones);
  }, [api]);
  useEffect(() => {
    setRecientes(null);
    setLote([]);
    cargarRecientes();
  }, [cargarRecientes]);

  /** Anuncios que esta pestaña está avanzando ahora mismo. */
  const [activos, setActivos] = useState<number[]>([]);
  const [loteAviso, setLoteAviso] = useState("");
  const ponerError = useCallback((id: number, error: string) => {
    setLote((actual) => actual.map((x) => (x.id === id ? { ...x, error } : x)));
    setRecientes((actual) => (actual ? actual.map((x) => (x.id === id ? { ...x, error } : x)) : actual));
  }, []);
  const poner = useCallback((p: Publicacion) => {
    setLote((actual) => actual.map((x) => (x.id === p.id ? { ...x, ...p } : x)));
    setRecientes((actual) => (actual ? actual.map((x) => (x.id === p.id ? { ...x, ...p } : x)) : actual));
  }, []);

  /** Avanza un anuncio hasta que quede creado, falle o haya que esperar a otra persona. */
  const correr = useCallback(
    async (id: number, simple = false) => {
      if (corriendo.current.has(id)) return;
      corriendo.current.add(id);
      setActivos((actual) => [...actual, id]);
      try {
        for (let vuelta = 0; vuelta < 400; vuelta++) {
          const r = await api<{ publicacion: Publicacion; seguir?: boolean; ocupado?: boolean }>("", { accion: "paso", id, simple });
          if (!r.ok) {
            // 429/502/504 o sin red: se corta aquí y el renglón ofrece «Continuar».
            ponerError(id, `${r.error} Lo ya subido no se pierde: pulsa «Continuar».`);
            return;
          }
          poner(r.datos.publicacion);
          if (!r.datos.seguir) return;
          await espera(r.datos.ocupado ? 5000 : r.datos.publicacion.estado === "procesando" ? 4000 : 300);
        }
      } finally {
        corriendo.current.delete(id);
        setActivos((actual) => actual.filter((x) => x !== id));
      }
    },
    [api, poner, ponerError],
  );
  /** Varios anuncios, de a dos a la vez: sin ráfagas contra Meta. */
  const correrVarios = useCallback(
    async (ids: number[], simple = false) => {
      const cola = [...ids];
      const trabajador = async () => {
        for (let id = cola.shift(); id !== undefined; id = cola.shift()) await correr(id, simple);
      };
      await Promise.all([trabajador(), trabajador()]);
      cargarRecientes();
    },
    [correr, cargarRecientes],
  );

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
              : seleccion.some((c) => !nombreDe(c).trim())
                ? "Cada anuncio necesita un nombre."
                : "";

  const crearLote = async () => {
    setConfirmar(null);
    setEnviando(true);
    setEnvioError("");
    const r = await api<{ lote: string; publicaciones: Publicacion[]; aviso?: string | null }>("", {
      accion: "lote",
      cuenta,
      destino: modo === "conjunto" ? { tipo: "conjunto", adsetId: conjunto } : { tipo: "conjunto_nuevo", campaignId: campana, adsetOrigen: conjunto, nombre: nombreConjunto.trim() },
      plantillaAd: plantillaId,
      archivos: seleccion.map((c) => ({ id: c.id, nombre: nombreDe(c).trim() })),
      textos: textosCambiados,
    });
    setEnviando(false);
    if (!r.ok) {
      setEnvioError(r.error);
      return;
    }
    setLote(r.datos.publicaciones);
    setLoteAviso(r.datos.aviso ?? "");
    setElegidos([]);
    correrVarios(r.datos.publicaciones.map((p) => p.id));
  };

  const activar = async (ids: number[]) => {
    setConfirmar(null);
    setEnviando(true);
    const r = await api<{ publicaciones: Publicacion[] }>("", { accion: "activar", ids });
    setEnviando(false);
    if (!r.ok) {
      setEnvioError(r.error);
      return;
    }
    r.datos.publicaciones.forEach((p) => poner(p.activacion ? { ...p, error: p.activacion } : p));
    cargarRecientes();
  };
  const reintentar = async (p: Publicacion, simple: boolean) => {
    const r = await api<{ publicacion: Publicacion }>("", { accion: "reintentar", id: p.id });
    if (r.ok) {
      poner(r.datos.publicacion);
      correrVarios([p.id], simple);
    } else ponerError(p.id, r.error);
  };
  const descartar = async (p: Publicacion) => {
    const r = await api<{ publicacion: Publicacion }>("", { accion: "cancelar", id: p.id });
    if (r.ok) poner(r.datos.publicacion);
    else ponerError(p.id, r.error);
  };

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
  const porActivar = lote.filter((p) => p.estado === "creado").map((p) => p.id);
  const sinTerminar = (p: Publicacion) => ["pendiente", "subiendo", "procesando"].includes(p.estado);
  const enMarcha = lote.some((p) => sinTerminar(p) && activos.includes(p.id));

  const fila = (p: Publicacion, conLote: boolean) => (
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
        <span className={s.estado} data-estado={p.estado}>
          {ETIQUETA_ESTADO[p.estado]}
          {p.estado === "subiendo" && p.avance != null ? ` ${Math.round(p.avance * 100)} %` : ""}
        </span>
        {p.enMeta && (p.estado === "creado" || p.estado === "activo") && (
          <span className={s.enMeta} data-clave={p.enMeta.clave}>
            Meta: {p.enMeta.etiqueta}
            {p.enMeta.motivo ? `. ${p.enMeta.motivo}` : ""}
          </span>
        )}
        {p.estado === "subiendo" && p.avance != null && <span className={s.barra} style={{ "--avance": p.avance } as React.CSSProperties} aria-hidden="true" />}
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
        {/* Sin terminar y nadie lo está avanzando en esta pestaña: se cortó (red, tiempo) o viene de antes. */}
        {sinTerminar(p) && !activos.includes(p.id) && (
          <>
            <button type="button" className={s.boton} onClick={() => correrVarios([p.id])}>
              Continuar
            </button>
            {!p.adId && (
              <button type="button" className={s.botonPlano} onClick={() => descartar(p)}>
                Descartar
              </button>
            )}
          </>
        )}
        {p.estado === "creado" && (
          <button type="button" className={s.boton} onClick={() => setConfirmar({ activar: [p.id] })}>
            Activar
          </button>
        )}
      </div>
    </li>
  );

  return (
    <section className={s.view}>
      <header className={s.head}>
        <h2 className={s.title}>Publicar anuncios</h2>
        <p className={s.sub}>
          Un anuncio por cada video o imagen de tu carpeta de Drive. Todo se crea <strong>en pausa</strong>: lo revisas y lo activas tú. Hasta {tope} anuncios por lote.
        </p>
      </header>

      {!listo && (
        <ul className={s.pendientes}>
          {!estado.drive.listo && <li>{estado.drive.motivo ?? "Drive: pendiente de configurar."}</li>}
          {!estado.meta.listo && <li>{estado.meta.motivo ?? "Meta: pendiente de configurar."}</li>}
          {!estado.tabla && <li>Pendiente: aplicar la migración del Publicador (tabla marketing_publicaciones).</li>}
        </ul>
      )}
      {estado.meta.listo && estado.meta.permiso === "no" && <p className={s.aviso}>El token de Meta de esta tienda no tiene permiso para crear anuncios (ads_management).</p>}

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
              <strong>Conjunto nuevo en una CBO</strong>
              <span>Usa el presupuesto de la campaña. Copia la configuración de un conjunto tuyo.</span>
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
            <label className={s.etiqueta}>
              {modo === "conjunto_nuevo" ? "Campaña CBO" : "Campaña"}
              <select className={s.campo} value={campana} onChange={(e) => setCampana(e.target.value)} disabled={!campanas}>
                <option value="">{campanas ? "Elige una campaña" : "Cargando…"}</option>
                {campanasDelModo.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nombre}
                    {c.estado !== "ACTIVE" ? " (en pausa)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className={s.etiqueta}>
              {modo === "conjunto_nuevo" ? "Copiar la configuración de" : "Conjunto de anuncios"}
              <select className={s.campo} value={conjunto} onChange={(e) => setConjunto(e.target.value)} disabled={!conjuntos}>
                <option value="">{campana ? (conjuntos ? "Elige un conjunto" : "Cargando…") : "Primero la campaña"}</option>
                {(conjuntos ?? []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nombre}
                    {c.estado !== "ACTIVE" ? " (en pausa)" : ""}
                  </option>
                ))}
              </select>
            </label>
            {modo === "conjunto_nuevo" && (
              <label className={s.etiqueta}>
                Nombre del conjunto nuevo
                <input className={s.campo} value={nombreConjunto} maxLength={200} onChange={(e) => setNombreConjunto(e.target.value)} />
              </label>
            )}
          </div>
          {modo === "conjunto_nuevo" && conjunto && (
            <p className={s.nota}>El conjunto nuevo hereda la segmentación, las exclusiones, el píxel o el WhatsApp y la puja del conjunto elegido. Queda en pausa hasta que actives sus anuncios.</p>
          )}
          {destinoError && <p className={s.error}>{destinoError}</p>}
        </section>
      )}

      {/* 3. Plantilla */}
      {creativos && conjunto && (
        <section className={s.paso}>
          <h3>
            <span className={s.num}>3</span> Textos y botón
          </h3>
          <label className={s.etiqueta}>
            Copiar de este anuncio
            <select className={s.campo} value={plantillaId} onChange={(e) => setPlantillaId(e.target.value)} disabled={!anuncios}>
              <option value="">{anuncios ? (anuncios.some((a) => a.plantilla) ? "Elige un anuncio" : "Ningún anuncio de este conjunto sirve de plantilla") : "Cargando…"}</option>
              {(anuncios ?? []).map((a) => (
                <option key={a.id} value={a.id} disabled={!a.plantilla}>
                  {a.nombre}
                  {a.estado !== "ACTIVE" ? " (en pausa)" : ""}
                  {a.plantilla ? "" : " · no sirve de plantilla"}
                </option>
              ))}
            </select>
          </label>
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
                <div>
                  <dt>Opciones de texto</dt>
                  <dd>
                    {cuerpos.filter((t) => t.trim()).length} textos · {titulos.filter((t) => t.trim()).length} títulos · {descripciones.filter((t) => t.trim()).length} descripciones
                  </dd>
                </div>
              </dl>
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
            <button type="button" className={s.botonFuerte} disabled={Boolean(falta) || enviando || !listo || enMarcha} onClick={() => setConfirmar("crear")}>
              {enviando ? "Preparando…" : `Crear ${seleccion.length} ${seleccion.length === 1 ? "anuncio" : "anuncios"} en pausa`}
            </button>
            {falta && <span className={s.nota}>{falta}</span>}
            {envioError && <span className={s.error}>{envioError}</span>}
          </div>
        </section>
      )}

      {/* Lote en curso */}
      {lote.length > 0 && (
        <section className={s.paso}>
          <h3>Este lote</h3>
          {loteAviso && <p className={s.aviso}>{loteAviso}</p>}
          <ul className={s.filas}>{lote.map((p) => fila(p, true))}</ul>
          <div className={s.cierre}>
            <button type="button" className={s.botonFuerte} disabled={!porActivar.length || enviando} onClick={() => setConfirmar({ activar: porActivar })}>
              Activar los {porActivar.length} creados
            </button>
            <span className={s.nota}>{enMarcha ? "No cierres esta pestaña mientras se suben los videos. Si la cierras, puedes continuar desde «Publicados recientemente»." : "Meta revisa cada anuncio aunque esté en pausa."}</span>
          </div>
        </section>
      )}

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
            ) : (
              <>
                <h4>
                  Activar {confirmar.activar.length} {confirmar.activar.length === 1 ? "anuncio" : "anuncios"}
                </h4>
                <p className={s.nota}>Empiezan a correr en cuanto Meta los apruebe y usan el presupuesto de su campaña. Si el conjunto es nuevo, también se activa.</p>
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

function ListaTextos({ titulo, valores, onChange, largo = false }: { titulo: string; valores: string[]; onChange: (v: string[]) => void; largo?: boolean }) {
  const cambiar = (i: number, valor: string) => onChange(valores.map((v, j) => (j === i ? valor : v)));
  return (
    <fieldset className={s.lista}>
      <legend>
        {titulo} ({valores.filter((v) => v.trim()).length})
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
      {valores.length < 10 && (
        <button type="button" className={s.botonPlano} onClick={() => onChange([...valores, ""])}>
          Agregar opción
        </button>
      )}
    </fieldset>
  );
}
