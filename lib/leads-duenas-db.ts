// Lectura del historial de dueñas de un lead (reglas en lib/leads-duenas.ts).
import { getDB } from "./db";
import { faltaMigracionReparto } from "./leads-assignment-server";
import { tenenciasDeLead, type GestionDeLead, type PersonaKairo, type TenenciaLead, type Traspaso } from "./leads-duenas";

const MAX_TRASPASOS = 100;

export async function readLeadOwners(
  storeId: number,
  leadId: number,
  gestiones: readonly GestionDeLead[]
): Promise<TenenciaLead[]> {
  const db = getDB();
  const [lead, historial] = await Promise.all([
    db.from("leads").select("claimed_by,claimed_at").eq("store_id", storeId).eq("id", leadId).maybeSingle(),
    db
      .from("lead_owner_history")
      .select("from_user,from_since,to_user,motivo,changed_at")
      .eq("store_id", storeId)
      .eq("lead_id", leadId)
      .order("changed_at", { ascending: false })
      .limit(MAX_TRASPASOS),
  ]);
  if (lead.error) throw new Error(`readLeadOwners: ${lead.error.message}`);
  // Sin la migración 20261226120000 se muestra al menos quién lo tiene ahora.
  if (historial.error && !faltaMigracionReparto(historial.error)) {
    throw new Error(`readLeadOwners: ${historial.error.message}`);
  }
  const actual = (lead.data ?? { claimed_by: null, claimed_at: null }) as {
    claimed_by: number | null;
    claimed_at: string | null;
  };
  const traspasos = (historial.data ?? []) as Traspaso[];

  const ids = Array.from(
    new Set([actual.claimed_by, ...traspasos.flatMap((t) => [t.from_user, t.to_user])].filter((v): v is number => v != null))
  );
  if (!ids.length) return [];
  const personas = await db.from("kairo_users").select("id,nombre,staff_id").in("id", ids);
  if (personas.error) throw new Error(`readLeadOwners: ${personas.error.message}`);

  return tenenciasDeLead({ traspasos, actual, gestiones, personas: (personas.data ?? []) as PersonaKairo[] });
}
