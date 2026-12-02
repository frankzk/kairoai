"use client";

// El pedido en Drop (El Salvador, 02/12/2026): estado de Drop, su número, la
// guía y el enlace de rastreo. Lo muestran la tabla de Gestión, la ficha del
// pedido y la de la novedad. Los datos salen de drop_orders (cron `drop`).

import { ExternalLink } from "lucide-react";
import { dropStatusGroup, type DropResumen } from "@/lib/drop-pedidos";
import { cn } from "@/lib/utils";

const TONO: Record<string, string> = {
  delivered: "text-emerald-600 dark:text-emerald-300",
  returned: "text-rose-600 dark:text-rose-300",
  cancelled: "text-rose-600 dark:text-rose-300",
  failed: "text-amber-600 dark:text-amber-300",
  in_progress: "text-cyan-700 dark:text-cyan-300",
  pending: "text-muted-foreground",
};

function dinero(n: number | null, simbolo: string): string {
  return n == null ? "" : `${simbolo}${n.toLocaleString("es-SV", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Una línea: "Drop: En ruta · DRP-10482 · Ver en Drop". */
export function DropLinea({ drop, guia, className }: { drop: DropResumen; guia?: string | null; className?: string }) {
  const tono = TONO[dropStatusGroup(drop.status)] ?? "text-muted-foreground";
  // La guía de Drop solo se repite si la fila no la tiene o es otra.
  const otraGuia = drop.guia && drop.guia.toUpperCase() !== String(guia ?? "").toUpperCase() ? drop.guia : null;
  return (
    <span className={cn("inline-flex flex-wrap items-baseline gap-x-1 text-[11px] leading-4", className)}>
      <span className="text-muted-foreground">Drop:</span>
      <span className={cn("font-medium", tono)}>{drop.etiqueta}</span>
      {drop.numero && <span className="tabular-nums text-muted-foreground">· {drop.numero}</span>}
      {otraGuia && <span className="tabular-nums text-muted-foreground">· Guía {otraGuia}</span>}
      {drop.url && (
        <a
          href={drop.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 text-primary hover:underline"
          title="Abrir el rastreo de Drop"
        >
          · Rastreo <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      )}
    </span>
  );
}

/** El bloque de la ficha: estado, número, guía, costos y enlace. */
export function DropFicha({ drop, simbolo = "$" }: { drop: DropResumen; simbolo?: string }) {
  const tono = TONO[dropStatusGroup(drop.status)] ?? "text-muted-foreground";
  const costos = [
    drop.costoEnvio != null ? `Envío ${dinero(drop.costoEnvio, simbolo)}` : "",
    drop.comision != null ? `Comisión COD ${dinero(drop.comision, simbolo)}` : "",
  ].filter(Boolean);
  return (
    <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-muted-foreground">Drop:</span>
        <span className={cn("font-medium", tono)}>{drop.etiqueta}</span>
        {drop.numero && <span className="font-mono text-xs text-muted-foreground">{drop.numero}</span>}
        {drop.guia && <span className="font-mono text-xs text-muted-foreground">Guía {drop.guia}</span>}
        {drop.courier && <span className="text-xs text-muted-foreground">{drop.courier}</span>}
      </div>
      {(costos.length > 0 || drop.url) && (
        <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
          {costos.length > 0 && <span className="tabular-nums">{costos.join(" · ")}</span>}
          {drop.url && (
            <a href={drop.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
              Ver rastreo <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}
