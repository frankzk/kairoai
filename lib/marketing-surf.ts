// Surf scaling (02/01/2027): las reglas para subir, mantener o devolver un
// presupuesto durante el día según el CPA. Puro: se prueba en
// tests/marketing-surf.test.ts.
//
// Kairo SOLO calcula la sugerencia (`decision.surf_scaling`). No cambia ningún
// presupuesto: lo hace quien opera, con las herramientas del conector.

export interface ReglasSurf {
  /** Apta: CPA real de 3 días hasta este valor… */
  meta_cpa_3d_usd: number;
  /** …con al menos estos pedidos reales… */
  min_pedidos_3d: number;
  /** …y creada hace al menos estos días. */
  min_dias_desde_lanzamiento: number;
  /** Horario de revisión, en la zona de la cuenta. Después de hora_hasta no se sube. */
  hora_desde: number;
  hora_hasta: number;
  subir_si_cpa_hoy_hasta_usd: number;
  subir_min_pedidos_hoy: number;
  subir_min_gasto_pct: number;
  subir_pct: number;
  max_subidas_por_dia: number;
  max_veces_la_base: number;
  mantener_si_cpa_hoy_hasta_usd: number;
  volver_si_cpa_hoy_mayor_a_usd: number;
  volver_si_gasto_sin_pedidos_usd: number;
  /** Cierre: si el día cerró con este CPA y estos pedidos, la base del día siguiente sube. */
  cierre_cpa_hasta_usd: number;
  cierre_min_pedidos: number;
  cierre_sube_base_pct: number;
}

/** Las de fábrica: las que pidió el equipo para Honduras. Cada tienda puede guardar las suyas. */
export const REGLAS_DE_FABRICA: ReglasSurf = {
  meta_cpa_3d_usd: 8.5,
  min_pedidos_3d: 5,
  min_dias_desde_lanzamiento: 3,
  hora_desde: 9,
  hora_hasta: 18,
  subir_si_cpa_hoy_hasta_usd: 7,
  subir_min_pedidos_hoy: 2,
  subir_min_gasto_pct: 60,
  subir_pct: 20,
  max_subidas_por_dia: 3,
  max_veces_la_base: 2,
  mantener_si_cpa_hoy_hasta_usd: 8.5,
  volver_si_cpa_hoy_mayor_a_usd: 11,
  volver_si_gasto_sin_pedidos_usd: 17,
  cierre_cpa_hasta_usd: 8.5,
  cierre_min_pedidos: 5,
  cierre_sube_base_pct: 20,
};

const LIMITES: Record<keyof ReglasSurf, { min: number; max: number; entero?: true }> = {
  meta_cpa_3d_usd: { min: 0.5, max: 500 },
  min_pedidos_3d: { min: 1, max: 1000, entero: true },
  min_dias_desde_lanzamiento: { min: 0, max: 60, entero: true },
  hora_desde: { min: 0, max: 23, entero: true },
  hora_hasta: { min: 1, max: 24, entero: true },
  subir_si_cpa_hoy_hasta_usd: { min: 0.5, max: 500 },
  subir_min_pedidos_hoy: { min: 1, max: 1000, entero: true },
  subir_min_gasto_pct: { min: 0, max: 100 },
  subir_pct: { min: 1, max: 100 },
  max_subidas_por_dia: { min: 1, max: 24, entero: true },
  max_veces_la_base: { min: 1, max: 10 },
  mantener_si_cpa_hoy_hasta_usd: { min: 0.5, max: 500 },
  volver_si_cpa_hoy_mayor_a_usd: { min: 0.5, max: 1000 },
  volver_si_gasto_sin_pedidos_usd: { min: 0.5, max: 5000 },
  cierre_cpa_hasta_usd: { min: 0.5, max: 500 },
  cierre_min_pedidos: { min: 1, max: 1000, entero: true },
  cierre_sube_base_pct: { min: 0, max: 100 },
};
export const CLAVES_REGLAS = Object.keys(LIMITES) as Array<keyof ReglasSurf>;

