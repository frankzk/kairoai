// Notas de voz desde el chat de Kairo (04/12/2026).
//
// Pedido de la operación: "desde Kairo mandar audio a los clientes desde Leads
// para que los chicos no usen iComfly". Se graba en el navegador y se envía por
// la MISMA ruta del chat de iComfly que usa el texto, igual que su panel web:
//   POST /api/chat/conversations/{id}/send  (multipart: message, media, mediaType=audio)
// iComfly recibe el archivo tal como lo graba el navegador (m4a, ogg o webm) y
// lo entrega por el mismo número de WhatsApp de la conversación.
//
// Puro (sin DOM ni red): se prueba en tests/chat-audio.test.ts.

/** Formatos de grabación, en el orden que usa el panel de iComfly. */
export const MIMES_GRABACION = ["audio/mp4", "audio/ogg", "audio/webm"] as const;

/** Vercel corta el cuerpo de una función en 4,5 MB: se deja margen. */
export const AUDIO_MAX_BYTES = 4 * 1024 * 1024;
/** Tope de una nota de voz: a 32 kbps son ~0,7 MB. */
export const AUDIO_MAX_SEGUNDOS = 180;
/** Voz clara y archivo chico. */
export const AUDIO_BITS_POR_SEGUNDO = 32_000;

const EXTENSION: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/mpeg": "mp3",
};

/** "audio/webm;codecs=opus" -> "audio/webm". */
export function mimeBase(type: string | null | undefined): string {
  return String(type ?? "").split(";")[0].trim().toLowerCase();
}

/** El primer formato que el navegador puede grabar; null si ninguno. */
export function elegirMimeGrabacion(soporta: (mime: string) => boolean): string | null {
  for (const mime of MIMES_GRABACION) {
    try {
      if (soporta(mime)) return mime;
    } catch {
      // Un navegador viejo puede lanzar: se prueba el siguiente.
    }
  }
  return null;
}

/** Extensión del archivo para ese tipo; null si no es un audio aceptado. */
export function extensionDeAudio(type: string | null | undefined): string | null {
  return EXTENSION[mimeBase(type)] ?? null;
}

/** null si el audio se puede enviar; el motivo para la asesora si no. */
export function errorDeAudio(audio: { type: string | null | undefined; size: number }): string | null {
  if (!extensionDeAudio(audio.type)) return "Formato de audio no admitido.";
  if (!Number.isFinite(audio.size) || audio.size <= 0) return "El audio está vacío.";
  if (audio.size > AUDIO_MAX_BYTES) return "El audio es muy largo. Graba uno más corto (máximo 3 minutos).";
  return null;
}

/** 83 -> "1:23". */
export function duracionDeAudio(segundos: number): string {
  const s = Number.isFinite(segundos) && segundos > 0 ? Math.round(segundos) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Lo que queda en el historial del lead y en la burbuja local del chat. */
export function etiquetaNotaDeVoz(segundos: number): string {
  return `Nota de voz (${duracionDeAudio(segundos)})`;
}
