"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AUDIO_BITS_POR_SEGUNDO, AUDIO_MAX_SEGUNDOS, elegirMimeGrabacion } from "@/lib/chat-audio";

// Grabadora de notas de voz del chat (04/12/2026, lib/chat-audio.ts). A
// diferencia del panel de iComfly, que envía al soltar, aquí la asesora
// escucha lo grabado y decide: enviar o descartar.

export type FaseNotaDeVoz = "inactiva" | "grabando" | "lista";

export interface NotaDeVoz {
  fase: FaseNotaDeVoz;
  /** Segundos grabados (corre mientras graba; queda fijo al detener). */
  segundos: number;
  /** Para escucharla antes de enviar. */
  url: string | null;
  error: string | null;
  iniciar: () => Promise<void>;
  detener: () => void;
  descartar: () => void;
  /** El audio listo para enviar; null si no hay. */
  audio: () => Blob | null;
}

export function useNotaDeVoz(): NotaDeVoz {
  const [fase, setFase] = useState<FaseNotaDeVoz>("inactiva");
  const [segundos, setSegundos] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const partes = useRef<Blob[]>([]);
  const blob = useRef<Blob | null>(null);
  const urlRef = useRef<string | null>(null);
  const reloj = useRef<ReturnType<typeof setInterval> | null>(null);
  const inicio = useRef(0);
  const tirar = useRef(false);

  const soltarMicrofono = useCallback(() => {
    if (reloj.current) clearInterval(reloj.current);
    reloj.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  const limpiar = useCallback(() => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    blob.current = null;
    partes.current = [];
    setUrl(null);
    setSegundos(0);
    setFase("inactiva");
  }, []);

  const detener = useCallback(() => {
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  }, []);

  const descartar = useCallback(() => {
    tirar.current = true;
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
    else soltarMicrofono();
    limpiar();
  }, [limpiar, soltarMicrofono]);

  const iniciar = useCallback(async () => {
    setError(null);
    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Este navegador no puede grabar audio.");
      return;
    }
    const mime = elegirMimeGrabacion((m) => MediaRecorder.isTypeSupported(m));
    if (!mime) {
      setError("Este navegador no puede grabar audio.");
      return;
    }
    limpiar();
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("No se pudo usar el micrófono. Revisa el permiso del navegador.");
      return;
    }
    tirar.current = false;
    partes.current = [];
    const r = new MediaRecorder(stream.current, { mimeType: mime, audioBitsPerSecond: AUDIO_BITS_POR_SEGUNDO });
    recorder.current = r;
    r.ondataavailable = (e) => {
      if (e.data.size > 0) partes.current.push(e.data);
    };
    r.onstop = () => {
      soltarMicrofono();
      if (tirar.current) return;
      const duracion = Math.round((Date.now() - inicio.current) / 1000);
      const grabado = new Blob(partes.current, { type: mime });
      partes.current = [];
      if (duracion < 1 || !grabado.size) {
        setError("El audio quedó muy corto. Graba de nuevo.");
        limpiar();
        return;
      }
      blob.current = grabado;
      urlRef.current = URL.createObjectURL(grabado);
      setUrl(urlRef.current);
      setSegundos(duracion);
      setFase("lista");
    };
    inicio.current = Date.now();
    r.start();
    setFase("grabando");
    reloj.current = setInterval(() => {
      const s = Math.round((Date.now() - inicio.current) / 1000);
      setSegundos(s);
      // Tope: se detiene sola y queda lista para escuchar.
      if (s >= AUDIO_MAX_SEGUNDOS && r.state !== "inactive") r.stop();
    }, 500);
  }, [limpiar, soltarMicrofono]);

  // Al cerrar el chat no queda el micrófono abierto.
  useEffect(
    () => () => {
      tirar.current = true;
      if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
      if (reloj.current) clearInterval(reloj.current);
      stream.current?.getTracks().forEach((t) => t.stop());
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    []
  );

  const audio = useCallback(() => blob.current, []);

  return { fase, segundos, url, error, iniciar, detener, descartar, audio };
}
