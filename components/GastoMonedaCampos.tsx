"use client";

// Campos de moneda del formulario de Gastos → Varios (21/12/2026): en qué
// moneda se pagó, cuánto y, si no es la de la tienda, a qué tipo de cambio.
//
// POR QUE ES UNA PIEZA APARTE: el formulario decía «colones» en todas las
// tiendas y convertía siempre a colones. Aparte se puede dibujar en una prueba
// con la tienda de Honduras (tests/gasto-moneda-campos.test.ts).
import { Input } from "@/components/ui/input";
import {
  ejemploDeMonto,
  etiquetaDelMonto,
  etiquetaDelTipoDeCambio,
  monedasDelGasto,
  necesitaTipoDeCambio,
  nombreDeMoneda,
} from "@/lib/gasto-moneda";

const enMayuscula = (texto: string) => texto.charAt(0).toUpperCase() + texto.slice(1);

function Campo({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

export function GastoMonedaCampos({
  monedaTienda,
  moneda,
  monto,
  tipoCambio,
  pista,
  convertido,
  onMoneda,
  onMonto,
  onTipoCambio,
}: {
  /** Moneda de la tienda: en ella queda guardado el gasto. */
  monedaTienda: string;
  /** Moneda en que se pagó. */
  moneda: string;
  monto: string;
  tipoCambio: string;
  /** «TC del dia: 26.92 HNL por 1 USD», o vacío. */
  pista: string;
  /** El monto ya convertido y con su símbolo, o vacío si aún no se puede calcular. */
  convertido: string;
  onMoneda: (moneda: string) => void;
  onMonto: (monto: string) => void;
  onTipoCambio: (tipoCambio: string) => void;
}) {
  const convierte = necesitaTipoDeCambio(moneda, monedaTienda);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo label="Moneda pagada">
          <select
            value={moneda}
            onChange={(e) => onMoneda(e.target.value)}
            className="h-10 w-full border border-input bg-background px-3 text-sm outline-none"
          >
            {monedasDelGasto(monedaTienda).map((codigo) => (
              <option key={codigo} value={codigo}>
                {enMayuscula(nombreDeMoneda(codigo))} ({codigo})
              </option>
            ))}
          </select>
        </Campo>
        <Campo label={etiquetaDelMonto(moneda, monedaTienda)}>
          <Input
            type="number"
            min="0"
            step={moneda === "CRC" ? "1" : "0.01"}
            inputMode="decimal"
            placeholder={ejemploDeMonto(moneda, monedaTienda)}
            value={monto}
            onChange={(e) => onMonto(e.target.value)}
            required
          />
        </Campo>
      </div>
      {convierte && (
        <Campo label={etiquetaDelTipoDeCambio(moneda, monedaTienda)}>
          <Input
            type="number"
            min="0"
            step="any"
            inputMode="decimal"
            placeholder={`${monedaTienda} por 1 ${moneda}`}
            value={tipoCambio}
            onChange={(e) => onTipoCambio(e.target.value)}
            required
          />
          {pista && <p className="mt-1 text-[11px] text-muted-foreground">{pista} · autocompletado, editable</p>}
        </Campo>
      )}
      <div className="border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
        {convierte
          ? convertido
            ? `Se guardara en cierre mensual como ${convertido}.`
            : `Ingresa monto y tipo de cambio para calcular el gasto en ${nombreDeMoneda(monedaTienda)}.`
          : "Se guardara en cierre mensual sin conversion."}
      </div>
    </>
  );
}
