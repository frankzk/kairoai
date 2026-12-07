// La ventana de 24 horas de WhatsApp en el chat de Kairo (07/12/2026).
//
// WhatsApp solo deja mandar mensajes libres (texto, audio, imagen, video)
// durante las 24 horas que siguen al último mensaje del cliente. Pasado eso,
// iComfly responde 409 "window_closed" y solo sirve una plantilla aprobada.
// Antes Kairo dejaba escribir y el error salía al enviar; la operación pidió
// avisar desde antes "para no estar con dudas". Con los mensajes del chat se
// sabe cuándo escribió el cliente por última vez.
//
// Puro (sin DOM ni red): se prueba en tests/chat-ventana.test.ts.

export const VENTANA_MS = 24 * 60 * 60 * 1000;
/** Desde cuándo se avisa que la ventana está por cerrar. */
export const AVISO_CIERRE_MS = 2 * 60 * 60 * 1000;

/** Lo que ve la asesora cuando WhatsApp no deja enviar por la ventana de 24 horas. */
export const VENTANA_CERRADA =
  "Pasaron más de 24 horas desde el último mensaje del cliente y WhatsApp ya no deja enviarle mensajes libres (texto, audio, imagen ni video). Para reabrir la conversación hay que mandarle una plantilla aprobada desde iComfly; cuando el cliente responda, ya se puede escribir desde Kairo.";

export type EstadoVentana =
  | { estado: "desconocida" }
  | { estado: "abierta"; ultimoDelCliente: number; cierra: number; porCerrar: boolean }
  | { estado: "cerrada"; ultimoDelCliente: number | null };

export function estadoVentana(
  mensajes: Array<{ direction: "inbound" | "outbound"; timestamp: number }>,
  ahora: number,
): EstadoVentana {
  // Sin mensajes (no cargaron o el chat está vacío) no se bloquea: decide iComfly.
  if (!mensajes.length) return { estado: "desconocida" };
  let ultimo: number | null = null;
  for (const m of mensajes) {
    if (m.direction !== "inbound" || !Number.isFinite(m.timestamp) || m.timestamp <= 0) continue;
    if (ultimo == null || m.timestamp > ultimo) ultimo = m.timestamp;
  }
  if (ultimo == null) return { estado: "cerrada", ultimoDelCliente: null };
  const cierra = ultimo + VENTANA_MS;
  if (ahora >= cierra) return { estado: "cerrada", ultimoDelCliente: ultimo };
  return { estado: "abierta", ultimoDelCliente: ultimo, cierra, porCerrar: cierra - ahora <= AVISO_CIERRE_MS };
}

/** "1 h 20 min", "35 min", "menos de 1 min". */
export function tiempoRestante(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "menos de 1 min";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

/** true si el error del servidor es el de la ventana cerrada. */
export const esVentanaCerrada = (mensaje: string | null | undefined) => mensaje === VENTANA_CERRADA;
