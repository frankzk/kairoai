// Lo que el conector lee de las tablas del surf scaling. Solo servidor, solo lee.
import { inicioDelDia, momentoEn, sumarDias, type NivelMeta } from "./marketing-meta-metricas";
import {
  leerBases,
  leerCambiosClave,
  leerCuentas,
  leerDias,
  leerHoras,
  leerObjetos,
  leerReglas,
  type BaseMeta,
  type CuentaSync,
  type FilaDia,
  type FilaHora,
  type ObjetoMeta,
} from "./marketing-surf-db";
import { reglasDe, type ReglasSurf } from "./marketing-surf";
import { subidasPorObjeto } from "./marketing-historial";

export type PedidoMetricas =
  /** Hoy, ayer y las ventanas que terminan ayer u hoy. */
  | { vista: "ventanas"; nivel: NivelMeta }
  /** Un día por fila. */
  | { vista: "dias"; nivel: NivelMeta; desde: string; hasta: string }
  /** Las horas de una fecha y de los 7 días anteriores. */
  | { vista: "horas"; nivel: NivelMeta; fecha: string | null; cuenta: string | null };

export interface MetricasCuerpo {
  pendiente?: string;
  cuentas: Array<Omit<CuentaSync, "error"> & { error: string | null; hoy: string; hora: number }>;
  objetos: ObjetoMeta[];
  dias: FilaDia[];
  horas: FilaHora[];
  bases: BaseMeta[];
  /** Objeto → veces que una clave lo subió hoy (día de la cuenta). null = no se pudo leer. */
  subidas: Record<string, number> | null;
  reglas: ReglasSurf;
}

const FECHA = /^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export function vistaDe(p: URLSearchParams): PedidoMetricas | null {
  const nivel = p.get("nivel") ?? "campaign";
  if (nivel !== "campaign" && nivel !== "adset" && nivel !== "ad") return null;
  const vista = p.get("vista");
  if (vista === "ventanas") return { vista, nivel };
  if (vista === "dias") {
    const desde = p.get("from") ?? "";
    const hasta = p.get("to") ?? "";
    if (!FECHA.test(desde) || !FECHA.test(hasta) || desde > hasta || Date.parse(hasta) - Date.parse(desde) > 93 * 86_400_000) return null;
    return { vista, nivel, desde, hasta };
  }
  if (vista === "horas") {
    const fecha = p.get("fecha");
    const cuenta = p.get("cuenta");
    if ((fecha !== null && !FECHA.test(fecha)) || (cuenta !== null && !/^\d{1,40}$/.test(cuenta))) return null;
    return { vista, nivel, fecha, cuenta };
  }
  return null;
}

export async function leerMetricas(storeId: number, q: PedidoMetricas, ahora = Date.now()): Promise<MetricasCuerpo> {
  const todas = (await leerCuentas(storeId)).filter((c) => c.zona_horaria);
  const cuentas = (q.vista === "horas" && q.cuenta ? todas.filter((c) => c.account_id === q.cuenta) : todas).map((c) => {
    const m = momentoEn(c.zona_horaria as string, ahora);
    return { ...c, hoy: m.fecha, hora: m.hora };
  });
  const ids = cuentas.map((c) => c.account_id);
  const reglas = reglasDe(await leerReglas(storeId));
  if (!ids.length) return { cuentas, objetos: [], dias: [], horas: [], bases: [], subidas: {}, reglas };
  const hoys = cuentas.map((c) => c.hoy).sort();
  const hoy = hoys[hoys.length - 1];
  const inicioHoy = Math.min(...cuentas.map((c) => inicioDelDia(c.hoy, c.zona_horaria as string).getTime()));
  const fecha = q.vista === "horas" ? (q.fecha ?? hoy) : hoy;
  // Un conjunto suma los pedidos de sus anuncios: por eso también los lee.
  const niveles: NivelMeta[] = q.nivel === "campaign" ? ["campaign", "adset"] : ["campaign", "adset", "ad"];
  const [objetos, dias, horas, bases, subidas] = await Promise.all([
    leerObjetos({ cuentas: ids, niveles }),
    q.vista === "dias"
      ? leerDias({ cuentas: ids, nivel: q.nivel, desde: q.desde, hasta: q.hasta })
      : leerDias({ cuentas: ids, nivel: q.nivel, desde: q.vista === "ventanas" ? sumarDias(hoys[0], -1) : fecha, hasta: q.vista === "ventanas" ? hoy : fecha }),
    q.vista === "horas" ? leerHoras({ cuentas: ids, nivel: q.nivel, desde: sumarDias(fecha, -7), hasta: fecha }) : Promise.resolve([]),
    leerBases({ cuentas: ids }),
    leerCambiosClave({ storeId, desde: new Date(inicioHoy).toISOString(), hasta: new Date(ahora).toISOString() }).then(subidasPorObjeto, () => null),
  ]);
  return { cuentas, objetos, dias: q.vista === "dias" ? dias.filter((d) => Number(d.dias) === 1) : dias, horas, bases, subidas, reglas };
}
