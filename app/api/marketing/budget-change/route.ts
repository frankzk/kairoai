// Marketing › Publicidad › "Cambiar presupuesto" (28/11/2026): cambia en Meta
// el presupuesto DIARIO de una campaña (CBO) o de un conjunto de anuncios
// (ABO). Es una de las DOS rutas de Kairo que escriben en Meta (la otra es
// app/api/marketing/cost-cap-move/route.ts): solo toca `daily_budget` de algo
// que ya existe; nunca presupuestos totales, pujas, estados ni nombres, nunca
// crea ni borra nada, y nada es automático (sin cron: solo con el botón y su
// confirmación).
//
//   GET  ?store=mireva-cr|mireva-hn|mireva-sv&account=<cuenta>&level=campaign|adset&id=<id>
//        → vista previa leída en vivo de Meta: dónde está el presupuesto
//          (`target`: la campaña en CBO, el conjunto en ABO), el diario
//          actual en centavos, la moneda y el mínimo de la cuenta, los topes,
//          si el token tiene ads_management y `blocked` con el motivo cuando
//          no se puede (presupuesto total, en los conjuntos, otra moneda…).
//   POST ?store=…  { store, account, level, id, targetLevel, targetId,
//                    current, budget, confirmLarge?, note? }
//        `current` y `budget` en centavos (enteros). Vuelve a leer todo en el
//        servidor; si el presupuesto en Meta ya no es `current`, no escribe
//        (409, kind "stale"). Aplica los topes, reserva en el registro de
//        cambios, escribe `daily_budget` y deja la línea del historial.
//
// Leer pide el permiso de Marketing; escribir, además, poder editar Marketing
// (igual que «Registrar cambio» y "Pasar a COST CAP"). La respuesta nunca
// lleva el token ni el mensaje de error de Meta. La lógica está en
// lib/marketing-budget-change.ts (pura) y lib/marketing-budget-change-server.ts.
import { NextRequest } from "next/server";
import {
  canEditMarketing,
  marketingAccess,
  marketingAuthor,
  marketingReply,
  readJsonBody,
} from "@/lib/marketing-access";
import {
  cleanBudgetNote,
  BUDGET_NOTE_MAX,
  type BudgetLevel,
} from "@/lib/marketing-budget-change";
import {
  applyBudgetChange,
  BudgetReadError,
  dbBudgetLedger,
  previewBudgetChange,
} from "@/lib/marketing-budget-change-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Los ids van dentro de la consulta a Meta y en la ruta del POST: solo dígitos. */
const id = (value: unknown): string | null => {
  const text =
    typeof value === "string" ? value.trim().replace(/^act_/, "") : "";
  return /^\d{1,30}$/.test(text) ? text : null;
};
const level = (value: unknown): BudgetLevel | null =>
  value === "campaign" || value === "adset" ? value : null;
/** Centavos: entero positivo (número o texto de dígitos). */
const minor = (value: unknown): number | null => {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d{1,12}$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(n) && n > 0 && n < 1e12 ? n : null;
};

const failure = (error: unknown) =>
  error instanceof BudgetReadError
    ? marketingReply({ error: error.reason }, error.status)
    : marketingReply(
        { error: "No se pudo consultar Meta. Vuelve a intentarlo." },
        502,
      );

export async function GET(req: NextRequest) {
  const allowed = marketingAccess(req);
  if (!allowed)
    return marketingReply(
      { error: "Se requiere Marketing y acceso a la tienda elegida." },
      403,
    );
  const params = req.nextUrl.searchParams;
  const account = id(params.get("account")),
    entity = id(params.get("id")),
    kind = level(params.get("level"));
  if (!account || !entity || !kind)
    return marketingReply(
      {
        error:
          "account e id deben ser ids numéricos y level, campaign o adset.",
      },
      400,
    );
  try {
    return marketingReply(
      await previewBudgetChange(
        { account, level: kind, id: entity },
        { store: allowed.store.code },
      ),
    );
  } catch (error) {
    return failure(error);
  }
}

export async function POST(req: NextRequest) {
  const allowed = marketingAccess(req);
  if (!canEditMarketing(allowed))
    return marketingReply(
      { error: "No tienes permiso para modificar Marketing." },
      403,
    );
  const read = await readJsonBody(req, 2048);
  if ("error" in read) return read.error;
  const body = read.body;
  if (body.store !== undefined && body.store !== allowed.store.code)
    return marketingReply({ error: "Tienda no autorizada." }, 400);
  const account = id(body.account),
    entity = id(body.id),
    kind = level(body.level),
    targetId = id(body.targetId),
    targetLevel = level(body.targetLevel);
  if (!account || !entity || !kind || !targetId || !targetLevel)
    return marketingReply(
      {
        error:
          "account, id y targetId deben ser ids numéricos; level y targetLevel, campaign o adset.",
      },
      400,
    );
  const current = minor(body.current),
    budget = minor(body.budget);
  if (current == null || budget == null)
    return marketingReply(
      {
        error:
          "current y budget deben ser montos en centavos (enteros mayores a 0).",
      },
      400,
    );
  if (body.confirmLarge !== undefined && typeof body.confirmLarge !== "boolean")
    return marketingReply({ error: "confirmLarge debe ser true o false." }, 400);
  if (
    body.note !== undefined &&
    (typeof body.note !== "string" || body.note.length > BUDGET_NOTE_MAX * 2)
  )
    return marketingReply(
      { error: `La nota debe ser texto de hasta ${BUDGET_NOTE_MAX} caracteres.` },
      400,
    );
  try {
    const outcome = await applyBudgetChange(
      {
        account,
        level: kind,
        id: entity,
        targetLevel,
        targetId,
        currentMinor: current,
        nextMinor: budget,
        confirmLarge: body.confirmLarge === true,
        note: cleanBudgetNote(body.note),
      },
      {
        store: allowed.store.code,
        ledger: dbBudgetLedger(allowed.store.id, marketingAuthor(allowed.actor)),
      },
    );
    if (!outcome.ok)
      return marketingReply(
        {
          error: outcome.reason,
          ...(outcome.kind ? { kind: outcome.kind } : {}),
        },
        outcome.status,
      );
    return marketingReply({
      changed: true,
      target: outcome.target,
      via: outcome.via,
      account: outcome.account,
      previous: outcome.previousMinor,
      budget: outcome.budgetMinor,
      confirmed: outcome.confirmed,
      change: outcome.change,
      ...(outcome.change
        ? {}
        : {
            warning:
              "El presupuesto se cambió en Meta, pero no se pudo anotar en el historial de cambios.",
          }),
    });
  } catch (error) {
    return failure(error);
  }
}
