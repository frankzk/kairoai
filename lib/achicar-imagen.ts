// Achica una imagen en el navegador antes de mandarla por WhatsApp desde Kairo
// (lib/chat-adjuntos.ts): la pasa a JPG con el lado mayor ≤ 2048 px y baja la
// calidad hasta que pese menos de 4 MB. Solo navegador (canvas).
import { ADJUNTO_MAX_BYTES, medidasAchicadas } from "./chat-adjuntos";

const CALIDADES = [0.85, 0.75, 0.6, 0.45];

export async function achicarImagen(archivo: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(archivo);
  } catch {
    throw new Error("No se pudo leer la imagen. Prueba con un JPG o PNG.");
  }
  const { ancho, alto } = medidasAchicadas(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = ancho;
  canvas.height = alto;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No se pudo preparar la imagen.");
  // Fondo blanco: un PNG transparente pasado a JPG quedaría negro.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, ancho, alto);
  ctx.drawImage(bitmap, 0, 0, ancho, alto);
  bitmap.close();
  for (const calidad of CALIDADES) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", calidad));
    if (blob && blob.size <= ADJUNTO_MAX_BYTES) return blob;
  }
  throw new Error("No se pudo achicar la imagen a menos de 4 MB.");
}
