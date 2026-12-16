import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { getIcomflyExternalStoreId } from "@/lib/icomfly";
import { sendChatMedia } from "@/lib/icomfly-chat";
import { getDB } from "@/lib/db";
import { insertLeadCall } from "@/lib/leads";
import { identidadActual, vendedoraEfectiva } from "@/lib/identidad";
import { leadHoldConflict } from "@/lib/lead-holds-server";
import { PIE_MAX, errorDeAdjunto, etiquetaDeAdjunto, extensionDeAdjunto, tipoDeAdjunto } from "@/lib/chat-adjuntos";

export const runtime = "nodejs";
export const maxDuration = 60;

// POST (multipart): envía una imagen o un video al lead por WhatsApp desde
// Kairo (07/12/2026). Igual que la nota de voz (../audio/route.ts): la tienda
// viaja en ?store=, la asesora queda a su nombre, la reserva del lead aplica
// solo desde Leads y queda registrado en lead_calls. El archivo no se guarda en
// Kairo: se pasa a iComfly y se ve en el chat al recargar. Tope: 4 MB
// (lib/chat-adjuntos.ts).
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
  if (!form) {
    return NextResponse.json({ error: "No llegó el archivo (¿pesa más de 4 MB?)." }, { status: 400 });
  }

  const vendedoraId = vendedoraEfectiva(Number(form.get("vendedora_id")) || undefined) ?? NaN;
  if (!Number.isFinite(vendedoraId) || vendedoraId <= 0) {
    return NextResponse.json({ error: "Selecciona quien eres (asesora) antes de enviar." }, { status: 400 });
  }
  const archivo = form.get("archivo");
  if (!(archivo instanceof Blob)) return NextResponse.json({ error: "No llegó el archivo." }, { status: 400 });
  const invalido = errorDeAdjunto({ type: archivo.type, size: archivo.size });
  if (invalido) return NextResponse.json({ error: invalido }, { status: 400 });
  const tipo = tipoDeAdjunto(archivo.type)!;
  const pie = String(form.get("mensaje") ?? "").trim().slice(0, PIE_MAX);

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
      data: archivo,
      filename: `${tipo === "image" ? "imagen" : "video"}_${Date.now()}.${extensionDeAdjunto(archivo.type)}`,
      mediaType: tipo,
      message: pie,
    }, { asesora: identidadActual()?.staffId ?? null });

    // Auditoria: quien lo mando. No bloquea el envio ya realizado.
    try {
      await insertLeadCall({
        lead_id: leadId,
        store_id: store.id,
        vendedora: vendedoraId,
        kind: "note",
        note: `WhatsApp enviado: ${etiquetaDeAdjunto(tipo, pie)}`,
      });
    } catch (auditErr) {
      console.error("send/media: fallo la auditoria en lead_calls", auditErr);
    }

    return NextResponse.json({ ok: true, tipo, firma });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al enviar el archivo";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
