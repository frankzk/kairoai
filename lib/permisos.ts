// Que puede hacer cada persona: permisos, roles y que exige cada ruta.
//
// Modulo PURO (sin base, sin Node, sin navegador): lo usan el middleware (edge),
// las rutas del servidor y las pantallas. Se prueba en tests/permisos.test.ts,
// que ademas obliga a que toda ruta de app/api tenga una regla aca.
//
// EL MODELO
//  - Un PERMISO es una pantalla o un poder ("leads", "finanzas", "usuarios").
//    Es lo unico que se aplica: middleware y rutas miran permisos, nunca roles.
//  - Un ROL es una plantilla de permisos ("Asesora" = leads). Una persona puede
//    tener varios roles y los permisos se SUMAN. Despues se pueden ajustar a
//    mano por persona: lo que se guarda y se aplica es la lista final.
//  - Las TIENDAS (Costa Rica / Honduras) van aparte: cada persona trabaja solo
//    sobre las tiendas que tenga marcadas.

export const PERMISOS = [
  "panel",
  "leads",
  "leads_equipo",
  "leads_productividad",
  "novedades",
  "pedidos",
  "finanzas",
  "marketing",
  "marketing_publicar",
  "upsell",
  "config",
  "usuarios",
] as const;
export type Permiso = (typeof PERMISOS)[number];

export const PERMISO_INFO: Record<Permiso, { label: string; detalle: string }> = {
  panel: { label: "Panel principal", detalle: "Inicio: resumen de la tienda elegida (pedidos, embudo, ventas y lo que hay que atender)" },
  leads: { label: "Leads", detalle: "Tablero de leads, chat y gestiones, siempre a su propio nombre" },
  leads_equipo: {
    label: "Leads: supervisión",
    detalle: "Gestiona a nombre de cualquier asesora y ve la productividad de todo el equipo",
  },
  leads_productividad: {
    label: "Leads: ver productividad del equipo",
    detalle: "Ve la productividad de todo el equipo, pero gestiona siempre a su propio nombre",
  },
  novedades: { label: "Novedades", detalle: "Bandeja de entregas con problemas" },
  pedidos: { label: "Gestión de pedidos", detalle: "Pedidos, despacho, auditoría, notas y archivos de logística" },
  finanzas: { label: "Finanzas", detalle: "Liquidaciones, gastos, cierre mensual, productos y costos" },
  marketing: { label: "Marketing", detalle: "Dashboard de campañas, inversión, costo por pedido, productos y stock de las tiendas Mireva que tenga asignadas (Costa Rica, Honduras, El Salvador)" },
  marketing_publicar: {
    label: "Marketing: publicar anuncios",
    detalle: "Crea anuncios, conjuntos y campañas en Meta desde una carpeta de Drive y los activa. Necesita además el permiso de Marketing y la tienda",
  },
  upsell: { label: "Upsells", detalle: "Reglas de venta adicional" },
  config: { label: "Configuración", detalle: "Agente de voz, telefonía y conexiones" },
  usuarios: { label: "Usuarios", detalle: "Crear usuarios y darles accesos" },
};

export const ROLES = ["admin", "jefa_tienda", "asesora", "logistica", "finanzas"] as const;
export type Rol = (typeof ROLES)[number];

export const ROL_INFO: Record<Rol, { label: string; permisos: Permiso[] }> = {
  admin: { label: "Administrador", permisos: [...PERMISOS] },
  jefa_tienda: {
    label: "Jefa de tienda",
    permisos: ["panel", "leads", "leads_equipo", "novedades", "pedidos"],
  },
  asesora: { label: "Asesora", permisos: ["leads"] },
  logistica: { label: "Logística", permisos: ["novedades", "pedidos"] },
  finanzas: { label: "Finanzas", permisos: ["pedidos", "finanzas"] },
};

export function esPermiso(v: unknown): v is Permiso {
  return typeof v === "string" && (PERMISOS as readonly string[]).includes(v);
}

