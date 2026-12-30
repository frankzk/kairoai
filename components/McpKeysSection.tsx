"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Check, Copy, Plus, Power, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

// Claves para asistentes (conector MCP, lib/kairo-mcp.ts). Todas leen Marketing;
// crear anuncios en pausa y operar pauta en vivo son dos permisos aparte, por
// tienda, apagados de entrada. Los que ponen presupuestos llevan un tope diario.
// Vive en Usuarios y accesos: una clave es el acceso de un asistente, como un
// usuario es el de una persona. Cada clave se muestra UNA vez, al crearla, y se
// apaga desde aquí cuando haga falta.

interface Clave {
  id: number;
  nombre: string;
  key_prefix: string;
  tiendas: string[];
  /** Tiendas donde además puede crear anuncios en pausa. */
  tiendas_publicar?: string[];
  /** Tiendas donde activa, pausa, duplica campañas y cambia presupuestos en vivo. */
  tiendas_operar?: string[];
  /** Tope diario propio, en USD. null = el del servidor. */
  presupuesto_max_diario_usd?: number | null;
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
}
interface Tienda {
  code: string;
  label: string;
}

/** Los permisos y el tope vienen al crear y al listar; al apagar, la respuesta no los trae. */
const permisosDe = ({ tiendas_publicar, tiendas_operar, presupuesto_max_diario_usd }: Clave) => ({
  tiendas_publicar,
  tiendas_operar,
  presupuesto_max_diario_usd,
});
const usd = (n: number) => `$${n.toLocaleString("es-CR", { maximumFractionDigits: 2 })}`;

const FOCO = "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

