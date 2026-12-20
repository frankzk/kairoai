/**
 * La planilla se registra en un solo lugar: la pestaña Planilla. Cada abono crea
 * su gasto de planilla en Gastos, y de ahí lo toma el Cierre mensual. Este módulo
 * verifica que cada abono vigente tenga su gasto con el mismo monto, para que no
 * haya que revisar los dos lados a mano.
 */

export const MENSAJE_PLANILLA_SOLO_EN_PLANILLA =
  "La planilla se registra en la pestaña Planilla: cada abono se carga solo en Gastos y en el Cierre mensual.";
/** 20/12/2026: los pagos de planilla cargados a mano antes de la pestaña Planilla quedan fijos. */
export const MENSAJE_PAGO_ANTERIOR =
  "Este pago de planilla se cargó a mano antes de la pestaña Planilla y queda solo de lectura. Si hay que corregirlo, regístralo como abono en la quincena que corresponde.";
export const MENSAJE_GASTO_DE_ABONO =
  "Este gasto viene de un abono de planilla. Para corregirlo, anula el abono en la pestaña Planilla y regístralo de nuevo.";

export interface AbonoParaCierre {
  id: number;
  amount_crc: number;
  paid_on: string;
  expense_id: number | null;
  voided_at: string | null;
}

export interface GastoParaCierre {
  id: number;
  amount: number;
  month: string;
}

export type MotivoFaltante = "sin_gasto" | "gasto_borrado" | "monto_distinto";

export interface FaltanteCierre {
  abono_id: number;
  motivo: MotivoFaltante;
  esperado: number;
  en_gastos: number | null;
}

export interface CierrePlanilla {
  /** Colones de los abonos vigentes (no anulados). */
  abonado: number;
  /** Colones que el Cierre mensual ve por esos abonos. */
  en_cierre: number;
  abonos: number;
  /** Meses del Cierre mensual donde cae lo abonado (YYYY-MM). */
  meses: string[];
  faltantes: FaltanteCierre[];
  ok: boolean;
}

const TOLERANCIA = 0.01;
const redondear = (v: number) => Math.round(v * 100) / 100;

export function verificarCierre(abonos: AbonoParaCierre[], gastos: GastoParaCierre[]): CierrePlanilla {
  const porId = new Map(gastos.map((g) => [g.id, g]));
  const vigentes = abonos.filter((a) => !a.voided_at);
  const faltantes: FaltanteCierre[] = [];
  const meses = new Set<string>();
  let abonado = 0;
  let enCierre = 0;
  for (const a of vigentes) {
    const esperado = Number(a.amount_crc) || 0;
    abonado += esperado;
    const gasto = a.expense_id == null ? undefined : porId.get(a.expense_id);
    if (!gasto) {
      faltantes.push({ abono_id: a.id, motivo: a.expense_id == null ? "sin_gasto" : "gasto_borrado", esperado, en_gastos: null });
      continue;
    }
    const monto = Number(gasto.amount) || 0;
    enCierre += monto;
    if (gasto.month) meses.add(gasto.month);
    if (Math.abs(monto - esperado) > TOLERANCIA) {
      faltantes.push({ abono_id: a.id, motivo: "monto_distinto", esperado, en_gastos: monto });
    }
  }
  return {
    abonado: redondear(abonado),
    en_cierre: redondear(enCierre),
    abonos: vigentes.length,
    meses: Array.from(meses).sort(),
    faltantes,
    ok: faltantes.length === 0,
  };
}

/** Ids de gasto de los abonos vigentes, para buscarlos en business_expenses. */
export function gastosDeAbonosVigentes(abonos: AbonoParaCierre[]): number[] {
  return Array.from(new Set(abonos.filter((a) => !a.voided_at && a.expense_id != null).map((a) => a.expense_id as number)));
}

export function textoMotivo(motivo: MotivoFaltante): string {
  if (motivo === "sin_gasto") return "no tiene gasto";
  if (motivo === "gasto_borrado") return "su gasto fue borrado";
  return "su gasto tiene otro monto";
}

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "2026-12" → "diciembre 2026". */
export function nombreMes(month: string): string {
  const [y, m] = month.split("-");
  const nombre = MESES[Number(m) - 1];
  return nombre && y ? `${nombre} ${y}` : month;
}

/** "diciembre 2026" o "noviembre y diciembre 2026" / "diciembre 2026 y enero 2027". */
export function mesesDelCierre(meses: string[]): string {
  if (meses.length === 0) return "";
  if (meses.length === 1) return nombreMes(meses[0]);
  const mismoAnio = meses.every((m) => m.slice(0, 4) === meses[0].slice(0, 4));
  if (mismoAnio) {
    const nombres = meses.map((m) => MESES[Number(m.slice(5, 7)) - 1] ?? m);
    return `${nombres.slice(0, -1).join(", ")} y ${nombres[nombres.length - 1]} ${meses[0].slice(0, 4)}`;
  }
  const nombres = meses.map(nombreMes);
  return `${nombres.slice(0, -1).join(", ")} y ${nombres[nombres.length - 1]}`;
}
