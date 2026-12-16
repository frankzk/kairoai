// Publicador › la carpeta de Drive (15/12/2026).
//
//   GET ?store=…&enlace=<enlace o id de la carpeta>[&buscar=…][&tipo=video|imagen][&orden=reciente]
//       → los videos e imágenes de la carpeta (sin subcarpetas), cada uno con
//         su tipo, medidas, duración, problemas que impiden publicarlo y, si
//         ese mismo archivo (por contenido) ya se publicó, cuándo y dónde.
//         Se traen hasta 1.000 (`incompleta` avisa que hay más): `buscar` y
//         `tipo` filtran en Drive, sobre la carpeta entera, y `orden` elige si
//         esos 1.000 son los primeros por nombre o los más recientes.
//
// Solo lee Drive y la tabla del Publicador: no toca Meta. Las miniaturas y el
// video salen de ./miniatura y ./video.
import { NextRequest } from "next/server";
import { carpetaDeEnlace, palabrasDeBusqueda } from "@/lib/drive";
import { DriveError, listarCreativos, textoDeFalloDrive } from "@/lib/drive-server";
import { marketingReply } from "@/lib/marketing-access";
import { publicadorAccess, sinAccesoAlPublicador } from "@/lib/marketing-publicador-access";
import { publicadosPorMd5 } from "@/lib/marketing-publicador-db";
import { nombreDeAnuncio } from "@/lib/marketing-publicador";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const allowed = publicadorAccess(req);
  if (!allowed) return sinAccesoAlPublicador();
  const carpeta = carpetaDeEnlace(req.nextUrl.searchParams.get("enlace"));
  if (!carpeta)
    return marketingReply({ error: "Pega el enlace de una carpeta de Google Drive (no de un archivo suelto)." }, 400);
  try {
    const params = req.nextUrl.searchParams;
    const tipo = params.get("tipo");
    const { creativos, incompleta } = await listarCreativos(carpeta, undefined, {
      palabras: palabrasDeBusqueda(params.get("buscar")),
      orden: params.get("orden") === "reciente" ? "reciente" : "nombre",
      tipo: tipo === "video" || tipo === "imagen" ? tipo : null,
    });
    const publicados = await publicadosPorMd5(
      allowed.store.id,
      creativos.map((c) => c.md5 ?? ""),
    ).catch(() => new Map());
    return marketingReply({
      carpeta,
      incompleta,
      creativos: creativos.map((c) => ({
        id: c.id,
        nombre: c.name,
        nombreAnuncio: nombreDeAnuncio(c.name),
        tipo: c.tipo,
        bytes: c.size,
        ancho: c.width,
        alto: c.height,
        duracionMs: c.durationMs,
        proporcion: c.proporcion,
        modificado: c.modifiedTime,
        enlace: c.webViewLink,
        problemas: c.problemas,
        publicado: (c.md5 && publicados.get(c.md5)) || null,
      })),
    });
  } catch (error) {
    if (error instanceof DriveError)
      return marketingReply({ error: textoDeFalloDrive(error), fallo: error.fallo }, error.fallo === "temporal" || error.fallo === "limite" ? 502 : 409);
    console.warn("[publicador carpeta]", error instanceof Error ? error.message : error);
    return marketingReply({ error: "No se pudo leer la carpeta. Vuelve a intentarlo." }, 502);
  }
}
