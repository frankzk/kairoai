"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, Copy, Download, RefreshCw, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import type { CourierGuideFilter, CourierGuideItem, CourierKairoStatus } from "@/lib/finance-orders";

// Las guías detrás de una cifra de "Efectividad por paquetería" (Gestión).
// Logística hace clic en "En ruta: 255" y ve cuáles son, para copiarlas o
// bajarlas y reclamarlas a la paquetería. Se muestra dentro del mismo reporte
// (con "Volver"), no en otra ventana encima.

export const COURIER_STATUS_TEXT: Record<CourierKairoStatus, string> = {
  pending: "Pendiente",
  despacho_solicitado: "Despacho solicitado",
  recolectado: "Recolectado",
  en_route: "En ruta",
  en_route_retry: "Reintento",
  incident_solvable: "Inc. solucionable",
  incident_unsolvable: "Inc. no solucionable",
  annulled: "Anulado",
  delivered: "Entregado",
  not_delivered: "No entregado",
};

const TONO: Partial<Record<CourierKairoStatus, "success" | "destructive" | "warning" | "muted">> = {
  delivered: "success",
  not_delivered: "destructive",
  incident_solvable: "warning",
  incident_unsolvable: "destructive",
  en_route_retry: "warning",
  annulled: "muted",
};

export interface CourierGuidesTarget {
  courierId: string;
  courierLabel: string;
  filter: CourierGuideFilter;
  /** "En ruta", "Despachados"… como se lee en la tabla. */
  filterLabel: string;
  /** La cifra en la que se hizo clic. */
  expected: number;
}

const DIA_MS = 86_400_000;

function fecha(iso: string | null, timeZone: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("es-CR", { timeZone, day: "2-digit", month: "2-digit", year: "2-digit" });
}

function hace(iso: string | null, ahora: number): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const dias = Math.floor((ahora - t) / DIA_MS);
  return dias <= 0 ? "hoy" : dias === 1 ? "hace 1 día" : `hace ${dias} días`;
}

