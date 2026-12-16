import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { getIcomflyExternalStoreId } from "@/lib/icomfly";
import { sendChatMedia } from "@/lib/icomfly-chat";
import { getDB } from "@/lib/db";
import { insertLeadCall } from "@/lib/leads";
import { identidadActual, vendedoraEfectiva } from "@/lib/identidad";
import { leadHoldConflict } from "@/lib/lead-holds-server";
import { AUDIO_MAX_SEGUNDOS, errorDeAudio, etiquetaNotaDeVoz, extensionDeAudio } from "@/lib/chat-audio";

export const runtime = "nodejs";
export const maxDuration = 60;

// POST (multipart): envía una nota de voz al lead por WhatsApp desde Kairo
// (04/12/2026). Mismas reglas que el texto (../route.ts): la tienda viaja en
// ?store= (el middleware la valida), la asesora queda a su nombre, la reserva
// del lead aplica solo desde Leads y queda registrado en lead_calls. El audio
// no se guarda en Kairo: se pasa a iComfly y se ve en el chat al recargar.
export async function POST(req: NextRequest, ctx: { params: { leadId: string } }) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) {
    return NextResponse.json({ error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" }, { status: 400 });
  }
  const leadId = Number(ctx.params.leadId);
  if (!Number.isFinite(leadId)) {
    return NextResponse.json({ error: "leadId invalido" }, { status: 400 });
  }
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "No llegó el audio." }, { status: 400 });

  const vendedoraId = vendedoraEfectiva(Number(form.get("vendedora_id")) || undefined) ?? NaN;
  if (!Number.isFinite(vendedoraId) || vendedoraId <= 0) {
    return NextResponse.json({ error: "Selecciona quien eres (asesora) antes de enviar." }, { status: 400 });
  }
  const audio = form.get("audio");
  if (!(audio instanceof Blob)) return NextResponse.json({ error: "No llegó el audio." }, { status: 400 });
  const invalido = errorDeAudio({ type: audio.type, size: audio.size });
  if (invalido) return NextResponse.json({ error: invalido }, { status: 400 });
  const segundos = Math.min(Math.max(Number(form.get("segundos")) || 0, 0), AUDIO_MAX_SEGUNDOS);

  try {
    if (form.get("origen") === "leads") {
      const ocupado = await leadHoldConflict({ leadId, timeZone: store.timezone });
      if (ocupado) return ocupado;
    }
    const { data, error } = await getDB()
      .from("leads")
      .select("id,crm_conversation_id")
      .eq("store_id", store.id)
      .eq("id", leadId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return NextResponse.json({ error: "lead no encontrado" }, { status: 404 });

    const conversationId = (data as { crm_conversation_id: string | null }).crm_conversation_id;
    if (!conversationId) {
      return NextResponse.json({ error: "Este lead no tiene conversacion enlazada en Icomfly." }, { status: 409 });
    }
    const externalStoreId = getIcomflyExternalStoreId(store.code);
    if (externalStoreId == null) {
      return NextResponse.json({ error: `iComfly no configurado para ${store.label}` }, { status: 400 });
    }

    // Con el usuario de iComfly de quien está conectada, si lo tiene (lib/icomfly-cuentas.ts).
    const { firma } = await sendChatMedia(conversationId, externalStoreId, {
      data: audio,
      filename: `audio_${Date.now()}.${extensionDeAudio(audio.type)}`,
      mediaType: "audio",
    }, { asesora: identidadActual()?.staffId ?? null });

    // Auditoria: quien lo mando. No bloquea el envio ya realizado.
    try {
      await insertLeadCall({
        lead_id: leadId,
        store_id: store.id,
        vendedora: vendedoraId,
        kind: "note",
        note: `WhatsApp enviado: ${etiquetaNotaDeVoz(segundos)}`,
      });
    } catch (auditErr) {
      console.error("send/audio: fallo la auditoria en lead_calls", auditErr);
    }

    return NextResponse.json({ ok: true, firma });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al enviar el audio";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
