"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  History,
  Lock,
  LockOpen,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  Undo2,
  UserPlus,
  Wallet,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AJUSTES,
  avisoSinAbonos,
  duracionDelAviso,
  esDeLaTienda,
  ESTADO_PAGO_LABEL,
  etiquetaAjuste,
  formatoMonto,
  METODOS_PAGO,
  MONEDAS,
  montoEnTienda,
  moverQuincena,
  nombreQuincena,
  pagosAnterioresPorMes,
  type PagoAnterior,
  puedeCerrar,
  quincenaDeFecha,
  signoAjuste,
  totalesQuincena,
  type AjusteTipo,
  type EstadoPago,
} from "@/lib/planilla";
import type { Evento, Linea, Periodo, PersonaPlanilla } from "@/lib/planilla-db";
import { formatoDeTasa, nombreDeMoneda } from "@/lib/gasto-moneda";
import { FINANCE_STORES } from "@/lib/store-config";
import { mesesDelCierre, textoMotivo, type CierrePlanilla } from "@/lib/planilla-cierre";
import { cn } from "@/lib/utils";

type Datos = {
  quincena: string;
  periodo: Periodo | null;
  lineas: Linea[];
  eventos: Evento[];
  personas: PersonaPlanilla[];
  quincenas: Array<{ id: number; period_key: string; status: string }>;
  /** Si cada abono vigente ya está como gasto de planilla en el Cierre mensual. */
  cierre?: CierrePlanilla | null;
};

const ESTADO_VARIANT: Record<EstadoPago, "muted" | "warning" | "info" | "success" | "destructive"> = {
  sin_monto: "muted",
  pendiente: "warning",
  parcial: "info",
  pagado: "success",
  sobrepago: "destructive",
};

const hoy = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });
const fechaHora = (iso: string) =>
  new Date(iso).toLocaleString("es-CR", { timeZone: "America/Costa_Rica", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const fechaCorta = (d: string) => {
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  return new Intl.DateTimeFormat("es-CR", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, day))).replace(".", "");
};

const ACCION_LABEL: Record<string, string> = {
  quincena_creada: "Creó la quincena",
  persona_agregada: "Agregó a",
  persona_quitada: "Quitó a",
  base_cambiada: "Cambió la base de",
  ajuste_agregado: "Agregó un ajuste a",
  ajuste_quitado: "Quitó un ajuste de",
  abono_registrado: "Registró un abono a",
  abono_anulado: "Anuló un abono de",
  quincena_cerrada: "Cerró la quincena",
  quincena_reabierta: "Reabrió la quincena",
  salarios_aplicados: "Aplicó los salarios",
};

function describirEvento(e: Evento): string {
  const d = e.detail ?? {};
  const persona = typeof d.persona === "string" ? ` ${d.persona}` : "";
  const moneda = typeof d.moneda === "string" ? d.moneda : "PEN";
  const monto = typeof d.monto === "number" ? ` · ${formatoMonto(d.monto, moneda)}` : "";
  // Moneda en que el abono fue a Gastos: la de la tienda. Los de antes del 21/12/2026 no la guardan y eran colones.
  const monedaGasto = typeof d.moneda_gasto === "string" ? d.moneda_gasto : "CRC";
  switch (e.action) {
    case "quincena_creada":
      return `Creó la quincena con ${d.personas ?? 0} personas`;
    case "salarios_aplicados": {
      const cuantas = (v: unknown) => (Array.isArray(v) ? v.length : 0);
      return `Aplicó los salarios: ${cuantas(d.actualizadas)} bases, ${cuantas(d.quitadas)} quitadas, ${cuantas(d.agregadas)} agregadas`;
    }
    case "base_cambiada":
      return `Cambió la base de${persona}: ${formatoMonto(Number(d.antes ?? 0), moneda)} → ${formatoMonto(Number(d.despues ?? 0), moneda)}`;
    case "ajuste_agregado":
    case "ajuste_quitado":
      return `${ACCION_LABEL[e.action]}${persona}: ${d.tipo ?? ""}${monto}${d.detalle ? ` (${d.detalle})` : ""}`;
    case "abono_registrado":
      return `Registró un abono a${persona}${monto}${d.metodo ? ` por ${d.metodo}` : ""}${d.referencia ? ` · ref. ${d.referencia}` : ""}${
        typeof d.colones === "number" && moneda !== monedaGasto ? ` (${formatoMonto(d.colones, monedaGasto)} en Gastos)` : ""
      }`;
    case "abono_anulado":
      return `Anuló un abono de${persona}${monto}: ${d.motivo ?? ""}`;
    case "quincena_reabierta":
      return `Reabrió la quincena: ${d.motivo ?? ""}`;
    case "quincena_cerrada":
      return `Cerró la quincena (${d.personas ?? 0} personas)`;
    default:
      return `${ACCION_LABEL[e.action] ?? e.action}${persona}`;
  }
}

async function enviar(store: string, accion: string, datos: Record<string, unknown>): Promise<string | null> {
  try {
    const res = await fetch("/api/finance/planilla", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ store, accion, ...datos }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    return res.ok ? null : json.error || "No se pudo guardar.";
  } catch {
    return "Sin conexión. Vuelve a intentarlo.";
  }
}

/**
 * Planilla quincenal: cuanto se le paga a cada persona (base + extras -
 * rebajos), los abonos registrados y el saldo, con su bitacora. Cada abono
 * crea su gasto de planilla en la moneda de la tienda (Gastos y Cierre mensual).
 */