const csvCelda = (value: string) => (/[",\n;]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

export default function CourierGuidesPanel({
  target,
  url,
  periodLabel,
  timeZone,
  onBack,
  onClose,
  titleId,
}: {
  target: CourierGuidesTarget;
  /** Ruta de /api/finance/kpis/guias ya con tienda, período, paquetería y estado. */
  url: string;
  periodLabel: string;
  timeZone: string;
  onBack: () => void;
  onClose: () => void;
  titleId: string;
}) {
  const [guias, setGuias] = useState<CourierGuideItem[] | null>(null);
  const [error, setError] = useState("");
  const [intento, setIntento] = useState(0);
  const [buscar, setBuscar] = useState("");
  const [copiado, setCopiado] = useState(false);
  const [ahora] = useState(() => Date.now());

  useEffect(() => {
    const controller = new AbortController();
    setGuias(null);
    setError("");
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const j = (await res.json().catch(() => ({}))) as { error?: string; guides?: CourierGuideItem[] };
        if (!res.ok) throw new Error(j.error ?? "No se pudieron leer las guías.");
        setGuias(j.guides ?? []);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : "No se pudieron leer las guías.");
      });
    return () => controller.abort();
  }, [url, intento]);

  const visibles = useMemo(() => {
    const q = buscar.trim().toLowerCase();
    if (!guias || !q) return guias ?? [];
    return guias.filter((g) => g.guide.toLowerCase().includes(q) || g.order.toLowerCase().includes(q));
  }, [guias, buscar]);

  const conEstado = target.filter === "dispatched";

  async function copiar() {
    try {
      await navigator.clipboard.writeText(visibles.map((g) => g.guide).join("\n"));
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      /* quedan a la vista para copiarlas a mano */
    }
  }

  function descargar() {
    const filas = [
      ["Guía", "Pedido", "Estado", "Pedido creado", "Último movimiento"],
      ...visibles.map((g) => [
        g.guide,
        g.order,
        COURIER_STATUS_TEXT[g.status] ?? g.status,
        fecha(g.createdAt, timeZone),
        fecha(g.lastMovementAt, timeZone),
      ]),
    ];
    // BOM: Excel abre los acentos bien.
    const blob = new Blob(["﻿" + filas.map((f) => f.map(csvCelda).join(",")).join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `guias-${target.courierId}-${target.filter}.csv`.replace(/[^a-z0-9._-]+/gi, "-");
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  const total = guias?.length ?? target.expected;

  return (
    <>
      <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
        <div className="flex min-w-0 items-start gap-2">
          <Button type="button" variant="ghost" size="icon" onClick={onBack} aria-label="Volver al reporte" className="-ml-2 shrink-0">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              {target.courierLabel} · {target.filterLabel}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground tabular-nums">
              {total} {total === 1 ? "guía" : "guías"} · Periodo: {periodLabel}
            </p>
          </div>
        </div>
        <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="Cerrar reporte" className="shrink-0">
          <X className="h-4 w-4" />
        </Button>
      </header>

      <div className="space-y-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              value={buscar}
              onChange={(e) => setBuscar(e.target.value)}
              placeholder="Buscar guía o pedido"
              aria-label="Buscar guía o pedido"
              className="pl-8"
            />
          </div>
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={copiar} disabled={!visibles.length} className="gap-2">
              {copiado ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
              {copiado ? "Copiadas" : "Copiar guías"}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={descargar} disabled={!visibles.length} className="gap-2">
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Descargar
            </Button>
          </div>
        </div>

        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
            <span>{error}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setIntento((n) => n + 1)} className="ml-auto gap-2">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Reintentar
            </Button>
          </div>
        ) : guias === null ? (
          <div className="space-y-2" aria-label="Cargando guías">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-8 animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
            ))}
          </div>
        ) : visibles.length === 0 ? (
          <p className="border border-border px-3 py-8 text-center text-sm text-muted-foreground">
            {guias.length === 0
              ? "No hay guías en este estado. Puede haber cambiado desde que se calculó el reporte."
              : "Ninguna guía ni pedido coincide con la búsqueda."}
          </p>
        ) : (
          <div className="max-h-[60vh] overflow-auto border border-border">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="sticky top-0 bg-card text-left text-xs text-muted-foreground shadow-[0_1px_0_hsl(var(--border))]">
                <tr>
                  <th className="whitespace-nowrap px-3 py-2 font-medium">Guía</th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium">Pedido</th>
                  {conEstado && <th className="whitespace-nowrap px-3 py-2 font-medium">Estado</th>}
                  <th className="whitespace-nowrap px-3 py-2 font-medium">Pedido creado</th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium">Último movimiento</th>
                </tr>
              </thead>
              <tbody>
                {visibles.map((g) => (
                  <tr key={`${g.guide}|${g.order}`} className="border-t border-border">
                    <td className="select-all whitespace-nowrap px-3 py-2 font-mono text-foreground">{g.guide}</td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">{g.order}</td>
                    {conEstado && (
                      <td className="whitespace-nowrap px-3 py-2">
                        <Badge variant={TONO[g.status] ?? "secondary"}>{COURIER_STATUS_TEXT[g.status] ?? g.status}</Badge>
                      </td>
                    )}
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">{fecha(g.createdAt, timeZone)}</td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                      {g.lastMovementAt ? (
                        <>
                          {fecha(g.lastMovementAt, timeZone)} <span className="text-xs">· {hace(g.lastMovementAt, ahora)}</span>
                        </>
                      ) : (
                        "Sin dato"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {guias !== null && !error && (
          <p className="text-xs text-muted-foreground">
            {buscar.trim() && visibles.length !== guias.length
              ? `${visibles.length} de ${guias.length} guías. Copiar y Descargar toman solo las que se ven.`
              : "Las más antiguas primero. Copiar y Descargar toman todas las de la lista."}
            {guias.length !== target.expected &&
              ` La cifra del reporte era ${target.expected}: algún pedido cambió de estado desde entonces.`}
          </p>
        )}
      </div>
    </>
  );
}
