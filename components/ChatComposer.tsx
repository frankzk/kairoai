"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Clock, Loader2, Lock, Mic, Paperclip, Send, Square, Trash2, X, Zap } from "lucide-react";
import QuickReplyManager from "@/components/QuickReplyManager";
import { renderQuickReply, type QuickReply } from "@/lib/quick-replies-format";
import { getVendedoraId } from "@/lib/vendedora";
import { AUDIO_MAX_SEGUNDOS, duracionDeAudio, errorDeAudio, etiquetaNotaDeVoz, extensionDeAudio } from "@/lib/chat-audio";
import { useNotaDeVoz } from "@/lib/use-nota-de-voz";
import {
  PIE_MAX,
  etiquetaDeAdjunto,
  extensionDeAdjunto,
  planDeAdjunto,
  tipoDeAdjunto,
  type TipoAdjunto,
} from "@/lib/chat-adjuntos";
import { achicarImagen } from "@/lib/achicar-imagen";
import { esVentanaCerrada, tiempoRestante, type EstadoVentana } from "@/lib/chat-ventana";
import { formatChatDayLabel, formatChatTime } from "@/lib/chat-time";

/** "Hoy a las 10:11 a.m.", "lun 1 dic a las 9:02 p.m.". */
function cuando(ms: number): string {
  const dia = formatChatDayLabel(ms);
  const hora = formatChatTime(ms);
  return dia && hora ? `${dia === "Hoy" || dia === "Ayer" ? dia.toLowerCase() : `el ${dia}`} a las ${hora}` : "";
}

/** Lo que el selector deja elegir; los formatos que no salen se explican al elegirlos. */
const ACEPTA_ADJUNTOS = "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/3gpp,video/quicktime";

interface Adjunto {
  archivo: Blob;
  tipo: TipoAdjunto;
  url: string;
  nombre: string;
}

