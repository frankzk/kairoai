// Claves del conector MCP (Usuarios y accesos › Claves para asistentes).
// El middleware ya exige el permiso "usuarios" (lib/permisos.ts); se vuelve a
// comprobar acá. La clave completa sale UNA vez, en la respuesta de crearla.
import { NextRequest, NextResponse } from "next/server";
import { administraClaves, dondePublica } from "@/lib/kairo-mcp-permiso";
import { mcpStoresDe } from "@/lib/kairo-mcp-acceso";
import { MCP_TOPE_DIARIO_MAX_USD, MCP_TOPE_DIARIO_USD, nombreDeClave, operarDeClave, publicarDeClave, tiendasDeClave, topeDeClave, topesEnVivoDe } from "@/lib/kairo-mcp-claves";
import { createMcpKey, listMcpKeys, McpKeysPendientes } from "@/lib/kairo-mcp-claves-db";
import { registrarEvento } from "@/lib/usuarios";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

// GET: las claves (sin su valor) y las tiendas que quien llama puede dar.
export async function GET() {
  const acceso = administraClaves();
  if ("error" in acceso) return reply({ error: acceso.error }, acceso.status);
  try {
    const { available, keys } = await listMcpKeys();
    return reply({
      available,
      keys,
      tiendas: mcpStoresDe(acceso.yo.tiendas).map((s) => ({ code: s.code, label: s.label })),
      publicar: mcpStoresDe(dondePublica(acceso.yo)).map((s) => s.code),
      tope: { defecto: MCP_TOPE_DIARIO_USD, maximo: MCP_TOPE_DIARIO_MAX_USD },
    });
  } catch (err) {
    console.error("[mcp-keys GET]", err instanceof Error ? err.message : err);
    return reply({ error: "No se pudieron leer las claves del conector." }, 500);
  }
}

// POST { nombre, tiendas: string[], publicar?, operar?: string[], tope_diario_usd? } → { key, clave }
// `publicar`: tiendas donde la clave además puede crear anuncios en pausa.
// `operar`: donde puede activar, pausar, duplicar campañas y cambiar presupuestos en vivo.
// `tope_diario_usd`: lo más que puede poner por campaña o conjunto (sin él, el del servidor).
// Opcionales, solo para quien opera: `tope_gasto_diario_total_por_cuenta_usd`,
// `max_subidas_por_objeto_por_dia` y `max_porcentaje_por_subida`.
export async function POST(req: NextRequest) {
  const acceso = administraClaves();
  if ("error" in acceso) return reply({ error: acceso.error }, acceso.status);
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
  const operar = operarDeClave(body.operar, tiendas.tiendas, dondePublica(acceso.yo));
  if ("error" in operar) return reply({ error: operar.error }, 403);
  const tope = topeDeClave(body.tope_diario_usd);
  if ("error" in tope) return reply({ error: tope.error }, 400);
  // El tope solo dice algo en una clave que puede poner presupuestos.
  const escribe = publicar.publicar.length > 0 || operar.operar.length > 0;
  const topes = topesEnVivoDe(body);
  if ("error" in topes) return reply({ error: topes.error }, 400);
  const by = acceso.yo.nombre || `usuario ${acceso.yo.id}`;
  try {
    const creada = await createMcpKey({ nombre: nombre.nombre, tiendas: tiendas.tiendas, publicar: publicar.publicar, operar: operar.operar, tope: escribe ? tope.tope : null, ...(operar.operar.length ? { topes: topes.topes } : {}), by });
    if ("error" in creada) return reply({ error: creada.error }, 409);
    await registrarEvento(null, by, "clave_mcp_creada", {
      clave_id: creada.key.id,
      nombre: creada.key.nombre,
      tiendas: creada.key.tiendas,
      ...(creada.key.tiendas_publicar.length ? { publicar: creada.key.tiendas_publicar } : {}),
      ...(creada.key.tiendas_operar.length ? { operar: creada.key.tiendas_operar } : {}),
      ...(escribe ? { tope_diario_usd: creada.key.presupuesto_max_diario_usd ?? MCP_TOPE_DIARIO_USD } : {}),
      ...(operar.operar.length ? { topes: topes.topes } : {}),
    });
    return reply(creada, 201);
  } catch (err) {
    if (err instanceof McpKeysPendientes) return reply({ error: err.message }, 409);
    console.error("[mcp-keys POST]", err instanceof Error ? err.message : err);
    return reply({ error: "No se pudo crear la clave." }, 500);
  }
}
