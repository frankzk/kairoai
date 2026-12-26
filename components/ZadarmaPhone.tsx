"use client";

import { useEffect, useRef, useState } from "react";
import type { RTCSession } from "jssip/lib/RTCSession";
import type { UA } from "jssip/lib/UA";
import { AvisoTelefono, BarraLlamada, type EstadoLlamada } from "@/components/BarraLlamada";
import { getVendedoraId, onVendedoraChange } from "@/lib/vendedora";
import {
  avisarFalloProveedor,
  avisarResultadoLlamada,
  onDespertarTelefono,
  onMarcarZadarma,
  publicarEstadoTelefono,
  sugerenciaDeLlamada,
  type ContextoLlamada,
} from "@/lib/telefonia-cliente";
import {
  ZADARMA_ICE,
  ZADARMA_USER_AGENT,
  causaParaSugerencia,
  credencialesDeWebphone,
  destinoSip,
  esFalloDelProveedor,
  mensajeDeCausa,
  pedirDatosWebphone,
  type CredencialesSip,
} from "@/lib/zadarma-webrtc";

// Teléfono de Zadarma con la interfaz de Kairo (lib/zadarma-webrtc.ts explica
// cómo se conecta). Igual que el de Telnyx: la barra de la llamada es nuestra
// (components/BarraLlamada.tsx) y marca al cliente DIRECTO desde la extensión
// de la asesora, sin la pata previa que timbraba su teléfono.
//
// Zadarma cobra por segundo: por eso aquí no hay freno de buzón.

const AUDIO_ID = "kairo-zadarma-audio";
// Tope de la búsqueda de rutas de audio (ICE): sin él, Chrome puede tardar
// ~40 s en mandar la llamada si un servidor no responde.
const ICE_MAX_MS = 3_000;
// Reintentos cada vez más espaciados: con uno fijo cada 15 s, varias pestañas
// fallando a la vez hicieron que Zadarma frenara a Kairo ("rate limit by IP").
const REINTENTOS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
const OPCIONES_MEDIA = { mediaConstraints: { audio: true, video: false }, pcConfig: { iceServers: ZADARMA_ICE } };

// La extensión la tiene quien llama (lib/zadarma-prestamos.ts). Al abrir se
// toma una si hay libres; si no, el teléfono queda en reposo (sin avisar nada) y
// consigue una en el momento de pulsar «Llamar». Cada minuto se avisa que la
// página sigue abierta; sin aviso 2 min, se libera.
const LATIDO_MS = 60_000;

/** Ninguna extensión disponible: no es un error, el teléfono queda en reposo. */
class SinExtension extends Error {}

// Los datos de conexión de cada extensión que ya usó esta página: al recuperar
// una conocida se ahorra una consulta a Zadarma. Se olvidan si los rechaza.
const conocidas = new Map<string, { key: string; cred: CredencialesSip }>();

const urlWebphone = (store: string) => `/api/zadarma/webphone?store=${encodeURIComponent(store)}`;

