// Usuario de iComfly de cada asesora (16/12/2026).
//
// iComfly pone «Respondido por» con el usuario que inició sesión: lo que sale
// desde Kairo con la cuenta general aparece a nombre del dueño. Si una asesora
// tiene su usuario de iComfly configurado, Kairo envía con él y en iComfly
// aparece su nombre.
//
// Las credenciales van en Vercel como variables Sensibles, una pareja por
// asesora, con el número de la asesora en la planilla (staff_id):
//   ICOMFLY_ASESORA_<id>_EMAIL
//   ICOMFLY_ASESORA_<id>_PASSWORD
// Nunca se guardan en la base ni pasan por la pantalla.

type Env = Record<string, string | undefined>;

export interface CuentaIcomfly {
  /** Para el caché de tokens: «asesora:<id>». */
  clave: string;
  email: string;
  password: string;
}

export function variablesDeAsesora(staffId: number): { email: string; password: string } {
  const id = Math.trunc(staffId);
  return { email: `ICOMFLY_ASESORA_${id}_EMAIL`, password: `ICOMFLY_ASESORA_${id}_PASSWORD` };
}

/** Su usuario de iComfly, o null si no está configurado (envía con la cuenta general). */
export function cuentaDeAsesora(staffId: number | null | undefined, env: Env = process.env): CuentaIcomfly | null {
  if (!staffId || !Number.isSafeInteger(staffId) || staffId <= 0) return null;
  const nombres = variablesDeAsesora(staffId);
  const email = (env[nombres.email] ?? "").trim();
  const password = env[nombres.password] ?? "";
  if (!email || !password) return null;
  return { clave: `asesora:${staffId}`, email, password };
}

/** Qué asesoras tienen su usuario configurado (para la pantalla de Usuarios). */
export function asesorasConUsuario(staffIds: number[], env: Env = process.env): number[] {
  return staffIds.filter((id) => cuentaDeAsesora(id, env) !== null);
}
