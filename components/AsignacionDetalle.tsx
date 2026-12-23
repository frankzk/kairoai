"use client";

import type { AssignmentDetail } from "@/lib/leads-assignment";
import type { QueueBand } from "@/lib/leads-queue";

// Que tiene cada persona en la "Asignación" del tablero de Leads, en frases
// cortas. Nace de una duda del equipo (23/12/2026): el numero junto al nombre
// se leia como "los que gestionó" y es "los que Kairo le repartió".

const URGENTES: Array<{ banda: QueueBand; uno: string; varios: string }> = [
  { banda: "pago_verificar", uno: "pago por verificar", varios: "pagos por verificar" },
  { banda: "recontacto_vencido", uno: "recontacto vencido", varios: "recontactos vencidos" },
  { banda: "por_cerrar", uno: "por cerrar", varios: "por cerrar" },
  { banda: "carrito", uno: "carrito sin llamar", varios: "carritos sin llamar" },
];

const n = (v: number) => v.toLocaleString("es-CR");
const leads = (v: number) => `${n(v)} ${v === 1 ? "lead" : "leads"}`;

/** Las frases de una persona. Puro, para probarlo sin pantalla. */
export function frasesDeAsignacion(d: AssignmentDetail): string[] {
  if (d.userId == null) return ["Todavía no son de nadie. Todas los ven en «Mis leads» hasta que Kairo los reparta."];
  const urgentes = URGENTES.filter((u) => (d.paraHoy[u.banda] ?? 0) > 0).map((u) => {
    const v = d.paraHoy[u.banda] as number;
    return `${n(v)} ${v === 1 ? u.uno : u.varios}`;
  });
  const deAntes = d.recibidosHoy - d.nuevosHoy;
  return [
    `${n(d.sinLlamar)} sin llamar · ${n(d.trabajados)} ya ${d.trabajados === 1 ? "trabajado" : "trabajados"}`,
    urgentes.length ? `Primero: ${urgentes.join(", ")}` : "Nada urgente",
    d.recibidosHoy === 0
      ? "Hoy Kairo no le pasó ninguno de estos"
      : `Hoy Kairo le pasó ${n(d.recibidosHoy)}: ${n(d.nuevosHoy)} ${d.nuevosHoy === 1 ? "nuevo" : "nuevos"}${deAntes ? ` y ${n(deAntes)} de días anteriores` : ""}`,
  ];
}

export default function AsignacionDetalle({
  detalles,
  yo,
  nombreDe,
  conFechas = false,
}: {
  detalles: AssignmentDetail[];
  /** Usuario que mira (null = admin compartido). */
  yo: number | null;
  nombreDe: (userId: number) => string;
  /** Hay un rango de fechas puesto: los numeros son solo de esos dias. */
  conFechas?: boolean;
}) {
  if (!detalles.length) return null;
  return (
    <details open className="mb-4 border border-border bg-card">
      <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Qué tiene cada persona
      </summary>
      <div className="border-t border-border px-3 py-2">
        <p className="text-xs text-muted-foreground">
          Son los leads abiertos que Kairo le repartió a cada quien, no los que ya gestionó: eso está en Productividad.
          {conFechas ? " Se cuentan solo los de las fechas elegidas." : ""}
        </p>
        <ul className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          {detalles.map((d) => (
            <li key={d.userId ?? "sin"} className="min-w-0 text-xs">
              <p className="font-medium text-foreground">
                {d.userId == null ? "Sin asignar" : d.userId === yo ? "Tú" : nombreDe(d.userId)}
                <span className="font-normal tabular-nums text-muted-foreground"> · {leads(d.total)}</span>
              </p>
              {frasesDeAsignacion(d).map((f) => (
                <p key={f} className="text-muted-foreground">
                  {f}
                </p>
              ))}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
