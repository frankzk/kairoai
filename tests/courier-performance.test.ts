import { describe, expect, it } from "vitest";
import {
  buildCourierPerformanceReport,
  isCourierGuideFilter,
  listCourierGuides,
  resolveCourierFamily,
  type TrackableOrderRow,
} from "../lib/finance-orders";

function order(
  orderNumber: number,
  overrides: Partial<TrackableOrderRow> = {}
): TrackableOrderRow {
  const orderName = `#MCRC${orderNumber}`;
  return {
    row_key: `shopify:${orderNumber}`,
    source: "shopify",
    guide_number: "",
    courier: "",
    order_name: orderName,
    customer_name: `Cliente ${orderNumber}`,
    boxful_status: "",
    internal_status: "matched",
    match_status: "matched",
    cod_amount: 19_900,
    shopify_order_name: orderName,
    shopify_order_number: orderNumber,
    shopify_financial_status: "pending",
    shopify_fulfillment_status: "fulfilled",
    shopify_cancelled_at: null,
    shopify_created_at: "2026-07-10T12:00:00Z",
    package_items: [],
    ...overrides,
  };
}

function windowFor(start: string, end: string, rangeLabel: string) {
  return {
    curStart: Date.parse(start),
    curEnd: Date.parse(end),
    rangeLabel,
  };
}

describe("courier performance report", () => {
  it("compares the July Shopify cohort without duplicating matched logistics rows", () => {
    const rows: TrackableOrderRow[] = [
      order(101),
      order(101, {
        row_key: "boxful:101",
        source: "boxful",
        guide_number: "MLCR000000101SD",
        courier: "WYN Logistics",
        wyn_group: "delivered",
      }),
      order(102, {
        guide_number: "MLCR000000102SD",
        courier: "MailAmericas CR Next Day",
        wyn_group: "returned",
      }),
      order(103, {
        guide_number: "2533103",
        courier: "Moovin",
        moovin_group: "delivered",
      }),
      order(104, {
        guide_number: "2533104",
        courier: "Moovin",
        moovin_group: "in_progress",
      }),
      order(105),
      order(106, {
        guide_number: "GUIA-EXTERNA-106",
        courier: "Transportadora nueva",
      }),
      order(107, {
        shopify_created_at: "2026-08-01T00:00:00Z",
        guide_number: "2533107",
        courier: "Moovin",
        moovin_group: "delivered",
      }),
    ];

    const report = buildCourierPerformanceReport(
      rows,
      new Map(),
      windowFor("2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z", "Mes actual")
    );
    const wyn = report.rows.find((row) => row.id === "wyn");
    const moovin = report.rows.find((row) => row.id === "moovin");

    expect(report.periodLabel).toBe("Mes actual");
    expect(report.totalShopifyOrders).toBe(6);
    expect(report.withGuide).toBe(5);
    // Una paqueteria que no conocemos ya NO se descarta: entra con su propio
    // nombre. unassignedGuides queda solo para filas sin courier.
    expect(report.unassignedGuides).toBe(0);
    const nueva = report.rows.find((row) => row.label === "Transportadora nueva");
    expect(nueva?.dispatched).toBe(1);

    expect(wyn).toMatchObject({
      dispatched: 2,
      delivered: 1,
      notDelivered: 1,
      deliveryRate: 50,
    });
    expect(wyn?.statusCounts.delivered).toBe(1);
    expect(wyn?.statusCounts.not_delivered).toBe(1);

    expect(moovin).toMatchObject({
      dispatched: 2,
      delivered: 1,
      notDelivered: 0,
      deliveryRate: 50,
    });
    expect(moovin?.statusCounts.delivered).toBe(1);
    expect(moovin?.statusCounts.en_route).toBe(1);
  });

  it("does not turn unmatched courier rows into new Shopify orders", () => {
    const unmatched = order(999, {
      row_key: "boxful:unmatched",
      source: "boxful",
      guide_number: "MLCR000000999SD",
      courier: "WYN",
      shopify_order_name: "",
      shopify_order_number: null,
      wyn_group: "delivered",
    });

    const report = buildCourierPerformanceReport(
      [unmatched],
      new Map(),
      windowFor("2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z", "Mes actual")
    );

    expect(report.totalShopifyOrders).toBe(0);
    expect(report.withGuide).toBe(0);
    expect(report.rows.every((row) => row.dispatched === 0)).toBe(true);
  });

  it("uses the selected KPI window instead of the whole calendar month", () => {
    const report = buildCourierPerformanceReport(
      [
        order(201, {
          shopify_created_at: "2026-07-10T12:00:00Z",
          guide_number: "2533201",
          courier: "Moovin",
          moovin_group: "delivered",
        }),
        order(202, {
          shopify_created_at: "2026-07-11T12:00:00Z",
          guide_number: "2533202",
          courier: "Moovin",
          moovin_group: "delivered",
        }),
      ],
      new Map(),
      windowFor("2026-07-10T00:00:00Z", "2026-07-11T00:00:00Z", "Hoy")
    );

    expect(report.periodLabel).toBe("Hoy");
    expect(report.totalShopifyOrders).toBe(1);
    expect(report.rows.find((row) => row.id === "moovin")?.dispatched).toBe(1);
  });

  it("supports the full-history KPI window", () => {
    const report = buildCourierPerformanceReport(
      [
        order(301, { shopify_created_at: "2026-01-10T12:00:00Z" }),
        order(302, { shopify_created_at: "2026-07-10T12:00:00Z" }),
      ],
      new Map(),
      windowFor("2020-01-01T00:00:00Z", "2030-01-01T00:00:00Z", "Todo el histórico")
    );

    expect(report.periodLabel).toBe("Todo el histórico");
    expect(report.totalShopifyOrders).toBe(2);
  });
});

