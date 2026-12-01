import { ShieldAlert } from "lucide-react";
import { avisoRiesgoEntrega, type ClienteHistorial } from "@/lib/cliente-historial";
import { cn } from "@/lib/utils";

// Aviso de "este cliente devuelve seguido" (riesgo del chip de Gestion). Avisa,
// no bloquea: crear el pedido sigue siendo posible, la decision es de
// supervision. No pinta nada si el cliente no esta en riesgo.
export function RiesgoEntregaAviso({
  historial,
  className,
}: {
  historial: ClienteHistorial | null | undefined;
  className?: string;
}) {
  const texto = avisoRiesgoEntrega(historial);
  if (!texto) return null;
  return (
    <p
      role="alert"
      className={cn(
        "flex items-start gap-1.5 rounded-md border border-rose-500/50 bg-rose-500/10 p-2 text-xs text-rose-300",
        className
      )}
    >
      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{texto}</span>
    </p>
  );
}
