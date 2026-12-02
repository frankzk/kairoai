import { NextRequest, NextResponse } from "next/server";
import {
  countIncidentsByCategory,
  countIncidentsByStatus,
  createIncident,
  getCourierLastSync,
  getIncident,
  getIncidentLastRun,
  getIncidentOrderProducts,
  incidentExecutiveStats,
  listIncidentEvents,
  listIncidents,
  updateIncident,
} from "@/lib/incidents";
import {
  getForzaTrackingByGuide,
  getMoovinTrackingByPackage,
  getShipmentTrackingByGuide,
  getWynTrackingByGuide,
} from "@/lib/finance";
import { wynGroupForIncidents } from "@/lib/incidents-detect";
import { findChatLeadForCustomer } from "@/lib/leads";
import { getRequiredStoreFromSearchParams } from "@/lib/stores";
import type { Incident, IncidentCategory, IncidentSource, IncidentStatus, TrackingEvent } from "@/lib/incidents-types";
import { INCIDENT_CATEGORIES, INCIDENT_SOURCES, INCIDENT_STATUSES } from "@/lib/incidents-types";
import { llamadasDelTelefono } from "@/lib/llamadas-historial";
import { dropDeNovedad } from "@/lib/drop-db";

export const runtime = "nodejs";

// Salen de las listas exhaustivas de incidents-types: una lista escrita aca a
// mano se quedo sin reprog_fallida ni demora_entrega y los rechazaba con 400.
const STATUSES = new Set<string>(INCIDENT_STATUSES);
const CATEGORIES = new Set<string>(INCIDENT_CATEGORIES);
const SOURCES = new Set<string>(INCIDENT_SOURCES);

function asStatus(v: string | null): IncidentStatus | undefined {
  return v && STATUSES.has(v) ? (v as IncidentStatus) : undefined;
}
function asCategory(v: string | null): IncidentCategory | undefined {
  return v && CATEGORIES.has(v) ? (v as IncidentCategory) : undefined;
}
function asSource(v: string | null): IncidentSource | undefined {
  return v && SOURCES.has(v) ? (v as IncidentSource) : undefined;
}