const fmt = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("es-CR", {
        timeZone: "America/Costa_Rica",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

async function copiarTexto(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    return false; // el texto queda a la vista para copiarlo a mano
  }
}

/** Un permiso de la clave nueva, tienda por tienda. */
function Permiso({
  titulo,
  tiendas,
  marcadas,
  cambiar,
  ayuda,
}: {
  titulo: string;
  tiendas: Tienda[];
  marcadas: string[];
  cambiar: (fn: (prev: string[]) => string[]) => void;
  ayuda?: string;
}) {
  return (
    <fieldset className="w-full min-w-0 text-sm">
      <legend className="mb-1 text-muted-foreground">{titulo}</legend>
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1">
        {tiendas.map((t) => (
          <label key={t.code} className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              className={`h-3.5 w-3.5 accent-primary ${FOCO}`}
              checked={marcadas.includes(t.code)}
              onChange={(e) => cambiar((prev) => (e.target.checked ? [...prev, t.code] : prev.filter((c) => c !== t.code)))}
            />
            {t.label}
          </label>
        ))}
        {tiendas.length === 0 && (
          <span className="text-xs text-muted-foreground">Elige primero una tienda que pueda leer.</span>
        )}
      </div>
      {ayuda && <p className="text-xs text-muted-foreground">{ayuda}</p>}
    </fieldset>
  );
}

export default function McpKeysSection() {
  const [claves, setClaves] = useState<Clave[] | null>(null);
  const [tiendas, setTiendas] = useState<Tienda[]>([]);
  /** Tiendas donde quien mira puede dar el permiso de publicar (porque también lo tiene). */
  const [puedeDar, setPuedeDar] = useState<string[]>([]);
  const [pendiente, setPendiente] = useState(false);
  const [error, setError] = useState("");
  // Formulario de clave nueva (en la misma tarjeta, sin ventana).
  const [creando, setCreando] = useState(false);
  const [nombre, setNombre] = useState("");
  const [elegidas, setElegidas] = useState<string[]>([]);
  const [publica, setPublica] = useState<string[]>([]);
  const [opera, setOpera] = useState<string[]>([]);
  const [tope, setTope] = useState("");
  const [limites, setLimites] = useState({ defecto: 300, maximo: 10000 });
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState("");
  // Clave recién creada: se muestra UNA vez para copiarla.
  const [nueva, setNueva] = useState<{ nombre: string; clave: string } | null>(null);
  const [copiado, setCopiado] = useState<"clave" | "direccion" | null>(null);
  // Confirmación de apagar, en la propia fila.
  const [porApagar, setPorApagar] = useState<number | null>(null);
  const [apagando, setApagando] = useState(false);
  const [direccion, setDireccion] = useState("/api/mcp");

  useEffect(() => {
    setDireccion(`${window.location.origin}/api/mcp`);
  }, []);

  const cargar = useCallback(async () => {
    setError("");
    try {
      const res = await fetch("/api/mcp-keys", { cache: "no-store" });
      const j = (await res.json().catch(() => ({}))) as {
        error?: string;
        available?: boolean;
        keys?: Clave[];
        tiendas?: Tienda[];
        publicar?: string[];
        tope?: { defecto: number; maximo: number };
      };
      if (!res.ok) throw new Error(j.error ?? "No se pudieron leer las claves.");
      setClaves(j.keys ?? []);
      setTiendas(j.tiendas ?? []);
      setPuedeDar(j.publicar ?? []);
      if (j.tope) setLimites(j.tope);
      setPendiente(j.available === false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron leer las claves.");
      setClaves([]);
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  function abrirFormulario() {
    setNombre("");
    setElegidas(tiendas.map((t) => t.code));
    setPublica([]);
    setOpera([]);
    setTope("");
    setErrorForm("");
    setCreando(true);
  }

  /** Solo se publica y se opera en tiendas que la clave también lee. */
  const publicables = tiendas.filter((t) => puedeDar.includes(t.code) && elegidas.includes(t.code));
  const marcadas = (lista: string[]) => publicables.map((t) => t.code).filter((c) => lista.includes(c));
  const ponePresupuestos = marcadas(publica).length > 0 || marcadas(opera).length > 0;

  async function crear(e: FormEvent) {
    e.preventDefault();
    setGuardando(true);
    setErrorForm("");
    try {
      const res = await fetch("/api/mcp-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nombre,
          tiendas: elegidas,
          publicar: marcadas(publica),
          operar: marcadas(opera),
          ...(ponePresupuestos && tope.trim() ? { tope_diario_usd: tope.trim() } : {}),
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string; key?: Clave; clave?: string };
      if (!res.ok || !j.key || !j.clave) throw new Error(j.error ?? "No se pudo crear la clave.");
      setNueva({ nombre: j.key.nombre, clave: j.clave });
      setCopiado(null);
      setClaves((prev) => [j.key!, ...(prev ?? [])]);
      setCreando(false);
    } catch (err) {
      setErrorForm(err instanceof Error ? err.message : "No se pudo crear la clave.");
    } finally {
      setGuardando(false);
    }
  }

  async function apagar(clave: Clave) {
    setApagando(true);
    setError("");
    try {
      const res = await fetch(`/api/mcp-keys/${clave.id}`, { method: "DELETE" });
      const j = (await res.json().catch(() => ({}))) as { error?: string; key?: Clave };
      if (!res.ok || !j.key) throw new Error(j.error ?? "No se pudo apagar la clave.");
      setClaves((prev) => {
        const resto = (prev ?? []).filter((k) => k.id !== clave.id);
        return [...resto.filter((k) => !k.revoked_at), { ...clave, ...j.key!, ...permisosDe(clave) }, ...resto.filter((k) => k.revoked_at)];
      });
      setPorApagar(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo apagar la clave.");
    } finally {
      setApagando(false);
    }
  }

  const etiqueta = new Map(tiendas.map((t) => [t.code, t.label]));
  const sinTiendas = claves !== null && !pendiente && tiendas.length === 0;

  return (
    <section className="mt-10" aria-labelledby="titulo-claves-mcp">
      <div className="mb-4 flex flex-wrap items-start gap-3">
        <div className="min-w-0 max-w-2xl">
          <h2 id="titulo-claves-mcp" className="text-[15px] font-semibold text-foreground">
            Claves para asistentes
          </h2>
          <p className="text-sm text-muted-foreground">
            Con una clave, un asistente externo (tu bot, por ejemplo) lee los datos de Marketing de las tiendas que
            elijas. Nunca ve datos de clientes. Aparte, y solo si se lo permites, crea anuncios en pausa u opera la pauta
            en vivo: activar, pausar, duplicar campañas y cambiar presupuestos.
          </p>
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            Dirección del conector:
            <span className="break-all font-mono text-foreground">{direccion}</span>
            <button
              type="button"
              onClick={async () => (await copiarTexto(direccion)) && setCopiado("direccion")}
              className={`inline-flex items-center gap-1 rounded-[5px] px-1 py-0.5 text-primary hover:bg-accent ${FOCO}`}
            >
              {copiado === "direccion" ? (
                <Check className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3" aria-hidden="true" />
              )}
              {copiado === "direccion" ? "Copiada" : "Copiar"}
            </button>
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={abrirFormulario}
          disabled={claves === null || pendiente || sinTiendas || creando}
          className="ml-auto gap-2"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Nueva clave
        </Button>
      </div>

      {error && (
        <p role="alert" className="mb-4 border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          {error}
        </p>
      )}

      {nueva && (
        <Card className="mb-4 border-emerald-500/40">
          <CardContent className="flex flex-wrap items-center gap-3 p-4">
            <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
            <div className="min-w-0 flex-1 basis-64 text-sm">
              <p>
                Copia ahora la clave de <span className="font-semibold">{nueva.nombre}</span> y pégala en el asistente
                como token <span className="font-mono text-xs">Bearer</span>.{" "}
                <span className="text-muted-foreground">Se muestra solo esta vez.</span>
              </p>
              <p className="mt-1 select-all break-all font-mono font-semibold">{nueva.clave}</p>
            </div>
            <div className="ml-auto flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={async () => (await copiarTexto(nueva.clave)) && setCopiado("clave")}
                className="gap-2"
              >
                {copiado === "clave" ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {copiado === "clave" ? "Copiada" : "Copiar clave"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setNueva(null)} aria-label="Ya la copié, cerrar">
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-0">
          {creando && (
            <form onSubmit={crear} className="border-b border-border p-4">
              <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                <label className="block w-full max-w-xs space-y-1 text-sm">
                  <span className="text-muted-foreground">Nombre (para reconocerla después)</span>
                  <Input
                    value={nombre}
                    onChange={(e) => setNombre(e.target.value)}
                    placeholder="Grok Bot"
                    maxLength={60}
                    autoFocus
                    required
                  />
                </label>
                <fieldset className="min-w-0 text-sm">
                  <legend className="mb-1 text-muted-foreground">Tiendas que puede leer</legend>
                  <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1">
                    {tiendas.map((t) => (
                      <label key={t.code} className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          className={`h-3.5 w-3.5 accent-primary ${FOCO}`}
                          checked={elegidas.includes(t.code)}
                          onChange={(e) =>
                            setElegidas((prev) =>
                              e.target.checked ? [...prev, t.code] : prev.filter((c) => c !== t.code),
                            )
                          }
                        />
                        {t.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                {puedeDar.length > 0 && (
                  <>
                    <Permiso
                      titulo="Puede crear anuncios en pausa en (opcional)"
                      tiendas={publicables}
                      marcadas={publica}
                      cambiar={setPublica}
                    />
                    <Permiso
                      titulo="Puede activar, pausar, duplicar campañas y cambiar presupuestos en (opcional)"
                      tiendas={publicables}
                      marcadas={opera}
                      cambiar={setOpera}
                      ayuda="En vivo: gasta dinero real. Cada cambio queda anotado con el nombre de la clave."
                    />
                    {ponePresupuestos && (
                      <label className="block w-full max-w-xs space-y-1 text-sm">
                        <span className="text-muted-foreground">Tope diario por campaña o conjunto, en USD</span>
                        <Input
                          value={tope}
                          onChange={(e) => setTope(e.target.value)}
                          inputMode="decimal"
                          placeholder={String(limites.defecto)}
                          maxLength={9}
                          aria-describedby="ayuda-tope-mcp"
                        />
                        <span id="ayuda-tope-mcp" className="block text-xs text-muted-foreground">
                          Vacío: {usd(limites.defecto)}. No puede poner ni encender un presupuesto mayor.
                        </span>
                      </label>
                    )}
                  </>
                )}
                <div className="ml-auto flex gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setCreando(false)}>
                    Cancelar
                  </Button>
                  <Button type="submit" size="sm" disabled={guardando || !nombre.trim() || elegidas.length === 0}>
                    {guardando ? "Creando..." : "Crear clave"}
                  </Button>
                </div>
              </div>
              {errorForm && (
                <p role="alert" className="mt-3 border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
                  {errorForm}
                </p>
              )}
            </form>
          )}

          {claves === null ? (
            <div className="m-4 h-10 animate-pulse rounded-md bg-muted/50" />
          ) : pendiente ? (
            <p className="px-4 py-6 text-sm text-amber-400">
              Pendiente: aplicar la migración de las claves del conector. Hasta entonces no se pueden crear claves aquí.
            </p>
          ) : sinTiendas ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">
              Para crear una clave necesitas tener asignada al menos una tienda con Marketing.
            </p>
          ) : claves.length === 0 ? (
            !creando && (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                Todavía no hay claves. Crea la primera con “Nueva clave” y pégala en tu asistente.
              </p>
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[880px] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="whitespace-nowrap px-4 py-2 font-medium">Clave</th>
                    <th className="whitespace-nowrap px-4 py-2 font-medium">Tiendas</th>
                    <th className="whitespace-nowrap px-4 py-2 font-medium">Permiso</th>
                    <th className="whitespace-nowrap px-4 py-2 font-medium">Estado</th>
                    <th className="whitespace-nowrap px-4 py-2 font-medium">Último uso</th>
                    <th className="whitespace-nowrap px-4 py-2 font-medium">Creada</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {claves.map((k) => {
                    const apagada = Boolean(k.revoked_at);
                    return (
                      <tr key={k.id} className="border-b border-border/50 align-top last:border-b-0">
                        <td className="px-4 py-3">
                          <div className={`min-w-[9rem] max-w-[16rem] font-medium ${apagada ? "text-muted-foreground" : ""}`}>{k.nombre}</div>
                          <div className="font-mono text-xs text-muted-foreground">{k.key_prefix}…</div>
                        </td>
                        <td className="min-w-[11rem] max-w-[16rem] px-4 py-3 text-xs">
                          {k.tiendas.map((c) => etiqueta.get(c) ?? c).join(", ")}
                        </td>
                        <td className="min-w-[9rem] max-w-[14rem] px-4 py-3 text-xs">
                          {!k.tiendas_publicar?.length && !k.tiendas_operar?.length && (
                            <span className="text-muted-foreground">Solo lectura</span>
                          )}
                          {k.tiendas_publicar?.length ? (
                            <div>
                              Crea anuncios en pausa
                              <div className="text-muted-foreground">
                                {k.tiendas_publicar.map((c) => etiqueta.get(c) ?? c).join(", ")}
                              </div>
                            </div>
                          ) : null}
                          {k.tiendas_operar?.length ? (
                            <div className="mt-1.5 first:mt-0">
                              <span className="font-medium text-amber-400">Opera en vivo</span>
                              <div className="text-muted-foreground">
                                {k.tiendas_operar.map((c) => etiqueta.get(c) ?? c).join(", ")}
                              </div>
                            </div>
                          ) : null}
                          {k.tiendas_publicar?.length || k.tiendas_operar?.length ? (
                            <div className="mt-1.5 tabular-nums text-muted-foreground">
                              Tope: {usd(k.presupuesto_max_diario_usd ?? limites.defecto)} al día
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {apagada ? (
                            <>
                              <Badge variant="muted">Apagada</Badge>
                              <div className="mt-1 whitespace-nowrap tabular-nums text-muted-foreground">
                                {fmt(k.revoked_at)}
                              </div>
                              {k.revoked_by && <div className="text-muted-foreground">{k.revoked_by}</div>}
                            </>
                          ) : (
                            <Badge variant="success">Encendida</Badge>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs tabular-nums text-muted-foreground">
                          {k.last_used_at ? fmt(k.last_used_at) : "Sin usar"}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          <div className="whitespace-nowrap tabular-nums">{fmt(k.created_at)}</div>
                          {k.created_by && <div>{k.created_by}</div>}
                        </td>
                        <td className="w-[1%] whitespace-nowrap px-4 py-3">
                          {!apagada &&
                            (porApagar === k.id ? (
                              <div className="flex items-center justify-end gap-2">
                                <Button
                                  variant="destructive"
                                  size="sm"
                                  onClick={() => void apagar(k)}
                                  disabled={apagando}
                                  aria-label={`Sí, apagar la clave ${k.nombre}: el asistente deja de funcionar`}
                                >
                                  {apagando ? "Apagando..." : "Sí, apagar"}
                                </Button>
                                <Button variant="ghost" size="sm" onClick={() => setPorApagar(null)} disabled={apagando}>
                                  Cancelar
                                </Button>
                              </div>
                            ) : (
                              <div className="flex justify-end">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setPorApagar(k.id)}
                                  className="gap-1.5"
                                  aria-label={`Apagar la clave ${k.nombre}`}
                                >
                                  <Power className="h-3.5 w-3.5" aria-hidden="true" /> Apagar
                                </Button>
                              </div>
                            ))}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      {claves !== null && claves.some((k) => !k.revoked_at) && (
        <p className="mt-2 text-xs text-muted-foreground">
          Una clave apagada deja de funcionar en menos de un minuto y no se vuelve a encender: si la necesitas otra vez,
          crea una nueva.
        </p>
      )}
    </section>
  );
}
