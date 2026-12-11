// La pasada rapida de leads (aviso de iComfly) lee los 50 chats mas recientes
// cada pocos segundos. Casi todos estan igual que hace 10 segundos: si se
// reescribieran, cada pasada tocaria `updated_at` de 50 leads y el refresco
// automatico del tablero los volveria a bajar a todas las asesoras. Aqui se
// decide, campo por campo, si una fila trae algo nuevo. Puro.

const FECHAS = new Set(["first_seen_at", "last_interaction_at"]);
/** `shopify_order_name` lo pone otro proceso: la ingesta siempre manda null y no cuenta como cambio. */
const IGNORADOS = new Set(["shopify_order_name"]);

function igual(campo: string, nuevo: unknown, actual: unknown): boolean {
  if (nuevo == null && actual == null) return true;
  if (FECHAS.has(campo)) {
    const a = typeof nuevo === "string" ? Date.parse(nuevo) : NaN;
    const b = typeof actual === "string" ? Date.parse(actual) : NaN;
    return Number.isFinite(a) && Number.isFinite(b) ? a === b : nuevo === actual;
  }
  if (Array.isArray(nuevo) || Array.isArray(actual)) {
    const a = Array.isArray(nuevo) ? nuevo : [];
    const b = Array.isArray(actual) ? actual : [];
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return nuevo === actual;
}

/** true si la fila que se iba a escribir es identica a la que ya esta en la base. */
export function filaSinCambios(nueva: Record<string, unknown>, actual: Record<string, unknown> | undefined | null): boolean {
  if (!actual) return false;
  return Object.keys(nueva).every((campo) => IGNORADOS.has(campo) || igual(campo, nueva[campo], actual[campo]));
}
