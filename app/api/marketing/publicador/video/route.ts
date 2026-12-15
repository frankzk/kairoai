// Publicador › reproducir un archivo de Drive antes de publicarlo (15/12/2026).
//
//   GET ?store=…&archivo=<id de Drive>   (con la cabecera Range del reproductor)
//       → el video (o la imagen) tal como está en Drive. Se reenvía el rango
//         que pide el navegador y el cuerpo pasa de largo: Kairo no lo guarda.
//
// Solo se usa cuando la persona abre un creativo; la cuadrícula trabaja con
// las miniaturas (./miniatura).
import { NextRequest, NextResponse } from "next/server";
import { DriveError, flujoDeArchivo } from "@/lib/drive-server";
import { idDeArchivo, publicadorAccess, sinAccesoAlPublicador } from "@/lib/marketing-publicador-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TIPOS_SERVIDOS = new Set(["video/mp4", "video/quicktime", "image/jpeg", "image/png"]);

const vacia = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(req: NextRequest) {
  if (!publicadorAccess(req)) return sinAccesoAlPublicador();
  const archivo = idDeArchivo(req.nextUrl.searchParams.get("archivo"));
  if (!archivo) return vacia(400);
  try {
    const origen = await flujoDeArchivo(archivo, req.headers.get("range"));
    const tipo = (origen.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    // Lista cerrada: solo los formatos que el Publicador admite. Nunca un
    // documento, un HTML ni un SVG (que puede llevar código) de Drive: a la
    // cuenta de servicio le puede compartir archivos cualquiera.
    if (!TIPOS_SERVIDOS.has(tipo)) {
      await origen.body?.cancel().catch(() => undefined);
      return vacia(415);
    }
    const cabeceras = new Headers({
      "Content-Type": tipo,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=600",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      // Si alguien abre la dirección directamente, el navegador no ejecuta nada.
      "Content-Security-Policy": "default-src 'none'; media-src 'self'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    });
    for (const nombre of ["content-length", "content-range"]) {
      const valor = origen.headers.get(nombre);
      if (valor) cabeceras.set(nombre, valor);
    }
    return new NextResponse(origen.body, { status: origen.status === 206 ? 206 : 200, headers: cabeceras });
  } catch (error) {
    return vacia(error instanceof DriveError && (error.fallo === "no_existe" || error.fallo === "sin_acceso") ? 404 : 502);
  }
}
