// Planilla quincenal: quincenas, total a pagar por persona, abonos y saldo.
//
// Una quincena es la 1 (del 1 al 15) o la 2 (del 16 a fin de mes). Por persona:
//   total a pagar = base + extras/bonos/comisiones - rebajos/CCSS
//   abonado       = suma de los abonos no anulados
//   saldo         = total a pagar - abonado
// Los adelantos son abonos (se pagan antes del cierre), no rebajos: asi no se
// descuentan dos veces.
//
// Puro (sin base ni red): lo usan la ruta /api/finance/planilla y la pestaña
// Planilla de Gestión. Se prueba en tests/planilla.test.ts.

import { notaDeConversion } from "./gasto-moneda";

export type AjusteTipo = "extra" | "bono" | "comision" | "otro_suma" | "rebajo" | "ccss" | "otro_resta";

export const AJUSTES: Array<{ value: AjusteTipo; label: string; signo: 1 | -1 }> = [
  { value: "extra", label: "Horas extra", signo: 1 },
  { value: "bono", label: "Bono", signo: 1 },
  { value: "comision", label: "Comisión", signo: 1 },
  { value: "otro_suma", label: "Otro (suma)", signo: 1 },
  { value: "rebajo", label: "Rebajo", signo: -1 },
  { value: "ccss", label: "CCSS", signo: -1 },
  { value: "otro_resta", label: "Otro (resta)", signo: -1 },
];

export const METODOS_PAGO = ["SINPE Móvil", "Transferencia", "Efectivo", "Otro"] as const;

export function esAjusteTipo(value: unknown): value is AjusteTipo {
  return AJUSTES.some((a) => a.value === value);
}

export function signoAjuste(tipo: AjusteTipo): 1 | -1 {
  return AJUSTES.find((a) => a.value === tipo)?.signo ?? 1;
}

export function etiquetaAjuste(tipo: AjusteTipo): string {
  return AJUSTES.find((a) => a.value === tipo)?.label ?? tipo;
}

const PERIOD_RE = /^(\d{4})-(\d{2})-([12])$/;

/** "2026-11-1" -> del 1 al 15 de noviembre; "2026-11-2" -> del 16 al 30. */
export function quincenaDe(periodKey: string): { startsOn: string; endsOn: string } | null {
  const m = PERIOD_RE.exec(periodKey);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, "0");
  return m[3] === "1"
    ? { startsOn: `${year}-${mm}-01`, endsOn: `${year}-${mm}-15` }
    : { startsOn: `${year}-${mm}-16`, endsOn: `${year}-${mm}-${String(last).padStart(2, "0")}` };
}

export function esQuincena(value: unknown): value is string {
  return typeof value === "string" && quincenaDe(value) != null;
}

/**
 * ¿La persona entra en la quincena que empieza `startsOn`? (09/12/2026)
 * Con fecha de salida: solo las quincenas que empiezan en o antes de ese día
 * (la de su último sueldo incluida). Sin fecha: si está activa.
 */
export function entraEnQuincena(persona: { active: boolean; fecha_salida?: string | null }, startsOn: string): boolean {
  const salida = persona.fecha_salida ? String(persona.fecha_salida).slice(0, 10) : "";
  if (salida) return startsOn <= salida;
  return persona.active;
}

/** Quincena de una fecha YYYY-MM-DD. */
export function quincenaDeFecha(date: string): string {
  const [y, m, d] = date.slice(0, 10).split("-");
  return `${y}-${m}-${Number(d) <= 15 ? 1 : 2}`;
}

