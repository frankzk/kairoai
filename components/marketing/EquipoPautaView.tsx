"use client";
// Marketing › Detalle › Equipo de pauta (11/12/2026): qué hizo cada persona en
// las cuentas de Meta de la tienda, por día. Sale del historial de cambios de
// Meta (lib/marketing-pauta.ts): anuncios, conjuntos y campañas creados,
// cambios de presupuesto y de puja, pausas, activaciones y eliminaciones, con
// la hora de la primera y la última acción. Solo lectura. No incluye lo que
// Meta hace solo (revisión de anuncios, entrega) ni TikTok: Make no informa
// quién hizo cada cambio.
import { useEffect, useMemo, useState } from "react";
import { periodQuery, type MarketingPeriod } from "@/lib/marketing-dates";
import {
  TIPOS_ACCION,
  TIPO_LABEL,
  TIPO_VERBO,
  type AccionPauta,
  type PautaDetalleResultado,
  type PautaEquipoResultado,
  type ResumenPersona,
  type TipoAccion,
} from "@/lib/marketing-pauta";
import { marketingStoreInfo } from "@/lib/marketing-stores";
import { count, shortDate } from "./format";
import { useMarketingStore } from "./MarketingStoreContext";
import s from "./equipo.module.css";

type Estado =
  | { key: string; fase: "cargando" }
  | { key: string; fase: "error"; mensaje: string }
  | { key: string; fase: "listo"; datos: PautaEquipoResultado };

type Detalle =
  | { key: string; fase: "cargando" }
  | { key: string; fase: "error" }
  | { key: string; fase: "listo"; acciones: AccionPauta[] };

/** Columnas de la tabla por persona, en este orden. */
const COLUMNAS: TipoAccion[] = [...TIPOS_ACCION];
const CORTO: Record<TipoAccion, string> = {
  anuncio_creado: "Anuncios creados",
  conjunto_creado: "Conjuntos creados",
  campana_creada: "Campañas creadas",
  presupuesto: "Presupuesto",
  puja: "Puja",
  activado: "Activó",
  pausado: "Pausó",
  eliminado: "Eliminó",
  edicion: "Otras ediciones",
};

const numero = (n: number) => (n ? count(n) : <span className={s.zero}>0</span>);

