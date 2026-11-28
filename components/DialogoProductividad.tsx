"use client";

// El marco de las listas que se abren al apretar un numero de Productividad
// (Leads › Productividad y Novedades › Productividad): fondo, hoja de abajo en
// el celular y ventana centrada en pantallas grandes, Esc cierra, Tab no se
// escapa, el foco entra al abrir y vuelve al numero al cerrar. Mientras la
// ficha que se abrio desde la lista esta encima (`suspendido`), el marco se
// esconde sin perder nada y al volver pone el foco donde diga `focoAlVolver`
// (la fila que se abrio).

import { useEffect, useId, useRef, type ReactNode } from "react";
import { RefreshCw, X } from "lucide-react";

export function DialogoProductividad({
  titulo,
  descripcion,
  suspendido,
  cargando,
  onClose,
  focoAlVolver,
  children,
}: {
  titulo: ReactNode;
  descripcion: ReactNode;
  /** La ficha (o el aviso) abierta desde la lista esta encima. */
  suspendido: boolean;
  cargando: boolean;
  onClose: () => void;
  /** A donde va el foco al abrir y al volver de la ficha (si no, a Cerrar). */
  focoAlVolver?: () => HTMLElement | null | undefined;
  children: ReactNode;
}) {
  const titleId = useId();
  const descId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const focoRef = useRef(focoAlVolver);
  focoRef.current = focoAlVolver;

  // Al cerrar, el foco vuelve al numero que se apreto.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    return () => previous?.focus?.();
  }, []);

  // Foco adentro; al volver de la ficha, en la fila que se abrio.
  useEffect(() => {
    if (suspendido) return;
    (focoRef.current?.() ?? closeRef.current)?.focus();
  }, [suspendido]);

  // Dialogo de verdad: Esc cierra, Tab no se escapa, y las teclas no llegan a
  // los atajos de la pantalla de atras (j/k/Enter// en LeadsBoard).
  useEffect(() => {
    if (suspendido) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") {
        e.stopPropagation();
        return;
      }
      const box = boxRef.current;
      if (!box) return;
      const items = Array.from(box.querySelectorAll<HTMLElement>("button:not([disabled])"));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!box.contains(active) || active === box) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [suspendido]);

  return (
    <div
      hidden={suspendido}
      className={`fixed inset-0 z-50 ${suspendido ? "hidden" : "flex"} items-end justify-center bg-[rgb(15_15_30/0.36)] p-0 sm:items-center sm:p-4 dark:bg-black/60`}
      onClick={onClose}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[10px] border border-border bg-card shadow-[0_12px_32px_-8px_rgb(20_20_31/0.18),0_2px_6px_rgb(20_20_31/0.06)] outline-none sm:max-h-[80vh] sm:rounded-[10px]"
      >
        <div className="flex items-start gap-3 px-4 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-[15px] font-semibold leading-snug text-foreground">
              {titulo}
            </h2>
            <p id={descId} className="mt-1 text-xs leading-[1.45] text-muted-foreground">
              {descripcion}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="-mr-1 -mt-1 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-2" aria-busy={cargando}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** Filas grises mientras llega la lista (tantas como el numero, hasta 5). */
export function FilasCargando({ esperado }: { esperado: number }) {
  return (
    <ul aria-hidden="true" className="divide-y divide-border/60 border-t border-border/60">
      {Array.from({ length: Math.min(Math.max(esperado, 1), 5) }, (_, i) => (
        <li key={i} className="px-4 py-3">
          <span className="block h-3 w-40 rounded-sm bg-muted" />
          <span className="mt-2 block h-3 w-24 rounded-sm bg-muted" />
        </li>
      ))}
    </ul>
  );
}

export function ErrorConReintento({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div role="alert" className="px-4 py-8 text-center">
      <p className="text-sm text-muted-foreground">{error}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <RefreshCw className="h-3 w-3" aria-hidden="true" /> Reintentar
      </button>
    </div>
  );
}
