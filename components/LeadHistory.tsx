"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, History } from "lucide-react";
import { getStatusDef } from "@/lib/leads-classify";
import GrabacionLlamada from "@/components/GrabacionLlamada";
import type { EstadoGrabacion } from "@/lib/grabaciones";
import type { TenenciaLead } from "@/lib/leads-duenas";

interface HistoryRow {
  id: number;
  kind: string;
  new_status: string | null;
  note: string | null;
  vendedora_name: string | null;
  occurred_at: string;
  /** Solo las llamadas de la centralita (kind "phone"). */
  grabacion?: EstadoGrabacion | null;
}

const KIND_LABEL: Record<string, string> = {
  sale: "Pedido creado",
  state_change: "Cambio de estado",
  call: "Llamada",
  // Gestion que registra la asesora vs. la llamada real de la centralita.
  phone: "Teléfono",
  note: "Nota",
  system: "Sistema",
};

function fmt(iso: string): string {
  try {
    return new Date(iso).toLocaleString("es-CR", {
      timeZone: "America/Costa_Rica",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

// key para forzar recarga cuando cambia (p.ej. tras una gestion).
// alwaysOpen: sin acordeon, para el panel del cliente que va apilado.
export default function LeadHistory({
  leadId,
  store,
  refreshKey = 0,
  alwaysOpen = false,
  onDuenas,
}: {
  leadId: number;
  store: string;
  refreshKey?: number;
  alwaysOpen?: boolean;
  /** Quién ha tenido el lead: llega en la misma respuesta y lo pinta el panel. */
  onDuenas?: (duenas: TenenciaLead[]) => void;
}) {
  const onDuenasRef = useRef(onDuenas);
  onDuenasRef.current = onDuenas;
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [open, setOpen] = useState(alwaysOpen);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/leads/${leadId}/history?store=${store}`);
        const data = await res.json();
        if (!alive) return;
        setRows(data.history ?? []);
        onDuenasRef.current?.(data.duenas ?? []);
      } catch {
        if (!alive) return;
        setRows([]);
        onDuenasRef.current?.([]);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [leadId, store, refreshKey]);

  if (!loading && rows.length === 0) {
    return alwaysOpen ? (
      <p className="text-xs text-muted-foreground">Sin gestiones registradas.</p>
    ) : null;
  }

  return (
    <div className={alwaysOpen ? "" : "border-b border-border"}>
      {!alwaysOpen && (
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-4 py-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <History className="h-3.5 w-3.5" />
          <span>Historial de gestiones{rows.length ? ` (${rows.length})` : ""}</span>
          {open ? <ChevronUp className="ml-auto h-3.5 w-3.5" /> : <ChevronDown className="ml-auto h-3.5 w-3.5" />}
        </button>
      )}
      {open && (
        <div className={alwaysOpen ? "space-y-2" : "max-h-48 space-y-2 overflow-y-auto px-4 pb-3"}>
          {rows.map((r) => {
            const statusLabel = r.new_status ? getStatusDef(r.new_status)?.label ?? r.new_status : null;
            return (
              // El id se repite entre gestiones y llamadas de la centralita
              // (tablas distintas), por eso la clave lleva el tipo.
              <div key={`${r.kind}-${r.id}`} className="border-l-2 border-border pl-2 text-xs">
                <div className="flex items-center justify-between gap-2 text-muted-foreground">
                  <span>{KIND_LABEL[r.kind] ?? r.kind}</span>
                  <span>{fmt(r.occurred_at)}</span>
                </div>
                {statusLabel && <div className="font-medium">{statusLabel}</div>}
                {r.vendedora_name && <div className="text-muted-foreground">por {r.vendedora_name}</div>}
                {r.note && <div className="italic text-muted-foreground/80">“{r.note}”</div>}
                {r.kind === "phone" && r.grabacion && (
                  <div className="mt-1">
                    <GrabacionLlamada callId={r.id} estado={r.grabacion} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