export function esRol(v: unknown): v is Rol {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

/** Permisos que dan varios roles juntos (se suman), en el orden del catalogo. */
export function permisosDeRoles(roles: readonly string[]): Permiso[] {
  const set = new Set<Permiso>();
  for (const r of roles) if (esRol(r)) for (const p of ROL_INFO[r].permisos) set.add(p);
  return PERMISOS.filter((p) => set.has(p));
}

/**
 * Marcar o desmarcar un rol en la ficha de una persona, SIN perder los ajustes
 * hechos a mano. Antes, tocar un rol reemplazaba los permisos por la suma de
 * los roles y borraba en silencio, por ejemplo, "ver productividad del equipo".
 *
 * - Marcar: suma los permisos del rol a los que ya tiene.
 * - Desmarcar: saca solo los permisos de ese rol que no da ningun otro de sus
 *   roles. Lo agregado a mano que no es de ese rol, queda.
 */
export function cambiarRol(
  roles: readonly string[],
  permisos: readonly string[],
  rol: Rol
): { roles: Rol[]; permisos: Permiso[] } {
  const actuales = roles.filter(esRol);
  const marcar = !actuales.includes(rol);
  const nuevosRoles = marcar ? [...actuales, rol] : actuales.filter((r) => r !== rol);
  const set = new Set(normalizarPermisos(permisos));
  if (marcar) {
    for (const p of ROL_INFO[rol].permisos) set.add(p);
  } else {
    const quedan = new Set(permisosDeRoles(nuevosRoles));
    for (const p of ROL_INFO[rol].permisos) if (!quedan.has(p)) set.delete(p);
  }
  return { roles: ROLES.filter((r) => nuevosRoles.includes(r)), permisos: PERMISOS.filter((p) => set.has(p)) };
}

/**
 * Quien puede disparar A MANO un cron con su sesion (los botones de la app).
 * Lo demas lo dispara solo Vercel, con CRON_SECRET (lib/cron-auth.ts). Antes
 * cualquier sesion podia: una asesora podia lanzar sincronizaciones pesadas.
 */
const CRON_MANUAL: Record<string, Permiso[]> = {
  // Boton "Detectar" de Novedades (app/admin/incidencias/page.tsx).
  "/api/cron/moovin": ["novedades"],
  "/api/cron/incidencias": ["novedades"],
};
const CRON_MANUAL_POR_DEFECTO: Permiso[] = ["config", "usuarios"];

export function permisosParaCronManual(pathname: string): Permiso[] {
  const ruta = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return CRON_MANUAL[ruta] ?? CRON_MANUAL_POR_DEFECTO;
}

/**
 * Ve la productividad de TODO el equipo en Leads (no solo su fila). Lo da la
 * supervision completa o el permiso de solo ver, que no deja gestionar a
 * nombre de otra.
 */
export function veProductividadDelEquipo(permisos: readonly string[]): boolean {
  return permisos.includes("leads_equipo") || permisos.includes("leads_productividad");
}

/** Limpia una lista que viene de afuera: solo permisos validos, sin repetir. */
export function normalizarPermisos(lista: unknown): Permiso[] {
  if (!Array.isArray(lista)) return [];
  const set = new Set(lista.filter(esPermiso));
  return PERMISOS.filter((p) => set.has(p));
}

// ─── Que exige cada ruta ─────────────────────────────────────────────────────

/**
 * - publico: no pide sesion (login, webhooks que se autentican solos).
 * - cron: la puerta propia de los crons (CRON_SECRET, o sesion con el permiso
 *   de permisosParaCronManual).
 * - sesion: cualquiera con sesion valida.
 * - permiso: sesion + al menos UNO de los permisos de la lista.
 */
export type Exigencia =
  | { tipo: "publico" }
  | { tipo: "cron" }
  | { tipo: "sesion" }
  | { tipo: "permiso"; alguno: Permiso[] };

const PUB: Exigencia = { tipo: "publico" };
const SES: Exigencia = { tipo: "sesion" };
const P = (...alguno: Permiso[]): Exigencia => ({ tipo: "permiso", alguno });

// Quienes usan el chat de WhatsApp: el tablero de leads, y el panel de chat
// que tambien aparece dentro de Novedades y del detalle de un pedido.
const CHAT: Permiso[] = ["leads", "leads_equipo", "novedades", "pedidos"];
const LEADS: Permiso[] = ["leads", "leads_equipo"];
const OPERACION: Permiso[] = ["pedidos", "finanzas"];
// Inventario de ShipHero (Boxful): lo consulta todo el equipo que vende o
// atiende pedidos, para no preguntarle a la lider de tienda si hay stock.
const INVENTARIO: Permiso[] = [...CHAT, "finanzas", "marketing"];

export type Regla = { ruta: string; metodo?: string; exige: Exigencia };

/**
 * Reglas por PREFIJO de ruta; gana la mas especifica (la mas larga) y, a igual
 * largo, la que nombra el metodo. Las rutas con [param] se escriben con "*"
 * en ese segmento. Lo que no tiene regla queda CERRADO (solo admin), y un test
 * obliga a escribir la regla de cada ruta nueva.
 */
export const REGLAS: Regla[] = [
  // Paginas
  { ruta: "/login", exige: PUB },
  { ruta: "/", exige: P("panel") },
  { ruta: "/cuenta", exige: SES },
  { ruta: "/admin/leads", exige: P(...LEADS) },
  { ruta: "/admin/incidencias", exige: P("novedades") },
  { ruta: "/admin/finance", exige: P(...OPERACION) },
  { ruta: "/admin/inventario", exige: P(...INVENTARIO) },
  { ruta: "/admin/marketing", exige: P("marketing") },
  { ruta: "/admin/settings", exige: P("config") },
  { ruta: "/admin/upsell", exige: P("upsell") },
  { ruta: "/admin/usuarios", exige: P("usuarios") },

  // Sesion y usuarios
  { ruta: "/api/auth/login", exige: PUB },
  { ruta: "/api/auth/logout", exige: PUB },
  { ruta: "/api/auth/me", exige: SES },
  { ruta: "/api/auth/password", exige: SES },
  { ruta: "/api/users", exige: P("usuarios") },
  // Claves del conector MCP: las crea y las apaga quien administra los accesos.
  { ruta: "/api/mcp-keys", exige: P("usuarios") },
  { ruta: "/api/health/crons", exige: SES },
  { ruta: "/api/inventario", exige: P(...INVENTARIO) },
  // Stock de Drop (El Salvador, sin ShipHero): lo mismo que el inventario.
  { ruta: "/api/drop/stock", exige: P(...INVENTARIO) },
  // Diagnóstico de la conexión con Drop: quien administra conexiones.
  { ruta: "/api/drop/diagnostico", exige: P("config", "usuarios") },
  // Diagnóstico de la lectura de liquidaciones de Boxful: igual que el de Drop.
  { ruta: "/api/boxful/diagnostico", exige: P("config", "usuarios") },
  // Rutas y días de entrega de WYN: los leen pedidos, Novedades y Crear pedido;
  // cargar un Excel nuevo es de configuración.
  { ruta: "/api/wyn", exige: P(...CHAT, "finanzas", "config") },
  { ruta: "/api/wyn/rutas", metodo: "POST", exige: P("config") },

  // Webhooks externos: se autentican con su propia firma
  { ruta: "/api/shopify/webhook", exige: PUB },
  { ruta: "/api/webhooks/cod-core/*", exige: PUB },
  { ruta: "/api/retell/llm", exige: PUB },
  { ruta: "/api/retell/webhook", exige: PUB },
  { ruta: "/api/zadarma/webhook", exige: PUB },
  // Avisos de iComfly (mensaje recibido): firmados con HMAC y la clave de la
  // tienda (ICOMFLY_WEBHOOK_SECRET_*): los verifica la ruta (lib/icomfly-webhook.ts).
  { ruta: "/api/icomfly/webhook", exige: PUB },
  // Firmado con Ed25519 (TELNYX_PUBLIC_KEY): lo verifica la ruta.
  { ruta: "/api/telnyx/webhook", exige: PUB },
  // Conector MCP de solo lectura: se protege con su propia clave (KAIRO_MCP_TOKEN, lib/kairo-mcp.ts).
  { ruta: "/api/mcp", exige: PUB },
  // Make: gasto diario de TikTok Ads, con la clave KAIRO_MAKE_SECRET (lib/tiktok-diario.ts).
  { ruta: "/api/marketing/tiktok-diario", exige: PUB },
  { ruta: "/api/marketing/tiktok-anuncios", exige: PUB },
  // OAuth de Shopify: vuelve desde Shopify sin nuestra cookie de primera parte
  { ruta: "/api/shopify/auth", exige: PUB },

  { ruta: "/api/cron/", exige: { tipo: "cron" } },
  // El middleware exige el secreto específico o un operador autorizado de Italia.
  // La ruta además conserva su comprobación explícita antes de escribir o sincronizar.
  { ruta: "/api/cron/woo-status", exige: { tipo: "cron" } },

  // Panel principal y configuracion
  { ruta: "/api/dashboard", exige: P("panel") },
  { ruta: "/api/calls/trigger", exige: P("panel") },
  { ruta: "/api/agent-settings", exige: P("config") },
  { ruta: "/api/upsell-rules", exige: P("upsell") },
  { ruta: "/api/platform", exige: P("config", "usuarios") },

  // Leads y chat. El tablero (GET /api/leads) y la resincronizacion (POST)
  // son de Leads; Novedades y Gestion de pedidos solo usan el panel de chat
  // (mensajes, adjuntos y enviar).
  { ruta: "/api/leads", exige: P(...LEADS) },
  { ruta: "/api/leads/*/messages", exige: P(...CHAT) },
  { ruta: "/api/leads/*/send", exige: P(...CHAT) },
  { ruta: "/api/leads/media", exige: P(...CHAT) },
  { ruta: "/api/leads/chat-snapshots", exige: P("leads_equipo", "usuarios") },
  { ruta: "/api/leads/productivity", exige: P(...LEADS, "leads_productividad") },
  { ruta: "/api/leads/presence", exige: P(...LEADS) },
  // Interruptor del reparto automatico de leads (Configuracion).
  { ruta: "/api/leads/assignment-settings", exige: P("config", "usuarios") },
  { ruta: "/api/leads/*/disposition", exige: P(...LEADS) },
  { ruta: "/api/leads/*/order", exige: P(...LEADS) },
  { ruta: "/api/leads/*/customer", exige: P(...LEADS) },
  { ruta: "/api/leads/*/carts", exige: P(...LEADS) },
  { ruta: "/api/leads/*/orders", exige: P(...LEADS) },
  { ruta: "/api/leads/*/history", exige: P(...LEADS) },
  // Reserva del lead abierto (una asesora a la vez, maximo 10 minutos).
  { ruta: "/api/leads/*/hold", exige: P(...LEADS) },
  { ruta: "/api/quick-replies", exige: P(...CHAT) },

  // Novedades
  { ruta: "/api/incidents", exige: P("novedades") },

  // Gestion de pedidos / finanzas
  { ruta: "/api/finance", exige: P("finanzas") },
  { ruta: "/api/marketing", exige: P("marketing") },
  // Las dos rutas donde Kairo escribe en Meta: "Pasar a COST CAP" (crea un
  // anuncio) y "Cambiar presupuesto" (el diario de una campaña o conjunto).
  // Ver la vista previa pide Marketing; el POST, ademas, poder editar
  // Marketing: lo comprueba cada ruta (canEditMarketing), como el resto de
  // los cambios de Marketing.
  { ruta: "/api/marketing/cost-cap-move", exige: P("marketing") },
  { ruta: "/api/marketing/budget-change", exige: P("marketing") },
  // Publicador (15/12/2026): la tercera escritura en Meta y la única que crea
  // anuncios nuevos. Toda la ruta (hasta ver la carpeta de Drive) pide su
  // permiso propio; cada ruta comprueba ADEMAS Marketing y la tienda.
  { ruta: "/api/marketing/publicador", exige: P("marketing_publicar") },
  { ruta: "/api/finance/orders", exige: P(...OPERACION) },
  { ruta: "/api/woo/orders", exige: P(...OPERACION) },
  { ruta: "/api/italia", exige: P(...OPERACION) },
  { ruta: "/api/mexico", exige: P(...OPERACION) },
  { ruta: "/api/mexico/preservation", exige: P("config") },
  { ruta: "/api/argentina", exige: P(...OPERACION) },
  // Private extraction worker authenticates with its own server-only secret.
  { ruta: "/api/argentina/backup", exige: PUB },
  { ruta: "/api/italia/finance", exige: P("finanzas") },
  { ruta: "/api/italia/reconciliation", exige: P("finanzas") },
  { ruta: "/api/finance/order-detail", exige: P(...OPERACION) },
  { ruta: "/api/finance/order-upsell", exige: P("pedidos") },
  { ruta: "/api/finance/kpis", exige: P(...OPERACION) },
  // Serie diaria del Panel (inicio): solo lectura, mismo dataset que los KPIs.
  { ruta: "/api/finance/kpis/daily", exige: P(...OPERACION) },
  // Productos del Panel: top del periodo y alertas de stock (solo lectura).
  { ruta: "/api/finance/kpis/products", exige: P(...OPERACION) },
  { ruta: "/api/finance/dispatch-audit", exige: P(...OPERACION) },
  { ruta: "/api/finance/productividad", exige: P(...OPERACION) },
  { ruta: "/api/finance/notes", exige: P(...OPERACION) },
  { ruta: "/api/finance/boxful-files", exige: P(...OPERACION) },
  { ruta: "/api/finance/logistics", exige: P(...OPERACION) },
  // Importar Boxful lo hace logistica desde Pedidos; BORRAR una importacion
  // (y sus filas) no tiene boton y es de finanzas.
  { ruta: "/api/finance/logistics", metodo: "DELETE", exige: P("finanzas") },
  { ruta: "/api/finance/shopify-sync", exige: P(...OPERACION) },
  { ruta: "/api/finance/moovin-sync", exige: P(...OPERACION) },
  { ruta: "/api/finance/forza-sync", exige: P(...OPERACION) },
  { ruta: "/api/finance/wyn-sync", exige: P(...OPERACION) },
  // Prueba de solo lectura: devoluciones de Boxful en ShipHero.
  { ruta: "/api/finance/shiphero-devoluciones", exige: P("config") },
  { ruta: "/api/finance/moovin-tracking", exige: P(...OPERACION) },
  { ruta: "/api/finance/forza-tracking", exige: P(...OPERACION) },
  { ruta: "/api/finance/wyn-tracking", exige: P(...OPERACION) },
  // La lista de asesoras la necesitan el chat y el detalle de pedido;
  // modificarla es de quien administra personal.
  // Planilla quincenal (Gestión › Planilla): salarios, abonos y bitácora.
  { ruta: "/api/finance/planilla", exige: P("finanzas") },
  { ruta: "/api/finance/payroll-staff", metodo: "GET", exige: SES },
  { ruta: "/api/finance/payroll-staff", exige: P("finanzas", "usuarios") },
  { ruta: "/api/icomfly", exige: P(...OPERACION) },

  // Shopify
  { ruta: "/api/shopify", exige: P("config") },
  { ruta: "/api/shopify/orders", exige: P("panel", ...OPERACION) },
  { ruta: "/api/shopify/note-orders", exige: P(...OPERACION) },
  { ruta: "/api/shopify/draft-orders", exige: P("panel", ...LEADS) },
  { ruta: "/api/shopify/checkouts", exige: P("panel", "config") },
  { ruta: "/api/shopify/products", exige: P(...LEADS, ...OPERACION, "upsell") },

  // Telefonia
  { ruta: "/api/zadarma", exige: P("config") },
  { ruta: "/api/zadarma/llamada", exige: P(...LEADS, "pedidos", "novedades") },
  { ruta: "/api/zadarma/webphone", exige: P(...LEADS, ...OPERACION, "novedades") },
  { ruta: "/api/zadarma/last-call", exige: P(...LEADS, ...OPERACION, "novedades") },
  { ruta: "/api/zadarma/extensions", exige: P("finanzas", "usuarios", "config") },
  { ruta: "/api/telefonia", exige: P(...LEADS, ...OPERACION, "novedades", "config") },
  // Cambiar el proveedor de una tienda (Configuración › Telefonía).
  { ruta: "/api/telefonia", metodo: "POST", exige: P("config") },
  { ruta: "/api/telnyx", exige: P("config") },
  { ruta: "/api/telnyx/llamada", exige: P(...LEADS, "pedidos", "novedades") },
  { ruta: "/api/telnyx/token", exige: P(...LEADS, ...OPERACION, "novedades") },
  // Escuchar una grabacion desde el historial del lead, del pedido o de la
  // novedad. La ruta ademas verifica la tienda de la llamada.
  { ruta: "/api/calls/*/recording", exige: P(...LEADS, ...OPERACION, "novedades") },
];

/** Exigencia para lo que no tiene regla: solo quien administra usuarios. */
export const SIN_REGLA: Exigencia = P("usuarios");

/** Archivos estaticos y assets de Next: nunca pasan por los permisos. */
export function esEstatico(pathname: string): boolean {
  return pathname.startsWith("/_next/") || pathname.startsWith("/favicon") || /\.[a-z0-9]+$/i.test(pathname);
}

function coincide(regla: string, pathname: string): boolean {
  if (regla === "/") return pathname === "/";
  const r = regla.split("/");
  const p = pathname.split("/");
  const prefijoDeCarpeta = regla.endsWith("/");
  if (prefijoDeCarpeta) r.pop();
  if (p.length < r.length) return false;
  for (let i = 0; i < r.length; i++) {
    if (r[i] === "*") {
      if (!p[i]) return false;
      continue;
    }
    if (r[i] !== p[i]) return false;
  }
  return true;
}

/** La regla que aplica a `pathname` con `metodo`, o null si no hay ninguna. */
export function reglaDe(pathname: string, metodo = "GET"): Regla | null {
  const m = metodo.toUpperCase();
  let mejor: Regla | null = null;
  let mejorPeso = -1;
  for (const regla of REGLAS) {
    if (regla.metodo && regla.metodo !== m) continue;
    if (!coincide(regla.ruta, pathname)) continue;
    const peso = regla.ruta.length * 2 + (regla.metodo ? 1 : 0);
    if (peso > mejorPeso) {
      mejor = regla;
      mejorPeso = peso;
    }
  }
  return mejor;
}

/** Que exige `pathname` con `metodo`. Ver REGLAS. */
export function exigenciaDe(pathname: string, metodo = "GET"): Exigencia {
  return reglaDe(pathname, metodo)?.exige ?? SIN_REGLA;
}

/** true si alguien con `permisos` cumple la exigencia (sin mirar la sesion). */
export function cumple(exige: Exigencia, permisos: readonly Permiso[]): boolean {
  if (exige.tipo !== "permiso") return true;
  return exige.alguno.some((p) => permisos.includes(p));
}

/** Pantallas, en el orden en que se ofrecen como inicio. */
// El orden decide el inicio (inicioDe): quien tiene el Panel (resumen de la
// tienda) entra ahí; una asesora sin ese permiso entra a Leads.
export const PANTALLAS: Array<{ ruta: string; label: string; exige: Permiso[] }> = [
  { ruta: "/", label: "Panel", exige: ["panel"] },
  { ruta: "/admin/leads", label: "Leads", exige: LEADS },
  { ruta: "/admin/incidencias", label: "Novedades", exige: ["novedades"] },
  { ruta: "/admin/finance", label: "Gestión", exige: OPERACION },
  { ruta: "/admin/marketing", label: "Marketing", exige: ["marketing"] },
  { ruta: "/admin/upsell", label: "Upsells", exige: ["upsell"] },
  { ruta: "/admin/settings", label: "Configuración", exige: ["config"] },
  { ruta: "/admin/usuarios", label: "Usuarios", exige: ["usuarios"] },
  // Al final: es una consulta, nunca la pantalla de inicio (el menú la ordena aparte).
  { ruta: "/admin/inventario", label: "Inventario", exige: INVENTARIO },
];

/** Pantallas que puede abrir alguien con `permisos`. */
export function pantallasDe(permisos: readonly Permiso[]): typeof PANTALLAS {
  return PANTALLAS.filter((s) => s.exige.some((p) => permisos.includes(p)));
}

/** A donde va despues de entrar: la primera pantalla que puede ver. */
export function inicioDe(permisos: readonly Permiso[]): string {
  return pantallasDe(permisos)[0]?.ruta ?? "/cuenta";
}

/** true si `next` es una ruta interna segura para redirigir (no otro sitio). */
export function rutaInternaSegura(next: unknown): next is string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\");
}
