"use client";

// Ventana "Productividad" de Novedades: quien trabaja las novedades, por
// persona y por dia. Los datos salen de /api/incidents/productividad
// (lib/productividad-novedades.ts). El marco y el titulo los pone la ventana.
// El numero de "Novedades" de cada persona abre la lista de esas novedades
// (ProductividadNovedadesModal, /api/incidents/productividad/novedades).
// "Efectividad": como terminaron las que cada persona reprogramo o dio por
// resueltas en el periodo (regla en lib/productividad-novedades.ts, la misma
// del resumen de esa lista).

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import {
  cerradas,
  etiquetaVerNovedades,
  explicacionEfectividad,
  MIN_CERRADAS_EFECTIVIDAD,
  ordenarPorEfectividad,
  tasaEfectividad,
  textoEfectividad,
  type ConteoResultados,
  type PersonaNovedades,
} from "@/lib/productividad-novedades";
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
  efectividad?: ConteoResultados;
}

type Orden = { col: "novedades" | "efectividad"; dir: "desc" | "asc" };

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

/**
 * La celda "Efectividad": "41% ▬ 203/500 +87 abiertas", en columnas fijas para
 * que los % de todas las filas queden alineados. Con menos de
 * MIN_CERRADAS_EFECTIVIDAD cerradas no hay % ni barra: "— 2 cerradas".
 * La barra repite el % (no lleva informacion propia); la frase completa va en
 * title y para lectores de pantalla.
 */
