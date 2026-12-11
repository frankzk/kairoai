import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  loadLeadSnapshots: vi.fn(),
  loadLeadSnapshotsForPhones: vi.fn(),
  upsertLeads: vi.fn(async (_rows: Array<Record<string, unknown>>) => undefined),
  setSyncCursor: vi.fn(async () => undefined),
  getSyncCursor: vi.fn(),
  listLeads: vi.fn(),
  markLeadWonAuto: vi.fn(),
}));
const chat = vi.hoisted(() => ({ listConversations: vi.fn(), fetchConversationTranscript: vi.fn() }));
vi.mock("@/lib/leads", () => db);
vi.mock("@/lib/icomfly-chat", () => chat);
vi.mock("@/lib/icomfly", () => ({
  resolveIcomflyStoreContext: () => ({ store: { id: 1, code: "mireva-cr" }, externalStoreId: 11 }),
}));

import { runLeadsSync } from "@/lib/leads-sync";

const conv = (id: string, phone: string) => ({
  id,
  contactId: null,
  phone,
  displayName: `Cliente ${id}`,
  platform: "whatsapp",
  status: "open",
  assignedTo: null,
  lastMessageText: "Hola, me interesa",
  lastMessageAt: "2026-12-11T20:32:39.000Z",
  lastMessageSender: "contact",
  unreadCount: 1,
  priority: "",
  chatbotDisabled: false,
  abandonedCartId: null,
  abandonedCartCount: 0,
  labels: [],
  createdAt: "2026-12-11T20:32:39.000Z",
  lastReopenAt: null,
  waPhoneNumberId: null,
  raw: {},
});

const snapshot = { category: "warm", status: "nuevo", statusSource: "auto", hasOrder: false, hasCartSignal: false };

beforeEach(() => {
  vi.clearAllMocks();
  chat.listConversations.mockResolvedValue({
    conversations: [conv("a", "+506 6413-2808"), conv("b", "+506 8888-1111")],
    page: 1,
    hasMore: true,
    total: null,
  });
});

describe("pasada rápida de leads (aviso de iComfly)", () => {
  it("lee una sola página, solo el estado de esos teléfonos, y cuenta los nuevos", async () => {
    db.loadLeadSnapshotsForPhones.mockResolvedValue({
      snapshots: new Map([["50688881111", snapshot]]),
      filas: new Map([["50688881111", { phone: "50688881111", last_message_text: "otro mensaje" }]]),
    });
    const r = await runLeadsSync({ store: "mireva-cr", maxPages: 1, rapido: true });

    expect(chat.listConversations).toHaveBeenCalledTimes(1);
    expect(db.loadLeadSnapshots).not.toHaveBeenCalled();
    expect(db.loadLeadSnapshotsForPhones).toHaveBeenCalledWith(1, ["50664132808", "50688881111"]);
    expect(r.leads_written).toBe(2);
    expect(r.leads_new).toBe(1);
    const filas = db.upsertLeads.mock.calls[0][0];
    expect(filas.map((f) => f.phone)).toEqual(["50664132808", "50688881111"]);
    // La marca del cron es su señal de vida: la pasada rápida no la mueve.
    expect(db.setSyncCursor).not.toHaveBeenCalled();
  });

  it("no reescribe los leads que están igual que en la base", async () => {
    db.loadLeadSnapshotsForPhones.mockResolvedValue({ snapshots: new Map(), filas: new Map() });
    await runLeadsSync({ store: "mireva-cr", maxPages: 1, rapido: true });
    const escritas = db.upsertLeads.mock.calls[0][0];
    expect(escritas).toHaveLength(2);

    // Segunda pasada: la base ya tiene exactamente esas filas (las fechas vuelven con otro formato).
    vi.clearAllMocks();
    const enBase: Array<Record<string, unknown>> = escritas.map((f) => ({
      ...f,
      id: 1,
      updated_at: "2026-12-11T20:36:00+00:00",
      shopify_order_name: "#MCRC1",
      last_interaction_at: "2026-12-11T20:32:39+00:00",
      first_seen_at: "2026-12-11T20:32:39+00:00",
    }));
    db.loadLeadSnapshotsForPhones.mockResolvedValue({
      snapshots: new Map(enBase.map((f) => [String(f.phone), { ...snapshot, category: f.category, status: f.status }])),
      filas: new Map(enBase.map((f) => [String(f.phone), f])),
    });
    const r = await runLeadsSync({ store: "mireva-cr", maxPages: 1, rapido: true });
    expect(db.upsertLeads.mock.calls[0][0]).toEqual([]);
    expect(r.leads_written).toBe(0);
    expect(r.leads_new).toBe(0);
  });

  it("el cron de siempre sigue cargando todo y moviendo su marca", async () => {
    db.loadLeadSnapshots.mockResolvedValue(new Map());
    chat.listConversations.mockResolvedValue({ conversations: [conv("a", "+506 6413-2808")], page: 1, hasMore: false, total: null });
    const r = await runLeadsSync({ store: "mireva-cr" });
    expect(db.loadLeadSnapshots).toHaveBeenCalledWith(1);
    expect(db.loadLeadSnapshotsForPhones).not.toHaveBeenCalled();
    expect(db.setSyncCursor).toHaveBeenCalledTimes(1);
    expect(r.leads_new).toBe(1);
  });
});
