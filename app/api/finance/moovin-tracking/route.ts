import { NextRequest, NextResponse } from "next/server";
import { fetchMoovinTracking } from "@/lib/moovin";
import { getMoovinTrackingByPackage, upsertMoovinTracking } from "@/lib/finance";

export const runtime = "nodejs";
export const maxDuration = 30;

// Consulta bajo demanda de una guia. Cachea el resultado en moovin_tracking
// para que la siguiente carga ya lo tenga sin volver a llamar a Moovin.
export async function GET(req: NextRequest) {
  const idPackage = (req.nextUrl.searchParams.get("idPackage") || "").trim();
  const lastName = (req.nextUrl.searchParams.get("lastName") || "").trim();
  // Nombre completo del cliente: permite derivar los dos apellidos ticos cuando
  // el last_name (de Shopify) viene mal partido y el principal no resuelve.
  const fullName = (req.nextUrl.searchParams.get("fullName") || "").trim();
  const includeRaw = req.nextUrl.searchParams.get("raw") === "1";
  if (!idPackage) {
    return NextResponse.json({ error: "idPackage requerido" }, { status: 400 });
  }

  // `guardado=1`: el ultimo seguimiento que Kairo tiene de la guia, sin llamar
  // a Moovin. La pantalla lo pide cuando la consulta en vivo falla, para no
  // dejar el modal vacio (antes ese historial viajaba con la lista completa).
  if (req.nextUrl.searchParams.get("guardado") === "1") {
    try {
      const fila = await getMoovinTrackingByPackage(idPackage);
      if (!fila) return NextResponse.json({ ok: false, error: "Sin seguimiento guardado para esta guia." });
      return NextResponse.json({
        ok: true,
        guardado: true,
        id_package: fila.id_package,
        last_name: fila.last_name,
        tracking_number: fila.tracking_number,
        latest_status: fila.latest_status,
        latest_group: fila.latest_group,
        latest_at: fila.latest_at,
        delivery_address: fila.delivery_address,
        events: fila.events ?? [],
        checked_at: fila.checked_at,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo leer el seguimiento guardado";
      return NextResponse.json({ ok: false, error: message }, { status: 500 });
    }
  }

  const tracking = await fetchMoovinTracking(idPackage, lastName, { includeRaw, fullName });

  if (tracking.ok && tracking.latest_status) {
    try {
      await upsertMoovinTracking([
        {
          id_package: tracking.id_package,
          last_name: tracking.last_name,
          tracking_number: tracking.tracking_number,
          latest_status: tracking.latest_status ?? "",
          latest_code: tracking.latest_status_code ?? "",
          latest_group: tracking.latest_group ?? "",
          latest_at: tracking.latest_at,
          has_incident: tracking.has_incident,
          incident_reason: tracking.incident_reason,
          delivery_address: tracking.delivery_address,
          events: tracking.events,
        },
      ]);
    } catch (err) {
      console.warn("[moovin-tracking cache]", err);
    }
  }

  return NextResponse.json(tracking);
}