describe("resolveCourierFamily", () => {
  it("agrupa las variantes de servicio de un mismo transportista", () => {
    expect(resolveCourierFamily("Forza", "X1")?.id).toBe("forza");
    expect(resolveCourierFamily("Forza Same Day", "X2")?.id).toBe("forza");
    expect(resolveCourierFamily("FORZA express", "X3")?.id).toBe("forza");
  });

  it("detecta WYN por el prefijo de guia aunque el texto diga MailAmericas", () => {
    expect(resolveCourierFamily("MailAmericas CR Next Day", "MLCR000000101SD")).toMatchObject({
      id: "wyn",
      label: "WYN / MailAmericas",
    });
  });

  it("conserva el nombre de una paqueteria desconocida en vez de descartarla", () => {
    expect(resolveCourierFamily("Multilogic", "G1")).toMatchObject({
      id: "multilogic",
      label: "Multilogic",
    });
    // Mismo courier escrito con espacios de mas cae en el mismo grupo.
    expect(resolveCourierFamily("Cargo   Expreso", "G2")?.id).toBe(
      resolveCourierFamily("Cargo Expreso", "G3")?.id
    );
  });

  it("devuelve null solo si la fila no dice quien la movio", () => {
    expect(resolveCourierFamily("", "G1")).toBeNull();
    expect(resolveCourierFamily(undefined, "G1")).toBeNull();
    expect(resolveCourierFamily("   ", "G1")).toBeNull();
  });
});

