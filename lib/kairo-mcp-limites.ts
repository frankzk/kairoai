// Los topes de una clave del conector al SUBIR un presupuesto o al ENCENDER algo
// (02/01/2027), además del tope por campaña o conjunto (lib/kairo-mcp-tope.ts):
//   · cuenta: cuánto pueden sumar los presupuestos diarios activos de la cuenta;
//   · subidas: cuántas veces se puede subir el mismo objeto en un día;
//   · porcentaje: cuánto puede crecer en un solo cambio.
// Cada uno es opcional y va por clave. Bajar y pausar no pasan por aquí.
//
// Quien sube o enciende toma el turno de la cuenta: dos llamadas a la vez podrían
// caber cada una en el tope y juntas no. Si algo no se puede comprobar, no se hace.
import { randomUUID } from "node:crypto";
import { McpToolError } from "./kairo-mcp";
import type { TopesEnVivo } from "./kairo-mcp-claves";
import { presupuestoEnUsd } from "./kairo-mcp-tope";
import { subidasPorObjeto } from "./marketing-historial";
import { inicioDelDia, momentoEn } from "./marketing-meta-metricas";
import { conjuntosQueGastarian, leerRecurso, presupuestosActivos, type RecursoMeta } from "./marketing-operador-server";
import { presupuestoEnTexto } from "./marketing-publicador";
import type { PublicadorDeps } from "./marketing-publicador-server";
import { leerCambiosClave, leerCuentas, soltarTurno, tomarTurno } from "./marketing-surf-db";

/** La zona de las cuentas de la tienda, mientras Kairo no haya leído la suya. */
const ZONA = "America/Mexico_City";
const TURNO_SEG = 150;
const INTENTOS = 5;
const ESPERA_MS = 1_500;

const usd = (n: number) => presupuestoEnTexto(Math.round(n * 100), "USD");

export class Limites {
  private activos: Promise<Map<string, number> | null> | null = null;
  constructor(
    private readonly q: { tienda: string; storeId: number; cuenta: string; moneda: string; deps: PublicadorDeps },
    private readonly topes: TopesEnVivo,
  ) {}

  get hay(): boolean {
    return this.topes.cuenta !== null || this.topes.subidas !== null || this.topes.porcentaje !== null;
  }

  /** Hace algo con la cuenta reservada. Sin topes que comprobar, no hace falta reservar. */
  async turno<T>(tarea: () => Promise<T>): Promise<T> {
    if (!this.hay) return tarea();
    const quien = randomUUID();
    let mio = false;
    for (let i = 0; i < INTENTOS && !mio; i++) {
      if (i) await new Promise((r) => setTimeout(r, ESPERA_MS));
      try {
        mio = await tomarTurno(this.q.cuenta, quien, TURNO_SEG);
      } catch {
        throw new McpToolError("Kairo no pudo reservar la cuenta para comprobar los topes de la clave. No se cambió nada: repite la llamada en un minuto.");
      }
    }
    if (!mio) throw new McpToolError(`Otra llamada está subiendo o encendiendo algo en la cuenta ${this.q.cuenta}. No se cambió nada: repite la llamada en un minuto.`);
    try {
      return await tarea();
    } finally {
      await soltarTurno(this.q.cuenta, quien);
    }
  }

  private async aUsd(minimo: number): Promise<number | null> {
    return minimo === 0 ? 0 : presupuestoEnUsd(this.q.tienda, minimo, this.q.moneda).catch(() => null);
  }

  private async leerActivos(): Promise<Map<string, number> | null> {
    this.activos ??= presupuestosActivos(this.q.cuenta, this.q.deps);
    return this.activos;
  }

  /** ¿Con estos presupuestos puestos, la cuenta pasa de su tope? El motivo, o null. */
  private async pasaLaCuenta(nuevos: ReadonlyMap<string, number>): Promise<string | null> {
    const tope = this.topes.cuenta;
    if (tope === null || !nuevos.size) return null;
    const activos = await this.leerActivos();
    const noSe = `Esta clave tiene un tope de ${usd(tope)} al día para toda la cuenta y Kairo no pudo sumar los presupuestos activos. Lo tiene que hacer una persona.`;
    if (!activos) return noSe;
    let otros = 0;
    for (const [id, n] of Array.from(activos.entries())) if (!nuevos.has(id)) otros += n;
    const propios = Array.from(nuevos.values()).reduce((a, b) => a + b, 0);
    const [otrosUsd, total] = await Promise.all([this.aUsd(otros), this.aUsd(otros + propios)]);
    if (otrosUsd === null || total === null) return noSe;
    if (total <= tope + 1e-9) return null;
    const queda = Math.max(0, tope - otrosUsd);
    return `Tope de la cuenta (${usd(tope)} al día en presupuestos activos): con este cambio sumarían ${usd(total)}. Lo demás ya suma ${usd(otrosUsd)}, así que aquí caben hasta ${usd(Math.floor(queda * 100) / 100)}.`;
  }

