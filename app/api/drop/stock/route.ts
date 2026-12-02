// Stock del catálogo de Drop (El Salvador) para la pantalla Inventario
// (02/12/2026). El Salvador no tiene ShipHero: su stock es el de Drop
// (GET /products?active=true, solo lectura). Se guarda 5 minutos en memoria
// por tienda para no pedir el catálogo entero en cada visita; "Actualizar
// ahora" (?fresh=1) lo vuelve a leer si la copia tiene más de 1 minuto.
// El permiso lo pone lib/permisos.ts (/api/drop/stock, como /api/inventario)
// y la tienda la valida el middleware (?store= debe ser una de la persona).
import { NextRequest, NextResponse } from "next/server";
import { DropApiError, dropConfig, faltanEnvDrop, itemsDeDrop, listAllDropProducts, tieneDrop } from "@/lib/drop";
import type { InventarioRespuesta } from "@/lib/inventario-db";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

const TTL_MS = 5 * 60_000;
const FRESH_MIN_MS = 60_000;
const BUDGET_MS = 40_000;
const cache = new Map<string, { at: number; data: InventarioRespuesta }>();

export async function GET(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return reply({ error: "store requerido: usa mireva-sv" }, 400);
  if (!tieneDrop(store.code)) return reply({ error: `${store.label} no despacha por Drop.` }, 404);

  const config = dropConfig(store.code);
  if (!config) {
    const falta = faltanEnvDrop(store.code).join(" y ");
    const data: InventarioRespuesta = {
      estado: "sin_conexion",
      mensaje: `Drop no está conectado para ${store.shortLabel}${falta ? ` (falta ${falta} en Vercel)` : ""}.`,
      actualizado: null,
      items: [],
      fuente: "drop",
    };
    return reply(data);
  }

  const now = Date.now();
  const hit = cache.get(store.code);
  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  if (hit && now - hit.at < (fresh ? FRESH_MIN_MS : TTL_MS)) return reply(hit.data);

  try {
    const { products, complete } = await listAllDropProducts(config, { maxPages: 20, deadline: now + BUDGET_MS });
    const data: InventarioRespuesta = {
      estado: "ok",
      mensaje: complete ? "" : "El catálogo de Drop es más grande de lo que se alcanzó a leer: faltan productos.",
      actualizado: new Date().toISOString(),
      items: itemsDeDrop(products),
      fuente: "drop",
    };
    cache.set(store.code, { at: Date.now(), data });
    return reply(data);
  } catch (e) {
    const mensaje = e instanceof DropApiError ? e.message : "No se pudo leer el catálogo de Drop.";
    console.warn("[drop/stock]", store.code, mensaje);
    // Drop no respondió: se muestra la última copia buena, con aviso.
    if (hit) return reply({ ...hit.data, mensaje: `${mensaje} Se muestra la lectura anterior.` });
    return reply({ error: mensaje }, 502);
  }
}
