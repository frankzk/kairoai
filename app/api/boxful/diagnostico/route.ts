// Diagnóstico de la lectura de liquidaciones de Boxful (06/12/2026), solo
// administración (lib/permisos.ts, como el de Drop). Dice si las variables
// están, si el inicio de sesión funciona (o pide un código) y la FORMA de la
// lista de liquidaciones de los últimos 45 días: sus campos, para armar la
// importación automática. Sin datos de clientes ni el token (lib/boxful.ts,
// formaDe). Con ?simular=1, qué liquidaciones importaría y cómo se comparan
// con las ya subidas a mano.
import { NextRequest, NextResponse } from "next/server";
import {
  BOXFUL_ENV_PREFIX,
  BoxfulApiError,
  boxfulConfig,
  boxfulLogin,
  boxfulSettlements,
  faltanEnvBoxful,
  formaDe,
} from "@/lib/boxful";
import { syncBoxfulSettlements } from "@/lib/boxful-sync";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
const DIAS = 45;

const fallo = (e: unknown) =>
  e instanceof BoxfulApiError
    ? { ok: false, error: e.message, status: e.status }
    : { ok: false, error: e instanceof Error ? e.name : "Error" };

export async function GET(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return NextResponse.json({ error: "Indica la tienda (?store=mireva-hn)." }, { status: 400, headers: NO_STORE });
  if (!BOXFUL_ENV_PREFIX[store.code])
    return NextResponse.json({ tienda: store.code, boxful: "Esta tienda no tiene cuenta de Boxful en Kairo." }, { headers: NO_STORE });

  const faltan = faltanEnvBoxful(store.code);
  const cfg = boxfulConfig(store.code);
  if (!cfg) return NextResponse.json({ tienda: store.code, variables: { ok: false, faltan } }, { headers: NO_STORE });

  const out: Record<string, unknown> = { tienda: store.code, variables: { ok: true, faltan: [] } };
  let token: string;
  try {
    const t0 = Date.now();
    const login = await boxfulLogin(cfg);
    token = login.token;
    out.inicio_de_sesion = { ok: true, ms: Date.now() - t0, forma: formaDe(login.body, 0, "", 2) };
  } catch (e) {
    out.inicio_de_sesion = fallo(e);
    return NextResponse.json(out, { headers: NO_STORE });
  }
  try {
    const end = new Date();
    const begin = new Date(end.getTime() - DIAS * 86_400_000);
    const t0 = Date.now();
    const list = await boxfulSettlements(token, begin, end);
    out.liquidaciones = {
      ok: true,
      ms: Date.now() - t0,
      desde: begin.toISOString(),
      hasta: end.toISOString(),
      cantidad: list.length,
      forma_de_la_primera: list.length ? formaDe(list[0]) : null,
    };
  } catch (e) {
    out.liquidaciones = fallo(e);
  }
  // ?simular=1: qué haría la importación automática, sin guardar nada.
  if (req.nextUrl.searchParams.get("simular") === "1") {
    const sim = await syncBoxfulSettlements(store, { simulacion: true });
    out.simulacion = { ok: sim.ok, error: sim.error, liquidaciones: sim.liquidaciones };
  }
  return NextResponse.json(out, { headers: NO_STORE });
}
