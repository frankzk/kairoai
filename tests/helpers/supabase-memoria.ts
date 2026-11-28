// Un Supabase de mentira, en memoria, que SI aplica los filtros (eq, gte, lt,
// not is/in, in, ilike, order, range, limit) y la proyeccion de columnas. Sirve
// para probar que dos consultas con "el mismo filtro" devuelven lo mismo, y
// para ver que una consulta solo lee las columnas que pide.
//
// Tambien entiende lo que usa Novedades: columnas JSON ("metadata->actor->>nombre"),
// alias ("actor:metadata->actor->>nombre") y una tabla embebida con !inner
// ("incidents!inner(store_id)", unida por incident_id = incidents.id) con
// filtros sobre ella ("incidents.store_id").

type Fila = Record<string, unknown>;
type Op = [string, ...unknown[]];

/** Valor de una columna: simple, de una embebida ("incidents.store_id") o JSON ("a->b->>c"). */
function valorDe(fila: Fila, col: string): unknown {
  const emb = /^(\w+)\.(\w+)$/.exec(col);
  if (emb) {
    const sub = fila[emb[1]];
    return sub && typeof sub === "object" ? (sub as Fila)[emb[2]] ?? null : null;
  }
  if (!col.includes("->")) return fila[col];
  const partes = col.split(/->>?/);
  let v: unknown = fila[partes[0]];
  for (const k of partes.slice(1)) {
    if (v == null || typeof v !== "object") return null;
    v = (v as Fila)[k];
  }
  if (v == null) return null;
  if (/->>[^>]*$/.test(col)) return typeof v === "object" ? JSON.stringify(v) : String(v);
  return v;
}

/** Patron de LIKE (%, _, * de PostgREST, \ para escapar) a RegExp sin mayusculas. */
function likeARegExp(patron: string): RegExp {
  let re = "";
  for (let i = 0; i < patron.length; i++) {
    const c = patron[i];
    if (c === "\\" && i + 1 < patron.length) re += patron[++i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (c === "%" || c === "*") re += ".*";
    else if (c === "_") re += ".";
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "is");
}

/** "a, b:c->>d, x!inner(y,z)" -> items, cortando solo en las comas de afuera. */
function itemsDeSelect(c: string): string[] {
  const items: string[] = [];
  let nivel = 0;
  let actual = "";
  for (const ch of c) {
    if (ch === "(") nivel++;
    if (ch === ")") nivel--;
    if (ch === "," && nivel === 0) {
      items.push(actual.trim());
      actual = "";
    } else actual += ch;
  }
  if (actual.trim()) items.push(actual.trim());
  return items;
}

function comparar(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string") {
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
    return a.localeCompare(b);
  }
  return Number(a) - Number(b);
}

export interface ConsultaRegistrada {
  tabla: string;
  ops: Op[];
}