// El historial de tracking del courier vive en moovin_tracking / forza_tracking /
// courier_shipments (WYN) (columna events JSONB), no en la tabla incidents. Se trae por la guia para el
// detalle. Es complementario: si la tabla falta o la consulta falla, se devuelve
// vacio para no romper el detalle de la novedad.
async function trackingEventsFor(incident: Incident): Promise<TrackingEvent[]> {
  if (!incident.guide_number) return [];
  try {
    if (incident.source === "moovin") {
      const t = await getMoovinTrackingByPackage(incident.guide_number);
      return (t?.events ?? []) as TrackingEvent[];
    }
    if (incident.source === "forza") {
      const t = await getForzaTrackingByGuide(incident.store_id, incident.guide_number);
      return (t?.events ?? []) as TrackingEvent[];
    }
    if (incident.source === "cargoexpreso" || incident.source === "c807") {
      const t = await getShipmentTrackingByGuide(incident.store_id, incident.source, incident.guide_number);
      return (t?.events ?? []) as TrackingEvent[];
    }
    if (incident.source === "wyn") {
      // El detalle cuenta los intentos fallidos por group "failed"; WYN los
      // marca "incident", asi que se traducen igual que en la deteccion.
      const t = await getWynTrackingByGuide(incident.store_id, incident.guide_number);
      return (t?.events ?? []).map((ev) => ({ ...ev, group: wynGroupForIncidents(ev.group) }));
    }
  } catch {
    // tracking complementario: ignorar y devolver vacio.
  }
  return [];
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const store = getRequiredStoreFromSearchParams(sp);
  if (!store) {
    return NextResponse.json(
      { error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" },
      { status: 400 }
    );
  }
  const idParam = sp.get("id");

  try {
    if (idParam) {
      const id = Number(idParam);
      const incident = await getIncident(id, store.id);
      if (!incident) return NextResponse.json({ error: "Novedad no encontrada" }, { status: 404 });
      const [events, tracking_events, order_products, chat_lead, llamadas, drop] = await Promise.all([
        listIncidentEvents(id),
        trackingEventsFor(incident),
        getIncidentOrderProducts(
          incident.store_id,
          incident.shopify_order_id,
          incident.guide_number
        ).catch(() => ""),
        findChatLeadForCustomer({
          storeId: store.id,
          storeCode: store.code,
          phone: incident.customer_phone,
          orderName: incident.order_name,
        }).catch(() => null),
        // Las llamadas a este cliente (Zadarma y Telnyx) y las hechas por su pedido.
        llamadasDelTelefono({
          storeCode: store.code,
          storeId: store.id,
          phone: incident.customer_phone,
          orderName: incident.order_name,
        }).catch(() => []),
        // El pedido en Drop (El Salvador): estado, guía y enlace. Complementario.
        dropDeNovedad(store, { guide: incident.guide_number, orderName: incident.order_name }).catch(() => null),
      ]);
      return NextResponse.json({
        incident,
        events,
        tracking_events,
        order_products,
        chat_lead,
        llamadas,
        drop,
      });
    }

    const storeId = store.id;
    const [incidents, counts, category_counts, exec] = await Promise.all([
      listIncidents({
        storeId,
        status: asStatus(sp.get("status")),
        category: asCategory(sp.get("category")),
        source: asSource(sp.get("source")),
        search: sp.get("q") ?? undefined,
        soloReintento: sp.get("reintento") === "1",
      }),
      countIncidentsByStatus(storeId),
      countIncidentsByCategory(storeId),
      // Metricas ejecutivas; auxiliar, no debe romper el listado.
      incidentExecutiveStats(storeId).catch(() => null),
    ]);
    // "Ultima actualizacion" de la deteccion y del tracking del courier; opcionales.
    let last_run: string | null = null;
    try { last_run = await getIncidentLastRun(); } catch { /* opcional */ }
    let tracking_last_sync: string | null = null;
    try { tracking_last_sync = await getCourierLastSync(store.logisticsProvider, store.id); } catch { /* opcional */ }
    return NextResponse.json({ incidents, counts, category_counts, exec, last_run, tracking_last_sync });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al leer novedades";
    return NextResponse.json({ incidents: [], error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) {
    return NextResponse.json(
      { error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" },
      { status: 400 }
    );
  }
  const body = await req.json().catch(() => null);
  if (!body || (!body.order_name && !body.guide_number && !body.customer_name && !body.customer_phone)) {
    return NextResponse.json(
      { error: "Indica al menos pedido, guia o datos del cliente" },
      { status: 400 }
    );
  }
  if (body.category && !CATEGORIES.has(body.category)) {
    return NextResponse.json({ error: "Causa invalida" }, { status: 400 });
  }
  if (body.status && !STATUSES.has(body.status)) {
    return NextResponse.json({ error: "Estado invalido" }, { status: 400 });
  }

  try {
    const incident = await createIncident({
      store_id: store.id,
      source: "manual",
      order_name: body.order_name ?? "",
      guide_number: body.guide_number ?? "",
      shopify_order_id: body.shopify_order_id ?? "",
      customer_name: body.customer_name ?? "",
      customer_phone: body.customer_phone ?? "",
      courier: body.courier ?? "",
      cod_amount: Number(body.cod_amount ?? 0),
      category: body.category ?? "otro",
      status: body.status ?? "pendiente",
      detail: body.detail ?? "",
      notes: body.notes ?? "",
    });
    return NextResponse.json({ incident }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al crear novedad";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) {
    return NextResponse.json(
      { error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" },
      { status: 400 }
    );
  }
  const body = await req.json().catch(() => null);
  if (!body?.id) return NextResponse.json({ error: "id requerido" }, { status: 400 });
  if (body.status && !STATUSES.has(body.status)) {
    return NextResponse.json({ error: "Estado invalido" }, { status: 400 });
  }
  if (body.category && !CATEGORIES.has(body.category)) {
    return NextResponse.json({ error: "Causa invalida" }, { status: 400 });
  }

  const updates: Partial<Incident> = {};
  for (const key of ["status", "category", "notes", "customer_phone", "detail", "reprogramada_para"] as const) {
    if (key in body) (updates as Record<string, unknown>)[key] = body[key];
  }

  try {
    const incident = await updateIncident(
      Number(body.id),
      updates,
      store.id
    );
    return NextResponse.json({ incident });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error al actualizar novedad";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