function pesoLegible(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const CHIP_COUNT = 4; // las mas usadas van visibles; el resto por "/" o el popup

// Composer del drawer: escribir y enviar WhatsApp sin salir de Kairo, con
// respuestas rapidas en tres niveles de acceso:
//   1. chips de las mas usadas (1 click inserta)
//   2. atajo "/" en el texto -> buscador filtrable con teclado
//   3. popup de gestion (crear / editar / borrar / enviar directo)
export default function ChatComposer({
  leadId,
  leadName,
  store,
  storeLabel,
  catalogUrl,
  compact = false,
  fromLeads = false,
  ventana = { estado: "desconocida" },
  onSent,
}: {
  leadId: number;
  leadName: string | null;
  store: string;
  storeLabel: string;
  catalogUrl?: string;
  compact?: boolean;
  /** Enviado desde la sección Leads: el servidor aplica la reserva del lead. */
  fromLeads?: boolean;
  /** Ventana de 24 h de WhatsApp según los mensajes del chat (lib/chat-ventana.ts). */
  ventana?: EstadoVentana;
  onSent: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replies, setReplies] = useState<QuickReply[]>([]);
  const [loadingReplies, setLoadingReplies] = useState(true);
  const [showManager, setShowManager] = useState(false);
  // Estado del autocompletado por "/": null = cerrado.
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Nota de voz (04/12/2026): grabar, escuchar y enviar sin salir de Kairo.
  const voz = useNotaDeVoz();
  const descartarVoz = voz.descartar;
  // Imagen o video (07/12/2026): el texto del mensaje va como pie de foto.
  const [adjunto, setAdjunto] = useState<Adjunto | null>(null);
  const [preparando, setPreparando] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // iComfly dijo "ventana cerrada" aunque los mensajes no lo mostraban.
  const [cerradaPorServidor, setCerradaPorServidor] = useState(false);
  const cerrada = ventana.estado === "cerrada" || cerradaPorServidor;

  const quitarAdjunto = useCallback(() => {
    setAdjunto((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  const vars = useMemo(() => ({ nombre: leadName, tienda: storeLabel }), [leadName, storeLabel]);

  const loadReplies = useCallback(async () => {
    setLoadingReplies(true);
    try {
      const res = await fetch(`/api/quick-replies?store=${store}`);
      const data = await res.json();
      setReplies(data.replies ?? []);
    } catch {
      setReplies([]);
    } finally {
      setLoadingReplies(false);
    }
  }, [store]);

  useEffect(() => {
    loadReplies();
  }, [loadReplies]);

  useEffect(() => {
    setError(null);
    // Otro lead: lo grabado o adjuntado para el anterior no se arrastra.
    descartarVoz();
    quitarAdjunto();
    setCerradaPorServidor(false);
  }, [leadId, descartarVoz, quitarAdjunto]);

  // El cliente volvió a escribir (chat actualizado): se desbloquea.
  const ultimoDelCliente = ventana.estado === "abierta" ? ventana.ultimoDelCliente : null;
  useEffect(() => {
    if (ultimoDelCliente != null) setCerradaPorServidor(false);
  }, [ultimoDelCliente]);

  // Un error de envío que es la ventana cerrada pasa al aviso fijo.
  useEffect(() => {
    if (esVentanaCerrada(error)) {
      setCerradaPorServidor(true);
      setError(null);
    }
  }, [error]);

  // Al desmontar, se libera la vista previa.
  const adjuntoUrl = adjunto?.url;
  useEffect(() => () => {
    if (adjuntoUrl) URL.revokeObjectURL(adjuntoUrl);
  }, [adjuntoUrl]);

  const slashMatches = useMemo(() => {
    if (slashQuery == null) return [];
    const q = slashQuery.trim().toLowerCase();
    const list = q
      ? replies.filter((r) => r.title.toLowerCase().includes(q) || r.body.toLowerCase().includes(q))
      : replies;
    return list.slice(0, 6);
  }, [replies, slashQuery]);

  // Envio real. `quickReplyId` solo alimenta el contador de uso.
  async function postMessage(message: string, quickReplyId?: number) {
    const vendedoraId = getVendedoraId();
    if (!vendedoraId) throw new Error("Selecciona quién eres (abajo) antes de enviar.");
    const res = await fetch(`/api/leads/${leadId}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        store,
        vendedora_id: vendedoraId,
        message,
        quick_reply_id: quickReplyId,
        ...(fromLeads ? { origen: "leads" } : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Error al enviar");
    onSent(message);
  }

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      await postMessage(body);
      setText("");
      setSlashQuery(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al enviar");
    } finally {
      setSending(false);
    }
  }

  // Nota de voz: mismo camino que el texto, pero como archivo (multipart).
  async function sendAudio() {
    const audio = voz.audio();
    if (!audio || sending) return;
    const invalido = errorDeAudio({ type: audio.type, size: audio.size });
    if (invalido) {
      setError(invalido);
      return;
    }
    const vendedoraId = getVendedoraId();
    if (!vendedoraId) {
      setError("Selecciona quién eres (abajo) antes de enviar.");
      return;
    }
    setSending(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("audio", audio, `nota.${extensionDeAudio(audio.type)}`);
      form.append("vendedora_id", String(vendedoraId));
      form.append("segundos", String(voz.segundos));
      if (fromLeads) form.append("origen", "leads");
      const res = await fetch(`/api/leads/${leadId}/send/audio?store=${store}`, { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Error al enviar el audio");
      onSent(`🎤 ${etiquetaNotaDeVoz(voz.segundos)}`);
      voz.descartar();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al enviar el audio");
    } finally {
      setSending(false);
    }
  }

  async function elegirAdjunto(file: File | undefined) {
    if (!file) return;
    setError(null);
    const plan = planDeAdjunto({ type: file.type, size: file.size });
    if (typeof plan === "object") {
      setError(plan.error);
      return;
    }
    setPreparando(true);
    try {
      const archivo = plan === "achicar" ? await achicarImagen(file) : file;
      const tipo = tipoDeAdjunto(archivo.type);
      if (!tipo) throw new Error("Formato no admitido.");
      quitarAdjunto();
      setAdjunto({ archivo, tipo, url: URL.createObjectURL(archivo), nombre: file.name });
      textareaRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo preparar el archivo.");
    } finally {
      setPreparando(false);
    }
  }

  // Imagen o video: mismo camino que la nota de voz; el texto va como pie.
  async function sendAdjunto() {
    if (!adjunto || sending) return;
    const vendedoraId = getVendedoraId();
    if (!vendedoraId) {
      setError("Selecciona quién eres (abajo) antes de enviar.");
      return;
    }
    const pie = text.trim().slice(0, PIE_MAX);
    setSending(true);
    setError(null);
    try {
      const form = new FormData();
      form.append(
        "archivo",
        adjunto.archivo,
        `${adjunto.tipo === "image" ? "imagen" : "video"}.${extensionDeAdjunto(adjunto.archivo.type)}`,
      );
      form.append("mensaje", pie);
      form.append("vendedora_id", String(vendedoraId));
      if (fromLeads) form.append("origen", "leads");
      const res = await fetch(`/api/leads/${leadId}/send/media?store=${store}`, { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.error || (res.status === 413 ? "El archivo pesa demasiado (máximo 4 MB)." : "Error al enviar el archivo"),
        );
      }
      onSent(etiquetaDeAdjunto(adjunto.tipo, pie));
      quitarAdjunto();
      setText("");
      setSlashQuery(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al enviar el archivo");
    } finally {
      setSending(false);
    }
  }

  // Envio directo desde el popup (sin pasar por el textarea).
  async function sendReplyNow(reply: QuickReply, rendered: string) {
    setSending(true);
    setError(null);
    try {
      await postMessage(rendered, reply.id);
      setShowManager(false);
      loadReplies();
    } finally {
      setSending(false);
    }
  }

  /** Inserta el texto de una respuesta en el composer (editable antes de enviar). */
  function insertReply(reply: QuickReply) {
    const rendered = renderQuickReply(reply.body, vars);
    setText((prev) => (prev.trim() ? `${prev.trim()}\n${rendered}` : rendered));
    setSlashQuery(null);
    setShowManager(false);
    textareaRef.current?.focus();
  }

  /** Reemplaza el "/consulta" que se esta escribiendo por la respuesta elegida. */
  function applySlashChoice(reply: QuickReply) {
    const rendered = renderQuickReply(reply.body, vars);
    setText((prev) => {
      const idx = prev.lastIndexOf("/");
      const before = idx >= 0 ? prev.slice(0, idx) : prev;
      return `${before}${rendered}`;
    });
    setSlashQuery(null);
    textareaRef.current?.focus();
  }

  function handleChange(value: string) {
    setText(value);
    // "/" al inicio o tras un espacio/salto abre el buscador; se cierra al
    // escribir un espacio o borrar la barra.
    const match = value.match(/(?:^|\s)\/([^\n/]*)$/);
    if (match) {
      setSlashQuery(match[1]);
      setSlashIndex(0);
    } else {
      setSlashQuery(null);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (slashQuery != null && slashMatches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashMatches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        applySlashChoice(slashMatches[slashIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashQuery(null);
        return;
      }
    }
    // Enter envia; Shift+Enter hace salto de linea (como WhatsApp Web).
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (adjunto) sendAdjunto();
      else send();
    }
  }

  const chips = replies.slice(0, CHIP_COUNT);
  const chipClass = compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs";

  return (
    <div className={`relative space-y-1.5 border-t border-border bg-card ${compact ? "p-2" : "p-3"}`}>
      {(error || voz.error) && (
        <p role="alert" className={compact ? "text-[11px] text-destructive" : "text-xs text-destructive"}>
          {error || voz.error}
        </p>
      )}

      {cerrada ? (
        <div
          role="status"
          className={`flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 ${compact ? "text-[11px]" : "text-xs"}`}
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden />
          <div className="space-y-1">
            <p className="font-semibold">Ventana de 24 h cerrada: no se puede enviar nada desde aquí</p>
            <p className="text-muted-foreground">
              {ventana.estado === "cerrada" && ventana.ultimoDelCliente
                ? `El cliente escribió por última vez ${cuando(ventana.ultimoDelCliente).replace(/\.$/, "")}. `
                : ventana.estado === "cerrada"
                  ? "El cliente todavía no ha escrito en este chat. "
                  : "Pasaron más de 24 horas desde el último mensaje del cliente. "}
              WhatsApp no deja mandarle texto, audio, imagen ni video hasta que vuelva a escribir. Para reabrir la
              conversación, mándale una plantilla aprobada desde iComfly.
            </p>
          </div>
        </div>
      ) : (
      <>
      {ventana.estado === "abierta" && ventana.porCerrar && (
        <p className={`flex items-center gap-1 text-amber-300 ${compact ? "text-[11px]" : "text-xs"}`}>
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
          La ventana de 24 h cierra en {tiempoRestante(ventana.cierra - Date.now())}: después solo se podrá reabrir con una
          plantilla desde iComfly.
        </p>
      )}
      {/* Nivel 1: chips de las mas usadas + acceso al popup */}
      <div className="flex flex-wrap items-center gap-1.5">
        {chips.map((reply) => (
          <button
            key={reply.id}
            type="button"
            disabled={sending}
            onClick={() => insertReply(reply)}
            title={renderQuickReply(reply.body, vars).slice(0, 160)}
            className={`rounded-full border border-border bg-background hover:bg-accent disabled:opacity-50 ${chipClass}`}
          >
            {reply.title}
          </button>
        ))}
        {catalogUrl && (
          <button
            type="button"
            disabled={sending}
            onClick={() =>
              setText((t) => (t ? `${t}\n${catalogUrl}` : `Este es nuestro catálogo: ${catalogUrl}`))
            }
            className={`rounded-full border border-border bg-background hover:bg-accent disabled:opacity-50 ${chipClass}`}
          >
            + Catálogo
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowManager(true)}
          className={`inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 ${chipClass}`}
          title="Ver todas, crear y editar respuestas rápidas (o escribe / en el mensaje)"
        >
          <Zap className="h-3 w-3" />
          Respuestas
        </button>
      </div>

      {/* Nivel 2: autocompletado con "/" */}
      {slashQuery != null && slashMatches.length > 0 && (
        <div className="absolute bottom-full left-3 right-3 z-10 mb-1 overflow-hidden rounded-md border border-border bg-card shadow-lg">
          {slashMatches.map((reply, i) => (
            <button
              key={reply.id}
              type="button"
              onMouseEnter={() => setSlashIndex(i)}
              onClick={() => applySlashChoice(reply)}
              className={`block w-full px-3 py-2 text-left text-xs transition-colors ${
                i === slashIndex ? "bg-primary/10" : "hover:bg-muted/50"
              }`}
            >
              <span className="font-medium">{reply.title}</span>
              <span className="ml-2 text-muted-foreground">
                {renderQuickReply(reply.body, vars).slice(0, 70)}…
              </span>
            </button>
          ))}
          <p className="border-t border-border px-3 py-1 text-[11px] text-muted-foreground">
            ↑↓ para elegir · Enter inserta · Esc cierra
          </p>
        </div>
      )}

      {voz.fase === "grabando" ? (
        <div className="flex items-center gap-2">
          <div
            className={`flex min-h-[38px] flex-1 items-center gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-2 ${compact ? "text-[11px]" : "text-xs"}`}
            aria-live="polite"
          >
            <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-destructive" aria-hidden />
            <span className="font-medium tabular-nums">Grabando {duracionDeAudio(voz.segundos)}</span>
            <span className="text-muted-foreground">máx. {duracionDeAudio(AUDIO_MAX_SEGUNDOS)}</span>
          </div>
          <button
            type="button"
            onClick={voz.descartar}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-accent"
            title="Descartar la grabación"
            aria-label="Descartar la grabación"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={voz.detener}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-destructive text-destructive-foreground hover:opacity-90"
            title="Detener y escuchar"
            aria-label="Detener y escuchar"
          >
            <Square className="h-4 w-4" />
          </button>
        </div>
      ) : voz.fase === "lista" && voz.url ? (
        <div className="flex items-center gap-2">
          <audio src={voz.url} controls className="h-9 min-w-0 flex-1" aria-label={etiquetaNotaDeVoz(voz.segundos)} />
          <button
            type="button"
            onClick={voz.descartar}
            disabled={sending}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-accent disabled:opacity-40"
            title="Descartar la nota de voz"
            aria-label="Descartar la nota de voz"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={sendAudio}
            disabled={sending}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            title="Enviar la nota de voz por WhatsApp"
            aria-label="Enviar la nota de voz por WhatsApp"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
      ) : (
      <>
      {adjunto && (
        <div className="flex items-center gap-2 rounded-md border border-border bg-background p-1.5">
          {adjunto.tipo === "image" ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={adjunto.url} alt="Imagen a enviar" className="h-14 w-14 shrink-0 rounded object-cover" />
          ) : (
            <video src={adjunto.url} className="h-14 w-20 shrink-0 rounded bg-black object-cover" muted playsInline controls={false} />
          )}
          <div className={`min-w-0 flex-1 ${compact ? "text-[11px]" : "text-xs"}`}>
            <p className="truncate font-medium">{adjunto.tipo === "image" ? "Imagen" : "Video"} · {pesoLegible(adjunto.archivo.size)}</p>
            <p className="truncate text-muted-foreground">El texto que escribas va como pie. Enter envía.</p>
          </div>
          <button
            type="button"
            onClick={quitarAdjunto}
            disabled={sending}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent disabled:opacity-40"
            title="Quitar el archivo"
            aria-label="Quitar el archivo"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <textarea
          ref={textareaRef}
          rows={2}
          value={text}
          disabled={sending}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            adjunto
              ? "Pie de foto (opcional)… Enter envía"
              : "Escribe un mensaje… (/ para respuestas rápidas · Enter envía)"
          }
          className={`min-h-[38px] flex-1 resize-y rounded-md border border-input bg-background px-2 py-1.5 outline-none focus:ring-1 focus:ring-ring ${compact ? "text-[11px]" : "text-xs"}`}
        />
        <input
          ref={fileRef}
          type="file"
          accept={ACEPTA_ADJUNTOS}
          className="hidden"
          onChange={(e) => {
            elegirAdjunto(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={sending || preparando}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
          title="Adjuntar imagen o video (máx. 4 MB)"
          aria-label="Adjuntar imagen o video"
        >
          {preparando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
        </button>
        <button
          type="button"
          onClick={voz.iniciar}
          disabled={sending || Boolean(adjunto)}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
          title="Grabar una nota de voz"
          aria-label="Grabar una nota de voz"
        >
          <Mic className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={adjunto ? sendAdjunto : send}
          disabled={sending || preparando || (!adjunto && !text.trim())}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
          title={adjunto ? "Enviar el archivo por WhatsApp" : "Enviar por WhatsApp"}
          aria-label={adjunto ? "Enviar el archivo por WhatsApp" : "Enviar por WhatsApp"}
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
      </>
      )}
      </>
      )}

      {/* Nivel 3: popup de gestion */}
      {showManager && (
        <QuickReplyManager
          store={store}
          storeLabel={storeLabel}
          leadName={leadName}
          replies={replies}
          loading={loadingReplies}
          onClose={() => setShowManager(false)}
          onUse={(reply) => insertReply(reply)}
          onSend={sendReplyNow}
          onChanged={loadReplies}
        />
      )}
    </div>
  );
}