export function supabaseEnMemoria(tablas: Record<string, Fila[]>) {
  const consultas: ConsultaRegistrada[] = [];
  const from = (tabla: string) => {
    const ops: Op[] = [];
    consultas.push({ tabla, ops });
    const filtros: Array<(f: Fila) => boolean> = [];
    const orden: Array<[string, boolean]> = [];
    let columnas: string[] | null = null;
    const embebidas: Array<{ nombre: string; columnas: string[] }> = [];
    let rango: [number, number] | null = null;
    let limite: number | null = null;
    const q = {
      select(c: string) {
        ops.push(["select", c]);
        columnas = null;
        if (c !== "*") {
          columnas = [];
          for (const item of itemsDeSelect(c)) {
            const emb = /^(\w+)(?:!inner)?\((.*)\)$/.exec(item);
            if (emb) embebidas.push({ nombre: emb[1], columnas: emb[2].split(",").map((x) => x.trim()) });
            else columnas.push(item);
          }
        }
        return q;
      },
      eq(c: string, v: unknown) {
        ops.push(["eq", c, v]);
        filtros.push((f) => valorDe(f, c) === v);
        return q;
      },
      gte(c: string, v: string) {
        ops.push(["gte", c, v]);
        filtros.push((f) => valorDe(f, c) != null && comparar(valorDe(f, c), v) >= 0);
        return q;
      },
      lt(c: string, v: string) {
        ops.push(["lt", c, v]);
        filtros.push((f) => valorDe(f, c) != null && comparar(valorDe(f, c), v) < 0);
        return q;
      },
      not(c: string, op: string, v: unknown) {
        ops.push(["not", c, op, v]);
        if (op === "is" && v === null) filtros.push((f) => valorDe(f, c) != null);
        else if (op === "in") {
          const vals = String(v).replace(/[()]/g, "").split(",");
          filtros.push((f) => !vals.includes(String(valorDe(f, c))));
        } else throw new Error(`not(${op}) sin soporte`);
        return q;
      },
      in(c: string, vals: unknown[]) {
        ops.push(["in", c, vals]);
        filtros.push((f) => vals.includes(valorDe(f, c)));
        return q;
      },
      ilike(c: string, patron: string) {
        ops.push(["ilike", c, patron]);
        const re = likeARegExp(patron);
        filtros.push((f) => {
          const v = valorDe(f, c);
          return v != null && re.test(String(v));
        });
        return q;
      },
      order(c: string, o?: { ascending?: boolean }) {
        ops.push(["order", c, o]);
        orden.push([c, o?.ascending !== false]);
        return q;
      },
      range(a: number, b: number) {
        ops.push(["range", a, b]);
        rango = [a, b];
        return q;
      },
      limit(n: number) {
        ops.push(["limit", n]);
        limite = n;
        return q;
      },
      then<T>(ok: (r: { data: Fila[]; error: null }) => T, ko?: (e: unknown) => T) {
        try {
          // Cada embebida es !inner: sin la fila unida, la fila no sale.
          const unidas = (tablas[tabla] ?? []).flatMap((f) => {
            const ext: Fila = { ...f };
            for (const e of embebidas) {
              const fk = `${e.nombre.replace(/s$/, "")}_id`;
              const otra = (tablas[e.nombre] ?? []).find((o) => o.id === f[fk]);
              if (!otra) return [];
              ext[e.nombre] = otra;
            }
            return [ext];
          });
          let filas = unidas.filter((f) => filtros.every((fn) => fn(f)));
          if (orden.length) {
            filas = [...filas].sort((x, y) => {
              for (const [c, asc] of orden) {
                const d = comparar(valorDe(x, c), valorDe(y, c));
                if (d) return asc ? d : -d;
              }
              return 0;
            });
          }
          if (rango) filas = filas.slice(rango[0], rango[1] + 1);
          if (limite != null) filas = filas.slice(0, limite);
          const cols = columnas;
          const proyectar = (f: Fila): Fila => {
            const out: Fila = {};
            for (const c of cols ?? []) {
              const alias = /^(\w+):(.+)$/.exec(c);
              const ruta = alias ? alias[2] : c;
              const nombre = alias ? alias[1] : ruta.split(/->>?/).pop()!;
              out[nombre] = valorDe(f, ruta) ?? (ruta.includes("->") ? null : f[ruta]);
            }
            for (const e of embebidas) {
              const sub = f[e.nombre] as Fila;
              out[e.nombre] = Object.fromEntries(e.columnas.map((c) => [c, sub[c]]));
            }
            return out;
          };
          const data = cols
            ? filas.map(proyectar)
            : filas.map((f) => {
                const copia = { ...f };
                for (const e of embebidas) delete copia[e.nombre];
                return copia;
              });
          return Promise.resolve(ok({ data, error: null }));
        } catch (e) {
          return ko ? Promise.resolve(ko(e)) : Promise.reject(e);
        }
      },
    };
    return q;
  };
  return {
    consultas,
    db: {
      from,
      rpc: async () => ({ data: [], error: null }),
    },
  };
}
