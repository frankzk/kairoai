"use client";

// Gastos recurrentes de la tienda (Gestión › Gastos › Varios, 09/12/2026).
// Una plantilla por cobro fijo (iComfly, Shopify, Zadarma…): el cron diario
// crea el gasto de cada mes el día indicado, en la moneda de la tienda
// (lib/gastos-recurrentes.ts).
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Pause, Play, Plus, Repeat, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MONEDAS_RECURRENTE, type GastoRecurrente } from "@/lib/gastos-recurrentes";

type Fila = GastoRecurrente & { proximo: string };

const SELECT = "h-9 rounded-md border border-input bg-background px-2 text-sm outline-none focus:ring-1 focus:ring-ring";
const VACIO = { platform: "", category: "", description: "", amount: "", currency: "USD", rate: "", day_of_month: "31" };

const fecha = (iso: string) => iso.split("-").reverse().join("/");
const dia = (d: number) => (d >= 28 ? (d === 31 ? "último día" : `día ${d} (o el último)`) : `día ${d}`);

export default function GastosRecurrentes({ storeCode, onCreated }: { storeCode: string; onCreated?: () => void }) {
  const [filas, setFilas] = useState<Fila[]>([]);
  const [monedaTienda, setMonedaTienda] = useState("");
  const [error, setError] = useState("");
  const [aviso, setAviso] = useState("");
  const [abierto, setAbierto] = useState(false);
  const [form, setForm] = useState(VACIO);
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const res = await fetch(`/api/finance/gastos-recurrentes?store=${storeCode}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "No se pudieron leer los gastos recurrentes.");
      setFilas(json.recurrentes ?? []);
      setMonedaTienda(json.moneda_tienda ?? "");
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron leer los gastos recurrentes.");
    }
  }, [storeCode]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function enviar(method: "POST" | "PATCH" | "DELETE", body?: Record<string, unknown>, id?: number) {
    setOcupado(true);
    setError("");
    try {
      const url =
        method === "DELETE" ? `/api/finance/gastos-recurrentes?store=${storeCode}&id=${id}` : "/api/finance/gastos-recurrentes";
      const res = await fetch(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify({ store: storeCode, ...body }) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "No se pudo guardar.");
      await cargar();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar.");
      return false;
    } finally {
      setOcupado(false);
    }
  }

  async function crear(event: FormEvent) {
    event.preventDefault();
    const ok = await enviar("POST", { ...form, rate: form.rate.trim() });
    if (ok) {
      setAviso(`Gasto recurrente guardado. Kairo lo carga solo cada mes, el ${dia(Number(form.day_of_month))}.`);
      setForm(VACIO);
      setAbierto(false);
      onCreated?.();
    }
  }

  const necesitaTasa = form.currency !== monedaTienda && !(form.currency === "USD" && monedaTienda === "CRC");

  return (
    <section className="space-y-3 rounded-lg border border-border p-3" aria-labelledby="recurrentes-titulo">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id="recurrentes-titulo" className="flex items-center gap-1.5 text-sm font-semibold">
            <Repeat className="h-4 w-4 text-primary" aria-hidden /> Gastos recurrentes
          </h3>
          <p className="text-xs text-muted-foreground">
            Cobros fijos (iComfly, Shopify, Zadarma…). Kairo crea el gasto de cada mes solo, el día del cobro, en{" "}
            {monedaTienda || "la moneda de la tienda"}.
          </p>
        </div>
        {!abierto && (
          <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={() => setAbierto(true)}>
            <Plus className="h-3.5 w-3.5" /> Nuevo recurrente
          </Button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
      {aviso && !error && <p className="text-xs text-emerald-300">{aviso}</p>}

      {abierto && (
        <form onSubmit={crear} className="grid gap-2 rounded-md border border-border bg-muted/30 p-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input placeholder="Proveedor (p. ej. iComfly)" aria-label="Proveedor" value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })} />
          <Input placeholder="Categoría (p. ej. icomfly)" aria-label="Categoría" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
          <Input placeholder="Descripción (opcional)" aria-label="Descripción" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="sm:col-span-2" />
          <div className="flex gap-2">
            <Input type="number" min="0" step="0.01" required placeholder="Monto" aria-label="Monto" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            <select aria-label="Moneda del cobro" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} className={SELECT}>
              {MONEDAS_RECURRENTE.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Día del cobro
            <Input type="number" min="1" max="31" required aria-label="Día del cobro" value={form.day_of_month} onChange={(e) => setForm({ ...form, day_of_month: e.target.value })} className="w-20" />
          </label>
          {form.currency !== monedaTienda && (
            <Input
              type="number"
              min="0"
              step="0.0001"
              required={necesitaTasa}
              aria-label={`Tipo de cambio ${form.currency} a ${monedaTienda}`}
              placeholder={necesitaTasa ? `Tipo de cambio ${form.currency}→${monedaTienda}` : `${form.currency}→${monedaTienda} (vacío = Hacienda del día)`}
              value={form.rate}
              onChange={(e) => setForm({ ...form, rate: e.target.value })}
            />
          )}
          <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
            <Button type="submit" size="sm" disabled={ocupado}>
              Guardar recurrente
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAbierto(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}

      {filas.length > 0 ? (
        <ul className="divide-y divide-border rounded-md border border-border">
          {filas.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <div className="min-w-0">
                <p className={r.active ? "font-medium" : "font-medium text-muted-foreground line-through"}>
                  {r.platform || r.category}
                  <span className="ml-2 font-normal text-muted-foreground">
                    {r.currency} {r.amount.toFixed(2)} · {dia(r.day_of_month)}
                    {r.rate
                      ? ` · tasa ${r.rate}`
                      : r.currency === "USD" && monedaTienda === "CRC"
                        ? " · tasa de Hacienda del día"
                        : ""}
                  </span>
                  {!r.rate && r.currency !== monedaTienda && !(r.currency === "USD" && monedaTienda === "CRC") && (
                    <span className="ml-2 text-xs font-normal text-amber-300">falta el tipo de cambio {r.currency}→{monedaTienda}</span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {r.active ? `Próximo: ${fecha(r.proximo)}` : "En pausa"}
                  {r.last_month ? ` · último cargado: ${r.last_month}` : ""}
                </p>
              </div>
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={ocupado}
                  onClick={() => void enviar("PATCH", { id: r.id, active: !r.active })}
                  aria-label={r.active ? `Pausar ${r.platform || r.category}` : `Reanudar ${r.platform || r.category}`}
                  title={r.active ? "Pausar" : "Reanudar"}
                >
                  {r.active ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={ocupado}
                  onClick={() => {
                    if (window.confirm(`¿Borrar el recurrente ${r.platform || r.category}? Los gastos ya cargados se quedan.`))
                      void enviar("DELETE", undefined, r.id);
                  }}
                  aria-label={`Borrar ${r.platform || r.category}`}
                  title="Borrar"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        !error && !abierto && <p className="text-xs text-muted-foreground">Todavía no hay gastos recurrentes.</p>
      )}
    </section>
  );
}