/** Las reglas de la tienda sobre las de fábrica. Un valor guardado que no sirve se ignora. */
export function reglasDe(guardadas: Record<string, unknown> | null | undefined): ReglasSurf {
  const r = { ...REGLAS_DE_FABRICA };
  for (const k of CLAVES_REGLAS) {
    const v = guardadas?.[k];
    const l = LIMITES[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= l.min && v <= l.max && (!l.entero || Number.isInteger(v))) r[k] = v;
  }
  return reglasCoherentes(r) === null ? r : { ...REGLAS_DE_FABRICA };
}

/** ¿Se contradicen entre sí? El texto dice qué. */
export function reglasCoherentes(r: ReglasSurf): string | null {
  if (r.hora_desde >= r.hora_hasta) return "hora_desde debe ser menor que hora_hasta.";
  if (r.subir_si_cpa_hoy_hasta_usd > r.mantener_si_cpa_hoy_hasta_usd) return "El CPA para subir no puede pasar el CPA para mantener.";
  if (r.mantener_si_cpa_hoy_hasta_usd > r.volver_si_cpa_hoy_mayor_a_usd) return "El CPA para mantener no puede pasar el CPA para volver a la base.";
  return null;
}

/** Valida los cambios que llegan de afuera. Devuelve lo que se guarda o qué está mal. */
export function validarReglas(actuales: ReglasSurf, cambios: Record<string, unknown>): { reglas: ReglasSurf } | { error: string } {
  const r = { ...actuales };
  for (const [k, v] of Object.entries(cambios)) {
    const l = LIMITES[k as keyof ReglasSurf];
    if (!l) return { error: `No existe la regla «${k.slice(0, 60)}». Las que hay: ${CLAVES_REGLAS.join(", ")}.` };
    if (typeof v !== "number" || !Number.isFinite(v) || v < l.min || v > l.max || (l.entero && !Number.isInteger(v)))
      return { error: `«${k}» va de ${l.min} a ${l.max}${l.entero ? ", sin decimales" : ""}.` };
    r[k as keyof ReglasSurf] = v;
  }
  const mal = reglasCoherentes(r);
  return mal ? { error: mal } : { reglas: r };
}

