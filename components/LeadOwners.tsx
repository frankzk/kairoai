"use client";

import type { MotivoTraspaso, TenenciaLead } from "@/lib/leads-duenas";

// "Quién lo ha tenido" en la ficha del lead: a nombre de quién estuvo, cuándo,
// por qué le llegó y si lo trabajó mientras lo tuvo.

const POR_QUE: Record<MotivoTraspaso, string> = {
  nuevo: "Le tocó en el reparto",
  liberado: "Le llegó porque quien lo tenía no estaba conectado",
  trabajado: "Le llegó porque quien lo tenía lo trabajó y no volvió",
  rebalanceo: "Le llegó para emparejar la carga del equipo",
};

function fecha(iso: string): string {
  return new Date(iso).toLocaleString("es-CR", {
    timeZone: "America/Costa_Rica",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const cuantas = (n: number, una: string, varias: string) => `${n} ${n === 1 ? una : varias}`;

/** Lo que hizo mientras lo tuvo. Puro, para probarlo sin pantalla. */
export function fraseDeTrabajo(t: Pick<TenenciaLead, "gestiones" | "llamadas" | "hasta">): string {
  const partes = [
    ...(t.gestiones ? [cuantas(t.gestiones, "gestión", "gestiones")] : []),
    ...(t.llamadas ? [cuantas(t.llamadas, "llamada", "llamadas")] : []),
  ];
  if (partes.length) return `Hizo ${partes.join(" y ")}`;
  return t.hasta == null ? "Todavía no lo ha trabajado" : "No lo trabajó";
}

export default function LeadOwners({ duenas }: { duenas: TenenciaLead[] }) {
  if (!duenas.length) return null;
  const primera = duenas[duenas.length - 1];
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold text-muted-foreground">Quién lo ha tenido</h3>
      <ul className="max-h-48 space-y-2 overflow-y-auto pr-1">
        {duenas.map((d, i) => (
          <li key={`${d.userId}-${d.desde}-${i}`} className="border-l-2 border-border pl-2 text-xs">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-medium">{d.nombre ?? "Alguien que ya no está en Kairo"}</span>
              <span className="tabular-nums text-muted-foreground">
                {d.hasta == null
                  ? `Lo tiene ahora${d.desde ? `, desde ${fecha(d.desde)}` : ""}`
                  : `${d.desde ? fecha(d.desde) : "?"} a ${fecha(d.hasta)}`}
              </span>
            </div>
            {d.motivo && <div className="text-muted-foreground">{POR_QUE[d.motivo]}</div>}
            <div className="text-muted-foreground">{fraseDeTrabajo(d)}</div>
          </li>
        ))}
      </ul>
      {primera.motivo !== "nuevo" && (
        <p className="mt-1 text-[11px] text-muted-foreground">Si alguien lo tuvo antes, no quedó registrado.</p>
      )}
    </section>
  );
}
