// Moneda de un gasto (21/12/2026).
//
// POR QUE EXISTE: el formulario de Gastos convertía todo "a colones", en
// cualquier tienda. En Mireva Honduras (lempiras) un gasto de USD 374 quedó
// guardado como L 169 679 (tipo de cambio del colón), y otros a 7,84 (el del
// sol). Un gasto se guarda SIEMPRE en la moneda de su tienda; si se pagó en
// otra, se convierte con el tipo de cambio a ESA moneda y la nota guarda el
// monto original.
//
// Puro: se prueba en tests/gasto-moneda.test.ts.

/** Monedas en las que se paga un gasto, además de la de la tienda. */
const MONEDAS_DE_PAGO = ["USD", "PEN"] as const;

const NOMBRES: Record<string, { singular: string; plural: string; simbolo: string }> = {
  CRC: { singular: "colón", plural: "colones", simbolo: "₡" },
  HNL: { singular: "lempira", plural: "lempiras", simbolo: "L " },
  USD: { singular: "dólar", plural: "dólares", simbolo: "US$ " },
  PEN: { singular: "sol", plural: "soles", simbolo: "S/ " },
};

/** "colones", "lempiras", "dólares", "soles"; el código si no se conoce. */
export const nombreDeMoneda = (codigo: string): string => NOMBRES[codigo]?.plural ?? codigo;

/** La moneda de la tienda primero; después dólares y soles (sin repetir). */
export function monedasDelGasto(monedaTienda: string): string[] {
  return Array.from(new Set([monedaTienda, ...MONEDAS_DE_PAGO]));
}

/** La moneda en que se pagó, si es una de las que ofrece esa tienda; si no, la de la tienda. */
export function monedaDePago(valor: string | null | undefined, monedaTienda: string): string {
  const codigo = String(valor ?? "").toUpperCase();
  return monedasDelGasto(monedaTienda).includes(codigo) ? codigo : monedaTienda;
}

export const necesitaTipoDeCambio = (moneda: string, monedaTienda: string): boolean => moneda !== monedaTienda;

/** «Monto en lempiras» (la de la tienda) o «Monto pagado en dólares». */
export function etiquetaDelMonto(moneda: string, monedaTienda: string): string {
  return moneda === monedaTienda ? `Monto en ${nombreDeMoneda(moneda)}` : `Monto pagado en ${nombreDeMoneda(moneda)}`;
}

/** «Tipo de cambio USD a lempiras». */
export const etiquetaDelTipoDeCambio = (moneda: string, monedaTienda: string): string =>
  `Tipo de cambio ${moneda} a ${nombreDeMoneda(monedaTienda)}`;

/** «US$ 0.00», «S/ 0.00» o «Monto». */
export const ejemploDeMonto = (moneda: string, monedaTienda: string): string =>
  moneda === monedaTienda ? "Monto" : `${(NOMBRES[moneda]?.simbolo ?? `${moneda} `).trim()} 0.00`;

const redondear = (valor: number) => Math.round(valor * 100) / 100;

/** La nota que guarda el monto original y el tipo de cambio usado. */
export function notaDeConversion(moneda: string, monedaTienda: string, monto: number, tipoCambio: number, nota: string): string {
  return [
    `Monto original: ${moneda} ${monto.toFixed(2)}`,
    `Tipo de cambio ${moneda}->${monedaTienda}: ${tipoCambio}`,
    nota ? `Nota: ${nota}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const numero = (valor: string): number => {
  const n = Number(String(valor || "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

export interface PagoOriginal {
  /** Moneda en que se pagó (USD, PEN…). */
  currency: string;
  amount: number;
  exchangeRate: number;
  /** La nota de la persona, sin las líneas de la conversión. */
  cleanNotes: string;
}

/**
 * El pago original que guarda la nota de un gasto, o null si no hay. Lee
 * también las notas viejas, que decían «->CRC» en cualquier tienda.
 */
export function pagoOriginalDeNota(notas: string | null | undefined): PagoOriginal | null {
  const texto = notas || "";
  const original = texto.match(/Monto original:\s*([A-Z]{3})\s*([0-9.,]+)/i);
  if (!original) return null;
  const amount = numero(original[2]);
  if (!(amount > 0)) return null;
  const tipo = texto.match(/Tipo de cambio [A-Z]{3}->[A-Z]{3}:\s*([0-9.,]+)/i);
  const cleanNotes =
    texto
      .split("\n")
      .find((linea) => linea.startsWith("Nota:"))
      ?.replace(/^Nota:\s*/i, "")
      .trim() ?? "";
  return { currency: original[1].toUpperCase(), amount, exchangeRate: tipo ? numero(tipo[1]) : 0, cleanNotes };
}

export interface GastoDelFormulario {
  amount: string;
  /** Moneda en que se pagó. */
  currency: string;
  exchange_rate: string;
  notes: string;
}

/**
 * El monto, la moneda y la nota que se guardan: siempre en la moneda de la
 * tienda. Pagado en otra moneda exige el tipo de cambio a la de la tienda.
 */
export function montoParaGuardar(
  form: GastoDelFormulario,
  monedaTienda: string
): { ok: true; amount: number; currency: string; notes: string } | { ok: false; error: string } {
  const monto = Number(form.amount);
  if (!Number.isFinite(monto) || monto <= 0) return { ok: false, error: "El monto debe ser numerico y mayor que cero." };
  const moneda = monedaDePago(form.currency, monedaTienda);
  const nota = form.notes.trim();
  if (!necesitaTipoDeCambio(moneda, monedaTienda)) return { ok: true, amount: monto, currency: monedaTienda, notes: nota };
  const tipoCambio = Number(form.exchange_rate);
  if (!Number.isFinite(tipoCambio) || tipoCambio <= 0)
    return { ok: false, error: `Ingresa el tipo de cambio ${moneda} a ${nombreDeMoneda(monedaTienda)} para registrar este gasto.` };
  return {
    ok: true,
    amount: redondear(monto * tipoCambio),
    currency: monedaTienda,
    notes: notaDeConversion(moneda, monedaTienda, monto, tipoCambio, nota),
  };
}

/* ------------------------------------------------- Tipo de cambio del día */

/** Monedas entre las que se pide el tipo de cambio del día. */
export const MONEDAS_DE_CAMBIO = ["CRC", "HNL", "USD", "PEN"] as const;

export const esMonedaDeCambio = (valor: string): boolean => (MONEDAS_DE_CAMBIO as readonly string[]).includes(valor);

/** El tipo de cambio para mostrar y precargar: 4 decimales si es chico (1 sol = 0,2695 dólares). */
export const formatoDeTasa = (tasa: number): string => (tasa >= 10 ? tasa.toFixed(2) : tasa.toFixed(4));

/** La tasa `desde`→`hacia` de la tabla del proveedor (base `desde`), o null si no sirve. */
export function tasaDeLaTabla(tasas: Record<string, unknown> | null | undefined, hacia: string): number | null {
  const tasa = Number(tasas?.[hacia]);
  return Number.isFinite(tasa) && tasa > 0 ? tasa : null;
}
