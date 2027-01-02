// Una clave del conector MCP: cambiar sus topes, o apagarla. No se reactiva: se
// crea otra. Sus tiendas y permisos no cambian: para eso también se crea otra.
import { NextRequest, NextResponse } from "next/server";
import { topeDeClave, topesEnVivoDe } from "@/lib/kairo-mcp-claves";
import { administraClaves, dondePublica } from "@/lib/kairo-mcp-permiso";
import { actualizarTopesMcp, leerMcpKey, McpKeysPendientes, revokeMcpKey } from "@/lib/kairo-mcp-claves-db";
import { registrarEvento } from "@/lib/usuarios";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const acceso = administraClaves();
  if ("error" in acceso) return reply({ error: acceso.error }, acceso.status);
  const { yo } = acceso;
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return reply({ error: "Origen no permitido." }, 403);
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return reply({ error: "Clave inválida." }, 400);
  const by = yo.nombre || `usuario ${yo.id}`;
  try {
    const key = await revokeMcpKey(id, by);
    if (!key) return reply({ error: "Esa clave no existe o ya estaba apagada." }, 404);
    await registrarEvento(null, by, "clave_mcp_apagada", { clave_id: key.id, nombre: key.nombre });
    return reply({ key });
  } catch (err) {
    if (err instanceof McpKeysPendientes) return reply({ error: err.message }, 409);
    console.error("[mcp-keys DELETE]", err instanceof Error ? err.message : err);
    return reply({ error: "No se pudo apagar la clave." }, 500);
  }
}

// PATCH { tope_diario_usd, tope_gasto_diario_total_por_cuenta_usd, max_subidas_por_objeto_por_dia, max_porcentaje_por_subida }
// Lo que no venga queda igual; vacío o null = sin ese tope (el diario vuelve al del servidor).
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const acceso = administraClaves();
  if ("error" in acceso) return reply({ error: acceso.error }, acceso.status);
  const { yo } = acceso;
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return reply({ error: "Origen no permitido." }, 403);
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return reply({ error: "Clave inválida." }, 400);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply({ error: "Datos inválidos." }, 400);
  const by = yo.nombre || `usuario ${yo.id}`;
  try {
    const key = await leerMcpKey(id);
    if (!key || key.revoked_at) return reply({ error: "Esa clave no existe o está apagada." }, 404);
    const escribe = Array.from(new Set([...key.tiendas_publicar, ...key.tiendas_operar]));
    if (!escribe.length) return reply({ error: "Esa clave es de solo lectura: no tiene topes." }, 400);
    // Subir un tope es dar más permiso: hace falta tenerlo en todas sus tiendas.
    const mias = dondePublica(yo);
    if (escribe.some((t) => !mias.includes(t))) return reply({ error: "Para cambiar los topes necesitas tener tú «Marketing: publicar anuncios» en todas las tiendas de la clave." }, 403);
    const antes = { cuenta: key.tope_cuenta_diario_usd, subidas: key.max_subidas_dia, porcentaje: key.max_porcentaje_subida };
    const tope = body.tope_diario_usd === undefined ? { tope: key.presupuesto_max_diario_usd } : topeDeClave(body.tope_diario_usd);
    if ("error" in tope) return reply({ error: tope.error }, 400);
    const topes = topesEnVivoDe(body, antes);
    if ("error" in topes) return reply({ error: topes.error }, 400);
    const nueva = await actualizarTopesMcp(id, tope.tope, topes.topes);
    if (!nueva) return reply({ error: "Esa clave no existe o está apagada." }, 404);
    await registrarEvento(null, by, "clave_mcp_topes", { clave_id: id, nombre: key.nombre, antes: { diario: key.presupuesto_max_diario_usd, ...antes }, despues: { diario: tope.tope, ...topes.topes } });
    return reply({ key: nueva });
  } catch (err) {
    if (err instanceof McpKeysPendientes) return reply({ error: "Pendiente: aplicar la migración 20270102120000_marketing_surf_scaling.sql." }, 409);
    console.error("[mcp-keys PATCH]", err instanceof Error ? err.message : err);
    return reply({ error: "No se pudieron guardar los topes." }, 500);
  }
}