async function credenciales(
  vendedoraId: number,
  store: string,
  opciones: { forzar: boolean; llamar: boolean },
): Promise<{ cred: CredencialesSip; conocida: boolean }> {
  const extra = `${opciones.forzar ? "&force=1" : ""}${opciones.llamar ? "&llamar=1" : ""}`;
  const res = await fetch(`${urlWebphone(store)}&vendedora_id=${vendedoraId}&dinamica=1${extra}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as { sip?: string; key?: string; error?: string; code?: string };
  if (data.code === "sin_extension") throw new SinExtension(data.error);
  if (!res.ok || !data.sip || !data.key) throw new Error(data.error || "No se pudo preparar el teléfono de Zadarma.");
  const previa = conocidas.get(data.sip);
  if (!opciones.forzar && previa?.key === data.key) return { cred: previa.cred, conocida: true };
  const cred = credencialesDeWebphone(data.sip, await pedirDatosWebphone(data.key, data.sip));
  conocidas.set(data.sip, { key: data.key, cred });
  return { cred, conocida: false };
}

function numeroDe(session: RTCSession): string {
  const uri = session.remote_identity?.uri;
  return String(uri?.user ?? "");
}

export default function ZadarmaPhone({ store }: { store: string }) {
  const [vendedoraId, setVendedora] = useState<number | null>(null);
  const [listo, setListo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [estado, setEstado] = useState<EstadoLlamada | null>(null);
  const [detalle, setDetalle] = useState<string | null>(null);
  const [desde, setDesde] = useState<number | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());
  const [silenciado, setSilenciado] = useState(false);
  const [reposo, setReposo] = useState(false);
  const [intento, setIntento] = useState(0);
  // Cómo se conecta el próximo intento: para llamar ya, o con llave nueva.
  const proximo = useRef({ llamar: false, forzar: false });
  const ua = useRef<UA | null>(null);
  const dominio = useRef<string>("");
  // La extensión prestada en esta conexión.
  const extension = useRef<string>("");
  const sesion = useRef<RTCSession | null>(null);
  const contexto = useRef<ContextoLlamada>({});
  const timbreDesde = useRef<number | null>(null);
  const contestada = useRef(false);
  const sono = useRef(false);

  useEffect(() => {
    setVendedora(getVendedoraId());
    return onVendedoraChange(setVendedora);
  }, []);

  /** Le cuenta al servidor en qué está la extensión. */
  const avisar = (accion: "latido" | "fin", enLlamada = false) => {
    const sip = extension.current;
    if (!sip) return Promise.resolve(null);
    return fetch(urlWebphone(store), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accion, sip, vendedora_id: vendedoraId, en_llamada: enLlamada, dinamica: true }),
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ ok?: boolean; sip?: string | null }>) : null))
      .catch(() => null);
  };
  const avisarRef = useRef(avisar);
  avisarRef.current = avisar;

  // «Llamar» sin extensión (o con una que ya es de otra persona): consigue una.
  useEffect(
    () =>
      onDespertarTelefono(() => {
        if (sesion.current) return;
        proximo.current = { llamar: true, forzar: false };
        setListo(false);
        setError(null);
        setReposo(false);
        // Ya mismo, sin esperar a pintar: el botón está mirando este estado.
        publicarEstadoTelefono({ proveedor: "zadarma", listo: false, enCurso: false });
        setIntento((n) => n + 1);
      }),
    [],
  );

  // Una conexión por asesora. Si Zadarma rechaza la clave, se pide una llave
  // nueva una vez; si no conecta, se reintenta solo cada 15 s.
  useEffect(() => {
    if (!vendedoraId) return;
    let vivo = true;
    let reintento: number | undefined;
    let { forzar, llamar } = proximo.current;
    proximo.current = { llamar: false, forzar: false };
    let agente: UA | null = null;
    let fallos = 0;
    const reintentar = () => {
      const espera = REINTENTOS_MS[Math.min(fallos, REINTENTOS_MS.length - 1)];
      fallos += 1;
      reintento = window.setTimeout(() => vivo && void conectar(), espera);
    };

    // Cierra la conexión sin que sus últimos avisos cuenten como un error.
    const soltar = () => {
      const anterior = agente;
      agente = null;
      if (ua.current === anterior) ua.current = null;
      try {
        anterior?.stop();
      } catch {
        // ya estaba detenido
      }
    };
    // Sin extensión: suelta la conexión y, cada tanto, toma una si quedó libre.
    const descansar = () => {
      extension.current = "";
      setListo(false);
      setReposo(true);
      soltar();
      reintento = window.setTimeout(() => vivo && void conectar(), LATIDO_MS);
    };

    const conectar = async () => {
      setListo(false);
      const paraLlamar = llamar;
      llamar = false;
      try {
        const { cred, conocida } = await credenciales(vendedoraId, store, { forzar, llamar: paraLlamar });
        if (!vivo) return;
        setReposo(false);
        extension.current = cred.authUser;
        const JsSIP = (await import("jssip")).default;
        if (!vivo) return;
        dominio.current = cred.domain;
        const este = new JsSIP.UA({
          sockets: [new JsSIP.WebSocketInterface(cred.wsUrl)],
          uri: cred.uri,
          authorization_user: cred.authUser,
          password: cred.password,
          register: true,
          user_agent: ZADARMA_USER_AGENT,
          connection_recovery_min_interval: 2,
          connection_recovery_max_interval: 30,
        });
        agente = este;
        ua.current = este;
        const vigente = () => vivo && agente === este;
        este.on("registered", () => {
          if (!vigente()) return;
          forzar = false;
          fallos = 0;
          setError(null);
          setListo(true);
        });
        este.on("unregistered", () => vigente() && setListo(false));
        este.on("disconnected", () => {
          if (!vigente()) return;
          setListo(false);
          setError("Se perdió la conexión con Zadarma: reconectando…");
        });
        este.on("registrationFailed", (e: { cause?: string }) => {
          if (!vigente()) return;
          setListo(false);
          if (conocida) {
            // Los datos guardados ya no sirven: se piden de nuevo, enseguida.
            conocidas.delete(cred.authUser);
            soltar();
            void conectar();
            return;
          }
          setError(mensajeDeCausa(e.cause));
          soltar();
          // Llave nueva solo una vez seguida: el servidor la renueva como
          // mucho cada 5 min (lib/zadarma-webrtc-db.ts).
          forzar = e.cause === "Authentication Error" && fallos === 0;
          reintentar();
        });
        este.on("newRTCSession", (e: { originator: string; session: RTCSession }) => {
          if (e.originator !== "remote") return;
          // Una llamada a la vez: la segunda recibe "ocupado".
          if (sesion.current) {
            e.session.terminate({ status_code: 486, reason_phrase: "Busy Here" });
            return;
          }
          seguirRef.current(e.session, "entrante");
          setDetalle(numeroDe(e.session) ? `+${numeroDe(e.session)}` : null);
        });
        este.start();
      } catch (err) {
        if (!vivo) return;
        if (err instanceof SinExtension) {
          setError(paraLlamar ? err.message : null);
          descansar();
          return;
        }
        setListo(false);
        setError(err instanceof Error ? err.message : "No se pudo conectar con Zadarma.");
        forzar = false;
        reintentar();
      }
    };
    void conectar();

    // Señal de vida: renueva el préstamo. Si la extensión ya no es suya (la tomó
    // quien iba a llamar), se conecta con otra libre o queda en reposo.
    const latido = window.setInterval(() => {
      const sip = extension.current;
      if (!sip || !vivo) return;
      void avisarRef.current("latido", Boolean(sesion.current)).then((d) => {
        // Mientras respondía pudo empezar una llamada o cambiar de extensión.
        if (!vivo || d?.ok !== false || sesion.current || extension.current !== sip) return;
        if (d.sip) setIntento((n) => n + 1);
        else descansar();
      });
    }, LATIDO_MS);
    // Al cerrar la página la extensión vuelve al grupo de inmediato.
    const devolver = () => {
      const sip = extension.current;
      if (!sip) return;
      const cuerpo = JSON.stringify({ accion: "devolver", sip });
      if (!navigator.sendBeacon?.(urlWebphone(store), cuerpo)) {
        void fetch(urlWebphone(store), { method: "POST", body: cuerpo, keepalive: true }).catch(() => undefined);
      }
      extension.current = "";
    };
    window.addEventListener("pagehide", devolver);

    return () => {
      vivo = false;
      window.clearInterval(latido);
      window.removeEventListener("pagehide", devolver);
      devolver();
      window.clearTimeout(reintento);
      soltar();
      setListo(false);
    };
    // intento: "Reconectar teléfono" fuerza una conexión nueva.
  }, [vendedoraId, intento, store]);

  // Audio del cliente. Zadarma manda el audio sin "stream" asociado (su SDP
  // no trae msid), así que `ev.streams[0]` llega vacío y el parlante nunca
  // recibía nada (18/11/2026: la llamada conectaba en silencio). Se arma el
  // stream con las pistas que llegan y se vuelve a armar al contestar.
  function reproducir(pc: RTCPeerConnection, pista?: MediaStreamTrack) {
    const audio = document.getElementById(AUDIO_ID) as HTMLAudioElement | null;
    if (!audio) return;
    const pistas = pc
      .getReceivers()
      .map((r) => r.track)
      .filter((t): t is MediaStreamTrack => Boolean(t) && t.kind === "audio");
    if (pista && pista.kind === "audio" && !pistas.includes(pista)) pistas.push(pista);
    if (!pistas.length) return;
    audio.srcObject = new MediaStream(pistas);
    audio.muted = false;
    void audio.play().catch(() => undefined);
  }

  function audioRemoto(session: RTCSession) {
    const conectar = (pc: RTCPeerConnection) => {
      pc.addEventListener("track", (ev) => reproducir(pc, ev.track));
      // Al contestar (y al confirmar) ya están todas las pistas.
      session.on("accepted", () => reproducir(pc));
      session.on("confirmed", () => reproducir(pc));
    };
    if (session.connection) conectar(session.connection as unknown as RTCPeerConnection);
    else session.on("peerconnection", (e: { peerconnection: RTCPeerConnection }) => conectar(e.peerconnection));
  }

  function terminar(session: RTCSession, causa: string | null, sip: { codigo?: number; razon?: string } = {}) {
    if (sesion.current !== session) return;
    const segundosTimbre = timbreDesde.current ? Math.round((Date.now() - timbreDesde.current) / 1000) : 0;
    const entrante = session.direction === "incoming";
    if (!entrante) {
      avisarResultadoLlamada({
        contexto: contexto.current,
        segundosTimbre,
        sugerencia: sugerenciaDeLlamada({ contestada: contestada.current, segundosTimbre, causa: causaParaSugerencia(causa) }),
      });
      if (esFalloDelProveedor(causa, sono.current || contestada.current)) {
        avisarFalloProveedor({ proveedor: "zadarma", motivo: mensajeDeCausa(causa, sip), contexto: contexto.current, codigo: sip.codigo });
      }
    }
    sesion.current = null;
    void avisar("fin");
    setSilenciado(false);
    setEstado("terminada");
    setDetalle(causa && !contestada.current ? mensajeDeCausa(causa, sip) : null);
    window.setTimeout(() => {
      if (!sesion.current) {
        setEstado(null);
        setDesde(null);
        setDetalle(null);
      }
    }, 4_000);
  }

  function seguir(session: RTCSession, inicial: EstadoLlamada) {
    sesion.current = session;
    // En llamada (también las entrantes): nadie puede tomar esta extensión.
    void avisar("latido", true);
    timbreDesde.current = null;
    contestada.current = false;
    sono.current = false;
    setSilenciado(false);
    setDesde(null);
    setDetalle(null);
    setEstado(inicial);
    let tope: number | undefined;
    session.on("icecandidate", (e: { ready: () => void }) => {
      if (!tope) tope = window.setTimeout(() => e.ready(), ICE_MAX_MS);
    });
    session.on("progress", () => {
      if (session.direction === "incoming") return;
      sono.current = true;
      if (timbreDesde.current === null) timbreDesde.current = Date.now();
      setEstado("timbrando");
    });
    session.on("accepted", () => {
      contestada.current = true;
      setEstado("en_llamada");
      setDetalle(null);
      setDesde((d) => d ?? Date.now());
    });
    session.on("ended", (e: { cause?: string }) => {
      window.clearTimeout(tope);
      terminar(session, e.cause ?? null);
    });
    session.on("failed", (e) => {
      window.clearTimeout(tope);
      // El código SIP de Zadarma (403, 404, 480…) dice el motivo real.
      const msg = e.message as unknown as { status_code?: number; reason_phrase?: string } | undefined;
      terminar(session, e.cause ?? null, { codigo: msg?.status_code, razon: msg?.reason_phrase });
    });
    audioRemoto(session);
  }

  // Los efectos de conexión y de marcar llaman siempre a la versión actual.
  const seguirRef = useRef(seguir);
  seguirRef.current = seguir;

  // El botón "Llamar" pide marcar.
  useEffect(
    () =>
      onMarcarZadarma((pedido) => {
        const agente = ua.current;
        if (!agente || !listo || !dominio.current) {
          setError("El teléfono todavía se está conectando: espera unos segundos y vuelve a llamar.");
          return;
        }
        if (sesion.current) {
          setError("Ya hay una llamada en curso: cuélgala antes de llamar a otro cliente.");
          return;
        }
        setError(null);
        contexto.current = pedido.contexto ?? {};
        try {
          const session = agente.call(destinoSip(pedido.destino, dominio.current), OPCIONES_MEDIA);
          seguirRef.current(session, "marcando");
        } catch (err) {
          sesion.current = null;
          setEstado(null);
          const motivo = err instanceof Error ? err.message : "No se pudo marcar.";
          setError(motivo);
          avisarFalloProveedor({ proveedor: "zadarma", motivo, contexto: contexto.current });
        }
      }),
    [listo],
  );

  // Lo que consulta el botón "Llamar" antes de pedir una llamada.
  const enCurso = estado !== null && estado !== "terminada";
  useEffect(
    () =>
      publicarEstadoTelefono({
        proveedor: "zadarma",
        listo,
        enCurso,
        motivo: error ?? undefined,
        reposo,
        extension: extension.current || undefined,
      }),
    [listo, enCurso, error, reposo],
  );
  useEffect(() => () => publicarEstadoTelefono({ proveedor: null, listo: false, enCurso: false }), []);

  // Reloj de la llamada en curso.
  useEffect(() => {
    if (estado !== "en_llamada") return;
    const t = window.setInterval(() => setAhora(Date.now()), 1_000);
    return () => window.clearInterval(t);
  }, [estado]);

  if (!vendedoraId) return null;

  const colgar = () => {
    const s = sesion.current;
    if (!s) return;
    try {
      if (estado === "entrante") s.terminate({ status_code: 486, reason_phrase: "Busy Here" });
      else s.terminate();
    } catch {
      // ya terminó
    }
  };
  const contestar = () => {
    try {
      sesion.current?.answer(OPCIONES_MEDIA);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo contestar.");
    }
  };
  const alternarSilencio = () => {
    const s = sesion.current;
    if (!s) return;
    if (silenciado) s.unmute({ audio: true });
    else s.mute({ audio: true });
    setSilenciado(!silenciado);
  };

  return (
    <>
      {/* El audio del cliente. Siempre montado. */}
      <audio id={AUDIO_ID} autoPlay className="hidden" />
      {estado && (
        <BarraLlamada
          estado={estado}
          desde={desde}
          ahora={ahora}
          silenciado={silenciado}
          detalle={detalle}
          onSilencio={alternarSilencio}
          onColgar={colgar}
          onContestar={contestar}
        />
      )}
      {error && !estado && (
        <AvisoTelefono
          nombre="Zadarma"
          error={error}
          onReconectar={() => {
            proximo.current = { llamar: false, forzar: true };
            setIntento((n) => n + 1);
          }}
        />
      )}
    </>
  );
}
