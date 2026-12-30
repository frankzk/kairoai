// Claves del conector MCP (Usuarios y accesos › Claves para asistentes).
// El middleware ya exige el permiso "usuarios" (lib/permisos.ts); se vuelve a
// comprobar acá. La clave completa sale UNA vez, en la respuesta de crearla.
import { NextRequest, NextResponse } from "next/server";
import type { Identidad } from "@/lib/auth";
import { identidadActual } from "@/lib/identidad";
import { mcpStoresDe } from "@/lib/kairo-mcp-acceso";
import { nombreDeClave, publicarDeClave, tiendasDeClave } from "@/lib/kairo-mcp-claves";
import { createMcpKey, listMcpKeys, McpKeysPendientes } from "@/lib/kairo-mcp-claves-db";
import { registrarEvento } from "@/lib/usuarios";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

function quien(): { yo: Identidad } | { error: NextResponse } {
  const yo = identidadActual();
  if (!yo) return { error: reply({ error: "Unauthorized" }, 401) };
  if (!yo.permisos.includes("usuarios"))
    return { error: reply({ error: "Solo quien administra usuarios puede manejar las claves del conector." }, 403) };
  return { yo };
}

/** Las tiendas donde quien llama puede publicar: las únicas en las que puede dar ese permiso. */
const dondePublica = (yo: Identidad): string[] => {
  const permisos = yo.permisos as string[];
  return permisos.includes("marketing") && permisos.includes("marketing_publicar") && !permisos.includes("solo_lectura") ? yo.tiendas : [];
};

// GET: las claves (sin su valor) y las tiendas que quien llama puede dar.
export async function GET() {
  const acceso = quien();
  if ("error" in acceso) return acceso.error;
  try {
    const { available, keys } = await listMcpKeys();
    return reply({
      available,
      keys,
      tiendas: mcpStoresDe(acceso.yo.tiendas).map((s) => ({ code: s.code, label: s.label })),
      publicar: mcpStoresDe(dondePublica(acceso.yo)).map((s) => s.code),
    });
  } catch (err) {
    console.error("[mcp-keys GET]", err instanceof Error ? err.message : err);
    return reply({ error: "No se pudieron leer las claves del conector." }, 500);
  }
}

// POST { nombre, tiendas: string[], publicar?: string[] } → { key, clave }
// `publicar`: tiendas donde la clave además puede crear anuncios en pausa.
export async function POST(req: NextRequest) {
  const acceso = quien();
  if ("error" in acceso) return acceso.error;
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) return reply({ error: "Origen no permitido." }, 403);
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return reply({ error: "Datos inválidos." }, 400);
  const nombre = nombreDeClave(body.nombre);
  if ("error" in nombre) return reply({ error: nombre.error }, 400);
  const tiendas = tiendasDeClave(body.tiendas, acceso.yo.tiendas);
  if ("error" in tiendas) return reply({ error: tiendas.error }, 400);
  const publicar = publicarDeClave(body.publicar, tiendas.tiendas, dondePublica(acceso.yo));
  if ("error" in publicar) return reply({ error: publicar.error }, 403);
  const by = acceso.yo.nombre || `usuario ${acceso.yo.id}`;
  try {
    const creada = await createMcpKey({ nombre: nombre.nombre, tiendas: tiendas.tiendas, publicar: publicar.publicar, by });
    if ("error" in creada) return reply({ error: creada.error }, 409);
    await registrarEvento(null, by, "clave_mcp_creada", {
      clave_id: creada.key.id,
      nombre: creada.key.nombre,
      tiendas: creada.key.tiendas,
      ...(creada.key.tiendas_publicar.length ? { publicar: creada.key.tiendas_publicar } : {}),
    });
    return reply(creada, 201);
  } catch (err) {
    if (err instanceof McpKeysPendientes) return reply({ error: err.message }, 409);
    console.error("[mcp-keys POST]", err instanceof Error ? err.message : err);
    return reply({ error: "No se pudo crear la clave." }, 500);
  }
}
