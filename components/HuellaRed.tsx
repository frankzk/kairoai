import { Globe, ShieldAlert } from "lucide-react";
import { avisoHuella, huellaAporta, huellaEnRiesgo, resumenHuella, type HuellaRed } from "@/lib/icomfly-huella";
import { cn } from "@/lib/utils";

// Cómo le fue al cliente en la red de iComfly (lib/icomfly-huella.ts): lo que
// Kairo no puede contar porque pasó en otras tiendas. Se pinta solo si la red
// trae pedidos de otras tiendas; si no, el historial de Kairo ya lo dice todo.

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

/** "Red iComfly: 0/2 entregados · 2 devueltos · 5 pedidos en otras tiendas". */
export function HuellaRedLinea({
  huella,
  corta = false,
  className,
}: {
  huella: HuellaRed | null | undefined;
  /** Para el encabezado de la ficha: sin el detalle de las otras tiendas. */
  corta?: boolean;
  className?: string;
}) {
  if (!huellaAporta(huella)) return null;
  const riesgo = huellaEnRiesgo(huella);
  const detalle = [
    huella.nivelTexto ? `Confianza ${huella.nivelTexto.toLowerCase()} en iComfly` : "",
    `${plural(huella.pedidos, "pedido", "pedidos")} en toda la red`,
    `${huella.otrasTiendas} en otras tiendas`,
    ...huella.transportadoras.map((t) => `${t.nombre}: ${t.entregados} entregados, ${t.devueltos} devueltos`),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span className={cn("inline-flex flex-wrap items-baseline gap-x-1.5 text-xs", className)} title={detalle}>
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <Globe className="h-3 w-3 self-center" aria-hidden="true" />
        Red iComfly:
      </span>
      <span className={cn("font-medium tabular-nums", riesgo ? "text-rose-300" : "text-foreground")}>{resumenHuella(huella)}</span>
      {!corta && (
        <span className="tabular-nums text-muted-foreground">
          · {plural(huella.otrasTiendas, "pedido", "pedidos")} en otras tiendas
          {huella.nivelTexto ? ` · confianza ${huella.nivelTexto.toLowerCase()}` : ""}
        </span>
      )}
    </span>
  );
}

/** Aviso rojo cuando en la red devuelve más de lo que recibe. Avisa, no bloquea. */
export function HuellaRedAviso({ huella, className }: { huella: HuellaRed | null | undefined; className?: string }) {
  const texto = avisoHuella(huella);
  if (!texto) return null;
  return (
    <p
      role="alert"
      className={cn("flex items-start gap-1.5 rounded-md border border-rose-500/50 bg-rose-500/10 p-2 text-xs text-rose-300", className)}
    >
      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{texto}</span>
    </p>
  );
}