/** La quincena anterior o siguiente. */
export function moverQuincena(periodKey: string, pasos: number): string {
  const m = PERIOD_RE.exec(periodKey);
  if (!m) return periodKey;
  let index = Number(m[1]) * 24 + (Number(m[2]) - 1) * 2 + (Number(m[3]) - 1) + pasos;
  const year = Math.floor(index / 24);
  index -= year * 24;
  const month = Math.floor(index / 2) + 1;
  const half = (index % 2) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${half}`;
}

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "2026-11-2" -> "16 al 30 de noviembre 2026". */
export function nombreQuincena(periodKey: string): string {
  const q = quincenaDe(periodKey);
  if (!q) return periodKey;
  const [y, m] = periodKey.split("-");
  return `${Number(q.startsOn.slice(8))} al ${Number(q.endsOn.slice(8))} de ${MESES[Number(m) - 1]} ${y}`;
}

export interface AjusteLike {
  kind: AjusteTipo;
  amount: number;
}

export interface AbonoLike {
  amount: number;
  voided_at?: string | null;
}

export type EstadoPago = "sin_monto" | "pendiente" | "parcial" | "pagado" | "sobrepago";

export interface TotalesLinea {
  base: number;
  sumas: number;
  restas: number;
  total: number;
  abonado: number;
  saldo: number;
  estado: EstadoPago;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function totalesLinea(base: number, ajustes: AjusteLike[], abonos: AbonoLike[]): TotalesLinea {
  let sumas = 0;
  let restas = 0;
  for (const a of ajustes) {
    if (signoAjuste(a.kind) === 1) sumas += num(a.amount);
    else restas += num(a.amount);
  }
  const total = round2(num(base) + sumas - restas);
  const abonado = round2(abonos.filter((p) => !p.voided_at).reduce((s, p) => s + num(p.amount), 0));
  const saldo = round2(total - abonado);
  const estado: EstadoPago =
    total <= 0 && abonado === 0
      ? "sin_monto"
      : saldo < 0
        ? "sobrepago"
        : saldo === 0
          ? "pagado"
          : abonado > 0
            ? "parcial"
            : "pendiente";
  return { base: round2(num(base)), sumas: round2(sumas), restas: round2(restas), total, abonado, saldo, estado };
}

export const ESTADO_PAGO_LABEL: Record<EstadoPago, string> = {
  sin_monto: "Sin monto",
  pendiente: "Pendiente",
  parcial: "Abono parcial",
  pagado: "Pagado",
  sobrepago: "Pagado de más",
};

/** Totales de la quincena por moneda (puede haber personas en CRC y en USD). */
export function totalesQuincena(lineas: Array<{ moneda: string; totales: TotalesLinea }>) {
  const porMoneda = new Map<string, { total: number; abonado: number; saldo: number; personas: number; pagadas: number }>();
  for (const l of lineas) {
    const t = porMoneda.get(l.moneda) ?? { total: 0, abonado: 0, saldo: 0, personas: 0, pagadas: 0 };
    t.total = round2(t.total + l.totales.total);
    t.abonado = round2(t.abonado + l.totales.abonado);
    t.saldo = round2(t.saldo + l.totales.saldo);
    t.personas += 1;
    if (l.totales.estado === "pagado" || l.totales.estado === "sobrepago" || l.totales.estado === "sin_monto") t.pagadas += 1;
    porMoneda.set(l.moneda, t);
  }
  return Array.from(porMoneda.entries()).map(([moneda, t]) => ({ moneda, ...t }));
}

/** Se puede cerrar cuando nadie tiene saldo pendiente. */
export function puedeCerrar(lineas: Array<{ totales: TotalesLinea }>): boolean {
  return lineas.length > 0 && lineas.every((l) => l.totales.saldo <= 0);
}

const SIMBOLO: Record<string, string> = { CRC: "₡", USD: "US$ ", PEN: "S/ ", HNL: "L " };

export function formatoMonto(monto: number, moneda: string): string {
  const symbol = SIMBOLO[moneda] ?? `${moneda} `;
  const value = new Intl.NumberFormat("es-CR", { maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(monto);
  return monto < 0 ? `−${symbol}${value.replace("-", "")}` : `${symbol}${value}`;
}

/** Monedas de pago. Soles primero: el equipo cobra en soles. */
export const MONEDAS = ["PEN", "CRC", "USD", "HNL"] as const;
export type Moneda = (typeof MONEDAS)[number];
export const esMoneda = (v: unknown): v is Moneda => (MONEDAS as readonly string[]).includes(String(v));

/**
 * Nota del gasto, en el formato que Gastos ya sabe leer. El gasto queda en la
 * moneda de la tienda (21/12/2026): antes era siempre colones, también en
 * Honduras, que cuenta en lempiras.
 */
export function notaGasto(moneda: string, monto: number, tipoCambio: number | null, nota: string, monedaTienda = "CRC"): string {
  if (moneda === monedaTienda || !tipoCambio) return nota;
  return notaDeConversion(moneda, monedaTienda, monto, tipoCambio, nota);
}

/** Monto de un abono en la moneda de la tienda, que es como va a Gastos. */
export function montoEnTienda(moneda: string, monto: number, tipoCambio: number | null, monedaTienda = "CRC"): number {
  if (moneda === monedaTienda) return round2(monto);
  return round2(monto * (tipoCambio ?? 0));
}

/**
 * Una quincena cerrada sin un solo abono no le dio nada a Gastos ni al Cierre
 * mensual (20/12/2026: la 2.ª de noviembre se cerró así y el cierre quedó sin
 * planilla). null cuando no hay nada que avisar.
 */
export function avisoSinAbonos(
  periodo: { status: string } | null,
  lineas: Array<{ totales: Pick<TotalesLinea, "total" | "abonado"> }>
): string | null {
  if (!periodo || !lineas.length) return null;
  const abonado = lineas.reduce((s, l) => s + l.totales.abonado, 0);
  if (abonado > 0) return null;
  const aPagar = lineas.some((l) => l.totales.total > 0);
  if (periodo.status === "cerrada")
    return aPagar
      ? "Esta quincena se cerró sin abonos: no entró nada a Gastos ni al Cierre mensual. Reábrela y registra lo que se pagó."
      : "Esta quincena se cerró sin montos ni abonos: no entró nada a Gastos ni al Cierre mensual. Si se pagó, reábrela y registra los abonos.";
  return null;
}

/** Un pago de planilla cargado a mano en Gastos, antes de la pestaña Planilla. */
export interface PagoAnterior {
  id: number;
  expense_date: string;
  month: string;
  platform: string;
  category: string;
  description: string;
  amount: number | string;
}

/** Los pagos anteriores por mes (el más reciente primero), con su total en colones. */
export function pagosAnterioresPorMes<P extends PagoAnterior>(pagos: P[]): Array<{ mes: string; total: number; pagos: P[] }> {
  const porMes = new Map<string, P[]>();
  for (const p of pagos) {
    const mes = p.month || p.expense_date.slice(0, 7);
    porMes.set(mes, [...(porMes.get(mes) ?? []), p]);
  }
  return Array.from(porMes.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([mes, lista]) => ({
      mes,
      total: round2(lista.reduce((s, p) => s + (Number(p.amount) || 0), 0)),
      pagos: [...lista].sort((a, b) => b.expense_date.localeCompare(a.expense_date) || a.platform.localeCompare(b.platform, "es")),
    }));
}

/* ------------------------------------------------ Aplicar salarios (20/12/2026) */

/**
 * ¿La persona cobra en la planilla de esta tienda? (20/12/2026) Sin tienda en
 * la persona o sin tienda pedida, sí: así funcionaba antes.
 */
export function esDeLaTienda(persona: { store_id?: number | null }, storeId: number | null | undefined): boolean {
  return persona.store_id == null || storeId == null || persona.store_id === storeId;
}

export interface LineaParaAplicar {
  id: number;
  staff_id: number;
  staff_name: string;
  base: number;
  moneda: string;
  /** Abonos registrados (vigentes o anulados). */
  abonos: number;
  ajustes: number;
}

export interface PersonaParaAplicar {
  id: number;
  name: string;
  role: string;
  active: boolean;
  fecha_salida?: string | null;
  /** Tienda de su planilla (20/12/2026). Sin dato, cuenta para cualquier tienda. */
  store_id?: number | null;
  salario_quincenal: number;
  moneda: string;
}

export interface PlanAplicarSalarios {
  /** Base (y moneda) que cambian, de personas sin abonos. */
  actualizar: Array<{ lineId: number; persona: string; antes: number; despues: number; monedaAntes: string; moneda: string }>;
  /** Ya no trabajan en esta quincena y no tienen abonos. */
  quitar: Array<{ lineId: number; persona: string }>;
  /** Trabajan en esta quincena y no estaban. */
  agregar: Array<{ staffId: number; persona: string; role: string; base: number; moneda: string }>;
  /** Lo que no se toca, y por qué. */
  saltadas: Array<{ persona: string; motivo: string }>;
}

/**
 * Qué cambia en una quincena abierta al aplicar los salarios de «Personal y
 * salarios». Nunca toca a quien ya tiene abonos (lo pagado no se rehace) ni
 * pone en 0 una base cargada a mano cuando la persona no tiene salario.
 * La moneda solo cambia si la persona no tiene ajustes (están en esa moneda).
 */
export function planAplicarSalarios(
  lineas: LineaParaAplicar[],
  personas: PersonaParaAplicar[],
  startsOn: string,
  /** La tienda de la quincena: quien es de otra tienda no entra. */
  storeId?: number
): PlanAplicarSalarios {
  const plan: PlanAplicarSalarios = { actualizar: [], quitar: [], agregar: [], saltadas: [] };
  const porId = new Map(personas.map((p) => [p.id, p]));
  for (const l of lineas) {
    const p = porId.get(l.staff_id);
    const otraTienda = p ? !esDeLaTienda(p, storeId) : false;
    const sigue = p ? entraEnQuincena(p, startsOn) && !otraTienda : false;
    if (!sigue) {
      if (l.abonos > 0)
        plan.saltadas.push({
          persona: l.staff_name,
          motivo: otraTienda ? "es de otra tienda, pero tiene abonos en esta quincena" : "ya no trabaja, pero tiene abonos en esta quincena",
        });
      else plan.quitar.push({ lineId: l.id, persona: l.staff_name });
      continue;
    }
    const persona = p as PersonaParaAplicar;
    if (!(persona.salario_quincenal > 0)) {
      if (l.base <= 0) plan.saltadas.push({ persona: l.staff_name, motivo: "no tiene salario en «Personal y salarios»" });
      continue;
    }
    const otraMoneda = persona.moneda !== l.moneda;
    if (persona.salario_quincenal === l.base && !otraMoneda) continue;
    if (l.abonos > 0) {
      plan.saltadas.push({ persona: l.staff_name, motivo: "ya tiene abonos: su base se cambia a mano" });
      continue;
    }
    if (otraMoneda && l.ajustes > 0) {
      plan.saltadas.push({ persona: l.staff_name, motivo: `tiene ajustes en ${l.moneda} y su salario es en ${persona.moneda}` });
      continue;
    }
    plan.actualizar.push({
      lineId: l.id,
      persona: l.staff_name,
      antes: l.base,
      despues: persona.salario_quincenal,
      monedaAntes: l.moneda,
      moneda: persona.moneda,
    });
  }
  const enQuincena = new Set(lineas.map((l) => l.staff_id));
  for (const p of personas) {
    if (enQuincena.has(p.id) || !entraEnQuincena(p, startsOn) || !esDeLaTienda(p, storeId)) continue;
    plan.agregar.push({ staffId: p.id, persona: p.name, role: p.role, base: Math.max(0, p.salario_quincenal), moneda: p.moneda });
  }
  return plan;
}

/** «Se actualizó la base de 8 personas, se quitó a 3 y se agregó a 1.» */
export function resumenAplicarSalarios(plan: Pick<PlanAplicarSalarios, "actualizar" | "quitar" | "agregar" | "saltadas">): string {
  const personas = (n: number) => (n === 1 ? "1 persona" : `${n} personas`);
  const partes = [
    plan.actualizar.length ? `se actualizó la base de ${personas(plan.actualizar.length)}` : "",
    plan.quitar.length ? `se quitó a ${personas(plan.quitar.length)} (ya no trabaja${plan.quitar.length === 1 ? "" : "n"} o ${plan.quitar.length === 1 ? "es" : "son"} de otra tienda)` : "",
    plan.agregar.length ? `se agregó a ${personas(plan.agregar.length)}` : "",
  ].filter(Boolean);
  const hecho = partes.length
    ? `${partes.join(", ").replace(/, ([^,]*)$/, " y $1")}.`
    : "No había nada que cambiar.";
  const sinTocar = plan.saltadas.length
    ? ` Sin tocar: ${plan.saltadas.map((s) => `${s.persona} (${s.motivo})`).join("; ")}.`
    : "";
  return `${hecho.charAt(0).toUpperCase()}${hecho.slice(1)}${sinTocar}`;
}

/* ------------------------------------------------ Aviso flotante (20/12/2026) */

/** Lo que dura a la vista un aviso corto de la planilla. */
export const AVISO_MS = 5000;
const AVISO_MAX_MS = 20000;

/**
 * Cuánto se queda a la vista el aviso flotante de la planilla. Uno corto
 * («Abono registrado a…»), 5 segundos. Uno largo (el resumen de «Aplicar
 * salarios» con la lista de lo que no se tocó), lo que toma leerlo, hasta 20
 * segundos. Un error no se va solo (null): se cierra a mano, para no perderlo.
 */
export function duracionDelAviso(texto: string, esError: boolean): number | null {
  if (esError) return null;
  return Math.min(AVISO_MAX_MS, Math.max(AVISO_MS, texto.length * 60));
}
