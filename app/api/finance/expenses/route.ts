import { NextRequest, NextResponse } from "next/server";
import { toFriendlyErrorMessage } from "@/lib/api-errors";
import {
  createExpense,
  deleteExpense,
  getExpenseType,
  listExpenses,
  updateExpense,
  type ExpenseType,
} from "@/lib/finance";
import { getRequiredStoreFromBody, getRequiredStoreFromSearchParams } from "@/lib/stores";
import { gastosQueVienenDeAbonos } from "@/lib/planilla-db";
import { MENSAJE_GASTO_DE_ABONO, MENSAJE_PAGO_ANTERIOR, MENSAJE_PLANILLA_SOLO_EN_PLANILLA } from "@/lib/planilla-cierre";

export const runtime = "nodejs";
export const maxDuration = 30;

const TYPES = new Set(["ads", "payroll", "misc"]);

export async function GET(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return missingStoreResponse();
  const rawType = req.nextUrl.searchParams.get("type");
  const type = rawType && TYPES.has(rawType) ? (rawType as ExpenseType) : undefined;

  try {
    const expenses = await listExpenses(type, store.id);
    // Los gastos de planilla que vienen de un abono quedan de solo lectura en Gastos.
    const deAbonos = await gastosQueVienenDeAbonos(
      expenses.filter((e) => e.type === "payroll").map((e) => e.id)
    ).catch(() => new Set<number>());
    return NextResponse.json({
      expenses: expenses.map((e) => (deAbonos.has(e.id) ? { ...e, from_payroll: true } : e)),
    });
  } catch (err) {
    const message = toFriendlyErrorMessage(err, "Error al leer gastos");
    return NextResponse.json({ expenses: [], error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const store = getRequiredStoreFromBody(body);
  if (!store) return missingStoreResponse();
  if (!body?.type || !TYPES.has(body.type)) {
    return NextResponse.json({ error: "Tipo de gasto invalido" }, { status: 400 });
  }
  if (body.type === "payroll") {
    return NextResponse.json({ error: MENSAJE_PLANILLA_SOLO_EN_PLANILLA }, { status: 409 });
  }

  try {
    const expense = await createExpense(
      {
        type: body.type,
        expense_date: body.expense_date || new Date().toISOString().slice(0, 10),
        month: body.month || "",
        platform: body.platform || "",
        category: body.category || "",
        description: body.description || "",
        amount: Number(body.amount ?? 0),
        currency: body.currency || "CRC",
        notes: body.notes || "",
      },
      store.id
    );
    return NextResponse.json({ expense }, { status: 201 });
  } catch (err) {
    const message = toFriendlyErrorMessage(err, "Error al guardar gasto");
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const store = getRequiredStoreFromBody(body);
  if (!store) return missingStoreResponse();
  if (!body?.id) return NextResponse.json({ error: "id requerido" }, { status: 400 });

  try {
    const { id, store: _store, from_payroll: _fromPayroll, ...updates } = body;
    if ((await gastosQueVienenDeAbonos([Number(id)])).has(Number(id))) {
      return NextResponse.json({ error: MENSAJE_GASTO_DE_ABONO }, { status: 409 });
    }
    // La planilla vive solo en su pestaña (20/12/2026): un pago antiguo cargado
    // a mano queda fijo, y ningún otro gasto puede pasar a ser de planilla.
    if ((await getExpenseType(Number(id), store.id)) === "payroll") {
      return NextResponse.json({ error: MENSAJE_PAGO_ANTERIOR }, { status: 409 });
    }
    if (updates.type === "payroll") {
      return NextResponse.json({ error: MENSAJE_PLANILLA_SOLO_EN_PLANILLA }, { status: 409 });
    }
    await updateExpense(Number(id), updates, store.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = toFriendlyErrorMessage(err, "Error al actualizar gasto");
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const store = getRequiredStoreFromSearchParams(req.nextUrl.searchParams);
  if (!store) return missingStoreResponse();
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!id) return NextResponse.json({ error: "id requerido" }, { status: 400 });

  try {
    if ((await gastosQueVienenDeAbonos([id])).has(id)) {
      return NextResponse.json({ error: MENSAJE_GASTO_DE_ABONO }, { status: 409 });
    }
    if ((await getExpenseType(id, store.id)) === "payroll") {
      return NextResponse.json({ error: MENSAJE_PAGO_ANTERIOR }, { status: 409 });
    }
    await deleteExpense(id, store.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = toFriendlyErrorMessage(err, "Error al eliminar gasto");
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function missingStoreResponse() {
  return NextResponse.json(
    { error: "store requerido: usa mireva-cr, mireva-hn o mireva-sv" },
    { status: 400 }
  );
}