export interface EntradaSurf {
  activa: boolean;
  /** CPA real y pedidos de los 3 últimos días completos. */
  cpa_3d: number | null;
  pedidos_3d: number | null;
  en_aprendizaje: boolean | null;
  /** Días completos desde que se creó. null = no se sabe. */
  dias_desde_lanzamiento: number | null;
  /** Hora de ahora en la zona de la cuenta (0–23). */
  hora: number;
  gasto_hoy: number | null;
  pedidos_hoy: number | null;
  presupuesto: number | null;
  /** null = todavía no tiene: la primera subida guarda el presupuesto de antes. */
  base: number | null;
  subidas_hoy: number | null;
  /** El día que cerró (ayer). */
  cpa_ayer: number | null;
  pedidos_ayer: number | null;
  /** La base ya se fijó a mano hoy: no se sugiere subirla otra vez. */
  base_cambiada_hoy: boolean;
}
export type AccionSurf = "subir" | "mantener" | "volver_a_base" | "no_apta" | "sin_datos";
export interface SalidaSurf {
  apta: boolean | null;
  accion: AccionSurf;
  motivo: string;
  cpa_hoy_usd: number | null;
  presupuesto_actual_usd: number | null;
  presupuesto_base_usd: number | null;
  /** A cuánto. Solo al subir o al volver. */
  presupuesto_sugerido_usd: number | null;
  porcentaje_gastado: number | null;
  subidas_hoy: number | null;
  /** La base que sugiere el cierre de ayer. null = queda igual. */
  base_siguiente_usd: number | null;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const usd = (v: number) => `USD ${r2(v).toFixed(2)}`;
/** Un centavo de diferencia no es un cambio de presupuesto. */
const MAS = 0.011;

export function decidirSurf(e: EntradaSurf, r: ReglasSurf): SalidaSurf {
  const cpaHoy = e.gasto_hoy !== null && e.pedidos_hoy !== null && e.pedidos_hoy > 0 ? e.gasto_hoy / e.pedidos_hoy : null;
  const gastado = e.gasto_hoy !== null && e.presupuesto ? (e.gasto_hoy / e.presupuesto) * 100 : null;
  const salida = (accion: AccionSurf, motivo: string, extra: Partial<SalidaSurf> = {}): SalidaSurf => ({
    apta: null,
    accion,
    motivo,
    cpa_hoy_usd: cpaHoy === null ? null : r2(cpaHoy),
    presupuesto_actual_usd: e.presupuesto === null ? null : r2(e.presupuesto),
    presupuesto_base_usd: e.base === null ? null : r2(e.base),
    presupuesto_sugerido_usd: null,
    porcentaje_gastado: gastado === null ? null : Math.round(gastado * 10) / 10,
    subidas_hoy: e.subidas_hoy,
    base_siguiente_usd: baseSiguiente(e, r),
    ...extra,
  });
  if (!e.activa) return salida("no_apta", "No está activa.", { apta: false });

  // Apta o no, y por qué. Un dato que falta no la descarta: se dice que falta.
  const faltan: string[] = [];
  const no: string[] = [];
  if (e.pedidos_3d === null) faltan.push("los pedidos reales de 3 días");
  else if (e.pedidos_3d < r.min_pedidos_3d) no.push(`tiene ${r2(e.pedidos_3d)} pedidos reales en 3 días (mínimo ${r.min_pedidos_3d})`);
  else if (e.cpa_3d === null) faltan.push("el CPA real de 3 días");
  if (e.cpa_3d !== null && e.cpa_3d > r.meta_cpa_3d_usd) no.push(`su CPA real de 3 días es ${usd(e.cpa_3d)} (objetivo ${usd(r.meta_cpa_3d_usd)})`);
  if (e.en_aprendizaje === true) no.push("está en aprendizaje");
  if (e.dias_desde_lanzamiento === null) faltan.push("la fecha de creación");
  else if (e.dias_desde_lanzamiento < r.min_dias_desde_lanzamiento) no.push(`se creó hace ${e.dias_desde_lanzamiento} días (mínimo ${r.min_dias_desde_lanzamiento})`);
  const apta = no.length ? false : faltan.length ? null : true;

  // Volver a la base va primero: vale aunque la campaña ya no sea apta.
  if (e.presupuesto !== null && e.base !== null && e.presupuesto > e.base + MAS) {
    const volver = (motivo: string) => salida("volver_a_base", motivo, { apta, presupuesto_sugerido_usd: r2(e.base as number) });
    if (cpaHoy !== null && cpaHoy > r.volver_si_cpa_hoy_mayor_a_usd) return volver(`El CPA de hoy es ${usd(cpaHoy)}, sobre ${usd(r.volver_si_cpa_hoy_mayor_a_usd)}.`);
    if (e.pedidos_hoy !== null && e.pedidos_hoy < 0.5 && e.gasto_hoy !== null && e.gasto_hoy >= r.volver_si_gasto_sin_pedidos_usd)
      return volver(`Gastó ${usd(e.gasto_hoy)} hoy sin pedidos reales (límite ${usd(r.volver_si_gasto_sin_pedidos_usd)}).`);
    if (e.subidas_hoy === 0 && e.hora < r.hora_desde) return volver("Empezó un día nuevo: las subidas de ayer vuelven a la base.");
  }
  if (apta === false) return salida("no_apta", `No es apta: ${no.join("; ")}.`, { apta });
  if (apta === null) return salida("sin_datos", `Falta ${faltan.join(" y ")}.`, { apta });
  if (e.presupuesto === null) return salida("sin_datos", "No tiene un presupuesto diario que se pueda subir (es total, o Kairo todavía no lo leyó).", { apta });
  if (e.gasto_hoy === null || e.pedidos_hoy === null) return salida("sin_datos", "Falta el gasto o los pedidos de hoy.", { apta });

  const mantener = (motivo: string) => salida("mantener", motivo, { apta });
  if (cpaHoy !== null && cpaHoy > r.volver_si_cpa_hoy_mayor_a_usd) return mantener(`El CPA de hoy es ${usd(cpaHoy)} y el presupuesto ya está en su base.`);
  if (cpaHoy !== null && cpaHoy > r.subir_si_cpa_hoy_hasta_usd)
    return mantener(
      cpaHoy <= r.mantener_si_cpa_hoy_hasta_usd
        ? `El CPA de hoy es ${usd(cpaHoy)}, entre ${usd(r.subir_si_cpa_hoy_hasta_usd)} y ${usd(r.mantener_si_cpa_hoy_hasta_usd)}.`
        : `El CPA de hoy es ${usd(cpaHoy)}: pasa ${usd(r.mantener_si_cpa_hoy_hasta_usd)}, sin llegar al límite para volver a la base (${usd(r.volver_si_cpa_hoy_mayor_a_usd)}).`,
    );
  if (e.hora < r.hora_desde || e.hora >= r.hora_hasta) return mantener(`Fuera del horario para subir (${r.hora_desde}:00 a ${r.hora_hasta}:00, hora de la cuenta).`);
  if (e.pedidos_hoy < r.subir_min_pedidos_hoy) return mantener(`Lleva ${r2(e.pedidos_hoy)} pedidos reales hoy (mínimo ${r.subir_min_pedidos_hoy} para subir).`);
  if (gastado === null || gastado < r.subir_min_gasto_pct) return mantener(`Gastó ${Math.round(gastado ?? 0)} % de su presupuesto (mínimo ${r.subir_min_gasto_pct} % para subir).`);
  if (e.subidas_hoy === null) return salida("sin_datos", "No se pudo leer cuántas veces se subió hoy.", { apta });
  if (e.subidas_hoy >= r.max_subidas_por_dia) return mantener(`Ya se subió ${e.subidas_hoy} veces hoy (máximo ${r.max_subidas_por_dia}).`);
  const techo = (e.base ?? e.presupuesto) * r.max_veces_la_base;
  const nuevo = Math.min(e.presupuesto * (1 + r.subir_pct / 100), techo);
  if (nuevo <= e.presupuesto + MAS) return mantener(`Ya está en ${r.max_veces_la_base} veces su base (${usd(techo)}).`);
  return salida("subir", `CPA de hoy ${usd(cpaHoy as number)} con ${r2(e.pedidos_hoy)} pedidos reales y ${Math.round(gastado)} % del presupuesto gastado.`, {
    apta,
    // Hacia abajo: nunca un centavo por encima del porcentaje permitido.
    presupuesto_sugerido_usd: Math.floor(nuevo * 100 + 1e-6) / 100,
  });
}

/** Si ayer cerró bien, la base de hoy. null = queda igual, o ya se cambió hoy. */
export function baseSiguiente(e: Pick<EntradaSurf, "base" | "cpa_ayer" | "pedidos_ayer" | "base_cambiada_hoy">, r: ReglasSurf): number | null {
  if (e.base === null || e.base_cambiada_hoy || e.cpa_ayer === null || e.pedidos_ayer === null || r.cierre_sube_base_pct <= 0) return null;
  if (e.cpa_ayer > r.cierre_cpa_hasta_usd || e.pedidos_ayer < r.cierre_min_pedidos) return null;
  return Math.floor(e.base * (1 + r.cierre_sube_base_pct / 100) * 100 + 1e-6) / 100;
}

/* ------------------------------------------------------------ Ritmo de gasto */

/**
 * Cuánto del gasto de un día normal ya va al terminar cada hora (0 a 1), según
 * los días anteriores. null = no hay días con gasto. Suma todos los días: uno con
 * poco gasto pesa poco.
 */
export function curvaDeGasto(dias: ReadonlyArray<ReadonlyArray<number>>): number[] | null {
  const horas = Array<number>(24).fill(0);
  for (const d of dias) for (let h = 0; h < 24; h++) horas[h] += d[h] ?? 0;
  const total = horas.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return null;
  let va = 0;
  return horas.map((h) => (va += h) / total);
}

/** Lo que se espera gastado a esta hora y minuto con ese presupuesto. */
export function gastoEsperado(curva: readonly number[] | null, presupuesto: number | null, hora: number, minuto = 59): number | null {
  if (!curva || presupuesto === null) return null;
  const antes = hora > 0 ? curva[hora - 1] : 0;
  return presupuesto * (antes + (curva[hora] - antes) * Math.min(1, (minuto + 1) / 60));
}
