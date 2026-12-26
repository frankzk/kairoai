import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromBody } from "@/lib/stores";
import { identidadActual, vendedoraEfectiva } from "@/lib/identidad";
import { leadHoldConflict } from "@/lib/lead-holds-server";
import { destinoDeLlamada, type PedidoDeLlamada } from "@/lib/llamada-destino";
import { isZadarmaConfigured } from "@/lib/zadarma";
import { usarExtension } from "@/lib/zadarma-prestamos";

export const runtime = "nodejs";
export const maxDuration = 15;

interface Body extends PedidoDeLlamada {
  store?: string;
  vendedora_id?: number;
  /** La extensión con la que va a marcar: se confirma que siga siendo suya. */
  sip?: string;
  /** Está consiguiendo una extensión a la vez que pide el número: ya viene reservada. */
  conectando?: boolean;
}

/**
 * Prepara una llamada de Zadarma con el teléfono propio de Kairo
 * (components/ZadarmaPhone.tsx): a qué número marcar. El navegador marca
 * directo desde la extensión que tiene prestada (lib/zadarma-prestamos.ts);
 * aquí no se llama a Zadarma.
 *
 * El número sale de lib/llamada-destino.ts (de la base, no de la pantalla),
 * igual que con Telnyx. El CDR lo escribe el webhook (NOTIFY_OUT_*), que
 * reconoce a la asesora por quién tenía la extensión a esa hora y al lead
 * por el teléfono.
 *
 * Sin freno de buzón: Zadarma cobra por segundo, así que volver a caer al
 * buzón cuesta segundos y no un minuto entero (ver lib/telnyx-buzon.ts).
 */
export async function POST(req: NextRequest) {
  if (!isZadarmaConfigured()) {
    return NextResponse.json({ error: "Zadarma no configurado: falta ZADARMA_API_KEY / ZADARMA_API_SECRET." }, { status: 503 });
  }
  const body = (await req.json().catch(() => null)) as Body | null;
  const store = getRequiredStoreFromBody(body);
  if (!store) {
    return NextResponse.json({ error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" }, { status: 400 });
  }
  const vendedoraId = vendedoraEfectiva(body?.vendedora_id) ?? NaN;
  if (!Number.isFinite(vendedoraId) || vendedoraId <= 0) {
    return NextResponse.json({ error: "Selecciona quién eres (asesora) antes de llamar." }, { status: 400 });
  }
  try {
    const destino = await destinoDeLlamada(store, body);
    if (!destino.ok) return NextResponse.json({ error: destino.error }, { status: destino.status });
    // Llamada desde la ficha de un lead que otra persona tiene abierto.
    const ocupado = await leadHoldConflict({ leadId: destino.leadId, timeZone: store.timezone });
    if (ocupado) return ocupado;
    const yo = identidadActual();
    if (yo && !body?.conectando) {
      const sip = typeof body?.sip === "string" && /^[0-9]+-[0-9]{3}$/.test(body.sip) ? body.sip : null;
      if (!(await usarExtension(yo.id, sip))) {
        // El botón consigue otra y marca solo (components/CallButton.tsx).
        return NextResponse.json({ error: "Tu extensión la está usando otra persona.", code: "extension_perdida" }, { status: 409 });
      }
    }
    // Solo dígitos: el teléfono le agrega el "+" que Zadarma necesita
    // (lib/zadarma-webrtc.ts › destinoSip).
    return NextResponse.json({ ok: true, destino: destino.phone.replace(/\D/g, "") });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "No se pudo preparar la llamada" }, { status: 500 });
  }
}
