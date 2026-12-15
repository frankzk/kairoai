// Publicador › miniatura de un archivo de Drive (15/12/2026).
//
//   GET ?store=…&archivo=<id de Drive>  → la imagen (JPEG chico) que Drive ya
//       generó. Es lo que hace rápida la cuadrícula: no se baja ningún video.
//
// La pide el servidor porque en archivos privados la miniatura solo responde
// con credenciales. El navegador la guarda una hora (caché privada).
import { NextRequest, NextResponse } from "next/server";
import { DriveError, miniaturaDe } from "@/lib/drive-server";
import { idDeArchivo, publicadorAccess, sinAccesoAlPublicador } from "@/lib/marketing-publicador-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const TIPOS_MINIATURA = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

const vacia = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(req: NextRequest) {
  if (!publicadorAccess(req)) return sinAccesoAlPublicador();
  const archivo = idDeArchivo(req.nextUrl.searchParams.get("archivo"));
  if (!archivo) return vacia(400);
  try {
    const miniatura = await miniaturaDe(archivo);
    // 404 = Drive todavía no la generó: la pantalla muestra el ícono del tipo.
    if (!miniatura || !TIPOS_MINIATURA.has(miniatura.tipo.split(";")[0].trim().toLowerCase())) return vacia(404);
    return new NextResponse(new Uint8Array(miniatura.bytes), {
      status: 200,
      headers: {
        "Content-Type": miniatura.tipo,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      },
    });
  } catch (error) {
    return vacia(error instanceof DriveError && (error.fallo === "no_existe" || error.fallo === "sin_acceso") ? 404 : 502);
  }
}