describe("guías detrás de una cifra del reporte", () => {
  const rows: TrackableOrderRow[] = [
    order(201),
    // La fila de Boxful del mismo pedido lo enriquece: cuenta una sola vez.
    order(201, {
      row_key: "boxful:201",
      source: "boxful",
      guide_number: "MLCR000000201SD",
      courier: "WYN Logistics",
      wyn_group: "delivered",
      courier_last_at: "2026-07-12T15:00:00Z",
    }),
    order(202, {
      guide_number: "MLCR000000202SD",
      courier: "MailAmericas CR Next Day",
      wyn_group: "in_progress",
      wyn_phase: "en_route",
      shopify_created_at: "2026-07-09T12:00:00Z",
      courier_last_at: "2026-07-11T09:00:00Z",
    }),
    order(203, {
      guide_number: "MLCR000000203SD",
      courier: "WYN Logistics",
      wyn_group: "in_progress",
      wyn_phase: "en_route",
      shopify_created_at: "2026-07-08T12:00:00Z",
    }),
    order(204, { guide_number: "2533204", courier: "Moovin", moovin_group: "in_progress" }),
    order(205), // sin guía: no está en ninguna lista
    // Fuera del periodo.
    order(206, {
      guide_number: "MLCR000000206SD",
      courier: "WYN Logistics",
      wyn_group: "in_progress",
      wyn_phase: "en_route",
      shopify_created_at: "2026-08-02T12:00:00Z",
    }),
  ];
  const july = windowFor("2026-07-01T06:00:00Z", "2026-08-01T06:00:00Z", "Julio");
  const traces = new Map();

  it("cada lista mide exactamente lo que dice su cifra", () => {
    const report = buildCourierPerformanceReport(rows, traces, july);
    for (const row of report.rows) {
      expect(listCourierGuides(rows, traces, july, row.id, "dispatched").guides).toHaveLength(row.dispatched);
      for (const [status, count] of Object.entries(row.statusCounts))
        expect(listCourierGuides(rows, traces, july, row.id, status as never).guides).toHaveLength(count);
    }
    expect(report.rows.find((r) => r.id === "wyn")?.dispatched).toBe(3);
  });

  it("da guía, pedido, estado y fechas, las más antiguas primero, sin datos del cliente", () => {
    const enRuta = listCourierGuides(rows, traces, july, "wyn", "en_route");
    expect(enRuta.label).toBe("WYN / MailAmericas");
    expect(enRuta.guides).toEqual([
      { guide: "MLCR000000203SD", order: "#MCRC203", status: "en_route", createdAt: "2026-07-08T12:00:00Z", lastMovementAt: null },
      {
        guide: "MLCR000000202SD",
        order: "#MCRC202",
        status: "en_route",
        createdAt: "2026-07-09T12:00:00Z",
        lastMovementAt: "2026-07-11T09:00:00Z",
      },
    ]);
    expect(JSON.stringify(enRuta)).not.toMatch(/Cliente|phone|cod_amount/);
    // "Despachados" trae todos los de la paquetería, cada uno con su estado.
    const todos = listCourierGuides(rows, traces, july, "wyn", "dispatched").guides;
    expect(todos.map((g) => [g.order, g.status])).toEqual([
      ["#MCRC203", "en_route"],
      ["#MCRC202", "en_route"],
      ["#MCRC201", "delivered"],
    ]);
  });

  it("no mezcla paqueterías ni periodos", () => {
    expect(listCourierGuides(rows, traces, july, "moovin", "dispatched").guides.map((g) => g.guide)).toEqual(["2533204"]);
    expect(listCourierGuides(rows, traces, july, "wyn", "not_delivered").guides).toEqual([]);
    expect(listCourierGuides(rows, traces, july, "forza", "dispatched")).toEqual({ label: null, guides: [] });
    const agosto = windowFor("2026-08-01T06:00:00Z", "2026-09-01T06:00:00Z", "Agosto");
    expect(listCourierGuides(rows, traces, agosto, "wyn", "dispatched").guides.map((g) => g.guide)).toEqual(["MLCR000000206SD"]);
  });

  it("solo acepta un estado de Kairo o «dispatched»", () => {
    for (const ok of ["dispatched", "en_route", "delivered", "not_delivered", "incident_solvable", "pending"])
      expect(isCourierGuideFilter(ok)).toBe(true);
    for (const bad of ["all", "", null, undefined, "entregados", 3]) expect(isCourierGuideFilter(bad)).toBe(false);
  });
});
