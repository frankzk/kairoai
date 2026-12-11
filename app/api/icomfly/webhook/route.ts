import { NextRequest, NextResponse } from "next/server";
import { listConfiguredIcomflyStoreContexts } from "@/lib/icomfly";
import { eventoDe, firmaValida, idDelAviso, secretoDeTienda } from "@/lib/icomfly-webhook";
import {
  anotarErrorDeAviso,
  limpiarAvisosViejos,
  pasadaRapidaDeTienda,
  registrarAviso,
} from "@/lib/icomfly-webhook-server";
import { enSegundoPlano } from "@/lib/segundo-plano";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Avisos de iComfly (webhooks salientes): ver lib/icomfly-webhook.ts.
// Publica (lib/permisos.ts): se autentica con la firma X-Icomfly-Signature y
// la clave de la tienda (ICOMFLY_WEBHOOK_SECRET_CR/_HN/_SV). Responde enseguida
// y hace la pasada rapida de leads despues de responder, para que iComfly no
// espere ni reintente por lentitud.
export async function POST(req: NextRequest) {
  const llegada = Date.now();
  const code = req.nextUrl.searchParams.get("store") ?? "";
  const contexto = listConfiguredIcomflyStoreContexts().find((c) => c.store.code === code);
  if (!contexto) return NextResponse.json({ error: "store desconocido" }, { status: 404 });
  const secreto = secretoDeTienda(contexto.store.code);
  if (!secreto) return NextResponse.json({ error: "webhook sin configurar" }, { status: 503 });

  const body = await req.text();
  if (!firmaValida(body, req.headers.get("x-icomfly-signature"), secreto))
    return NextResponse.json({ error: "firma invalida" }, { status: 401 });

  let payload: unknown = null;
  try {
    payload = JSON.parse(body);
  } catch {
    // Firmado pero no es JSON: se anota por su huella y se sincroniza igual.
  }
  const store = { id: contexto.store.id, code: contexto.store.code };
  const evento = eventoDe(payload);
  const aviso = idDelAviso(payload, body, req.headers.get("x-icomfly-delivery") ?? req.headers.get("x-icomfly-event-id"));
  if ((await registrarAviso(store.id, evento, aviso)) === "repetido")
    return NextResponse.json({ ok: true, repetido: true });

  enSegundoPlano("icomfly-webhook", async () => {
    try {
      await pasadaRapidaDeTienda(store, contexto.externalStoreId, llegada);
      if (Math.random() < 0.01) await limpiarAvisosViejos();
    } catch (err) {
      const mensaje = err instanceof Error ? err.message : String(err);
      console.error(`[icomfly-webhook] ${store.code}: ${mensaje}`);
      await anotarErrorDeAviso(store.id, aviso, mensaje).catch(() => undefined);
    }
  });
  return NextResponse.json({ ok: true });
}
