import { NextRequest, NextResponse } from "next/server";
import { esMonedaDeCambio, tasaDeLaTabla } from "@/lib/gasto-moneda";

export const runtime = "nodejs";

// Tipo de cambio del dia desde open.er-api.com (gratuito, sin llave, datos
// diarios). `from` es la moneda en que se pago (dolares o soles, casi siempre) y `to` la moneda de
// la tienda (colones si no se indica; lempiras en Honduras, dolares en El
// Salvador). Se cachea en memoria 6 horas la tabla completa de cada `from`,
// para no depender del proveedor en cada apertura del formulario.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const cache = new Map<string, { rates: Record<string, number>; updated: string; fetchedAt: number }>();

export async function GET(req: NextRequest) {
  const from = String(req.nextUrl.searchParams.get("from") || "USD").toUpperCase();
  const to = String(req.nextUrl.searchParams.get("to") || "CRC").toUpperCase();
  if (!esMonedaDeCambio(from)) {
    return NextResponse.json({ error: `Moneda no soportada: ${from}` }, { status: 400 });
  }
  if (!esMonedaDeCambio(to)) {
    return NextResponse.json({ error: `Moneda no soportada: ${to}` }, { status: 400 });
  }

  const cached = cache.get(from);
  const cachedRate = tasaDeLaTabla(cached?.rates, to);
  if (cached && cachedRate && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return NextResponse.json({ from, to, rate: cachedRate, updated: cached.updated, cached: true });
  }

  try {
    const res = await fetch(`https://open.er-api.com/v6/latest/${from}`, {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Proveedor de tipo de cambio respondio ${res.status}`);
    const json = (await res.json()) as {
      result?: string;
      rates?: Record<string, number>;
      time_last_update_utc?: string;
    };
    const rate = tasaDeLaTabla(json.rates, to);
    if (json.result !== "success" || !json.rates || !rate) {
      throw new Error("Respuesta invalida del proveedor de tipo de cambio");
    }

    const updated = String(json.time_last_update_utc ?? new Date().toUTCString());
    cache.set(from, { rates: json.rates, updated, fetchedAt: Date.now() });
    return NextResponse.json({ from, to, rate, updated, cached: false });
  } catch (err) {
    // Si el proveedor falla pero hay un valor viejo en cache, mejor eso que nada.
    if (cached && cachedRate) {
      return NextResponse.json({ from, to, rate: cachedRate, updated: cached.updated, cached: true, stale: true });
    }
    const message = err instanceof Error ? err.message : "Error obteniendo tipo de cambio";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
