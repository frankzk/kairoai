// Quién maneja las claves del conector MCP. Solo servidor.
import type { Identidad } from "./auth";
import { identidadActual } from "./identidad";

/** El middleware ya exige el permiso "usuarios" (lib/permisos.ts); se vuelve a comprobar. */
export function administraClaves(): { yo: Identidad } | { error: string; status: 401 | 403 } {
  const yo = identidadActual();
  if (!yo) return { error: "Unauthorized", status: 401 };
  if (!yo.permisos.includes("usuarios")) return { error: "Solo quien administra usuarios puede manejar las claves del conector.", status: 403 };
  return { yo };
}

/**
 * Las tiendas donde quien llama puede publicar: las únicas en las que puede dar
 * los permisos de publicar y de operar en vivo, y cambiar sus topes.
 */
export const dondePublica = (yo: Identidad): string[] => {
  const permisos = yo.permisos as string[];
  return permisos.includes("marketing") && permisos.includes("marketing_publicar") && !permisos.includes("solo_lectura") ? yo.tiendas : [];
};
