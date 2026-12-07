// Imágenes y videos desde el chat de Kairo (07/12/2026).
//
// Pedido de la operación (Leny, Costa Rica): "que Kairo en Leads pueda mandar
// imagen y video". Salen por la MISMA ruta que la nota de voz (lib/chat-audio.ts):
//   POST /api/chat/conversations/{id}/send  (multipart: message, media, mediaType)
// con mediaType "image" o "video" y el texto del mensaje como pie de foto.
//
// Tope de 4 MB por archivo: Vercel corta el cuerpo de una función en 4,5 MB.
// Las imágenes más pesadas se achican en el navegador antes de enviarlas; los
// videos no se pueden achicar ahí, así que un video de más de 4 MB no sale
// (se avisa). Se eligió así en vez de subirlos a un almacenamiento temporal.
//
// Formatos: los que WhatsApp acepta como imagen (JPG, PNG) y video (MP4, 3GP).
// Una imagen WEBP/GIF se convierte a JPG al achicarla. El .MOV del iPhone no lo
// acepta WhatsApp: se pide exportarlo como MP4.
//
// Puro (sin DOM ni red): se prueba en tests/chat-adjuntos.test.ts.

export type TipoAdjunto = "image" | "video";

/** Vercel corta en 4,5 MB: se deja margen para el resto del formulario. */
export const ADJUNTO_MAX_BYTES = 4 * 1024 * 1024;
/** Lado mayor de una imagen achicada (sobra para WhatsApp). */
export const IMAGEN_LADO_MAX = 2048;
/** Pie de foto: WhatsApp admite 1024 caracteres. */
export const PIE_MAX = 1024;

const ENVIABLES: Record<string, { tipo: TipoAdjunto; extension: string }> = {
  "image/jpeg": { tipo: "image", extension: "jpg" },
  "image/jpg": { tipo: "image", extension: "jpg" },
  "image/png": { tipo: "image", extension: "png" },
  "video/mp4": { tipo: "video", extension: "mp4" },
  "video/3gpp": { tipo: "video", extension: "3gp" },
};

/** Imágenes que el navegador puede leer y pasar a JPG antes de enviar. */
const IMAGENES_CONVERTIBLES = new Set(["image/webp", "image/gif", "image/bmp"]);

function mime(type: string | null | undefined): string {
  return String(type ?? "").split(";")[0].trim().toLowerCase();
}

/** "image", "video" o null si el formato no se puede enviar tal cual. */
export function tipoDeAdjunto(type: string | null | undefined): TipoAdjunto | null {
  return ENVIABLES[mime(type)]?.tipo ?? null;
}

export function extensionDeAdjunto(type: string | null | undefined): string | null {
  return ENVIABLES[mime(type)]?.extension ?? null;
}

/**
 * Qué hacer con el archivo elegido antes de enviarlo:
 * - "enviar": va tal cual.
 * - "achicar": es una imagen que hay que pasar a JPG (pesada o en otro formato).
 * - un texto: el motivo por el que no se puede enviar.
 */
export function planDeAdjunto(archivo: { type: string | null | undefined; size: number }):
  | "enviar"
  | "achicar"
  | { error: string } {
  const tipo = mime(archivo.type);
  if (!Number.isFinite(archivo.size) || archivo.size <= 0) return { error: "El archivo está vacío." };
  if (tipo.startsWith("image/")) {
    if (IMAGENES_CONVERTIBLES.has(tipo)) return "achicar";
    if (!ENVIABLES[tipo]) return { error: "Formato de imagen no admitido. Usa JPG o PNG." };
    return archivo.size > ADJUNTO_MAX_BYTES ? "achicar" : "enviar";
  }
  if (tipo.startsWith("video/")) {
    if (tipo === "video/quicktime")
      return { error: "WhatsApp no acepta videos .MOV. Expórtalo como MP4 e inténtalo de nuevo." };
    if (!ENVIABLES[tipo]) return { error: "Formato de video no admitido. Usa MP4." };
    if (archivo.size > ADJUNTO_MAX_BYTES)
      return { error: "El video pesa más de 4 MB. Manda uno más corto (unos 20 segundos) o más liviano." };
    return "enviar";
  }
  return { error: "Solo se pueden enviar imágenes (JPG, PNG) o videos (MP4)." };
}

/** null si el archivo (ya preparado) se puede enviar; el motivo si no. Lo usa también el servidor. */
export function errorDeAdjunto(archivo: { type: string | null | undefined; size: number }): string | null {
  const plan = planDeAdjunto(archivo);
  if (plan === "enviar") return null;
  if (plan === "achicar") return "La imagen pesa más de 4 MB.";
  return plan.error;
}

/** Medidas de la imagen achicada: lado mayor ≤ IMAGEN_LADO_MAX, sin agrandar. */
export function medidasAchicadas(ancho: number, alto: number, ladoMax = IMAGEN_LADO_MAX): { ancho: number; alto: number } {
  const mayor = Math.max(ancho, alto);
  if (!(mayor > ladoMax)) return { ancho, alto };
  const escala = ladoMax / mayor;
  return { ancho: Math.max(1, Math.round(ancho * escala)), alto: Math.max(1, Math.round(alto * escala)) };
}

/** Lo que queda en el historial del lead y en el chat al enviarlo. */
export function etiquetaDeAdjunto(tipo: TipoAdjunto, pie?: string | null): string {
  const base = tipo === "image" ? "📷 Imagen" : "🎬 Video";
  const texto = String(pie ?? "").trim();
  return texto ? `${base}: ${texto.slice(0, 200)}` : base;
}
