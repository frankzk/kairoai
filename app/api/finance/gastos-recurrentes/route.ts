// Gastos recurrentes de una tienda (Gestión › Gastos › Varios). Permiso de
// finanzas (lib/permisos.ts, /api/finance). Lógica: lib/gastos-recurrentes.ts.
import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromBody, getRequiredStoreFromSearchParams } from "@/lib/stores";
import { identidadActual } from "@/lib/identidad";
import { esMonedaRecurrente, proximoCobro } from "@/lib/gastos-recurrentes";
import {
  actualizarRecurrente,
  borrarRecurrente,
  crearRecurrente,
  GastoRecurrenteError,
  listarRecurrentes,
} from "@/lib/gastos-recurrentes-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const texto = (v: unknown, max = 120) => String(v ?? "").trim().slice(0, max);
const numero = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

function responder(err: unknown) {
  if (err instanceof GastoRecurrenteError) return NextResponse.json({ error: err.message }, { status: err.status });
  const message = err instanceof Error ? err.message : "Error con los gastos recurrentes";
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function GET(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return NextResponse.json({ error: "store requerido" }, { status: 400 });
  try {
    const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: store.timezone }).format(new Date());
    const recurrentes = (await listarRecurrentes(store.id)).map((r) => ({ ...r, proximo: proximoCobro(r, hoy) }));
    return NextResponse.json({ recurrentes, moneda_tienda: store.currency });
  } catch (err) {
    return responder(err);
  }
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const store = getRequiredStoreFromBody(body);
  if (!store || !body) return NextResponse.json({ error: "store requerido" }, { status: 400 });
  const amount = numero(body.amount);
  const day = Math.trunc(numero(body.day_of_month));
  const rate = body.rate === "" || body.rate == null ? null : numero(body.rate);
  if (!texto(body.platform) && !texto(body.category))
    return NextResponse.json({ error: "Indica el proveedor o la categoría." }, { status: 400 });
  if (!(amount > 0)) return NextResponse.json({ error: "Indica un monto mayor a cero." }, { status: 400 });
  if (!esMonedaRecurrente(body.currency)) return NextResponse.json({ error: "Moneda no válida." }, { status: 400 });
  if (!(day >= 1 && day <= 31)) return NextResponse.json({ error: "El día del cobro va de 1 a 31." }, { status: 400 });
  if (rate != null && !(rate > 0)) return NextResponse.json({ error: "El tipo de cambio debe ser mayor a cero." }, { status: 400 });
  try {
    const recurrente = await crearRecurrente(
      store.id,
      {
        platform: texto(body.platform),
        category: texto(body.category),
        description: texto(body.description, 300),
        amount,
        currency: String(body.currency),
        rate,
        day_of_month: day,
      },
      identidadActual()?.nombre || "Sistema",
    );
    return NextResponse.json({ ok: true, recurrente });
  } catch (err) {
    return responder(err);
  }
}

export async function PATCH(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const store = getRequiredStoreFromBody(body);
  const id = numero(body?.id);
  if (!store || !body || !(id > 0)) return NextResponse.json({ error: "Faltan datos." }, { status: 400 });
  const cambios: Record<string, unknown> = {};
  if (typeof body.active === "boolean") cambios.active = body.active;
  if (body.amount != null) {
    const amount = numero(body.amount);
    if (!(amount > 0)) return NextResponse.json({ error: "Indica un monto mayor a cero." }, { status: 400 });
    cambios.amount = amount;
  }
  if ("rate" in body) {
    const rate = body.rate === "" || body.rate == null ? null : numero(body.rate);
    if (rate != null && !(rate > 0)) return NextResponse.json({ error: "El tipo de cambio debe ser mayor a cero." }, { status: 400 });
    cambios.rate = rate;
  }
  if (body.day_of_month != null) {
    const day = Math.trunc(numero(body.day_of_month));
    if (!(day >= 1 && day <= 31)) return NextResponse.json({ error: "El día del cobro va de 1 a 31." }, { status: 400 });
    cambios.day_of_month = day;
  }
  if (!Object.keys(cambios).length) return NextResponse.json({ error: "Nada que cambiar." }, { status: 400 });
  try {
    await actualizarRecurrente(store.id, id, cambios);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return responder(err);
  }
}

export async function DELETE(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  const id = numero(req.nextUrl.searchParams.get("id"));
  if (!store || !(id > 0)) return NextResponse.json({ error: "Faltan datos." }, { status: 400 });
  try {
    await borrarRecurrente(store.id, id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return responder(err);
  }
}
