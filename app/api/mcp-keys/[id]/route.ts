// Apagar una clave del conector MCP. No se reactiva: se crea otra.
import { NextRequest, NextResponse } from "next/server";
import { identidadActual } from "@/lib/identidad";
import { McpKeysPendientes, revokeMcpKey } from "@/lib/kairo-mcp-claves-db";
import { registrarEvento } from "@/lib/usuarios";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const yo = identidadActual();
  if (!yo) return reply({ error: "Unauthorized" }, 401);
  if (!yo.permisos.includes("usuarios"))
    return reply({ error: "Solo quien administra usuarios puede manejar las claves del conector." }, 403);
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
