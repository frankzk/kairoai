// Quién puede usar el Publicador de Marketing (15/12/2026): el permiso de
// Marketing con la tienda (como todo Marketing), no ser "solo lectura" y,
// además, el permiso propio "marketing_publicar". El middleware ya exige este
// último para toda la ruta (lib/permisos.ts); aquí se vuelve a comprobar para
// que una regla mal escrita no abra la única ruta que crea anuncios.
import type { NextRequest } from "next/server";
import { canEditMarketing, marketingAccess, marketingReply } from "./marketing-access";

export const PUBLICADOR_SIN_ACCESO =
  "Se requiere el permiso «Marketing: publicar anuncios», Marketing y acceso a la tienda elegida.";

export function publicadorAccess(req: NextRequest) {
  const allowed = marketingAccess(req);
  return canEditMarketing(allowed) && (allowed.actor.permisos as string[]).includes("marketing_publicar")
    ? allowed
    : null;
}

export const sinAccesoAlPublicador = () => marketingReply({ error: PUBLICADOR_SIN_ACCESO }, 403);

/** Id de archivo de Drive tal como llega en la consulta. */
export const idDeArchivo = (valor: unknown): string | null =>
  typeof valor === "string" && /^[A-Za-z0-9_-]{10,100}$/.test(valor.trim()) ? valor.trim() : null;
