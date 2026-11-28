"use client";
// Confirmación de "Cambiar presupuesto" (Publicidad): una de las dos cosas que
// Kairo escribe en Meta, así que nada cambia sin pasar por aquí. Lee en vivo
// el presupuesto diario actual (nunca el de la tabla, que puede ser viejo) y
// dónde está (campaña en CBO, conjunto en ABO), deja escribir el nuevo o usar
// +20 %, +50 % o ×2, muestra el cambio en % y los topes, pide una casilla
// extra en los cambios grandes y solo entonces lo cambia. Estados: cargando,
// no se puede (con el motivo), cambiando, cambiado y error (se vuelve a abrir
// antes de reintentar, nunca se reenvía a ciegas).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CircleAlert, CircleCheck, Wallet, X } from "lucide-react";
import {
  BUDGET_MAX_MULTIPLIER,
  BUDGET_NOTE_MAX,
  budgetChange,
  checkBudget,
  fromMinor,
  isLargeChange,
  parseBudgetInput,
  percentText,
  quickBudgets,
  type BudgetLevel,
  type BudgetPreview,
} from "@/lib/marketing-budget-change";
import { resultTypeLabel } from "@/lib/marketing-publicidad";
import { count, money } from "./format";
import a from "./acciones.module.css";
import b from "./budget.module.css";
import { useMarketingStore } from "./MarketingStoreContext";

/** La fila de Publicidad desde la que se abrió (sus métricas son del período elegido). */
export interface BudgetRowInfo {
  level: BudgetLevel;
  accountId: string;
  accountName?: string;
  id: string;
  name: string;
  campaignName?: string;
  /** Gasto del período en USD (null = sin tipo de cambio). */
  spendUsd: number | null;
  results: number | null;
  resultType?: string;
  periodText: string;
}

export interface BudgetChangeResult {
  level: BudgetLevel;
  id: string;
  budget: number;
  currency: string;
}

type Load =
  | { status: "loading" }
  | { status: "error"; text: string }
  | { status: "ready"; preview: BudgetPreview };
type Phase =
  | { status: "idle" }
  | { status: "saving" }
  | {
      status: "saved";
      previous: number;
      budget: number;
      confirmed: boolean;
      warning: string;
    }
  | { status: "failed"; text: string; stale: boolean };

const amountInput = (minor: number) =>
  String(fromMinor(minor)).replace(".", ",");

