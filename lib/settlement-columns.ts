// Las columnas de dinero del Excel de liquidacion de Boxful.
//
// Boxful cambio los titulos de su Excel (visto en la liquidacion de Honduras
// del 05/11/2026; la de junio todavia traia los anteriores):
//
//   antes                      ahora
//   "Monto COD"                "Colectado"
//   "Monto de comision COD"    "Com. Colectado"
//   "Costo de entrega"         "Tarifa"
//   "A Liquidar"               "Liquidado"
//   "Tipo de Servicio" (COD)   "Pago" (PCE)
//
// "Pick&Pack" y "Empaque" siguen igual; "Com. Tarjeta" ya no viene. Kairo leia
// solo los titulos anteriores: las 208 filas de esa liquidacion entraron con
// todo en 0 (el total del archivo si salia bien: viene de la hoja Consolidado).
//
// Se leen los dos formatos. Puro: se prueba en tests/settlement-columns.test.ts.

export interface MontosLiquidacion {
  service_type: string;
  cod_amount: number;
  cod_commission: number;
  card_commission: number;
  delivery_cost: number;
  pick_pack_cost: number;
  packaging_cost: number;
  amount_to_liquidate: number;
}

const COLUMNAS: Record<keyof MontosLiquidacion, readonly string[]> = {
  service_type: ["Tipo de Servicio", "Pago"],
  cod_amount: ["Monto COD", "Colectado"],
  cod_commission: ["Monto de comision COD", "Com. Colectado"],
  card_commission: ["Com. Tarjeta"],
  delivery_cost: ["Costo de entrega", "Tarifa"],
  pick_pack_cost: ["Pick&Pack"],
  packaging_cost: ["Empaque"],
  amount_to_liquidate: ["A Liquidar", "Liquidado"],
};

function texto(value: unknown): string {
  return String(value ?? "").trim();
}

/** El primer titulo que la fila trae con valor. */
function celda(raw: Record<string, unknown>, titulos: readonly string[]): string {
  for (const titulo of titulos) {
    const valor = texto(raw[titulo]);
    if (valor) return valor;
  }
  return "";
}

/** "3,026.69" -> 3026.69; vacio o "-" -> 0. */
export function montoDeCelda(value: unknown): number {
  const raw = texto(value);
  if (!raw || raw === "-") return 0;
  return Number(raw.replace(/,/g, "").replace(/[^0-9.-]/g, "")) || 0;
}

export function montosDeFilaLiquidacion(raw: Record<string, unknown>): MontosLiquidacion {
  const monto = (campo: keyof MontosLiquidacion) => montoDeCelda(celda(raw, COLUMNAS[campo]));
  return {
    service_type: celda(raw, COLUMNAS.service_type),
    cod_amount: monto("cod_amount"),
    cod_commission: monto("cod_commission"),
    card_commission: monto("card_commission"),
    delivery_cost: monto("delivery_cost"),
    pick_pack_cost: monto("pick_pack_cost"),
    packaging_cost: monto("packaging_cost"),
    amount_to_liquidate: monto("amount_to_liquidate"),
  };
}

/** Los titulos de dinero que el archivo no trae en ninguno de los dos formatos. */
export function columnasDeDineroFaltantes(raw: Record<string, unknown>): string[] {
  const obligatorias: Array<keyof MontosLiquidacion> = ["cod_amount", "amount_to_liquidate"];
  return obligatorias
    .filter((campo) => !COLUMNAS[campo].some((titulo) => titulo in raw))
    .map((campo) => COLUMNAS[campo].join(" / "));
}

/** Filas y monto a liquidar por estado ("Entregado", "No entregado"): el resumen de una liquidacion. */
export function resumenPorEstado(
  rows: Array<{ settlement_status: string; amount_to_liquidate: number }>
): Record<string, { count: number; amount_to_liquidate: number }> {
  const out: Record<string, { count: number; amount_to_liquidate: number }> = {};
  for (const row of rows) {
    const actual = out[row.settlement_status] ?? { count: 0, amount_to_liquidate: 0 };
    actual.count += 1;
    actual.amount_to_liquidate =
      Math.round((actual.amount_to_liquidate + Number(row.amount_to_liquidate || 0)) * 100) / 100;
    out[row.settlement_status] = actual;
  }
  return out;
}
