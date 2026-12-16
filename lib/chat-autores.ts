// Quién envió cada mensaje saliente del chat de un lead (16/12/2026).
//
// iComfly firma todo lo que sale desde Kairo con el usuario de iComfly que
// usa Kairo para conectarse (por eso allá aparece «Respondido por» el dueño
// de la cuenta, no la asesora). La API de iComfly no recibe un autor, así que
// el nombre real se recupera en Kairo: cada envío desde Kairo deja una gestión
// «WhatsApp enviado: …» en lead_calls con la asesora que lo mandó, segundos
// después de que iComfly lo registra. Aquí se empareja cada mensaje con esa
// gestión por hora.

import type { ConversationMessage } from "./leads-types";

/** Una gestión «WhatsApp enviado» de lead_calls: quién y cuándo (epoch ms). */
export interface EnvioDesdeKairo {
  vendedora: number;
  at: number;
}

/** La gestión se guarda después de que iComfly acepta el envío. */
export const VENTANA_ANTES_MS = 5_000;
/** Un audio o un video puede tardar en subirse antes de registrarse. */
export const VENTANA_DESPUES_MS = 90_000;

export const AUTOR_IA = "IA";
export const AUTOR_ICOMFLY = "Desde iComfly";

/**
 * El autor de cada mensaje saliente, por id de mensaje:
 * - del bot de iComfly → «IA»;
 * - de un humano, si hay una gestión de Kairo a esa hora → el nombre de la asesora;
 * - de un humano sin gestión de Kairo → «Desde iComfly» (se mandó desde iComfly).
 * Cada gestión se usa para un solo mensaje, el más cercano en hora.
 */
export function autoresDeMensajes(
  mensajes: ConversationMessage[],
  envios: EnvioDesdeKairo[],
  nombres: Map<number, string>,
): Map<string, string> {
  const autores = new Map<string, string>();
  const libres = [...envios].sort((a, b) => a.at - b.at);
  const usados = new Set<number>();
  const humanos = mensajes
    .filter((m) => m.direction === "outbound")
    .sort((a, b) => a.timestamp - b.timestamp);

  for (const m of humanos) {
    const quien = (m.sender ?? "").toLowerCase();
    if (quien === "bot" || quien === "ai" || quien === "assistant") {
      autores.set(m.id, AUTOR_IA);
      continue;
    }
    let elegido = -1;
    let distancia = Infinity;
    libres.forEach((e, i) => {
      if (usados.has(i)) return;
      const d = e.at - m.timestamp;
      if (d < -VENTANA_ANTES_MS || d > VENTANA_DESPUES_MS) return;
      if (Math.abs(d) < distancia) {
        distancia = Math.abs(d);
        elegido = i;
      }
    });
    if (elegido >= 0) {
      usados.add(elegido);
      const v = libres[elegido].vendedora;
      autores.set(m.id, nombres.get(v) ?? `Asesora ${v}`);
    } else if (m.timestamp > 0) {
      autores.set(m.id, AUTOR_ICOMFLY);
    }
  }
  return autores;
}