export function BudgetChangeDialog({
  row,
  onClose,
  onChanged,
}: {
  row: BudgetRowInfo;
  onClose: () => void;
  onChanged: (result: BudgetChangeResult) => void;
}) {
  const store = useMarketingStore();
  const titleId = useId();
  const inputId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [text, setText] = useState("");
  const [confirmLarge, setConfirmLarge] = useState(false);
  const [note, setNote] = useState("");
  const [phase, setPhase] = useState<Phase>({ status: "idle" });
  const busy = phase.status === "saving";

  // Vista previa en vivo (y otra vez al "volver a abrir").
  useEffect(() => {
    const controller = new AbortController();
    setLoad({ status: "loading" });
    fetch(
      `/api/marketing/budget-change?store=${store}&account=${row.accountId}&level=${row.level}&id=${row.id}`,
      { signal: controller.signal, cache: "no-store" },
    )
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok)
          throw new Error(
            typeof body.error === "string"
              ? body.error
              : "No se pudo consultar Meta. Vuelve a intentarlo.",
          );
        return body as BudgetPreview;
      })
      .then((preview) => {
        if (controller.signal.aborted) return;
        setLoad({ status: "ready", preview });
        setText("");
        setConfirmLarge(false);
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setLoad({
            status: "error",
            text:
              error instanceof Error && error.message
                ? error.message
                : "No se pudo consultar Meta. Vuelve a intentarlo.",
          });
      });
    return () => controller.abort();
  }, [row.accountId, row.level, row.id, attempt, store]);

  // Foco: entra al diálogo, no sale con Tab y vuelve a donde estaba al cerrar.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);
  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== "Tab" || !ref.current) return;
      const focusable = Array.from(
        ref.current.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input:not([disabled]), [href]",
        ),
      );
      if (!focusable.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0],
        last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === ref.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      } else if (!ref.current.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  const preview = load.status === "ready" ? load.preview : null;
  const currency = preview?.account.currency ?? "USD";
  const current = preview?.budget.currentMinor ?? null;
  const editable = Boolean(preview && !preview.blocked && current != null);
  const nextMinor = text.trim() ? parseBudgetInput(text) : null;
  const check =
    editable && current != null && text.trim()
      ? checkBudget({
          currentMinor: current,
          nextMinor,
          currency,
          minDailyMinor: preview!.account.minDailyMinor,
          confirmLarge,
        })
      : null;
  const change =
    current != null && nextMinor != null && nextMinor > 0
      ? budgetChange(current, nextMinor)
      : null;
  // Color of the % (any big change) and the extra checkbox (only when it is
  // the one thing missing).
  const big =
    current != null &&
    nextMinor != null &&
    nextMinor > 0 &&
    isLargeChange(current, nextMinor);
  const large = Boolean(check?.large);
  const ready = Boolean(check?.ok) && !busy;
  const quick =
    editable && current != null
      ? quickBudgets(current, currency, preview!.account.minDailyMinor)
      : [];
  const target = preview?.target ?? null;
  const targetWord = target?.level === "adset" ? "conjunto" : "campaña";

  async function save() {
    if (!preview || !target || current == null || nextMinor == null || !ready)
      return;
    setPhase({ status: "saving" });
    try {
      const response = await fetch(
        `/api/marketing/budget-change?store=${store}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            store,
            account: row.accountId,
            level: row.level,
            id: row.id,
            targetLevel: target.level,
            targetId: target.id,
            current,
            budget: nextMinor,
            confirmLarge: large ? confirmLarge : false,
            ...(note.trim() ? { note: note.trim() } : {}),
          }),
        },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.changed !== true) {
        const error = new Error(
          typeof body.error === "string"
            ? body.error
            : "No se pudo cambiar el presupuesto. Vuelve a abrir antes de reintentar.",
        );
        (error as Error & { stale?: boolean }).stale = body.kind === "stale";
        throw error;
      }
      setPhase({
        status: "saved",
        previous: Number(body.previous),
        budget: Number(body.budget),
        confirmed: body.confirmed === true,
        warning: typeof body.warning === "string" ? body.warning : "",
      });
      onChanged({
        level: target.level,
        id: target.id,
        budget: fromMinor(Number(body.budget)),
        currency,
      });
    } catch (error) {
      setPhase({
        status: "failed",
        stale: Boolean((error as { stale?: boolean }).stale),
        text:
          error instanceof Error && error.message !== "Failed to fetch"
            ? error.message
            : "No se pudo confirmar con el servidor. Vuelve a abrir antes de reintentar: puede que el presupuesto haya cambiado.",
      });
    }
  }
  function reopen() {
    setPhase({ status: "idle" });
    setAttempt((n) => n + 1);
  }

  const direction =
    change == null ? "none" : change > 0 ? "up" : change < 0 ? "down" : "none";

  return (
    <div
      className={a.overlay}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={ref}
        className={a.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className={a.dialogHead}>
          <h3 id={titleId}>
            <Wallet aria-hidden="true" />
            Cambiar presupuesto
          </h3>
          <button
            type="button"
            className={a.dialogClose}
            onClick={close}
            disabled={busy}
            aria-label="Cerrar"
          >
            <X aria-hidden="true" />
          </button>
        </header>

        <div className={a.dialogBody}>
          <section
            className={a.block}
            aria-label={row.level === "campaign" ? "Campaña" : "Conjunto"}
          >
            <p className={a.blockLabel}>
              {row.level === "campaign" ? "Campaña" : "Conjunto de anuncios"}
            </p>
            <p className={a.blockTitle}>{preview?.entity?.name ?? row.name}</p>
            <p className={a.blockSub}>
              Meta · {preview?.account.name ?? row.accountName ?? row.accountId}
              {row.level === "adset" && row.campaignName
                ? ` · en ${row.campaignName}`
                : ""}
            </p>
            <dl className={a.facts}>
              <div>
                <dt>Presupuesto actual</dt>
                <dd>
                  {current != null ? (
                    money(fromMinor(current), currency)
                  ) : load.status === "loading" ? (
                    <span className={b.skeleton} />
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div>
                <dt>Gasto</dt>
                <dd>{money(row.spendUsd, "USD")}</dd>
              </div>
              <div>
                <dt>Resultados</dt>
                <dd>
                  {row.results == null ? "—" : count(Math.round(row.results))}
                  {row.results != null && row.resultType && (
                    <small className={b.factUnit}>
                      {resultTypeLabel(row.resultType)}
                    </small>
                  )}
                </dd>
              </div>
            </dl>
            <p className={a.blockSub}>
              Presupuesto diario leído ahora en Meta
              {currency ? `, en ${currency}` : ""}. Gasto y resultados del{" "}
              {row.periodText}, según Meta.
            </p>
          </section>

          {load.status === "loading" && (
            <p className={a.dialogState} role="status">
              Consultando en Meta el presupuesto actual…
            </p>
          )}
          {load.status === "error" && (
            <p className={`${a.dialogState} ${a.stateBad}`} role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{load.text}</span>
            </p>
          )}

          {preview && phase.status !== "saved" && (
            <>
              {preview.blocked ? (
                <p className={`${a.dialogState} ${a.stateWarn}`} role="alert">
                  <CircleAlert aria-hidden="true" />
                  <span>
                    <strong>No se puede cambiar desde aquí.</strong>{" "}
                    {preview.blocked}
                  </span>
                </p>
              ) : (
                current != null &&
                target && (
                  <>
                    {preview.via === "campaign" && (
                      <p className={`${a.dialogState} ${b.info}`}>
                        <span>
                          El presupuesto es de la campaña{" "}
                          <strong>«{target.name}»</strong> (CBO): el cambio
                          aplica a todos sus conjuntos.
                        </span>
                      </p>
                    )}
                    <div className={a.block}>
                      <label htmlFor={inputId} className={a.blockLabel}>
                        Presupuesto diario nuevo ({currency})
                      </label>
                      <div className={b.entry}>
                        <div className={b.amount}>
                          <span aria-hidden="true">{currency}</span>
                          <input
                            ref={input}
                            id={inputId}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder={amountInput(current)}
                            value={text}
                            disabled={busy}
                            aria-invalid={Boolean(check && !check.ok && check.code !== "confirm")}
                            aria-describedby={`${inputId}-hint`}
                            onChange={(event) => {
                              setText(event.target.value);
                              setConfirmLarge(false);
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && ready) save();
                            }}
                          />
                        </div>
                        <div
                          className={b.quick}
                          role="group"
                          aria-label="Cambios rápidos"
                        >
                          {quick.map((option) => (
                            <button
                              key={option.label}
                              type="button"
                              className={a.secondary}
                              disabled={busy || !option.allowed}
                              aria-pressed={nextMinor === option.minor}
                              title={
                                option.allowed
                                  ? money(fromMinor(option.minor), currency)
                                  : option.reason
                              }
                              onClick={() => {
                                setText(amountInput(option.minor));
                                setConfirmLarge(false);
                                input.current?.focus();
                              }}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <p id={`${inputId}-hint`} className={b.hint}>
                        Topes desde Kairo: hasta ×{BUDGET_MAX_MULTIPLIER} el
                        actual ({money(fromMinor(preview.limits!.multiplierMaxMinor), currency)})
                        y {money(fromMinor(preview.limits!.dailyMaxMinor), currency)} por
                        día
                        {preview.account.minDailyMinor != null
                          ? `; mínimo de la cuenta ${money(fromMinor(preview.account.minDailyMinor), currency)}`
                          : ""}
                        .
                      </p>
                    </div>

                    <div className={b.compare} data-direction={direction} data-large={big}>
                      <div>
                        <span className={b.compareLabel}>Ahora</span>
                        <strong>{money(fromMinor(current), currency)}</strong>
                      </div>
                      <span className={b.arrow} aria-hidden="true">
                        →
                      </span>
                      <div>
                        <span className={b.compareLabel}>Nuevo</span>
                        <strong>
                          {nextMinor != null && nextMinor > 0
                            ? money(fromMinor(nextMinor), currency)
                            : "—"}
                        </strong>
                      </div>
                      <span
                        className={b.change}
                        aria-label={
                          change == null
                            ? "Sin cambio todavía"
                            : `Cambio de ${percentText(change)}`
                        }
                      >
                        {change == null ? "—" : percentText(change)}
                      </span>
                    </div>

                    {check && !check.ok && check.code !== "confirm" && (
                      <p className={`${a.dialogState} ${a.stateWarn}`} role="alert">
                        <CircleAlert aria-hidden="true" />
                        <span>{check.reason}</span>
                      </p>
                    )}
                    {large && (
                      <label className={b.confirm}>
                        <input
                          type="checkbox"
                          checked={confirmLarge}
                          disabled={busy}
                          onChange={(event) =>
                            setConfirmLarge(event.target.checked)
                          }
                        />
                        <span>
                          Entiendo que un cambio grande puede hacer que Meta
                          vuelva a aprender.
                        </span>
                      </label>
                    )}

                    <label className={b.note}>
                      <span>Nota para el historial (opcional)</span>
                      <input
                        type="text"
                        maxLength={BUDGET_NOTE_MAX}
                        value={note}
                        disabled={busy}
                        placeholder="Ej.: escala por CPA bajo"
                        onChange={(event) => setNote(event.target.value)}
                      />
                    </label>

                    {check?.ok && nextMinor != null && (
                      <p className={a.happen}>
                        Se cambia en Meta el presupuesto diario de la{" "}
                        {targetWord} «{target.name}» de{" "}
                        {money(fromMinor(current), currency)} a{" "}
                        {money(fromMinor(nextMinor), currency)} (
                        {percentText(check.change)}) y queda anotado en el
                        historial de cambios con tu nombre. Meta puede volver a
                        la fase de aprendizaje.
                      </p>
                    )}
                  </>
                )
              )}
              {phase.status === "failed" && (
                <p className={`${a.dialogState} ${a.stateBad}`} role="alert">
                  <CircleAlert aria-hidden="true" />
                  <span>
                    <strong>No se cambió el presupuesto.</strong> {phase.text}
                  </span>
                </p>
              )}
            </>
          )}

          {phase.status === "saved" && (
            <p className={`${a.dialogState} ${a.stateGood}`} role="status">
              <CircleCheck aria-hidden="true" />
              <span>
                <strong>Presupuesto cambiado.</strong>{" "}
                {money(fromMinor(phase.previous), currency)} →{" "}
                {money(fromMinor(phase.budget), currency)} por día
                {target ? ` en la ${targetWord} «${target.name}»` : ""}. Quedó
                anotado en el historial de cambios.
                {!phase.confirmed && (
                  <span className={a.stateLine}>
                    Meta aceptó el cambio; puede tardar unos minutos en verse
                    en la tabla.
                  </span>
                )}
                {phase.warning && (
                  <span className={a.stateLine}>{phase.warning}</span>
                )}
              </span>
            </p>
          )}
        </div>

        <footer className={a.dialogFoot}>
          {phase.status === "saved" ? (
            <button type="button" className={a.primary} onClick={onClose}>
              Listo
            </button>
          ) : load.status === "error" || phase.status === "failed" ? (
            <>
              <button type="button" className={a.secondary} onClick={close}>
                Cerrar
              </button>
              <button type="button" className={a.primary} onClick={reopen}>
                {load.status === "error" ? "Reintentar" : "Volver a abrir"}
              </button>
            </>
          ) : preview?.blocked ? (
            <button type="button" className={a.secondary} onClick={close}>
              Cerrar
            </button>
          ) : (
            <>
              <button
                type="button"
                className={a.secondary}
                onClick={close}
                disabled={busy}
              >
                Cancelar
              </button>
              <button
                type="button"
                className={a.primary}
                onClick={save}
                disabled={!ready}
                aria-busy={busy}
              >
                {busy
                  ? "Cambiando en Meta…"
                  : check?.ok && nextMinor != null
                    ? `Cambiar a ${money(fromMinor(nextMinor), currency)}`
                    : "Cambiar presupuesto"}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
