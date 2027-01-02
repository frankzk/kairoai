// Las reglas del surf scaling de cada tienda: verlas y cambiarlas desde Kairo.
// El conector las lee, no las cambia: los límites los pone una persona.
import { NextRequest } from "next/server";
import { canEditMarketing, marketingAccess, marketingAuthor, marketingReply, MARKETING_NO_ACCESS, readJsonBody } from "@/lib/marketing-access";
import { reglasDe, REGLAS_DE_FABRICA, validarReglas, type ReglasSurf } from "@/lib/marketing-surf";
import { guardarReglas, leerReglas, SurfSinTabla } from "@/lib/marketing-surf-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const falla = (error: unknown) =>
  error instanceof SurfSinTabla ? marketingReply({ error: error.message, pendiente: true }, 503) : marketingReply({ error: "No se pudieron leer o guardar las reglas. Las anteriores se conservan." }, 503);

export async function GET(req: NextRequest) {
  const allowed = marketingAccess(req);
  if (!allowed) return marketingReply({ error: MARKETING_NO_ACCESS }, 403);
  try {
    return marketingReply({ reglas: reglasDe(await leerReglas(allowed.store.id)), de_fabrica: REGLAS_DE_FABRICA });
  } catch (error) {
    return falla(error);
  }
}

export async function PATCH(req: NextRequest) {
  const allowed = marketingAccess(req);
  if (!canEditMarketing(allowed)) return marketingReply({ error: "No tienes permiso para cambiar estas reglas." }, 403);
  const body = await readJsonBody(req, 4000);
  if (!body) return marketingReply({ error: "Solicitud inválida." }, 400);
  try {
    const r = validarReglas(reglasDe(await leerReglas(allowed.store.id)), body);
    if ("error" in r) return marketingReply({ error: r.error }, 400);
    // Solo lo que difiere de fábrica: si la de fábrica mejora, la tienda que no la tocó la recibe.
    const propias = Object.fromEntries(Object.entries(r.reglas).filter(([k, v]) => REGLAS_DE_FABRICA[k as keyof ReglasSurf] !== v));
    await guardarReglas(allowed.store.id, propias, marketingAuthor(allowed.actor));
    return marketingReply({ reglas: r.reglas });
  } catch (error) {
    return falla(error);
  }
}