export function EquipoPautaView({ period, revision }: { period: MarketingPeriod | null; revision: number }) {
  const store = useMarketingStore();
  const zona = marketingStoreInfo(store).timezone;
  const hora = useMemo(
    () => new Intl.DateTimeFormat("es-CR", { timeZone: zona, hour: "numeric", minute: "2-digit", hour12: true }),
    [zona],
  );
  const url = period ? `/api/marketing/pauta-equipo?${periodQuery(period, store)}` : "";
  const key = `${url}|${revision}`;
  const [estado, setEstado] = useState<Estado>({ key: "", fase: "cargando" });
  const [intento, setIntento] = useState(0);
  const [elegido, setElegido] = useState<{ actorId: string; date: string } | null>(null);
  const [detalle, setDetalle] = useState<Detalle | null>(null);

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    setEstado({ key, fase: "cargando" });
    setElegido(null);
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (PautaEquipoResultado & { error?: string }) | null;
        if (!res.ok || !json || !Array.isArray(json.personas))
          throw new Error(json?.error || "No se pudo leer el historial de cambios de Meta.");
        setEstado({ key, fase: "listo", datos: json });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setEstado({ key, fase: "error", mensaje: err instanceof Error ? err.message : "No se pudo leer el historial." });
      });
    return () => controller.abort();
  }, [url, key, intento]);

  const detalleKey = elegido ? `${url}&actor=${elegido.actorId}&dia=${elegido.date}` : "";
  useEffect(() => {
    if (!detalleKey) {
      setDetalle(null);
      return;
    }
    const controller = new AbortController();
    setDetalle({ key: detalleKey, fase: "cargando" });
    fetch(detalleKey, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as PautaDetalleResultado | null;
        if (!res.ok || !json || !Array.isArray(json.acciones)) throw new Error();
        setDetalle({ key: detalleKey, fase: "listo", acciones: json.acciones });
      })
      .catch(() => {
        if (!controller.signal.aborted) setDetalle({ key: detalleKey, fase: "error" });
      });
    return () => controller.abort();
  }, [detalleKey]);

  if (!period) return null;
  if (estado.fase === "cargando" || estado.key !== key)
    return (
      <div className={s.view} role="status" aria-label="Leyendo el historial de cambios de Meta">
        <div className={s.skeleton} />
        <div className={s.skeleton} />
      </div>
    );
  if (estado.fase === "error")
    return (
      <div className={s.view}>
        <p role="alert" className={s.alert}>
          {estado.mensaje}
          <button type="button" className={s.retry} onClick={() => setIntento((n) => n + 1)}>
            Reintentar
          </button>
        </p>
      </div>
    );

  const { datos } = estado;
  const personas = datos.personas;
  const totalAcciones = personas.reduce((sum, p) => sum + p.total, 0);
  const totalAnuncios = personas.reduce((sum, p) => sum + p.porTipo.anuncio_creado, 0);
  const maximo = Math.max(1, ...personas.flatMap((p) => p.dias.map((d) => d.total)));
  const persona = elegido ? personas.find((p) => p.actorId === elegido.actorId) : null;
  const diaElegido = persona && elegido ? persona.dias.find((d) => d.date === elegido.date) : null;

  return (
    <div className={s.view}>
      <header className={s.head}>
        <h2 className={s.title}>Equipo de pauta</h2>
        <p className={s.sub}>
          Lo que hizo cada persona en las cuentas de Meta, del {shortDate(datos.from)} al {shortDate(datos.to)}, según
          el historial de cambios de Meta. No cuenta lo que Meta hace solo (revisión y entrega de anuncios).
        </p>
        {datos.recortado && (
          <p className={s.note}>El período elegido es más largo: se muestran los últimos 31 días.</p>
        )}
        {!datos.configured && <p className={s.note}>{datos.mensaje}</p>}
        {datos.noLeidas.length > 0 && (
          <p className={s.note}>
            Falta {count(datos.noLeidas.length)} {datos.noLeidas.length === 1 ? "cuenta" : "cuentas"} de Meta cuyo
            historial no se pudo leer: los números pueden ser menores a los reales.
          </p>
        )}
        <p className={s.note}>Solo Meta: los datos de TikTok no dicen quién hizo cada cambio.</p>
      </header>

      {personas.length === 0 ? (
        <p className={s.alert}>Nadie hizo cambios en las cuentas de Meta de esta tienda en este período.</p>
      ) : (
        <>
          <ul className={s.totals}>
            <li>
              <strong>{count(personas.length)}</strong> {personas.length === 1 ? "persona" : "personas"}
            </li>
            <li>
              <strong>{count(totalAcciones)}</strong> acciones
            </li>
            <li>
              <strong>{count(totalAnuncios)}</strong> anuncios creados
            </li>
            <li>
              <strong>{count(datos.cuentas)}</strong> {datos.cuentas === 1 ? "cuenta" : "cuentas"} de Meta
            </li>
          </ul>

          <section className={s.section} aria-labelledby="equipo-personas">
            <div className={s.sectionHead}>
              <h3 id="equipo-personas">Por persona</h3>
              <p>Total del período, de quien más hizo a quien menos</p>
            </div>
            <div className={s.scroll}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Persona</th>
                    <th scope="col">Acciones</th>
                    {COLUMNAS.map((tipo) => (
                      <th key={tipo} scope="col" title={TIPO_LABEL[tipo]}>
                        {CORTO[tipo]}
                      </th>
                    ))}
                    <th scope="col">Días con actividad</th>
                    <th scope="col" className={s.left}>
                      Cuentas
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {personas.map((p) => (
                    <tr key={p.actorId}>
                      <th scope="row" title={p.nombre}>
                        {p.nombre}
                      </th>
                      <td className={s.total}>{count(p.total)}</td>
                      {COLUMNAS.map((tipo) => (
                        <td key={tipo}>{numero(p.porTipo[tipo])}</td>
                      ))}
                      <td>
                        {count(p.diasActivos)} de {count(datos.dias.length)}
                      </td>
                      <td className={s.left}>{p.cuentas.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className={s.section} aria-labelledby="equipo-dias">
            <div className={s.sectionHead}>
              <h3 id="equipo-dias">Acciones por día</h3>
              <p>Más oscuro = más acciones ese día. Toca un número para ver qué hizo.</p>
            </div>
            <div className={s.scroll}>
              <table className={s.matrix}>
                <thead>
                  <tr>
                    <th scope="col">Persona</th>
                    {datos.dias.map((d) => (
                      <th key={d} scope="col" className={s.day}>
                        {shortDate(d)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {personas.map((p) => (
                    <tr key={p.actorId}>
                      <th scope="row" title={p.nombre}>
                        {p.nombre}
                      </th>
                      {p.dias.map((d) => {
                        const activo = elegido?.actorId === p.actorId && elegido.date === d.date;
                        return (
                          <td key={d.date}>
                            {d.total ? (
                              <button
                                type="button"
                                className={s.cell}
                                style={{ ["--nivel" as string]: (0.1 + 0.45 * (d.total / maximo)).toFixed(2) }}
                                aria-pressed={activo}
                                aria-label={`${p.nombre}, ${shortDate(d.date)}: ${count(d.total)} acciones`}
                                onClick={() => setElegido(activo ? null : { actorId: p.actorId, date: d.date })}
                              >
                                <span>{count(d.total)}</span>
                              </button>
                            ) : (
                              <span className={s.cellEmpty}>·</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {persona && diaElegido && elegido && (
            <DetalleDia
              persona={persona}
              date={elegido.date}
              resumen={diaElegido}
              detalle={detalle?.key === detalleKey ? detalle : null}
              hora={hora}
              onClose={() => setElegido(null)}
            />
          )}
        </>
      )}
    </div>
  );
}

function DetalleDia({
  persona,
  date,
  resumen,
  detalle,
  hora,
  onClose,
}: {
  persona: ResumenPersona;
  date: string;
  resumen: ResumenPersona["dias"][number];
  detalle: Detalle | null;
  hora: Intl.DateTimeFormat;
  onClose: () => void;
}) {
  const h = (iso: string | null) => (iso ? hora.format(new Date(iso)) : "—");
  return (
    <section className={s.detail} aria-live="polite">
      <div className={s.detailHead}>
        <div>
          <h3>
            {persona.nombre} · {shortDate(date)}
          </h3>
          <p>
            {count(resumen.total)} acciones · primera a las {h(resumen.primera)} · última a las {h(resumen.ultima)}
          </p>
        </div>
        <button type="button" className={s.close} onClick={onClose}>
          Cerrar
        </button>
      </div>
      <ul className={s.chips}>
        {TIPOS_ACCION.filter((tipo) => resumen.porTipo[tipo]).map((tipo) => (
          <li key={tipo}>
            {TIPO_LABEL[tipo]}: <strong>{count(resumen.porTipo[tipo] ?? 0)}</strong>
          </li>
        ))}
      </ul>
      {!detalle || detalle.fase === "cargando" ? (
        <p className={s.note}>Leyendo el detalle…</p>
      ) : detalle.fase === "error" ? (
        <p className={s.note}>No se pudo leer el detalle. Toca el número otra vez para reintentar.</p>
      ) : (
        <ul className={s.actions}>
          {detalle.acciones.map((a, i) => (
            <li key={`${a.at}-${a.objectId}-${i}`}>
              <time dateTime={a.at}>{h(a.at)}</time>
              <span>
                {TIPO_VERBO[a.tipo]}
                {a.objeto && !/^Creó/.test(TIPO_VERBO[a.tipo]) ? ` ${a.objeto === "campaña" ? "la" : "el"} ${a.objeto}` : ""}{" "}
                <strong>{a.objectName || a.objectId}</strong>
              </span>
              <small>{a.accountName}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
