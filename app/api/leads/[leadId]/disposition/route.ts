import { NextRequest, NextResponse } from "next/server";
import { getRequiredStoreFromBody } from "@/lib/stores";
import { applyDisposition, getLead } from "@/lib/leads";
import { defaultFollowupForStatus, isValidDisposition } from "@/lib/leads-classify";
import { vendedoraEfectiva } from "@/lib/identidad";
import { leadHoldConflict } from "@/lib/lead-holds-server";

export const runtime = "nodejs";
export const maxDuration = 20;

interface Body {
  store?: string;
  vendedora_id?: number;
  status?: string;
  note?: string;
  // Fecha de recontacto elegida por la asesora ("llamame el 1 de agosto").
  // Opcional: si no viene, aplica la regla por defecto de schedulesFollowup.
  next_followup_at?: string;
}

// POST: registra el "resultado de la llamada" de la asesora sobre un lead.
export async function POST(req: NextRequest, ctx: { params: { leadId: string } }) {
  const body = (await req.json().catch(() => null)) as Body | null;
  const store = getRequiredStoreFromBody(body);
  if (!store) {
    return NextResponse.json({ error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" }, { status: 400 });
  }
  const leadId = Number(ctx.params.leadId);
  if (!Number.isFinite(leadId)) {
    return NextResponse.json({ error: "leadId invalido" }, { status: 400 });
  }
  // Una asesora sin permiso de supervision queda SIEMPRE a su nombre
  // (lib/identidad.ts): el navegador no puede registrar a nombre de otra.
  const vendedoraId = vendedoraEfectiva(body?.vendedora_id) ?? NaN;
  if (!Number.isFinite(vendedoraId) || vendedoraId <= 0) {
    return NextResponse.json({ error: "Selecciona quien eres (asesora) antes de gestionar." }, { status: 400 });
  }
  const status = String(body?.status ?? "");
  if (!isValidDisposition(status)) {
    return NextResponse.json({ error: `Estado invalido: ${status}` }, { status: 400 });
  }

  // Fecha custom: cualquier disposition puede agendar recontacto si la
  // asesora eligio fecha. Debe ser valida y a futuro (1 min de gracia por
  // desfase de reloj del cliente).
  let customFollowupAt: string | null = null;
  if (body?.next_followup_at) {
    const t = Date.parse(body.next_followup_at);
    if (Number.isNaN(t)) {
      return NextResponse.json({ error: "Fecha de recontacto invalida" }, { status: 400 });
    }
    if (t <= Date.now() - 60_000) {
      return NextResponse.json({ error: "La fecha de recontacto debe ser a futuro" }, { status: 400 });
    }
    customFollowupAt = new Date(t).toISOString();
  }

  try {
    // Otra persona tiene abierto este lead (lib/lead-holds.ts): no se escribe.
    const ocupado = await leadHoldConflict({ leadId, timeZone: store.timezone });
    if (ocupado) return ocupado;
    const lead = await getLead(store.id, leadId);
    if (!lead) return NextResponse.json({ error: "lead no encontrado" }, { status: 404 });

    // Prioridad: fecha elegida por la asesora > regla automatica del estado
    // (casi_cierra/volver_a_llamar -> regla del panel; no contesto -> +24h).
    const nextFollowupAt = customFollowupAt ?? defaultFollowupForStatus(status, new Date());
    const result = await applyDisposition({
      storeId: store.id,
      leadId,
      vendedora: vendedoraId,
      status,
      note: body?.note ?? null,
      nextFollowupAt,
      // El lead TAL COMO ESTABA: se guarda en el historial para que se pueda
      // deshacer. Ya se leyo arriba para validar que existe.
      previous: lead,
    });
    return NextResponse.json({
      ok: true,
      status: result.status,
      category: result.category,
      next_followup_at: nextFollowupAt,
      // Con que el cliente pueda ofrecer "Deshacer" sobre ESTA gestion.
      call_id: result.callId,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al registrar la gestion";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
