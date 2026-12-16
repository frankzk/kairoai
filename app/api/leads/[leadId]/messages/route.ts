import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import { getIcomflyExternalStoreId } from "@/lib/icomfly";
import { fetchConversationTranscript } from "@/lib/icomfly-chat";
import { getDB } from "@/lib/db";
import { autoresDeMensajes, VENTANA_ANTES_MS, type EnvioDesdeKairo } from "@/lib/chat-autores";
import type { ConversationMessage } from "@/lib/leads-types";

export const runtime = "nodejs";
export const maxDuration = 30;

// Transcript en vivo de un lead (drawer). No se persiste; se lee de Icomfly
// bajo demanda con la conversacion enlazada al lead.
export async function GET(req: NextRequest, ctx: { params: { leadId: string } }) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) {
    return NextResponse.json(
      { error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" },
      { status: 400 }
    );
  }
  const leadId = Number(ctx.params.leadId);
  if (!Number.isFinite(leadId)) {
    return NextResponse.json({ error: "leadId invalido" }, { status: 400 });
  }
  try {
    const { data, error } = await getDB()
      .from("leads")
      .select("id,store_id,crm_conversation_id")
      .eq("store_id", store.id)
      .eq("id", leadId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return NextResponse.json({ error: "lead no encontrado" }, { status: 404 });
    const conversationId = (data as { crm_conversation_id: string | null }).crm_conversation_id;
    if (!conversationId) {
      return NextResponse.json({ messages: [], note: "lead sin conversacion enlazada" });
    }
    const externalStoreId = getIcomflyExternalStoreId(store.code);
    if (externalStoreId == null) {
      return NextResponse.json({ error: `iComfly no configurado para ${store.label}` }, { status: 400 });
    }
    const messages = await fetchConversationTranscript(conversationId, externalStoreId);
    return NextResponse.json({ messages: await conAutores(messages, store.id, leadId) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al leer el transcript";
    return NextResponse.json({ messages: [], error: message }, { status: 500 });
  }
}

/**
 * Pone en cada mensaje saliente quién lo envió (lib/chat-autores.ts). Si la
 * consulta falla, el chat se muestra igual, sin autores.
 */
async function conAutores(messages: ConversationMessage[], storeId: number, leadId: number): Promise<ConversationMessage[]> {
  const salientes = messages.filter((m) => m.direction === "outbound" && m.timestamp > 0);
  if (!salientes.length) return messages;
  try {
    const desde = new Date(Math.min(...salientes.map((m) => m.timestamp)) - VENTANA_ANTES_MS).toISOString();
    const { data, error } = await getDB()
      .from("lead_calls")
      .select("vendedora,created_at")
      .eq("store_id", storeId)
      .eq("lead_id", leadId)
      .eq("kind", "note")
      .like("note", "WhatsApp enviado%")
      .gte("created_at", desde)
      .not("vendedora", "is", null)
      .order("created_at", { ascending: true })
      .limit(500);
    if (error) throw new Error(error.message);
    const envios: EnvioDesdeKairo[] = ((data ?? []) as Array<{ vendedora: number; created_at: string }>)
      .map((r) => ({ vendedora: Number(r.vendedora), at: Date.parse(r.created_at) }))
      .filter((e) => Number.isFinite(e.vendedora) && Number.isFinite(e.at));
    const nombres = new Map<number, string>();
    const ids = Array.from(new Set(envios.map((e) => e.vendedora)));
    if (ids.length) {
      const { data: staff } = await getDB().from("payroll_staff").select("id,name").in("id", ids);
      for (const s of (staff ?? []) as Array<{ id: number; name: string }>) nombres.set(s.id, s.name);
    }
    const autores = autoresDeMensajes(messages, envios, nombres);
    return messages.map((m) => (autores.has(m.id) ? { ...m, autor: autores.get(m.id) } : m));
  } catch (err) {
    console.warn("[messages] sin autores:", err instanceof Error ? err.message : err);
    return messages;
  }
}