export function PlanillaTab({
  storeCode,
  pagosAnteriores = [],
  onAbrirPersonal,
  revision = 0,
}: {
  storeCode: string;
  /**
   * Los pagos de planilla cargados a mano en Gastos antes de esta pestaña
   * (solo lectura). Desde el 20/12/2026 la planilla vive solo aquí.
   */
  pagosAnteriores?: PagoAnterior[];
  /** Abre el catálogo de personal (alta, baja, extensión de la centralita). */
  onAbrirPersonal?: () => void;
  /** Cambia cuando se cierra el catálogo de personal: se vuelve a leer. */
  revision?: number;
}) {
  const [quincena, setQuincena] = useState(() => quincenaDeFecha(hoy()));
  const [datos, setDatos] = useState<Datos | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  // El aviso flotante (abajo a la derecha). Un error se queda hasta cerrarlo.
  const [aviso, setAvisoActual] = useState<{ texto: string; error: boolean } | null>(null);
  const setAviso = useCallback((texto: string, error = false) => setAvisoActual(texto ? { texto, error } : null), []);
  const [abierta, setAbierta] = useState<number | null>(null);
  const [verSalarios, setVerSalarios] = useState(false);
  const [verBitacora, setVerBitacora] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError("");
    try {
      const res = await fetch(`/api/finance/planilla?store=${encodeURIComponent(storeCode)}&quincena=${quincena}`, { cache: "no-store" });
      const json = (await res.json()) as Datos & { error?: string };
      if (!res.ok) throw new Error(json.error || "No se pudo cargar la planilla.");
      setDatos(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cargar la planilla.");
    } finally {
      setCargando(false);
    }
  }, [storeCode, quincena]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // Un aviso es de la quincena donde se hizo el cambio: al moverse, se borra.
  useEffect(() => {
    setAviso("");
  }, [quincena, setAviso]);

  // Al cerrar el catálogo de personal, las personas pudieron cambiar.
  const revisionVista = useRef(revision);
  useEffect(() => {
    if (revisionVista.current === revision) return;
    revisionVista.current = revision;
    void cargar();
  }, [revision, cargar]);

  const accion = useCallback(
    async (nombre: string, payload: Record<string, unknown>, ok?: string) => {
      setOcupado(true);
      setAviso("");
      const fallo = await enviar(storeCode, nombre, payload);
      setOcupado(false);
      if (fallo) {
        setAviso(fallo, true);
        return false;
      }
      if (ok) setAviso(ok);
      await cargar();
      return true;
    },
    [storeCode, cargar, setAviso]
  );

  /** Toma los salarios de «Personal y salarios» y dice qué cambió (o qué no se tocó). */
  const aplicarSalarios = useCallback(
    async (periodId: number) => {
      setOcupado(true);
      setAviso("");
      try {
        const res = await fetch("/api/finance/planilla", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ store: storeCode, accion: "aplicar_salarios", period_id: periodId }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string; resumen?: string };
        if (res.ok) setAviso(json.resumen || "Salarios aplicados.");
        else setAviso(json.error || "No se pudo aplicar los salarios.", true);
      } catch {
        setAviso("Sin conexión. Vuelve a intentarlo.", true);
      } finally {
        setOcupado(false);
        await cargar();
      }
    },
    [storeCode, cargar, setAviso]
  );

  const periodo = datos?.periodo ?? null;
  const lineas = useMemo(() => datos?.lineas ?? [], [datos]);
  const resumen = useMemo(() => totalesQuincena(lineas), [lineas]);
  const linea = lineas.find((l) => l.id === abierta) ?? null;
  // Tienda de la planilla (20/12/2026): cada quincena solo toma a su gente.
  const tienda = FINANCE_STORES.find((x) => x.code === storeCode);
  const storeId = tienda?.id ?? null;
  // Los abonos van a Gastos en la moneda de la tienda (lempiras en Honduras).
  const monedaTienda = tienda?.currency ?? "CRC";
  const activos = (datos?.personas ?? []).filter((p) => p.active && esDeLaTienda(p, storeId));
  const editable = periodo?.status === "abierta";

  function exportar() {
    if (!periodo) return;
    const filas = [
      ["Persona", "Función", "Moneda", "Base", "Sumas", "Restas", "Total a pagar", "Abonado", "Saldo", "Estado", "Método", "Cuenta"],
      ...lineas.map((l) => [
        l.staff_name, l.staff_role, l.moneda, l.totales.base, l.totales.sumas, l.totales.restas, l.totales.total,
        l.totales.abonado, l.totales.saldo, ESTADO_PAGO_LABEL[l.totales.estado], l.metodo_pago, l.cuenta_pago,
      ]),
      [],
      ["Abonos"],
      ["Persona", "Fecha", "Monto", "Moneda", "Tipo de cambio", "Colones", "Método", "Referencia", "Registró", "Anulado", "Motivo"],
      ...lineas.flatMap((l) =>
        l.abonos.map((a) => [l.staff_name, a.paid_on, a.amount, l.moneda, a.exchange_rate ?? "", a.amount_crc, a.method, a.reference, a.created_by, a.voided_at ? "Sí" : "", a.void_reason ?? ""])
      ),
    ];
    const csv = filas.map((f) => f.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `planilla-${storeCode}-${periodo.period_key}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="space-y-4" aria-labelledby="planilla-titulo">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="inline-flex items-center rounded-md border border-border bg-card p-0.5">
            <button
              type="button"
              onClick={() => setQuincena((q) => moverQuincena(q, -1))}
              className="grid h-7 w-7 place-items-center rounded-[5px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Quincena anterior"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <h2 id="planilla-titulo" className="min-w-[13.5rem] px-2 text-center text-[13.5px] font-semibold text-foreground">
              {nombreQuincena(quincena)}
            </h2>
            <button
              type="button"
              onClick={() => setQuincena((q) => moverQuincena(q, 1))}
              className="grid h-7 w-7 place-items-center rounded-[5px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Quincena siguiente"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          {periodo && (
            <Badge variant={periodo.status === "abierta" ? "info" : "muted"}>
              {periodo.status === "abierta" ? <LockOpen className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
              {periodo.status === "abierta" ? "Abierta" : "Cerrada"}
            </Badge>
          )}
          {quincena !== quincenaDeFecha(hoy()) && (
            <button type="button" onClick={() => setQuincena(quincenaDeFecha(hoy()))} className="text-xs text-primary hover:underline">
              Ir a la actual
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void cargar()} disabled={cargando} aria-label="Actualizar planilla">
            <RefreshCw className={cn("h-3.5 w-3.5", cargando && "animate-spin")} />
          </Button>
          {onAbrirPersonal && (
            <Button variant="outline" size="sm" className="gap-1.5" onClick={onAbrirPersonal}>
              <UserPlus className="h-3.5 w-3.5" /> Personal
            </Button>
          )}
          <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setVerSalarios(true)}>
            <Settings2 className="h-3.5 w-3.5" /> Personal y salarios
          </Button>
          {periodo && (
            <>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setVerBitacora((v) => !v)} aria-expanded={verBitacora}>
                <History className="h-3.5 w-3.5" /> Bitácora
              </Button>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={exportar}>
                <Download className="h-3.5 w-3.5" /> Exportar
              </Button>
              {editable && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={ocupado}
                  title="La quincena toma el salario de «Personal y salarios». No toca a quien ya tiene abonos."
                  onClick={() => {
                    if (
                      window.confirm(
                        `¿Aplicar los salarios de «Personal y salarios» a la quincena ${nombreQuincena(quincena)}?\n\n` +
                          "· Cada persona sin abonos toma su salario base.\n" +
                          "· Se quita a quien ya no trabaja (sin abonos) y se agrega a quien falta.\n" +
                          "· Quien ya tiene abonos no se toca.\n\nQueda en la bitácora."
                      )
                    )
                      void aplicarSalarios(periodo.id);
                  }}
                >
                  <Wallet className="h-3.5 w-3.5" /> Aplicar salarios
                </Button>
              )}
              {editable ? (
                <Button
                  size="sm"
                  className="gap-1.5"
                  disabled={ocupado || !puedeCerrar(lineas)}
                  title={puedeCerrar(lineas) ? "Deja la quincena fija" : "Se cierra cuando nadie tiene saldo pendiente"}
                  onClick={() => {
                    if (window.confirm(`¿Cerrar la quincena ${nombreQuincena(quincena)}? Queda fija; para cambiarla habrá que reabrirla.`))
                      void accion("cerrar", { period_id: periodo.id }, "Quincena cerrada.");
                  }}
                >
                  <Lock className="h-3.5 w-3.5" /> Cerrar quincena
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={ocupado}
                  onClick={() => {
                    const motivo = window.prompt("¿Por qué se reabre la quincena? (queda en la bitácora)");
                    if (motivo?.trim()) void accion("reabrir", { period_id: periodo.id, motivo: motivo.trim() }, "Quincena reabierta.");
                  }}
                >
                  <LockOpen className="h-3.5 w-3.5" /> Reabrir
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {aviso && <AvisoFlotante key={aviso.texto} texto={aviso.texto} error={aviso.error} onClose={() => setAviso("")} />}

      {error ? (
        <div className="rounded-lg border border-border bg-card px-4 py-6 text-[13px] text-muted-foreground">
          <p className="font-medium text-foreground">No se pudo cargar la planilla.</p>
          <p className="mt-0.5">{error}</p>
        </div>
      ) : cargando && !datos ? (
        <div className="space-y-2" aria-hidden="true">
          <div className="h-20 animate-pulse rounded-lg bg-muted" />
          <div className="h-64 animate-pulse rounded-lg bg-muted" />
        </div>
      ) : !periodo ? (
        <div className="rounded-lg border border-border bg-card px-6 py-10 text-center shadow-[0_1px_2px_rgb(16_16_32/0.04)]">
          <Wallet className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden="true" />
          <p className="mt-3 text-sm font-semibold text-foreground">Esta quincena todavía no existe</p>
          <p className="mx-auto mt-1 max-w-md text-[13px] text-muted-foreground">
            Se crea con las {activos.length} personas activas del personal y su salario base. Después se agregan extras, rebajos y los abonos.
          </p>
          {activos.some((p) => p.salario_quincenal <= 0) && (
            <p className="mx-auto mt-2 max-w-md text-xs text-amber-400">
              {activos.filter((p) => p.salario_quincenal <= 0).length} personas no tienen salario base: cárgalo en “Personal y salarios” o ajústalo en la quincena.
            </p>
          )}
          <Button
            className="mt-4 gap-1.5"
            disabled={ocupado || activos.length === 0}
            onClick={() => void accion("crear_quincena", { quincena }, "Quincena creada.")}
          >
            <Plus className="h-4 w-4" /> Crear quincena
          </Button>
        </div>
      ) : (
        <>
          <div className="overflow-hidden rounded-lg border border-border bg-card shadow-[0_1px_2px_rgb(16_16_32/0.04)]">
            <dl className="-mb-px -mr-px grid grid-cols-2 lg:grid-cols-4">
              {resumen.length === 0 ? (
                <div className="col-span-full px-4 py-3.5 text-[13px] text-muted-foreground">Sin personas en la quincena.</div>
              ) : (
                resumen.flatMap((r) => [
                  <Celda key={`${r.moneda}-t`} label={`Total a pagar${resumen.length > 1 ? ` (${r.moneda})` : ""}`} value={formatoMonto(r.total, r.moneda)} />,
                  <Celda key={`${r.moneda}-a`} label="Abonado" value={formatoMonto(r.abonado, r.moneda)} tone="good" />,
                  <Celda key={`${r.moneda}-s`} label="Saldo pendiente" value={formatoMonto(r.saldo, r.moneda)} tone={r.saldo > 0 ? "warn" : undefined} />,
                  <Celda key={`${r.moneda}-p`} label="Personas pagadas" value={`${r.pagadas} de ${r.personas}`} />,
                ])
              )}
            </dl>
            {datos?.cierre && datos.cierre.abonos > 0 && <EstadoCierre cierre={datos.cierre} lineas={datos.lineas} moneda={monedaTienda} />}
          </div>
          {avisoSinAbonos(periodo, lineas) && (
            <p role="alert" className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[13px] text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {avisoSinAbonos(periodo, lineas)}
            </p>
          )}

          {verBitacora && <Bitacora eventos={datos?.eventos ?? []} onClose={() => setVerBitacora(false)} />}

          <div className="overflow-hidden rounded-lg border border-border bg-card shadow-[0_1px_2px_rgb(16_16_32/0.04)]">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-[13px]">
                <thead className="border-b border-border text-left text-xs text-muted-foreground [&_th]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2 [&_th]:font-medium">
                  <tr>
                    <th>Persona</th>
                    <th className="text-right">Base</th>
                    <th className="text-right">Extras</th>
                    <th className="text-right">Rebajos</th>
                    <th className="text-right">Total a pagar</th>
                    <th className="text-right">Abonado</th>
                    <th className="text-right">Saldo</th>
                    <th>Estado</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {lineas.map((l) => (
                    <tr key={l.id} className="border-t border-border/60 transition-colors hover:bg-muted/40 [&>td]:px-3 [&>td]:py-2.5">
                      <td>
                        <button type="button" onClick={() => setAbierta(l.id)} className="text-left font-medium text-foreground hover:text-primary hover:underline">
                          {l.staff_name}
                        </button>
                        <span className="block text-xs text-muted-foreground">
                          {[l.staff_role, l.metodo_pago, l.cuenta_pago].filter(Boolean).join(" · ") || "Sin método de pago"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">{formatoMonto(l.totales.base, l.moneda)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{l.totales.sumas ? `+${formatoMonto(l.totales.sumas, l.moneda)}` : "—"}</td>
                      <td className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{l.totales.restas ? `−${formatoMonto(l.totales.restas, l.moneda)}` : "—"}</td>
                      <td className="whitespace-nowrap text-right font-semibold tabular-nums text-foreground">{formatoMonto(l.totales.total, l.moneda)}</td>
                      <td className="whitespace-nowrap text-right tabular-nums">{formatoMonto(l.totales.abonado, l.moneda)}</td>
                      <td className={cn("whitespace-nowrap text-right tabular-nums", l.totales.saldo > 0 ? "font-medium text-foreground" : "text-muted-foreground")}>
                        {formatoMonto(l.totales.saldo, l.moneda)}
                      </td>
                      <td className="whitespace-nowrap">
                        <Badge variant={ESTADO_VARIANT[l.totales.estado]}>{ESTADO_PAGO_LABEL[l.totales.estado]}</Badge>
                      </td>
                      <td className="text-right">
                        <Button variant="outline" size="sm" onClick={() => setAbierta(l.id)}>
                          {editable && l.totales.saldo > 0 ? "Abonar" : "Ver"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {editable && (
              <AgregarPersona
                personas={(datos?.personas ?? []).filter((p) => esDeLaTienda(p, storeId) && !lineas.some((l) => l.staff_id === p.id))}
                disabled={ocupado}
                onAdd={(staffId) => void accion("agregar_persona", { period_id: periodo.id, staff_id: staffId })}
              />
            )}
          </div>
        </>
      )}

      {linea && periodo && (
        <DetallePersona
          linea={linea}
          monedaTienda={monedaTienda}
          editable={editable}
          ocupado={ocupado}
          eventos={(datos?.eventos ?? []).filter((e) => e.line_id === linea.id)}
          onClose={() => setAbierta(null)}
          accion={accion}
        />
      )}
      {verSalarios && datos && <Salarios personas={datos.personas} storeId={storeId} accion={accion} onClose={() => setVerSalarios(false)} />}
      {pagosAnteriores.length > 0 && <PagosAnteriores pagos={pagosAnteriores} moneda={monedaTienda} />}
    </section>
  );
}

/**
 * Los pagos de planilla que se cargaban a mano en Gastos antes de esta
 * pestaña. Solo lectura: siguen contando en el Cierre mensual de su mes.
 */
export function PagosAnteriores({ pagos, moneda = "CRC" }: { pagos: PagoAnterior[]; /** Moneda de la tienda. */ moneda?: string }) {
  const meses = useMemo(() => pagosAnterioresPorMes(pagos), [pagos]);
  const total = meses.reduce((s, m) => s + m.total, 0);
  const ultimo = meses[0]?.mes ?? "";
  return (
    <details className="group rounded-lg border border-border bg-card shadow-[0_1px_2px_rgb(16_16_32/0.04)]">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-foreground">Pagos anteriores</span>
          <span className="block text-xs text-muted-foreground">
            {pagos.length} pagos cargados a mano en Gastos antes de esta pestaña (hasta {ultimo}). Solo lectura: siguen en el Cierre mensual de su mes.
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2 text-sm font-semibold tabular-nums text-foreground">
          {formatoMonto(total, moneda)}
          <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden="true" />
        </span>
      </summary>
      <div className="overflow-x-auto border-t border-border">
        <table className="w-full min-w-[640px] text-[13px]">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="px-4 py-2 font-medium">Fecha</th>
              <th className="px-4 py-2 font-medium">Persona</th>
              <th className="px-4 py-2 font-medium">Tipo</th>
              <th className="px-4 py-2 font-medium">Función / detalle</th>
              <th className="px-4 py-2 text-right font-medium">Monto</th>
            </tr>
          </thead>
          {meses.map((m) => (
            <tbody key={m.mes} className="border-t border-border">
              <tr className="bg-muted/40">
                <th colSpan={4} scope="rowgroup" className="px-4 py-1.5 text-left text-xs font-semibold text-foreground">
                  {m.mes} · {m.pagos.length} {m.pagos.length === 1 ? "pago" : "pagos"}
                </th>
                <td className="px-4 py-1.5 text-right text-xs font-semibold tabular-nums text-foreground">{formatoMonto(m.total, moneda)}</td>
              </tr>
              {m.pagos.map((p) => (
                <tr key={p.id} className="border-t border-border/60">
                  <td className="px-4 py-2 font-mono text-xs text-muted-foreground">{p.expense_date}</td>
                  <td className="px-4 py-2 text-foreground">{p.platform || "—"}</td>
                  <td className="px-4 py-2 text-muted-foreground">{p.category || "—"}</td>
                  <td className="px-4 py-2 text-muted-foreground">{p.description || "—"}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-foreground">{formatoMonto(Number(p.amount) || 0, moneda)}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </details>
  );
}

/**
 * El aviso de lo que se acaba de hacer («Abono registrado a…»), flotando abajo
 * a la derecha (20/12/2026). Se va solo a los 5 segundos; uno largo dura lo que
 * toma leerlo, y un error se queda hasta cerrarlo (`duracionDelAviso`). Con el
 * puntero encima no se va. Queda por encima del panel de la persona: antes el
 * aviso salía en la página, detrás del panel.
 */
export function AvisoFlotante({ texto, error, onClose }: { texto: string; error: boolean; onClose: () => void }) {
  const [encima, setEncima] = useState(false);
  const duracion = duracionDelAviso(texto, error);
  useEffect(() => {
    if (duracion == null || encima) return;
    const reloj = window.setTimeout(onClose, duracion);
    return () => window.clearTimeout(reloj);
  }, [duracion, encima, onClose]);
  return (
    <div
      role={error ? "alert" : "status"}
      onMouseEnter={() => setEncima(true)}
      onMouseLeave={() => setEncima(false)}
      className={cn(
        "fixed inset-x-4 bottom-4 z-[60] flex items-start gap-2.5 rounded-lg border bg-card px-3.5 py-3 text-[13px] text-foreground shadow-lg sm:left-auto sm:right-4 sm:w-full sm:max-w-sm",
        error ? "border-rose-500/50" : "border-border"
      )}
    >
      {error ? (
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
      ) : (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
      )}
      <p className="min-w-0 flex-1 break-words">{texto}</p>
      <button type="button" onClick={onClose} aria-label="Cerrar aviso" className="-mr-1 shrink-0 rounded text-muted-foreground hover:text-foreground">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function Celda({ label, value, tone }: { label: string; value: string; tone?: "good" | "warn" }) {
  return (
    <div className="min-w-0 border-b border-r border-border px-4 py-3.5">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className={cn("mt-1 text-xl font-semibold tracking-tight tabular-nums", tone === "good" ? "text-emerald-300" : tone === "warn" ? "text-amber-300" : "text-foreground")}>
        {value}
      </dd>
    </div>
  );
}

function AgregarPersona({ personas, disabled, onAdd }: { personas: PersonaPlanilla[]; disabled: boolean; onAdd: (id: number) => void }) {
  const [id, setId] = useState("");
  if (!personas.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2.5">
      <label htmlFor="planilla-agregar" className="text-xs text-muted-foreground">
        Agregar a la quincena
      </label>
      <select
        id="planilla-agregar"
        value={id}
        onChange={(e) => setId(e.target.value)}
        className="h-8 rounded-md border border-input bg-card px-2 text-[13px] text-foreground"
      >
        <option value="">Elige una persona…</option>
        {personas.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.active ? "" : " (inactiva)"}
          </option>
        ))}
      </select>
      <Button variant="outline" size="sm" disabled={disabled || !id} onClick={() => { onAdd(Number(id)); setId(""); }}>
        Agregar
      </Button>
    </div>
  );
}

function Panel({ titulo, subtitulo, onClose, children }: { titulo: string; subtitulo?: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[rgb(15_15_30/0.36)] dark:bg-black/60" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={titulo}
        className="flex h-full w-full max-w-[40rem] flex-col border-l border-border bg-card shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold text-foreground">{titulo}</p>
            {subtitulo && <p className="text-[13px] text-muted-foreground">{subtitulo}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar (Esc)" className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

const SELECT = "h-8 w-full rounded-md border border-input bg-card px-2 text-[13px] text-foreground";

export function DetallePersona({
  linea,
  monedaTienda,
  editable,
  ocupado,
  eventos,
  onClose,
  accion,
}: {
  linea: Linea;
  /** Moneda de la tienda: en ella va el abono a Gastos. */
  monedaTienda: string;
  editable: boolean;
  ocupado: boolean;
  eventos: Evento[];
  onClose: () => void;
  accion: (nombre: string, payload: Record<string, unknown>, ok?: string) => Promise<boolean>;
}) {
  const m = linea.moneda;
  const t = linea.totales;
  const [base, setBase] = useState(String(linea.base));
  const [ajuste, setAjuste] = useState<{ kind: AjusteTipo; amount: string; description: string }>({ kind: "extra", amount: "", description: "" });
  const [abono, setAbono] = useState({
    amount: t.saldo > 0 ? String(t.saldo) : "",
    paid_on: hoy(),
    method: linea.metodo_pago || "SINPE Móvil",
    reference: "",
    note: "",
    exchange_rate: "",
  });

  useEffect(() => {
    setBase(String(linea.base));
  }, [linea.base]);
  useEffect(() => {
    setAbono((a) => ({ ...a, amount: t.saldo > 0 ? String(t.saldo) : "" }));
  }, [t.saldo]);

  // Tipo de cambio del dia cuando se paga en otra moneda que la de la tienda (editable).
  const convierte = m !== monedaTienda;
  useEffect(() => {
    if (!convierte) return;
    let vivo = true;
    fetch(`/api/finance/exchange-rate?from=${m}&to=${monedaTienda}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { rate?: number }) => {
        if (vivo && j.rate) setAbono((a) => (a.exchange_rate ? a : { ...a, exchange_rate: formatoDeTasa(j.rate!) }));
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, [m, monedaTienda, convierte]);

  const enTienda = convierte ? montoEnTienda(m, Number(abono.amount) || 0, Number(abono.exchange_rate) || 0, monedaTienda) : null;

  async function guardarAbono(e: FormEvent) {
    e.preventDefault();
    const ok = await accion(
      "abono",
      { line_id: linea.id, ...abono, amount: Number(abono.amount), exchange_rate: convierte ? Number(abono.exchange_rate) : null },
      `Abono registrado a ${linea.staff_name}.`
    );
    if (ok) setAbono((a) => ({ ...a, reference: "", note: "" }));
  }

  async function guardarAjuste(e: FormEvent) {
    e.preventDefault();
    const ok = await accion("ajuste", { line_id: linea.id, kind: ajuste.kind, amount: Number(ajuste.amount), description: ajuste.description });
    if (ok) setAjuste({ kind: ajuste.kind, amount: "", description: "" });
  }

  return (
    <Panel titulo={linea.staff_name} subtitulo={[linea.staff_role, linea.metodo_pago, linea.cuenta_pago].filter(Boolean).join(" · ")} onClose={onClose}>
      <dl className="grid grid-cols-3 overflow-hidden rounded-lg border border-border">
        <Celda label="Total a pagar" value={formatoMonto(t.total, m)} />
        <Celda label="Abonado" value={formatoMonto(t.abonado, m)} tone="good" />
        <Celda label="Saldo" value={formatoMonto(t.saldo, m)} tone={t.saldo > 0 ? "warn" : undefined} />
      </dl>

      <section aria-labelledby="planilla-calculo" className="space-y-2">
        <h3 id="planilla-calculo" className="text-sm font-semibold text-foreground">Cálculo</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 text-xs text-muted-foreground">
            Salario base de la quincena ({m})
            <Input type="number" min="0" step="0.01" value={base} onChange={(e) => setBase(e.target.value)} disabled={!editable} className="mt-1" />
          </label>
          {editable && Number(base) !== linea.base && (
            <Button size="sm" disabled={ocupado || !(Number(base) >= 0)} onClick={() => void accion("base", { line_id: linea.id, base: Number(base) })}>
              Guardar base
            </Button>
          )}
        </div>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {linea.ajustes.length === 0 && <li className="px-3 py-2.5 text-[13px] text-muted-foreground">Sin extras ni rebajos.</li>}
          {linea.ajustes.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
              <span className="min-w-0 flex-1">
                <span className="text-foreground">{etiquetaAjuste(a.kind)}</span>
                {a.description && <span className="text-muted-foreground"> · {a.description}</span>}
                <span className="block text-xs text-muted-foreground">{a.created_by} · {fechaHora(a.created_at)}</span>
              </span>
              <span className={cn("whitespace-nowrap font-medium tabular-nums", signoAjuste(a.kind) > 0 ? "text-emerald-400" : "text-red-400")}>
                {signoAjuste(a.kind) > 0 ? "+" : "−"}
                {formatoMonto(a.amount, m)}
              </span>
              {editable && (
                <button
                  type="button"
                  aria-label={`Quitar ${etiquetaAjuste(a.kind)}`}
                  disabled={ocupado}
                  onClick={() => void accion("quitar_ajuste", { ajuste_id: a.id })}
                  className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
        {editable && (
          <form onSubmit={guardarAjuste} className="grid grid-cols-[8.5rem_7rem_1fr_auto] items-end gap-2">
            <label className="text-xs text-muted-foreground">
              Tipo
              <select value={ajuste.kind} onChange={(e) => setAjuste({ ...ajuste, kind: e.target.value as AjusteTipo })} className={cn(SELECT, "mt-1")}>
                {AJUSTES.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.signo > 0 ? "+ " : "− "}
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-muted-foreground">
              Monto
              <Input type="number" min="0.01" step="0.01" required value={ajuste.amount} onChange={(e) => setAjuste({ ...ajuste, amount: e.target.value })} className="mt-1" />
            </label>
            <label className="text-xs text-muted-foreground">
              Detalle
              <Input value={ajuste.description} onChange={(e) => setAjuste({ ...ajuste, description: e.target.value })} placeholder="Ej.: 6 h extra del sábado" className="mt-1" />
            </label>
            <Button type="submit" variant="outline" size="sm" disabled={ocupado || !(Number(ajuste.amount) > 0)}>
              Agregar
            </Button>
          </form>
        )}
      </section>

      <section aria-labelledby="planilla-abonos" className="space-y-2">
        <h3 id="planilla-abonos" className="text-sm font-semibold text-foreground">Abonos</h3>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {linea.abonos.length === 0 && <li className="px-3 py-2.5 text-[13px] text-muted-foreground">Todavía no hay abonos.</li>}
          {linea.abonos.map((a) => (
            <li key={a.id} className={cn("flex items-start gap-3 px-3 py-2 text-[13px]", a.voided_at && "opacity-60")}>
              <span className="min-w-0 flex-1">
                <span className={cn("text-foreground", a.voided_at && "line-through")}>
                  {fechaCorta(a.paid_on)} · {a.method || "Sin método"}
                  {a.reference && ` · ref. ${a.reference}`}
                </span>
                <span className="block text-xs text-muted-foreground">
                  Registró {a.created_by} · {fechaHora(a.created_at)}
                  {convierte && a.exchange_rate ? ` · TC ${a.exchange_rate} = ${formatoMonto(a.amount_crc, monedaTienda)}` : ""}
                </span>
                {a.note && <span className="block text-xs text-muted-foreground">{a.note}</span>}
                {a.voided_at && (
                  <span className="block text-xs text-red-400">
                    Anulado por {a.voided_by} · {fechaHora(a.voided_at)}: {a.void_reason}
                  </span>
                )}
              </span>
              <span className={cn("whitespace-nowrap font-medium tabular-nums text-foreground", a.voided_at && "line-through")}>{formatoMonto(a.amount, m)}</span>
              {editable && !a.voided_at && (
                <button
                  type="button"
                  aria-label="Anular abono"
                  title="Anular (queda en el historial y se borra su gasto)"
                  disabled={ocupado}
                  onClick={() => {
                    const motivo = window.prompt("Motivo de la anulación (queda en la bitácora):");
                    if (motivo?.trim()) void accion("anular_abono", { abono_id: a.id, motivo: motivo.trim() }, "Abono anulado.");
                  }}
                  className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
        {editable && (
          <form onSubmit={guardarAbono} className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <label className="text-xs text-muted-foreground">
                Monto ({m})
                <Input type="number" min="0.01" step="0.01" required value={abono.amount} onChange={(e) => setAbono({ ...abono, amount: e.target.value })} className="mt-1" />
              </label>
              <label className="text-xs text-muted-foreground">
                Fecha de pago
                <Input type="date" required value={abono.paid_on} onChange={(e) => setAbono({ ...abono, paid_on: e.target.value })} className="mt-1" />
              </label>
              <label className="text-xs text-muted-foreground">
                Método
                <select value={abono.method} onChange={(e) => setAbono({ ...abono, method: e.target.value })} className={cn(SELECT, "mt-1")}>
                  {Array.from(new Set([abono.method, ...METODOS_PAGO])).filter(Boolean).map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-muted-foreground">
                Referencia / comprobante
                <Input value={abono.reference} onChange={(e) => setAbono({ ...abono, reference: e.target.value })} placeholder="N.º de operación" className="mt-1" />
              </label>
              {convierte && (
                <label className="text-xs text-muted-foreground">
                  Tipo de cambio {m} a {nombreDeMoneda(monedaTienda)}
                  <Input type="number" min="0.0001" step="0.0001" required value={abono.exchange_rate} onChange={(e) => setAbono({ ...abono, exchange_rate: e.target.value })} className="mt-1" />
                </label>
              )}
              <label className="text-xs text-muted-foreground">
                Nota
                <Input value={abono.note} onChange={(e) => setAbono({ ...abono, note: e.target.value })} placeholder="Opcional" className="mt-1" />
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                {enTienda != null && enTienda > 0 ? `Va a Gastos como ${formatoMonto(enTienda, monedaTienda)} (planilla).` : "Va a Gastos como gasto de planilla."}
              </p>
              <Button type="submit" size="sm" className="gap-1.5" disabled={ocupado || !(Number(abono.amount) > 0)}>
                <Wallet className="h-3.5 w-3.5" /> Registrar abono
              </Button>
            </div>
          </form>
        )}
        {editable && linea.abonos.length === 0 && linea.ajustes.length === 0 && (
          <button
            type="button"
            disabled={ocupado}
            onClick={() => {
              if (window.confirm(`¿Quitar a ${linea.staff_name} de esta quincena?`)) void accion("quitar_persona", { line_id: linea.id }).then((ok) => ok && onClose());
            }}
            className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Quitar de esta quincena
          </button>
        )}
      </section>

      <section aria-labelledby="planilla-historial" className="space-y-2">
        <h3 id="planilla-historial" className="text-sm font-semibold text-foreground">Historial</h3>
        <ListaEventos eventos={eventos} vacio="Sin cambios registrados." />
      </section>
    </Panel>
  );
}

function ListaEventos({ eventos, vacio }: { eventos: Evento[]; vacio: string }) {
  if (!eventos.length) return <p className="text-[13px] text-muted-foreground">{vacio}</p>;
  return (
    <ol className="space-y-2">
      {eventos.map((e) => (
        <li key={e.id} className="text-[13px]">
          <span className="text-foreground">{describirEvento(e)}</span>
          <span className="block text-xs text-muted-foreground">
            {e.actor} · {fechaHora(e.created_at)}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Bitacora({ eventos, onClose }: { eventos: Evento[]; onClose: () => void }) {
  return (
    <section aria-labelledby="planilla-bitacora" className="rounded-lg border border-border bg-card p-4 shadow-[0_1px_2px_rgb(16_16_32/0.04)] sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 id="planilla-bitacora" className="text-sm font-semibold text-foreground">Bitácora de la quincena</h3>
          <p className="text-[13px] text-muted-foreground">Cada cambio con quién lo hizo y cuándo. No se puede editar ni borrar.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Cerrar bitácora" className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="max-h-80 overflow-y-auto">
        <ListaEventos eventos={eventos} vacio="Sin movimientos todavía." />
      </div>
    </section>
  );
}

/** Lo editable de una persona en «Personal y salarios», tal como está guardado. */
const filaDeSalario = (p: PersonaPlanilla) => ({ salario: String(p.salario_quincenal || ""), moneda: p.moneda || "PEN", metodo: p.metodo_pago, cuenta: p.cuenta_pago });

export function Salarios({
  personas: todas,
  storeId,
  accion,
  onClose,
}: {
  personas: PersonaPlanilla[];
  /** La tienda de esta planilla: aquí se ve su gente; la de otras tiendas, aparte. */
  storeId: number | null;
  accion: (nombre: string, payload: Record<string, unknown>, ok?: string) => Promise<boolean>;
  onClose: () => void;
}) {
  // De TODAS las personas, no solo las de esta tienda: quien llega desde otra
  // tienda con el selector también necesita su fila. (20/12/2026: aquí se usaba
  // la lista de la tienda antes de armarla y la pantalla se caía al abrirla.)
  const [filas, setFilas] = useState(() => Object.fromEntries(todas.map((p) => [p.id, filaDeSalario(p)])));
  const [guardando, setGuardando] = useState<number | null>(null);
  const personas = todas.filter((p) => esDeLaTienda(p, storeId));
  const deOtras = todas.filter((p) => p.active && !esDeLaTienda(p, storeId));
  const tiendaDe = (id: number | null) => FINANCE_STORES.find((x) => x.id === id)?.shortLabel ?? "Sin tienda";
  /** Pasa a la persona a la planilla de otra tienda (no cambia nada de lo ya registrado). */
  const moverA = async (p: PersonaPlanilla, codigo: string) => {
    const destino = FINANCE_STORES.find((x) => x.code === codigo);
    if (!destino || destino.id === p.store_id) return;
    setGuardando(p.id);
    await accion(
      "tienda",
      { staff_id: p.id, tienda: destino.code },
      `${p.name} pasó a la planilla de ${destino.shortLabel}. Las quincenas que ya existen se ajustan con «Aplicar salarios».`
    );
    setGuardando(null);
  };
  const selectorTienda = (p: PersonaPlanilla) => (
    <select
      aria-label={`Tienda de la planilla de ${p.name}`}
      title="Tienda en cuya planilla cobra"
      value={FINANCE_STORES.find((x) => x.id === p.store_id)?.code ?? ""}
      disabled={guardando === p.id}
      onChange={(e) => void moverA(p, e.target.value)}
      className={cn(SELECT, "h-8 w-auto text-xs")}
    >
      {p.store_id == null && <option value="">Sin tienda</option>}
      {FINANCE_STORES.map((x) => (
        <option key={x.code} value={x.code}>
          {x.shortLabel}
        </option>
      ))}
    </select>
  );
  // Baja (09/12/2026): la persona elegida y su fecha de salida.
  const [baja, setBaja] = useState<{ id: number; fecha: string } | null>(null);
  const hoy = new Date().toISOString().slice(0, 10);
  const dadasDeBaja = personas.filter((p) => !p.active);
  const fechaCorta = (iso: string) => iso.split("-").reverse().join("/");
  const cambio = (p: PersonaPlanilla) => {
    const f = filas[p.id] ?? filaDeSalario(p);
    return (Number(f.salario || 0) !== p.salario_quincenal || f.moneda !== p.moneda || f.metodo !== p.metodo_pago || f.cuenta !== p.cuenta_pago);
  };
  return (
    <Panel
      titulo="Personal y salarios"
      subtitulo="Salario base por quincena, cómo se le paga y en qué tienda cobra (cada planilla toma solo a su gente). Aplica a las quincenas que se creen desde ahora. Quien deja de trabajar se da de baja con su fecha de salida: entra hasta la quincena de su último sueldo."
      onClose={onClose}
    >
      <ul className="divide-y divide-border rounded-lg border border-border">
        {personas.filter((p) => p.active).map((p) => {
          const f = filas[p.id] ?? filaDeSalario(p);
          return (
            <li key={p.id} className="space-y-2 px-3 py-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] font-medium text-foreground">
                  {p.name} <span className="font-normal text-muted-foreground">· {p.role}</span>
                </p>
                <div className="flex items-center gap-1.5">
                {selectorTienda(p)}
                {baja?.id !== p.id && (
                  <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setBaja({ id: p.id, fecha: hoy })}>
                    Dar de baja
                  </Button>
                )}
                {cambio(p) && (
                  <Button
                    size="sm"
                    disabled={guardando === p.id}
                    onClick={async () => {
                      setGuardando(p.id);
                      await accion("salario", { staff_id: p.id, salario_quincenal: Number(f.salario || 0), moneda: f.moneda, metodo_pago: f.metodo, cuenta_pago: f.cuenta }, `Salario de ${p.name} guardado.`);
                      setGuardando(null);
                    }}
                  >
                    Guardar
                  </Button>
                )}
                </div>
              </div>
              {baja?.id === p.id && (
                <div className="flex flex-wrap items-end gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2">
                  <label className="space-y-1">
                    <span className="block text-[11px] text-muted-foreground">Último día de trabajo</span>
                    <Input type="date" value={baja.fecha} max={hoy} onChange={(e) => setBaja({ id: p.id, fecha: e.target.value })} className="h-8 w-40" />
                  </label>
                  <Button
                    size="sm"
                    disabled={!baja.fecha || guardando === p.id}
                    onClick={async () => {
                      setGuardando(p.id);
                      const ok = await accion(
                        "baja",
                        { staff_id: p.id, fecha_salida: baja.fecha },
                        `${p.name} quedó dada de baja (salió el ${fechaCorta(baja.fecha)}). Entra hasta la quincena de su último sueldo; si estaba en una quincena abierta posterior y sin abonos, se quitó.`,
                      );
                      setGuardando(null);
                      if (ok) setBaja(null);
                    }}
                  >
                    Confirmar baja
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setBaja(null)}>
                    Cancelar
                  </Button>
                </div>
              )}
              <div className="grid grid-cols-[1fr_5.5rem] gap-2 sm:grid-cols-[1fr_5.5rem_8.5rem_1fr]">
                <Input type="number" min="0" step="0.01" aria-label={`Salario por quincena de ${p.name}`} placeholder="Salario por quincena" value={f.salario} onChange={(e) => setFilas({ ...filas, [p.id]: { ...f, salario: e.target.value } })} />
                <select aria-label={`Moneda de ${p.name}`} value={f.moneda} onChange={(e) => setFilas({ ...filas, [p.id]: { ...f, moneda: e.target.value } })} className={SELECT}>
                  {MONEDAS.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
                <select aria-label={`Método de pago de ${p.name}`} value={f.metodo} onChange={(e) => setFilas({ ...filas, [p.id]: { ...f, metodo: e.target.value } })} className={SELECT}>
                  <option value="">Método…</option>
                  {METODOS_PAGO.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
                <Input aria-label={`Cuenta o número de ${p.name}`} placeholder="Cuenta / número" value={f.cuenta} onChange={(e) => setFilas({ ...filas, [p.id]: { ...f, cuenta: e.target.value } })} />
              </div>
            </li>
          );
        })}
      </ul>
      {deOtras.length > 0 && (
        <details className="mt-4 rounded-lg border border-border">
          <summary className="cursor-pointer px-3 py-2 text-[12px] font-medium text-muted-foreground">
            En la planilla de otras tiendas ({deOtras.length})
          </summary>
          <ul className="divide-y divide-border border-t border-border">
            {deOtras.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <p className="text-[13px] text-foreground">
                  {p.name} <span className="text-muted-foreground">· {p.role}</span>
                  <span className="block text-[11px] text-muted-foreground">Cobra en {tiendaDe(p.store_id)}</span>
                </p>
                {selectorTienda(p)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {dadasDeBaja.length > 0 && (
        <div className="mt-4 space-y-2">
          <p className="text-[12px] font-medium text-muted-foreground">Dadas de baja</p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {dadasDeBaja.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <p className="text-[13px] text-foreground">
                  {p.name} <span className="text-muted-foreground">· {p.role}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {p.fecha_salida ? `Salió el ${fechaCorta(p.fecha_salida)}` : "Inactiva, sin fecha de salida"}
                  </span>
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={guardando === p.id}
                  onClick={async () => {
                    setGuardando(p.id);
                    await accion("reactivar", { staff_id: p.id }, `${p.name} volvió a estar activa.`);
                    setGuardando(null);
                  }}
                >
                  Reactivar
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

/** Verifica que lo abonado ya esté en Gastos y en el Cierre mensual, sin revisar los dos lados a mano. */
function EstadoCierre({ cierre, lineas, moneda }: { cierre: CierrePlanilla; lineas: Linea[]; /** Moneda de la tienda. */ moneda: string }) {
  const persona = new Map(lineas.flatMap((l) => l.abonos.map((a) => [a.id, l.staff_name] as const)));
  const meses = mesesDelCierre(cierre.meses);
  if (cierre.ok) {
    return (
      <p className="flex items-center gap-2 border-t border-border px-4 py-2.5 text-[13px] text-muted-foreground">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
        <span>
          {cierre.abonos === 1 ? "El abono ya está" : `Los ${cierre.abonos} abonos ya están`} en el Cierre mensual
          {meses ? ` de ${meses}` : ""}: {formatoMonto(cierre.en_cierre, moneda)} en Gastos → Planilla.
        </span>
      </p>
    );
  }
  return (
    <div className="border-t border-border px-4 py-2.5 text-[13px]">
      <p className="flex items-center gap-2 font-medium text-amber-300">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        {cierre.faltantes.length === 1 ? "1 abono no cuadra" : `${cierre.faltantes.length} abonos no cuadran`} con el Cierre mensual: abonado {formatoMonto(cierre.abonado, moneda)}, en el cierre {formatoMonto(cierre.en_cierre, moneda)}.
      </p>
      <ul className="mt-1 space-y-0.5 pl-6 text-muted-foreground">
        {cierre.faltantes.map((f) => (
          <li key={f.abono_id}>
            {persona.get(f.abono_id) ?? `Abono ${f.abono_id}`} · {formatoMonto(f.esperado, moneda)}: {textoMotivo(f.motivo)}
            {f.en_gastos != null ? ` (${formatoMonto(f.en_gastos, moneda)})` : ""}. Anula el abono y regístralo de nuevo.
          </li>
        ))}
      </ul>
    </div>
  );
}
