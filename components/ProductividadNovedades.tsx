"use client";

// Ventana "Productividad" de Novedades: quien trabaja las novedades, por
// persona y por dia. Los datos salen de /api/incidents/productividad
// (lib/productividad-novedades.ts). El marco y el titulo los pone la ventana.
// El numero de "Novedades" de cada persona abre la lista de esas novedades
// (ProductividadNovedadesModal, /api/incidents/productividad/novedades).

import { useCallback, useEffect, useState } from "react";
import { etiquetaVerNovedades, type PersonaNovedades } from "@/lib/productividad-novedades";
import type { Incident } from "@/lib/incidents-types";
import { getFinanceStore } from "@/lib/store-config";
import { pct, SelectorPeriodo, TablaPorDia, usePeriodo } from "@/components/productividad-comun";
import ProductividadNovedadesModal from "@/components/ProductividadNovedadesModal";

interface Respuesta {
  range_label: string;
  /** El periodo EXACTO de los numeros: la lista de una persona se pide con el mismo [from, to). */
  from?: string;
  to?: string;
  personas: PersonaNovedades[];
  dias: string[];
  novedades: number;
  acciones: number;
}

interface Detalle {
  nombre: string;
  novedades: number;
  from: string;
  to: string;
  label: string;
}

/** La celda "Novedades": un boton que abre la lista cuando se puede, si no el numero. */
export function CeldaNovedades({ persona, onVer }: { persona: PersonaNovedades; onVer?: (p: PersonaNovedades) => void }) {
  if (!onVer || !persona.novedades) return <span className="pr-2">{persona.novedades}</span>;
  const etiqueta = etiquetaVerNovedades(persona.novedades, persona.nombre);
  return (
    <button
      type="button"
      onClick={() => onVer(persona)}
      aria-label={etiqueta}
      title={etiqueta}
      aria-haspopup="dialog"
      className="inline-flex min-h-8 min-w-8 items-center justify-end rounded-md px-2 font-semibold text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:bg-primary/10 hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {persona.novedades}
    </button>
  );
}

export default function ProductividadNovedades({
  storeCode,
  onOpenIncident,
  detalleAbierto = false,
}: {
  storeCode: string;
  /** Abre el detalle de una novedad (el mismo de la bandeja) desde la lista de una persona. */
  onOpenIncident?: (incident: Incident) => void;
  /** El detalle de una novedad esta abierto: la lista se esconde mientras. */
  detalleAbierto?: boolean;
}) {
  const periodo = usePeriodo();
  const query = periodo.query(storeCode);
  const [data, setData] = useState<Respuesta | null>(null);
  const [detalle, setDetalle] = useState<Detalle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/incidents/productividad?${query}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Error al cargar la productividad");
      setData(json as Respuesta);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al cargar la productividad");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    load();
  }, [load]);

  const personas = data?.personas ?? [];
  const bounds = data?.from && data?.to ? { from: data.from, to: data.to, label: data.range_label } : null;
  const verNovedades = bounds
    ? (p: PersonaNovedades) => setDetalle({ nombre: p.nombre, novedades: p.novedades, from: bounds.from, to: bounds.to, label: bounds.label })
    : undefined;
  const totalDe = (campo: "llamadas" | "reprogramadas" | "notas" | "otras") => personas.reduce((s, p) => s + p[campo], 0);

  return (
    <div className="space-y-5">
      <div>
        <SelectorPeriodo periodo={periodo} onActualizar={load} loading={loading} nombre="Productividad de novedades" />
        <p className="mb-3 text-xs text-muted-foreground">
          <strong className="font-medium text-foreground/80">Novedades</strong>: novedades distintas que esa persona trabajó (llamó,
          reprogramó, anotó, descartó o mandó a RTS). Cuenta desde fines de octubre de 2026: antes Kairo no guardaba quién hacía cada acción.
        </p>

        {error ? (
          <p className="py-4 text-center text-sm text-destructive">{error}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Persona</th>
                  <th className="py-2 pr-4 text-right font-medium" title="Novedades distintas con al menos una acción suya en el período. Aprieta el número para verlas">
                    Novedades
                  </th>
                  <th className="py-2 pr-4 text-right font-medium">% del total</th>
                  <th className="py-2 pr-4 text-right font-medium">Llamadas</th>
                  <th className="py-2 pr-4 text-right font-medium">Reprogramadas</th>
                  <th className="py-2 pr-4 text-right font-medium">Notas</th>
                  <th className="py-2 text-right font-medium" title="Descartes, RTS, cambios de estado o de causa">
                    Otras
                  </th>
                </tr>
              </thead>
              <tbody>
                {personas.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-4 text-center text-muted-foreground">
                      {loading ? "Cargando..." : "Nadie trabajó novedades en este periodo."}
                    </td>
                  </tr>
                ) : (
                  personas.map((p) => (
                    <tr key={p.nombre} className="border-b border-border/50">
                      <td className="py-2 pr-4">{p.nombre}</td>
                      <td className="py-1 pr-2 text-right font-semibold tabular-nums">
                        <CeldaNovedades persona={p} onVer={verNovedades} />
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">{pct(p.novedades, data?.novedades ?? 0)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{p.llamadas}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{p.reprogramadas}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{p.notas}</td>
                      <td className="py-2 text-right tabular-nums">{p.otras}</td>
                    </tr>
                  ))
                )}
              </tbody>
              {data && personas.length > 0 && (
                <tfoot>
                  <tr className="font-semibold">
                    <td className="py-2 pr-4" title="Una novedad trabajada por dos personas cuenta una vez">
                      Total
                    </td>
                    <td className="py-2 pr-4 text-right tabular-nums">{data.novedades}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">—</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{totalDe("llamadas")}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{totalDe("reprogramadas")}</td>
                    <td className="py-2 pr-4 text-right tabular-nums">{totalDe("notas")}</td>
                    <td className="py-2 text-right tabular-nums">{totalDe("otras")}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>

      {!error && data && <TablaPorDia titulo="Novedades trabajadas por día" dias={data.dias} filas={personas} />}

      {detalle ? (
        <ProductividadNovedadesModal
          key={`${detalle.nombre}:${detalle.from}:${detalle.to}`}
          store={storeCode}
          persona={detalle.nombre}
          esperado={detalle.novedades}
          fromIso={detalle.from}
          toIso={detalle.to}
          periodoLabel={detalle.label}
          timeZone={getFinanceStore(storeCode).timezone}
          suspendido={detalleAbierto}
          onOpenIncident={onOpenIncident}
          onClose={() => setDetalle(null)}
        />
      ) : null}
    </div>
  );
}