  /** ¿Se puede subir de `antes` a `diario`? El motivo del tope que lo impide y el valor permitido, o null. */
  async porQueNoSubir(r: RecursoMeta, antes: number, diario: number): Promise<string | null> {
    const { porcentaje, subidas } = this.topes;
    if (porcentaje !== null) {
      // Con la holgura de un redondeo: 20 % de 1035 es 1242 justo.
      const hasta = Math.floor(antes * (1 + porcentaje / 100) + 1e-6);
      if (diario > hasta)
        return `Tope por subida (${porcentaje} %): de ${presupuestoEnTexto(antes, this.q.moneda)} puede pasar a ${presupuestoEnTexto(hasta, this.q.moneda)} como máximo; pediste ${presupuestoEnTexto(diario, this.q.moneda)}.`;
    }
    if (subidas !== null) {
      const hechas = await this.subidasDeHoy(r.id);
      if (hechas === null) return "Kairo no pudo leer cuántas veces se subió hoy, así que no lo subió. Repite la llamada en un minuto.";
      if (hechas >= subidas) return `Tope de subidas (${subidas} al día por campaña o conjunto): «${r.nombre}» ya se subió ${hechas} ${hechas === 1 ? "vez" : "veces"} hoy. Hasta mañana el valor permitido es ${presupuestoEnTexto(antes, this.q.moneda)} o menos.`;
    }
    if (this.topes.cuenta === null) return null;
    // En pausa no suma: se comprueba al encenderlo.
    const activos = await this.leerActivos();
    return activos && !activos.has(r.id) ? null : this.pasaLaCuenta(new Map([[r.id, diario]]));
  }

  /** Veces que una clave lo subió hoy, en el día de la cuenta. null = no se pudo saber. */
  private async subidasDeHoy(id: string): Promise<number | null> {
    try {
      const ahora = new Date();
      const zona = await leerCuentas(this.q.storeId).then((l) => l.find((c) => c.account_id === this.q.cuenta)?.zona_horaria ?? ZONA, () => ZONA);
      const desde = inicioDelDia(momentoEn(zona, ahora).fecha, zona).toISOString();
      return subidasPorObjeto(await leerCambiosClave({ storeId: this.q.storeId, desde, hasta: new Date(ahora.getTime() + 60_000).toISOString(), ids: [id] }))[id] ?? 0;
    } catch {
      return null;
    }
  }

  /** ¿Encenderlo pasa el tope de la cuenta? Si va, ya queda contado para lo que siga en esta llamada. */
  async porQueNoEncender(r: RecursoMeta): Promise<string | null> {
    if (this.topes.cuenta === null) return null;
    const nuevos = await this.loQueArranca(r);
    if (!nuevos) return `Esta clave tiene un tope de ${usd(this.topes.cuenta)} al día para toda la cuenta y Kairo no pudo saber cuánto gastaría «${r.nombre}». Lo enciende una persona.`;
    const activos = await this.leerActivos();
    // Lo que ya está activo no cambia la suma.
    if (activos && Array.from(nuevos.keys()).every((id) => activos.has(id))) return null;
    const motivo = await this.pasaLaCuenta(nuevos);
    if (!motivo) nuevos.forEach((n, id) => activos?.set(id, n));
    return motivo;
  }

  /** Los presupuestos que empiezan a gastar al encenderlo. null = no se sabe. */
  private async loQueArranca(r: RecursoMeta): Promise<Map<string, number> | null> {
    const solo = (x: RecursoMeta) => new Map(x.diario != null ? [[x.id, x.diario]] : []);
    if (r.tipo === "campaign") {
      if (r.diario != null || r.total) return solo(r);
      const conjuntos = await conjuntosQueGastarian(this.q.cuenta, r.id, this.q.deps);
      return conjuntos && new Map(conjuntos.flatMap((c) => (c.diario != null ? [[c.id, c.diario] as [string, number]] : [])));
    }
    // Un anuncio gasta el presupuesto de su conjunto, que ya está contado si está encendido.
    if (r.tipo === "ad" || r.diario == null) return new Map();
    const campana = r.campaignId ? await leerRecurso(this.q.cuenta, "campaign", r.campaignId, this.q.deps) : null;
    if (!campana) return null;
    // Con la campaña en pausa no gasta: se cuenta al encender la campaña.
    return campana.estado === "ACTIVE" ? solo(r) : new Map();
  }
}
