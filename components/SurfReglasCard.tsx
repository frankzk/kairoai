"use client";

import { FormEvent, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { ReglasSurf } from "@/lib/marketing-surf";

// Las reglas de surf scaling de cada tienda (lib/marketing-surf.ts). Kairo solo
// calcula la sugerencia que lee el asistente: aquí se cambian los umbrales, no
// los presupuestos.

const GRUPOS: Array<{ titulo: string; campos: Array<[keyof ReglasSurf, string]> }> = [
  {
    titulo: "Qué campañas son aptas",
    campos: [
      ["meta_cpa_3d_usd", "CPA real de 3 días, hasta (USD)"],
      ["min_pedidos_3d", "Pedidos reales en 3 días, mínimo"],
      ["min_dias_desde_lanzamiento", "Días desde que se creó, mínimo"],
    ],
  },
  {
    titulo: "Cuándo subir",
    campos: [
      ["hora_desde", "Desde las (hora de la cuenta)"],
      ["hora_hasta", "Hasta las (hora de la cuenta)"],
      ["subir_si_cpa_hoy_hasta_usd", "CPA de hoy, hasta (USD)"],
      ["subir_min_pedidos_hoy", "Pedidos reales hoy, mínimo"],
      ["subir_min_gasto_pct", "Presupuesto gastado, mínimo (%)"],
      ["subir_pct", "Cuánto sube cada vez (%)"],
      ["max_subidas_por_dia", "Subidas al día, máximo"],
      ["max_veces_la_base", "Veces su presupuesto base, máximo"],
    ],
  },
  {
    titulo: "Cuándo mantener o volver a la base",
    campos: [
      ["mantener_si_cpa_hoy_hasta_usd", "Mantener con CPA de hoy hasta (USD)"],
      ["volver_si_cpa_hoy_mayor_a_usd", "Volver con CPA de hoy mayor a (USD)"],
      ["volver_si_gasto_sin_pedidos_usd", "Volver con este gasto sin pedidos (USD)"],
    ],
  },
  {
    titulo: "Al cerrar el día",
    campos: [
      ["cierre_cpa_hasta_usd", "Sube la base con CPA hasta (USD)"],
      ["cierre_min_pedidos", "Pedidos del día, mínimo"],
      ["cierre_sube_base_pct", "Cuánto sube la base (%)"],
    ],
  },
];

export default function SurfReglasCard({ tiendas }: { tiendas: Array<{ code: string; label: string }> }) {
  const [abierto, setAbierto] = useState(false);
  const [tienda, setTienda] = useState("");
  const [valores, setValores] = useState<Record<string, string> | null>(null);
  const [guardadas, setGuardadas] = useState<ReglasSurf | null>(null);
  const [mensaje, setMensaje] = useState<{ error: boolean; texto: string } | null>(null);
  const [guardando, setGuardando] = useState(false);
  const elegida = tienda || tiendas[0]?.code || "";

  useEffect(() => {
    if (!abierto || !elegida) return;
    const corte = new AbortController();
    setValores(null);
    setMensaje(null);
    fetch(`/api/marketing/surf-reglas?store=${elegida}`, { cache: "no-store", signal: corte.signal })
      .then(async (res) => {
        const j = (await res.json().catch(() => ({}))) as { error?: string; reglas?: ReglasSurf };
        if (!res.ok || !j.reglas) throw new Error(j.error ?? "No se pudieron leer las reglas.");
        poner(j.reglas);
      })
      .catch((e) => {
        if (!corte.signal.aborted) setMensaje({ error: true, texto: e instanceof Error ? e.message : "No se pudieron leer las reglas." });
      });
    return () => corte.abort();
  }, [abierto, elegida]);

  function poner(r: ReglasSurf) {
    setGuardadas(r);
    setValores(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)])));
  }

  async function guardar(e: FormEvent) {
    e.preventDefault();
    if (!valores || !guardadas) return;
    // Solo lo que cambió. Un texto que no es número llega como está y el servidor dice cuál es.
    const cambios = Object.fromEntries(
      Object.entries(valores)
        .filter(([k, v]) => v.trim() !== String(guardadas[k as keyof ReglasSurf]))
        .map(([k, v]) => [k, v.trim() && Number.isFinite(Number(v.trim().replace(",", "."))) ? Number(v.trim().replace(",", ".")) : v]),
    );
    if (!Object.keys(cambios).length) return setMensaje({ error: false, texto: "No hay cambios que guardar." });
    setGuardando(true);
    setMensaje(null);
    try {
      const res = await fetch(`/api/marketing/surf-reglas?store=${elegida}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cambios) });
      const j = (await res.json().catch(() => ({}))) as { error?: string; reglas?: ReglasSurf };
      if (!res.ok || !j.reglas) throw new Error(j.error ?? "No se pudieron guardar las reglas.");
      poner(j.reglas);
      setMensaje({ error: false, texto: "Reglas guardadas." });
    } catch (err) {
      setMensaje({ error: true, texto: err instanceof Error ? err.message : "No se pudieron guardar las reglas." });
    } finally {
      setGuardando(false);
    }
  }

  if (!tiendas.length) return null;
  return (
    <Card className="mt-4">
      <CardContent className="p-0">
        <button
          type="button"
          aria-expanded={abierto}
          onClick={() => setAbierto((v) => !v)}
          className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Reglas de surf scaling</span>
            <span className="block text-xs text-muted-foreground">
              Con estas reglas Kairo le sugiere al asistente cuándo subir un presupuesto y cuándo volver a la base. Kairo no cambia presupuestos solo.
            </span>
          </span>
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${abierto ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
        {abierto && (
          <form onSubmit={guardar} className="space-y-4 border-t border-border p-4">
            <label className="block max-w-xs space-y-1 text-sm">
              <span className="text-muted-foreground">Tienda</span>
              <select
                value={elegida}
                onChange={(e) => setTienda(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                {tiendas.map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            {!valores && !mensaje && <div className="h-24 animate-pulse rounded-md bg-muted/50" />}
            {valores &&
              GRUPOS.map((g) => (
                <fieldset key={g.titulo} className="min-w-0">
                  <legend className="mb-2 text-sm font-medium">{g.titulo}</legend>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {g.campos.map(([k, titulo]) => (
                      <label key={k} className="flex flex-col justify-end gap-1 text-xs text-muted-foreground">
                        {titulo}
                        <Input value={valores[k] ?? ""} onChange={(e) => setValores({ ...valores, [k]: e.target.value })} inputMode="decimal" maxLength={8} className="tabular-nums" />
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
            {valores && (
              <Button type="submit" size="sm" disabled={guardando}>
                {guardando ? "Guardando..." : "Guardar reglas"}
              </Button>
            )}
            {mensaje && (
              <p role={mensaje.error ? "alert" : "status"} className={`text-sm ${mensaje.error ? "text-destructive" : "text-muted-foreground"}`}>
                {mensaje.texto}
              </p>
            )}
          </form>
        )}
      </CardContent>
    </Card>
  );
}