export function CeldaEfectividad({ conteo, quien }: { conteo: ConteoResultados | undefined; quien: string }) {
  if (!conteo || !conteo.total) {
    return (
      <span className="inline-block w-9 text-right text-muted-foreground" title={`${quien}: ninguna novedad reprogramada o dada por resuelta en el período.`}>
        —
      </span>
    );
  }
  const tasa = tasaEfectividad(conteo);
  const n = cerradas(conteo);
  const frase = explicacionEfectividad(conteo, quien);
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap" title={frase}>
      <span className="sr-only">{frase}</span>
      <span aria-hidden="true" className="w-9 text-right tabular-nums">
        {tasa == null ? <span className="text-muted-foreground">—</span> : <span className="font-semibold text-foreground">{textoEfectividad(conteo)}</span>}
      </span>
      {/* Sin %, sin barra (una barra vacia se leeria como 0 %): solo el lugar, para que las columnas sigan alineadas. */}
      <span aria-hidden="true" className={`h-1.5 w-12 shrink-0 overflow-hidden rounded-full ${tasa == null ? "" : "bg-foreground/10"}`}>
        {tasa != null ? <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${Math.round(tasa * 100)}%` }} /> : null}
      </span>
      <span aria-hidden="true" className="min-w-[4.5rem] text-xs tabular-nums text-muted-foreground">
        {tasa == null ? `${n} ${n === 1 ? "cerrada" : "cerradas"}` : `${conteo.entregado}/${n}`}
      </span>
      <span aria-hidden="true" className="min-w-[5.5rem] text-xs tabular-nums text-muted-foreground">
        {conteo.abierto ? `+${conteo.abierto} ${conteo.abierto === 1 ? "abierta" : "abiertas"}` : ""}
      </span>
    </span>
  );
}

/** Encabezado que ordena la tabla (Novedades, Efectividad). */
function EncabezadoOrdenable({
  col,
  orden,
  onOrden,
  title,
  className,
  children,
}: {
  col: Orden["col"];
  orden: Orden;
  onOrden: (o: Orden) => void;
  title: string;
  className: string;
  children: React.ReactNode;
}) {
  const activo = orden.col === col;
  const Icono = !activo ? ArrowUpDown : orden.dir === "desc" ? ArrowDown : ArrowUp;
  return (
    <th scope="col" aria-sort={activo ? (orden.dir === "desc" ? "descending" : "ascending") : "none"} className={className} title={title}>
      <button
        type="button"
        onClick={() => onOrden({ col, dir: activo && orden.dir === "desc" ? "asc" : "desc" })}
        className={`-mx-1 inline-flex items-center gap-1 rounded px-1 font-medium transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          activo ? "text-foreground" : ""
        }`}
      >
        {children}
        <Icono className={`h-3 w-3 ${activo ? "" : "opacity-50"}`} aria-hidden="true" />
      </button>
    </th>
  );
}

const AYUDA_EFECTIVIDAD =
  "De las novedades que la persona reprogramó o dio por resueltas en el período (sin las que hoy están descartadas), qué parte de las ya cerradas se entregó, según el último estado del courier. Las abiertas aún pueden mover el %. Con menos de " +
  `${MIN_CERRADAS_EFECTIVIDAD} cerradas no se da %. Aprieta para ordenar.`;

export function ordenarPersonas(personas: readonly PersonaNovedades[], orden: Orden): PersonaNovedades[] {
  if (orden.col === "efectividad") return ordenarPorEfectividad(personas, (p) => p.efectividad, orden.dir);
  const signo = orden.dir === "desc" ? -1 : 1;
  return [...personas].sort((a, b) => signo * (a.novedades - b.novedades || a.acciones - b.acciones) || a.nombre.localeCompare(b.nombre));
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
  const [orden, setOrden] = useState<Orden>({ col: "novedades", dir: "desc" });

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

  const personas = useMemo(() => data?.personas ?? [], [data]);
  const filas = useMemo(() => ordenarPersonas(personas, orden), [personas, orden]);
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
          reprogramó, anotó, descartó o mandó a RTS). <strong className="font-medium text-foreground/80">Efectividad</strong>: de las que
          reprogramó o dio por resueltas en el período (sin las descartadas), cuántas de las ya cerradas se entregaron según el courier; las
          abiertas aún pueden mover el %, y con menos de {MIN_CERRADAS_EFECTIVIDAD} cerradas no se da %. Cuenta desde fines de octubre de 2026:
          antes Kairo no guardaba quién hacía cada acción.
        </p>

        {error ? (
          <p className="py-4 text-center text-sm text-destructive">{error}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="whitespace-nowrap border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Persona</th>
                  <EncabezadoOrdenable
                    col="novedades"
                    orden={orden}
                    onOrden={setOrden}
                    className="py-2 pr-4 text-right font-medium"
                    title="Novedades distintas con al menos una acción suya en el período. Aprieta el número para verlas"
                  >
                    Novedades
                  </EncabezadoOrdenable>
                  <th className="py-2 pr-4 text-right font-medium">% del total</th>
                  <EncabezadoOrdenable col="efectividad" orden={orden} onOrden={setOrden} className="py-2 pr-4 text-left font-medium" title={AYUDA_EFECTIVIDAD}>
                    Efectividad
                  </EncabezadoOrdenable>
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
                    <td colSpan={8} className="py-4 text-center text-muted-foreground">
                      {loading ? "Cargando..." : "Nadie trabajó novedades en este periodo."}
                    </td>
                  </tr>
                ) : (
                  filas.map((p) => (
                    <tr key={p.nombre} className="border-b border-border/50">
                      <td className="py-2 pr-4">{p.nombre}</td>
                      <td className="py-1 pr-2 text-right font-semibold tabular-nums">
                        <CeldaNovedades persona={p} onVer={verNovedades} />
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">{pct(p.novedades, data?.novedades ?? 0)}</td>
                      <td className="py-2 pr-4">
                        <CeldaEfectividad conteo={p.efectividad} quien={p.nombre} />
                      </td>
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
                    <td className="py-2 pr-4 font-normal" title="Una novedad resuelta por dos personas cuenta una vez">
                      <CeldaEfectividad conteo={data.efectividad} quien="Equipo" />
                    </td>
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
