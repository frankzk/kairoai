# Kairo AI Webapp Context

Last updated: 2026-06-15

> See "Session 2026-06-13 additions" near the end for the latest architecture
> and finance/logistics features, plus the list of pending Supabase migrations.

## Purpose

Kairo AI is an internal operations webapp for COD e-commerce in LATAM, currently supporting Mireva Costa Rica and being extended for Mireva Honduras. It combines Shopify order data, voice-agent call outcomes, logistics settlement files, and business expenses so the team can understand:

- which COD orders were delivered
- which orders were not delivered or returned
- which orders were annulled before dispatch because the customer was not confirmed
- how much cash is expected from logistics settlements
- urgent profitability after product costs, advertising spend, payroll, and miscellaneous expenses

This document is the onboarding source for future devs and dev agents. Keep it updated whenever architecture, data model, workflows, integrations, or business logic changes.

## Current Stack

- Framework: Next.js 14 App Router
- UI: React, Tailwind CSS, local shadcn-style components
- Hosting: Vercel
- Repository: `frankzk/kairoai`
- Production URL: `https://kairoai-pearl.vercel.app`
- Main production branch: `main`
- Data/integrations:
  - Shopify Admin API
  - Retell AI
  - ElevenLabs
  - Google Gemini
  - Supabase
  - Zadarma (centralita virtual: las asesoras llaman desde el navegador)
  - Telnyx (reemplazo de Zadarma desde noviembre 2026, detras de TELEFONIA=telnyx)

## Multi-store Platform Architecture

The app is being evolved without rewriting the working Costa Rica operation.
Finance, dispatch, incidents, and courier data remain `store_id` scoped. The
new platform registry in `supabase/migrations/0019_platform_registry.sql` adds
the onboarding primitives needed for 8+ stores:

- `stores` remains the tenant dimension and now carries timezone, locale,
  historical Shopify lower bound, default courier, and metadata.
- `store_integrations` stores provider configuration per store using env-var
  references only; secret values stay in Vercel/environment variables.
- `courier_accounts` defines which couriers are active per store and whether
  they support API tracking, file import, or both.
- `courier_file_profiles` stores XLSX/CSV mapping profiles so unknown couriers
  can be onboarded by file format before a custom API adapter exists.
- `user_profiles` and `user_store_roles` are the RBAC foundation for Supabase
  Auth. Until the auth migration is complete, the existing admin password is a
  compatibility bridge.
- `courier_shipments` and `courier_tracking_events` are the generic future
  cache for courier status. Existing Moovin/Forza tables stay in place while the
  adapter migration is staged.

Important rule: new store-aware APIs should require an explicit `store`. Legacy
routes may keep compatibility defaults only while they are being migrated.

## Auth

A simple admin login is active in production.

Files:

- `app/login/page.tsx`
- `app/api/auth/login/route.ts`
- `app/api/auth/logout/route.ts`
- `lib/auth.ts`
- `middleware.ts`

Environment variables:

- `ADMIN_PASSWORD`: password used to access the admin panel.
- `AUTH_SECRET`: random secret used to sign the HTTP-only session cookie.

Session details:

- Cookie name: `kairo_session`
- Cookie is HTTP-only.
- Middleware protects the dashboard, admin pages, and internal APIs.
- External webhooks remain public:
  - `/api/shopify/webhook`
  - `/api/retell/webhook`
  - `/api/retell/llm`
  - `/api/cron/retries`

## Existing Product Areas

### Marketing Mireva Costa Rica (2026-10-28)

`/admin/marketing` agrega resumen mensual, cohortes semanales, campañas, productos y disponibilidad de fuentes para `mireva-cr`. Reutiliza el dataset de Gestión y los gastos publicitarios manuales. Los conectores están implementados en lectura; Meta está configurado y verificado localmente, mientras TikTok y ShipHero siguen pendientes de configurar y validar; los reportes publicitarios conservan moneda/calendario nativos y no se suman al gasto manual. El stock actual se cruza por SKU único. Exige `finanzas` y acceso a la tienda en ambas API. Los importes operativos son CRC, las fechas usan Costa Rica y los gastos en otra moneda bloquean los ratios. Ver `docs/marketing-mireva-cr.md` para definiciones, límites del saldo parcial y variables de integración.

El alcance de Meta para Costa Rica incluye las cinco cuentas confirmadas por el dueño (DC003 y CR2, CR3, CR4, CR5). Los IDs, la app, la versión Graph y el token están configurados localmente. La verificación final del 29/10/2026 confirmó HTTP 200 en cuentas e Insights para las cinco, y `ads_read`/`ads_management` concedidos. Se leyeron 42 campañas de octubre; todas las cuentas usan USD y `America/Costa_Rica`. El lector local está operativo, conservando el gasto USD aparte de la operación CRC. No se pidió ni guardó el secreto de la app. No se ha aplicado esta configuración a producción.

### Dashboard

Main file: `app/page.tsx`

Current dashboard includes:

- stats cards
- recent calls
- Shopify orders tab
- carts/draft orders tab
- agent status
- links to upsell and settings admin pages
- logout action

### Upsell Admin

Main file: `app/admin/upsell/page.tsx`

Purpose:

- define product-to-product upsell rules
- select products from Shopify
- set upsell SKU, name, price, pitch, and tier

### Agent Settings

Main file: `app/admin/settings/page.tsx`

Purpose:

- configure retry behavior
- configure abandoned cart agent settings

### Gestion financiera MVP

Main file: `app/admin/finance/page.tsx`

Status: implemented locally.

Multi-store rule:

- The finance module is multi-store through `stores` / `store_id`.
- Current configured stores:
  - `mireva-cr` (`store_id = 1`, currency `CRC`, logistics provider `Moovin`)
  - `mireva-hn` (`store_id = 2`, currency `HNL`, logistics provider `Forza`)
  - `mireva-sv` (`store_id = 6`, currency `USD`, logistics provider `Forza`, orders uploaded to Drop / app.soydrop.com; Kairo reads Drop read-only, see "Drop (El Salvador)" below). No Shopify (`sinShopify`) and no ShipHero. It is off (`requiereActivacion`) until `ICOMFLY_SV_STORE_ID` (3988) and its own iComfly key (`ICOMFLY_SV_TOKEN` or `ICOMFLY_SV_EMAIL` + `ICOMFLY_SV_PASSWORD`; never the shared `ICOMFLY_TOKEN`) are set: crons skip it (`tiendasActivas`, `listConfiguredIcomflyStoreContexts`) and the selector only offers it to people who have it assigned. Needs migration `20261201120000_tienda_mireva_sv.sql`.
- Drop (El Salvador, 2026-12-02): iComfly uploads SV orders to Drop (with the same API key) and Drop ships them with Forza (guides `FD…`). Kairo reads the official Drop Integrations API (`https://api.soydrop.com/integrations/v1`, HMAC-signed GETs only; never POST/PATCH) with `DROP_SV_KEY_ID` / `DROP_SV_SECRET` (optional `DROP_SV_API_URL`). Per store via `DROP_ENV_PREFIX` in `lib/drop.ts` (Honduras would be `DROP_HN_*`); without the vars the store is skipped silently.
  - `lib/drop.ts`: signer (canonical string, signature), client with timeout and pagination, normalizers, `itemsDeDrop`. `lib/drop-pedidos.ts` (client-safe): status mapping (`dropStatusGroup` → Forza-like groups; unknown statuses = in progress), matching (guide `shipment_number` = iComfly `tracking_number`, else `external_order_id` = iComfly id or order number) and `aplicarDropAFilas`. `lib/drop-db.ts`: reads of `drop_orders` (fail-soft) and the cron sync.
  - Cron `/api/cron/drop` every 15 min (`:14/:29/:44/:59`): `GET /orders?updatedSince=` (first run 45 days, ≤ 10 pages of 100 per run, resumes from `drop_sync_state`). Without migration `20261202120000_drop_orders.sql` it answers ok with `pendiente`. No webhook receiver: Drop's single webhook URL belongs to iComfly.
  - Status: Drop only decides when Forza has not closed the order (`getEffectiveTrackingStatus`, in `lib/finance-orders.ts` and the copy in `app/admin/finance/page.tsx`). Gestión (table + drawer), Novedades (detail) and the customer history show "Drop: estado · DRP-… · rastreo".
  - Inventario for El Salvador shows Drop's active catalog (`/api/drop/stock`: stock, cost, price; 5 min in-memory cache). Panel/Marketing still say there is no ShipHero for SV.
  - `/api/drop/diagnostico?store=mireva-sv` (config/usuarios): ping, first page of orders (statuses, external ids, how they match iComfly ids/numbers/guides) and products. Use it after deploy to confirm that `GET /orders` lists the iComfly-created orders.
- The `/admin/finance` header includes a store selector. Every finance API request must carry the selected `store` value.
- Store isolation is enforced at the API boundary: finance and Shopify data endpoints require an explicit valid `store` (`mireva-cr` or `mireva-hn`) and return `400` instead of defaulting to Costa Rica.
- Finance writes, uploads, deletes, syncs, and reads must always pass `store_id` to Supabase. Boxful logistics/liquidation imports must set `store_id` on both the import record and every row.
- Costa Rica keeps the legacy env fallback `SHOPIFY_SHOP_DOMAIN` + `SHOPIFY_ACCESS_TOKEN`.
- Costa Rica OAuth can also use `SHOPIFY_CR_CLIENT_ID` / `SHOPIFY_CR_CLIENT_SECRET`, with legacy fallback to `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET`.
- Honduras must use `SHOPIFY_HN_SHOP_DOMAIN`, `SHOPIFY_HN_CLIENT_ID`, `SHOPIFY_HN_CLIENT_SECRET`, and `SHOPIFY_HN_ACCESS_TOKEN`.
- Do not use the Costa Rica Shopify app credentials for Honduras. Shopify blocks app installation across organizations, and the authorization screen will show the wrong app name/store owner.
- Shopify OAuth token generation is store-aware:
  - Costa Rica: `/api/shopify/auth?store=mireva-cr`
  - Honduras: `/api/shopify/auth?store=mireva-hn`
  - The callback uses the OAuth `state` value to show the correct Vercel token variable (`SHOPIFY_CR_ACCESS_TOKEN` or `SHOPIFY_HN_ACCESS_TOKEN`) after Shopify returns the token.
  - OAuth now rejects missing/invalid `store` state; never generate tokens from a store-ambiguous URL.
- Shopify is the authoritative order universe inside each store. A Boxful logistics/liquidation row from Honduras must never create or count as a Costa Rica order, and vice versa.
- Boxful data is reconciliation data only. If a Boxful row does not match a Shopify order in the same `store_id`, it stays unmatched and may become an anomaly/reclaim, but it must not create a new order in another store.
- Carrier tracking is store-aware:
  - Costa Rica uses Moovin (`moovin_tracking`, `/api/finance/moovin-sync`, `/api/finance/moovin-tracking`).
  - Honduras uses Forza (`forza_tracking`, `/api/finance/forza-sync`, `/api/finance/forza-tracking`).
  - The UI chooses the carrier from `FINANCE_STORES[].logisticsProvider`. Do not infer Honduras guides as Moovin and do not query Forza for Costa Rica.
  - Forza guide numbers are normalized with the `FD` prefix, so `26827471` and `FD26827471` refer to the same guide.
  - Forza public tracking uses `POST https://rastreo.forzadelivery.com/fd2/Home.aspx/API` with `Tracking/GetNewDeliveryTracking`, which returns the full history in `order.milestones` (incidents with their reason, validations, returns, cancellations; see `lib/forza-historial.ts`). `Tracking/GetTrackingPublic` (only 5 milestones, where a return shows as "Entregado") is the fallback. Forza dates are Honduras local time even when they end in "Z". Cache results in `forza_tracking` (`historial = true` when read from the full history) and avoid polling all guides on page load.
- Supabase uniqueness is store-scoped for the key tables: Shopify orders (`store_id, shopify_order_id`), SKU costs (`store_id, sku`), finance claims (`store_id, anomaly_key`), and Boxful file controls (`store_id, file_name, file_type`).
- Until `0010_multi_store_finance.sql` is applied, Costa Rica read APIs fall back to legacy unscoped tables if Supabase does not have `store_id` yet. This preserves visibility of existing CR costs, settlements, logistics, expenses, claims, and file controls. Honduras does not use that fallback, to avoid mixing countries.
- Webhook/call-confirmation legacy routes still use the original Shopify/Retell configuration and should be treated as Costa Rica-only until they receive explicit `store_id`, per-store webhook secret validation, and per-store call metadata. Do not connect Honduras webhooks to those legacy routes yet.

Navigation:

- Dashboard now links to `/admin/finance` with the label `Gestion`.

Tabs:

- `Pedidos`: shows Shopify orders as the baseline tracking list, filters by operational tracking state and liquidation state, includes a search box for order codes, guide numbers, and customers, opens Boxful logistics Excel upload from the table header action button/modal, inspects matched rows, and tracks operational follow-up state.
- `Liquidaciones`: upload settlement/liquidation Excel files by cutoff date, select previously imported files, sort them by recent/oldest, delete imports when needed, inspect financial settlement rows, filter Shopify match state, source Excel traceability, claim alerts, and anomalies. Liquidation Boxful files belong here, not in the logistics file-control tab.
- `Productos`: single surface for product performance and product costs. The former standalone `Costos SKU` workflow is folded into the product table as a compact `Costo SKU` column with edit/history actions.
- `Gastos`: manual CRUD for ads, payroll, and miscellaneous expenses, organized into three internal tabs with contextual modal buttons.
- `Cierre mensual`: single profitability and monthly-close surface. It must stay simple: month selector, executive result, first-priority issues, registered-cost composition, then collapsible details for orders, anomalies, missing SKU costs, and month comparison.
- `Logistica Boxful`: read-only logistics file history. It consolidates files imported from the `Pedidos` Boxful logistics modal. It must not upload/register files manually and must not show liquidation-file controls.

APIs:

- `GET/POST/DELETE /api/finance/logistics`
- `GET/POST/DELETE /api/finance/product-costs`
- `GET/POST/PATCH/DELETE /api/finance/expenses`
- `GET/POST/DELETE /api/finance/settlements`
- `GET/POST /api/finance/shopify-sync`
- `GET/POST /api/finance/claims`
- `GET /api/finance/boxful-files`
- `GET /api/finance/summary`
- `GET/POST /api/finance/moovin-sync`
- `GET /api/finance/moovin-tracking`
- `GET/POST /api/finance/forza-sync`
- `GET /api/finance/forza-tracking`

Core logic:

- `lib/finance.ts`

Excel parsing:

- Uses the `xlsx` npm package.
- Boxful logistics imports use the first sheet.
- Boxful column M (`Estado`) is the source of truth for delivered/returned logistics status.
- Settlement imports expect a sheet named `Envios`; if missing, the first sheet is used.
- Optional `Consolidado` sheet is read for total collected and total to liquidate.
- Settlement/liquidation imports do not use date ranges in the UI. The user provides one `fecha de corte`, stored in `settlement_imports.period_end`; `period_label` is automatically derived as `Corte YYYY-MM-DD` when not provided.
- `settlement_imports.file_name` is a business identifier because Boxful references liquidations by Excel file name. The UI must keep this visible in latest import cards and history so the team can know which Boxful liquidation files are still missing in Kairo AI.
- In the `Liquidaciones` tab, imported files appear below the upload form as selectable file rows. Selecting a file changes the active state and drives the right-side settlement table. Imports can be sorted by `Recientes` or `Antiguas`; deleting an import removes the import record and its settlement rows.
- Liquidation files are controlled in `Liquidaciones`. The former mixed file-control tab is now `Logistica Boxful` and only displays `file_type = logistica`.
- Settlement rows can be filtered by Shopify match status: `Todos`, `Con match`, and `Sin match`. `Sin match` means the Boxful liquidation row did not match a Shopify order by order name, `#MCRC`/numeric variants, guide/order identifiers, or iConflate/chatbot note code.
- If the user does not enter `period_start`, the importer infers the earliest `Creado en` date from the Excel and uses that to limit Shopify order fetching. This prevents long Vercel imports and avoids opaque non-JSON server errors.
- Shopify matching accepts exact order names, `#MCRC` order names, and numeric order numbers when reconciling imported files.
- Shopify matching also accepts iConflate/chatbot order codes stored in Shopify order notes, for example `Pedido #3685 - Venta por bot - WhatsApp ...`. Importers fetch `note` and `note_attributes`, extract `Pedido #NNN`, and use it as an alternate match key before falling back to Shopify numeric `order_number`.
- `/admin/finance` requests one bounded live Shopify page with `status=any` from the selected store's historical start date so the Pedidos tab can show recent store orders even before a Boxful logistics file is imported. It also reads persisted Shopify orders from Supabase in paginated chunks. It must not use `all=1` during normal page load because Shopify pagination can exceed Vercel serverless timeouts. Boxful rows replace/enrich matching Shopify rows instead of creating duplicates.
- Shopify is the only authoritative order universe for `Pedidos`, `Productos`, `Cierre mensual`, KPIs, and profitability. A Boxful logistics row or liquidation row without a verified Shopify match must never be promoted into a new visible order. It remains reconciliation backlog: `Sin match` in the import view and/or a finance anomaly until the real Shopify order is found.
- The `Pedidos` tab keeps the Shopify/Boxful table as the main surface. The Boxful logistics importer is an action button on the right side of the table header and opens a modal; it should not return to a persistent side-panel form.
- The `Pedidos` tab search filters the visible table client-side by order code (`#MCRC...`, `MCRC...`, iConflate note code, or numeric partials), guide number, customer name, SKU, and item title. The search should remain above the table because it is the primary lookup workflow during reconciliation.
- The `Pedidos` tab main controls are tracking-state filters: `Todos`, `Pendientes`, `Anulados`, `Entregados`, and `No entregados`. Technical import counts such as Boxful rows, Shopify matches, and unmatched rows are diagnostic context only, not primary KPIs.
- The `Pedidos` tab also has liquidation filters: `Todos`, `Liquidados`, `Sin liquidacion`, `Por reclamar`, and `Duplicados`. These filters are used for corrective work, especially `Entregados` + `Por reclamar`.
- In the `Pedidos` table, `Estado liquidacion` must stay as a simple financial state: `Liquidada`, `Sin liquidacion`, or `Doble liquidacion`. The Shopify order badge is followed by `Fecha Shopify`, sourced from `shopify_created_at`, so support can compare operational movement against the original Shopify creation date. The source Excel belongs in a separate `Archivo liquidacion` column so the team can audit which Boxful file paid or charged that order. The settlement amount belongs in a separate `A liquidar` column.
- Existing imported Excel rows are not automatically rematched after a matching-rule code change. To apply the new iConflate-note match rule to an already imported liquidation/logistics file, delete that import and upload the Excel again, unless a future rematch tool is added.

Database schema:

- New migration file: `supabase/migrations/0002_finance_schema.sql`
- This SQL must be executed in Supabase SQL Editor before production finance APIs can persist data.
- Multi-store migration file: `supabase/migrations/0010_multi_store_finance.sql`
- This SQL adds `stores`, backfills current finance rows to Costa Rica, and adds `store_id` to Shopify orders, logistics, liquidations, costs, cost versions, expenses, claims, and Boxful file controls.
- Forza tracking migration file: `supabase/migrations/0011_forza_tracking.sql`
- This SQL adds the Honduras Forza status cache keyed by `(store_id, guide_number)`. It must run after `0010_multi_store_finance.sql` before the Forza sync buttons can persist statuses.
- The `shopify_order_syncs` table is optional in older Supabase installs. The multi-store migration checks for it before adding `store_id`, so the migration can run safely even when that sync-audit table was never created.
- If tables/columns are missing, `/admin/finance` shows a message instructing the user to run `supabase/migrations/0002_finance_schema.sql` and `supabase/migrations/0010_multi_store_finance.sql`.
- Additional finance-control tables:
  - `shopify_orders`: persisted Shopify order master, synced in batches.
  - `shopify_order_syncs`: reserved sync audit table.
  - `product_cost_versions`: SKU cost history by effective date.
  - `finance_claims`: workflow state for financial anomalies/reclaims.
  - `boxful_file_controls`: exact Boxful file-name registry and missing-file tracker.

Important implementation detail:

- `Estado seguimiento` and `Estado liquidacion` are different business concepts and must not be merged:
  - `Estado seguimiento` comes from Boxful logistics column M and Shopify cancellation state.
  - `Estado liquidacion` comes from settlement/liquidation Excel rows and represents whether/where the order appeared financially.
- Order rows are Shopify-backed only. Matched Boxful logistics rows can provide guide/status/customer corrections, and matched liquidation rows can provide settlement state/cash, but unmatched Boxful/liquidation rows cannot increase the Shopify order count.
- Operational order status uses this priority:
  - `Entregado`: Boxful logistics column M says `Entregado`.
  - `No entregado`: Boxful logistics column M says `No entregado` or equivalent returned status.
  - Liquidation fallback: if logistics is still pending/in-progress but a Boxful liquidation row says `Entregado` or `No entregado`, tracking can use that liquidation status to update the follow-up state.
  - `Anulado`: Shopify says the order is cancelled or `financial_status = voided`, and there is no Boxful/logistics/liquidation movement for that order.
  - `Pendiente`: the order is in progress and has none of the final states above.
- If Shopify is cancelled/voided but Boxful or a liquidation file shows movement, the order is not treated as a pure `Anulado`. Follow Boxful/liquidation for the operational outcome: delivered becomes revenue/profit, not delivered keeps logistics costs, and in-progress stays pending until the final result arrives.
- Product costs are applied only to rows whose internal status is `delivered`.
- Product cost lookup is versioned. For a delivered order, the UI chooses the SKU cost version whose `effective_from` date is closest to but not after the Shopify order date. Current `product_costs` remains the active/latest table; `product_cost_versions` is the audit/history table.
- `No entregado` rows still affect profitability through their negative `A Liquidar` value.
- Claim alert rule: if a Boxful logistics row is `Entregado` but no settlement/liquidation row exists for the same order or guide number, `/admin/finance` flags it as `Entregados sin liquidacion` / `Por reclamar`. This is a revenue-control alert so the team can claim payment from the logistics provider.
- Settlement traceability rule: whenever an order appears in a settlement/liquidation import, the order history/table must show the source Excel file name. The UI matches logistics rows to settlement rows by normalized order number or guide number and displays `settlement_imports.file_name`.
- Anomaly reporting rule: every financial/logistics inconsistency should be surfaced in the UI, not hidden in secondary badges. Double settlement/liquidation is an anomaly and must be reported with the matching key, source Excel files, statuses, count, and total amount.
- In normal operation each order should have zero or one liquidation trace. More than one liquidation trace for the same normalized order or guide must show as `Doble liquidacion` in `Pedidos` and as a high-severity anomaly for review.
- The `Cierre mensual` tab builds the operational finance control center in the client from Shopify orders, Boxful logistics rows, settlement rows, product costs, expenses, and import filenames. It does not require an extra DB table yet.
- There is intentionally no separate `Rentabilidad` tab. Profitability, anomaly review, missing SKU cost review, and cost composition live inside `Cierre mensual` to avoid two similar financial views.
- The first screen of `Cierre mensual` should not expose all tables at once. Orders, anomalies, missing SKUs, and historical comparison are secondary detail sections and should remain collapsed by default.
- Order-level profitability uses:
  - `amount_to_liquidate`: sum of matched settlement rows for the order/guide.
  - `product_cost`: SKU unit cost plus packaging cost, multiplied by quantity, only for delivered orders.
  - `contribution_margin`: `amount_to_liquidate - product_cost`, before ads/payroll/misc allocation.
  - `cash_status`: `cobrado` when there is a settlement row, `por_cobrar` when delivered but not settled, and `sin_caja` otherwise.
- Financial anomaly rules currently implemented:
  - delivered without settlement
  - duplicate settlement/liquidation
  - settlement says delivered but tracking is not delivered
  - cancelled/voided Shopify order with Boxful/liquidation movement
  - missing SKU cost
  - negative order margin only when the matched settlement has COD collected (`Monto COD > 0`)
  - Shopify order without Boxful guide after 2 days
  - liquidation row without a visible Shopify-backed order
- Stripe / non-COD settlement rule: if a matched liquidation row has `Monto COD = 0`, a negative `A Liquidar` is expected because Boxful is only charging logistics/fulfillment services. That negative logistics balance affects profitability, but it is not a `Margen negativo` anomaly by itself.
- Financial anomalies can be moved through a claim workflow: `pendiente`, `reclamado`, `resuelto`, `descartado`, with notes. The key is `finance_claims.anomaly_key`.
- Exportables are client-side CSV downloads for anomalies, order profitability, monthly close, and Boxful file control.
- The monthly close tab must not be only a summary. It should let the user select `Todos` or a month, see counts for `Pendientes`, `Entregados`, `No entregados`, `Anulados`, liquidated/unliquidated orders, claim candidates, duplicate settlement rows, and inspect/export the order list behind that month.
- Shopify historical sync must be done via `/api/finance/shopify-sync` in bounded batches. The finance UI treats Shopify as the complete order base from each store-specific start date; Boxful logistics and liquidations only enrich tracking/cash state. Page load reads persisted Shopify orders in small paginated API calls (`limit` + `offset`) so the full store history can be shown without one oversized Vercel response.
- Store-specific Shopify sync start dates:
  - Mireva Costa Rica: `2026-01-01T00:00:00-06:00`
  - Mireva Honduras: `2025-12-09T00:00:00-06:00` because the first Honduras order is from December 9, 2025.
- If Honduras endpoints return Shopify `Unauthorized`, the historical date is not the blocker; `SHOPIFY_HN_ACCESS_TOKEN` must be regenerated from `/api/shopify/auth?store=mireva-hn` and redeployed.
- Settlement/liquidation files also include per-order Boxful charged service costs:
  - `Monto de comision COD`
  - `Costo de entrega`
  - `Pick&Pack`
  - `Empaque`
- Business rule: `A Liquidar = Monto COD - Monto de comision COD - Costo de entrega - Pick&Pack - Empaque`.
- `Com. Tarjeta` is imported and can be shown as an informational settlement field, but it is not included in the Boxful service-cost total unless the business later confirms otherwise.
- These Boxful service costs are imported and shown in profitability as a settlement breakdown. They must not be subtracted again from net profit because `A Liquidar` already represents the net logistics result after those charges.
- Shopify matching uses exact settlement `Orden` to Shopify `order.name`, `#MCRC`/numeric variants, and iConflate/chatbot note codes such as `Pedido #3685`.
- Orders that exist only in iComfly (Honduras since 2026-10-24) are named `IC-...` in Kairo but reach Boxful with the iComfly code (`#1793328763068274494` from the web page, `MANUAL-...` / `EXCEL-...` from Leads). Imports and `Re-emparejar` load them with `loadOrdersForMatching` (`lib/finance-matching.ts`: Shopify + iComfly-only orders, fail-soft) and match by that code (`match_aliases`, `aliasesPedidoIcomfly` in `lib/icomfly-pedidos.ts`). Short iComfly numbers (3,007 to 99,987) are not aliases: they would collide with Boxful numeric codes. A settlement row whose `Orden` matches nothing falls back to the guide (`findOrderForSettlementRow` in `lib/order-matching.ts`: settlement `Guia` = order `tracking_number`); logistics rows still match by order number only. A matched iComfly-only order is stored as `shopify_order_id = icomfly-<id>`. Measured on the 2026-11-05 Honduras settlement: 84 of 208 rows matched before, 208 after.
- Boxful changed the money headers of its settlement Excel (seen in the 2026-11-05 Honduras file): `Colectado` (was `Monto COD`), `Com. Colectado` (`Monto de comision COD`), `Tarifa` (`Costo de entrega`), `Liquidado` (`A Liquidar`), `Pago` = `PCE` (`Tipo de Servicio` = `COD`); `Com. Tarjeta` is gone. `lib/settlement-columns.ts` reads both formats, and an Excel with neither `Monto COD`/`Colectado` nor `A Liquidar`/`Liquidado` is rejected instead of being imported with every amount at 0. Rows imported at 0 with the new headers are healed by `Re-emparejar` from their stored `raw_row` (`releerMontosDeLiquidaciones` in `lib/finance.ts`; it also rebuilds the import's `status_summary`). The row sum of `Liquidado` can differ from the file total by Boxful's storage charge (`Almacenamiento`), which only appears in the `Consolidado` sheet.
- The cutoff date of an imported settlement can be corrected from the `Corte` tile in `Liquidaciones` (pencil): `PATCH /api/finance/settlements` with `{ import_id, period_end }` (`updateSettlementImportCutoff`: also moves the automatic `Corte YYYY-MM-DD` label and the Boxful file-control date). `Re-emparejar` is also in the `Liquidaciones` tab, under the imported files.
- Numeric-only settlement order values can be iConflate/chatbot order codes. Shopify notes containing `Pedido #NNN` are now the primary source for matching those values.

## Shopify Integration

Shopify is active in production.

Validated endpoints:

- `/api/shopify/products`: returns products and variants.
- `/api/shopify/orders`: returns recent open orders by default; accepts `status`, `all=1`, `limit`, `created_at_min`, and `max_pages`. Even with `all=1`, pagination is capped to avoid Vercel `FUNCTION_INVOCATION_TIMEOUT`.

Important behavior:

- Shopify order name values look like `#MCRC11518`.
- The logistics settlement file uses an `Orden` column that often matches Shopify `order.name`.
- Some settlement rows use numeric-only order values such as `3937` or `3685`. These often come from iConflate/chatbot and should match only against explicit external aliases in Shopify notes/attributes, for example `Pedido #3685`.
- A plain numeric Boxful order like `4206` must not be auto-converted to Shopify `#MCRC4206`; `#MCRC` matching requires an explicit `#MCRC...`/`MCRC...` value.
- `/admin/finance` includes a `Notas Shopify` tab that lists Shopify order code to note alias pairs, for example `#MCRC10269 -> 3685`. The admin fetches a lightweight 90-day Shopify notes backfill so recent liquidation/logistics matches by bot order code do not depend only on the full historical sync.
- In `/admin/finance`, Shopify orders appear in the `Pedidos` tab. Rows with a matching Boxful logistics import show `Origen = Boxful`; Shopify-only rows show `Origen = Shopify` and remain `Pendiente` unless Shopify is cancelled/voided or a liquidation row provides a final status. If a cancelled/voided Shopify order has Boxful or liquidation movement, Boxful/liquidation state overrides pure annulment.

## Logistics Settlement Analysis

Latest settlement analyzed:

- Local file: `C:\Users\Pc\Downloads\Liquidación 6EDBEA.xlsx`
- Workbook sheets:
  - `Envios`: 711 shipment rows
  - `Consolidado`: settlement totals

Important columns from `Envios`:

- `No. Guia`
- `Orden`
- `No. Orden tienda`
- `Nombre`
- `Apellido`
- `Telefono`
- `Creado en`
- `Courier`
- `Tipo de Servicio`
- `Monto COD`
- `Monto de comision COD`
- `Com. Tarjeta`
- `Costo de entrega`
- `Pick&Pack`
- `Empaque`
- `A Liquidar`
- `Estado`

Observed settlement states:

- `Entregado`
- `No entregado`

Business meaning:

- `Entregado`: customer received and paid COD order.
- `No entregado`: logistics did not deliver or order returned; the settlement row often has negative logistics costs.
- `Anulado`: not present in this settlement file by default. This should be inferred from Shopify/voice-agent flow when a COD order was not confirmed and therefore was not dispatched.

First reconciliation result against Shopify:

- Settlement rows: 711
- Shopify orders fetched: 5,997
- Matched rows: 558
- Unmatched rows: 153
- Match rate: 78.48%
- Match key used successfully: settlement `Orden` to Shopify `order.name`

Matched settlement summary:

- `Entregado`: 343 rows, `₡6,866,683.29` to liquidate
- `No entregado`: 215 rows, `-₡801,459.60` to liquidate

Full settlement summary:

- `Entregado`: 420 rows, `₡8,218,982.68` to liquidate
- `No entregado`: 291 rows, `-₡1,023,802.40` to liquidate
- `Total a recibir`: `₡7,195,180.28`

Unmatched rows:

- 153 total
- 150 are numeric-only order values
- 2 have `#MCRC` prefix
- 1 has another pattern

Next reconciliation work:

- Numeric-only rows can come from the iConfly/iConflate bot code stored in Shopify notes.
  Example: Shopify order `#MCRC11603` can include note `Pedido #4206 - Venta por bot - WhatsApp ...`.
  In that case Boxful/liquidation rows with order `4206` must match Shopify `#MCRC11603`.
- Plain numeric Boxful order values should not fall back to `#MCRC{number}`. They match Shopify only when that numeric code exists as an explicit external bot-code alias in Shopify notes/attributes.
- Existing imported rows are also enriched in the admin UI from synced Shopify data, so old `sin match` rows can resolve after Shopify sync/refresh without re-uploading the Excel.
- Build an importer that stores uploaded weekly/period settlement files instead of manually analyzing local Excel files.
- Preserve source file name and import timestamp.
- Keep raw row data for auditability.

## Planned New Area: Gestion de Pedidos

The next product area should be a business operations and profitability section, not only a shipment tracker.

Confirmed MVP decisions:

- Product costs will be managed by SKU.
- Advertising spend will be entered manually at first.
- Payroll will be entered as a complete monthly amount.
- Miscellaneous expenses will be entered manually.
- Logistics settlement files are generated weekly or by period and will be uploaded manually by the user.
- Initial net profit formula is approved:

```txt
utilidad_neta = sum(A Liquidar) - product_costs - ads - payroll - miscellaneous_expenses
```

Recommended top-level navigation:

1. Pedidos
2. Costos de producto
3. Gastos
4. Cierre mensual

### 1. Pedidos

Purpose:

- track order outcome and reconciliation status
- show whether each order is pending, annulled, delivered, or not delivered from the follow-up/logistics perspective
- show settlement presence as a separate `Estado liquidacion` column, without treating it as the follow-up status

Suggested columns:

- Shopify order
- guide number
- customer name
- partially masked phone
- Shopify total
- Shopify financial status
- Shopify fulfillment status
- logistics settlement status
- internal operational status
- courier
- order date
- settlement Excel source file, when present
- settlement amount/status, when present
- match status

Internal statuses:

- `Entregado`: appears as delivered in settlement.
- `No entregado`: appears as not delivered in Boxful logistics or settlement.
- `Anulado`: COD order was not confirmed and was not dispatched.
- `Pendiente`: order is still in progress and does not have `Anulado`, `Entregado`, or `No entregado`.
- `Sin match`: appears in settlement but was not found in Shopify.
- `Por reclamar`: appears as delivered in Boxful logistics, but is missing from imported settlement/liquidation rows by both order number and guide number.

Anomalies:

- `Doble liquidacion`: the same normalized order number or guide number appears in two or more distinct settlement/liquidation rows. The UI must report the source Excel files and amounts so the team can review possible duplicate payment/cost.

### 1.5 Liquidaciones

Purpose:

- manage financial settlement files independently from shipment follow-up
- upload liquidation Excel files using the Boxful file name plus one cutoff date
- select any imported liquidation from the list under the import form
- sort imported liquidation files by newest or oldest cutoff/import date
- delete an imported liquidation with confirmation when it needs to be reprocessed
- filter settlement rows by Shopify match: all rows, matched rows, or unmatched rows only
- report delivered orders missing from liquidation as claim alerts
- report double liquidation or any financial/logistics inconsistency as anomalies
- show each settlement row with its source Excel file, status, Shopify match, and amount to liquidate
- list imported liquidation file names and cutoff dates to compare against Boxful and identify missing imports

Important rule:

- Shopify `fulfilled` does not necessarily mean financially successful. For profitability, settlement status and `A Liquidar` are the source of truth.

### 2. Costos de Producto

Purpose:

- define cost of goods sold by product/SKU.
- use SKU as the primary key for cost matching.
- show Shopify products/variants so the user can edit costs directly in the product table instead of typing product data manually.

Suggested fields:

- SKU
- product name
- unit cost
- optional packaging cost
- currency
- effective start date
- active/inactive

Used to calculate:

```txt
pedido_product_cost = sum((unit_cost + packaging_cost) * quantity)
```

Important:

- Shopify variants without SKU are shown as `Sin SKU` and cannot be used for automatic cost matching until a SKU is added in Shopify.
- Cost rows are not free-editing. The user clicks `Editar`, enters the draft values, then the same action changes to `Guardar`.
- `Costo unitario` must be greater than zero before a SKU can be validated as `Con costo`.
- `Empaque propio` is the merchant-side packaging/product handling cost per unit. It is separate from the `Empaque` charged by Boxful in settlement files.
- Every save writes the active product cost and a `product_cost_versions` history row through `/api/finance/product-costs`.
- `effective_from` controls when the new cost starts applying. The UI defaults it to today, and historical rows should use the version effective on the order date when the profitability logic is extended for date-sensitive COGS.
- The operational table uses internal views: `Sin costo` for Shopify variants still missing unit cost, and `Con costo` for validated SKUs. Historical audit is per SKU: each row shows a `Historial` button, enabled only when the SKU has more than one saved version, and opens a modal with that SKU's versions.

### 3. Gastos

Use three internal tabs inside one page:

- Ads
- Planilla
- Varios

UI rule:

- Each tab owns its own list/view.
- The registration form is not a persistent side-panel.
- The action button lives in the top-right of the active tab view and opens a modal:
  - Ads: `Registrar Gasto Ads`
  - Planilla: `Registrar Planilla`
  - Varios: `Registrar Gastos Varios`
- The active tab determines the stored `business_expenses.type`, so the modal does not need a type dropdown.

#### Ads

Suggested fields:

- date
- platform
- optional campaign
- amount
- currency
- notes

Start with manual entry. Later, this can connect to Meta/TikTok/Google automatically.

#### Planilla

Suggested fields:

- month
- total monthly payroll amount
- optional person or role
- amount
- type: fixed, commission, bonus
- notes

MVP rule:

- Payroll is entered by full month.

#### Gastos Varios

Suggested fields:

- date
- category
- provider
- amount
- recurring yes/no
- notes

Examples:

- software
- warehouse/storage
- design
- bank fees
- tools
- phone lines
- domains
- VAs
- accounting

### 4. Cierre mensual

Purpose:

- answer urgently: how much money did the business actually make?
- identify per-order profitability, cash pending from COD settlements, and operational anomalies that require action.
- show which cost concepts consume 100% of the monthly cost base through a stacked horizontal bar.

Initial formula:

```txt
resultado_logistico = sum(A Liquidar from all settlement rows)
utilidad_neta = resultado_logistico - product_costs - ads - payroll - miscellaneous_expenses
```

Important:

- In the settlement file, `No entregado` rows already contribute negative values through `A Liquidar`.
- In Stripe/non-COD settlement rows, `Monto COD = 0` and `A Liquidar` can be negative because Boxful deducts service costs without collecting cash from the customer. This is normal and should not create a negative-margin anomaly by itself.
- In the settlement file, delivery, Pick&Pack, empaque, and COD commission explain the difference between COD collected and `A Liquidar`, but they are not additional deductions after `A Liquidar`.
- `Com. Tarjeta` is tracked separately as informational unless confirmed as part of the Boxful service-cost formula.
- Product costs should usually be applied only to delivered orders unless inventory is lost or non-returnable. This needs a business rule before final profit calculations.

Suggested KPIs:

- delivered revenue
- total to liquidate
- product costs
- advertising spend
- payroll
- miscellaneous expenses
- net profit
- net margin
- real CPA
- real ROAS
- loss from not-delivered orders
- cost composition percentage by Boxful, product cost, ads, payroll, and miscellaneous expenses

Implemented order-control KPIs:

- `Caja liquidada`: sum of settled `A Liquidar` rows currently visible in control.
- `Caja por reclamar`: expected COD for delivered orders without settlement.
- `Margen pedido`: sum of order-level contribution margin before ads/payroll/misc.
- `Alertas criticas`: high-severity finance anomalies.

Implemented close view:

- Month selector focused on one month at a time. `sin-fecha` is labeled as `Sin fecha Shopify` because it represents rows without a Shopify creation date.
- Executive result card: net profit, liquidated cash, cash to claim, contribution margin, delivered/pending/not-delivered/annulled counts, and cash-to-claim share.
- `Que revisar primero` card: pending operations, claim candidates, duplicate liquidations, missing SKU costs, and high-severity anomalies.
- `Costos registrados` card: stacked horizontal bar for Boxful service costs, product cost, ads, payroll, and miscellaneous expenses. Profit should not be part of the cost bar.
- Collapsible details: order list, anomalies/reclaims, SKUs without cost, and month comparison. These details must stay closed by default to keep the close readable.

Important limitation:

- Ads, payroll, and miscellaneous expenses are still allocated only at aggregate/month level. Per-order profitability is contribution margin before those shared expenses.
- Shopify historical order sync is bounded and persisted through `/api/finance/shopify-sync`. Page load reads the persisted Supabase history in small pages and fetches one live Shopify page for freshness, avoiding browser-triggered full Shopify pagination and avoiding a single huge JSON payload.

## MVP Recommendation

Build in this order:

1. Settlement importer and reconciliation table.
2. Orders view with delivered/not delivered/annulled/pending/unmatched statuses.
3. Product costs CRUD.
4. Expenses CRUD with Ads, Planilla, and Varios tabs.
5. Cierre mensual with profitability summary, cost composition, anomalies, and manual costs/expenses.

## Operational Notes

- Do not commit `.env.local` or secrets.
- `.vercel` is local metadata and should remain ignored.
- Vercel production deploys from `main`.
- Finance persistence requires running `supabase/migrations/0002_finance_schema.sql` and `supabase/migrations/0010_multi_store_finance.sql` in Supabase before use.
- After changing protected routes, verify:
  - `/login` returns 200
  - `/` redirects to `/login` when unauthenticated
  - Shopify and Retell webhooks remain accessible

## Validation Log

2026-06-13:

- `npm run lint`: passed
- `npm run build`: passed
- Hardened multi-store isolation for finance and Shopify data routes:
  - `lib/stores.ts` now exposes strict store parsing helpers that reject missing/unknown store codes instead of normalizing to Costa Rica.
  - Finance APIs for summary, product costs, expenses, claims, Boxful file controls, logistics uploads/deletes, settlement uploads/deletes, and Shopify sync require an explicit `store`.
  - Shopify data APIs for products, orders, note orders, checkouts, and draft orders require an explicit `store` and resolve credentials from that store only.
  - Shopify OAuth token generation requires `store`; OAuth callback rejects invalid store state and validates that the returned `shop` domain matches the selected store.
  - Remaining Shopify webhook/call-confirmation legacy paths still use the original global Shopify/Retell configuration and are documented as Costa Rica-only until per-store webhook/call metadata is implemented.

2026-06-12:

- `npm run lint`: passed
- `npm run build`: passed
- Added multi-store finance architecture for Mireva Honduras without duplicating the app:
  - New shared store config: `lib/store-config.ts`
  - Server credential resolver: `lib/stores.ts`
  - New DB migration: `supabase/migrations/0010_multi_store_finance.sql`
  - `/admin/finance` now has a store selector and sends `store=mireva-cr` or `store=mireva-hn` to finance and Shopify endpoints.
  - Finance reads/writes are scoped by `store_id` for Shopify orders, Boxful logistics, Boxful liquidations, product costs, cost versions, expenses, claims, and file controls.
  - Existing Costa Rica data is backfilled to `store_id = 1`; Honduras starts isolated on `store_id = 2`.
  - Required Honduras envs in Vercel: `SHOPIFY_HN_SHOP_DOMAIN` and `SHOPIFY_HN_ACCESS_TOKEN`.
- Supabase `shopify_orders` currently contains `10,756` persisted Shopify orders, matching the direct Shopify API count from `2026-01-01T00:00:00-06:00` at validation time. First persisted order observed: `#MCRC1001` on `2026-01-19`.
- Persisted Shopify order distribution at validation time: January `64`, February `1,994`, March `1,652`, April `2,379`, May `3,410`, June `1,257`.
- `logistics_rows` currently contains `7,736` Boxful rows and `7,696` consolidated logistics keys. `7,368` of those consolidated logistics keys are Shopify-backed; `329` raw logistics rows remain unmatched and must not count as pedidos. Imported logistics distribution: `Entregado 4,802`, `No entregado 2,355`, `En ruta a destino 140`, `Problemas en gestion 96`, `Recolectado 275`, `Registrado 23`, `Guia cancelada 45`.
- `/api/finance/shopify-sync` GET now supports `limit` and `offset`, so `/admin/finance` can load the full persisted Shopify base in pages instead of relying on one large JSON response.
- `/admin/finance` now renders the base finance UI before the full Shopify history is loaded. Persisted Shopify orders are appended in background batches of `2,000`, with a visible progress banner, so the page no longer stays blank while January-to-date data is downloaded and recalculated.
- Corrected the authoritative order architecture: `Pedidos`, `Productos`, `Cierre mensual`, KPIs, and profitability now use only Shopify-backed orders. Unmatched Boxful logistics rows and unmatched liquidation rows stay as reconciliation/anomaly records and no longer increase the visible order total.
- Architecture audit after the fix: the old visible-order formula produced `11,084` rows because unmatched Boxful/logistics keys were promoted into the order list; the new Shopify-backed formula produces `10,756`, matching Shopify and Supabase.
- Hardened Boxful Excel parsing. `lib/xlsx.ts` now exposes `sheetToJson`, sanitizes every worksheet before conversion, and converts unsupported formula cell types such as `t="f"` into safe string/number/date cells. `/api/finance/logistics` and `/api/finance/settlements` now use this helper for every parsed sheet, including `Consolidado`, to prevent the upload error `unrecognized type f`.
- Local audit of `C:\Users\Pc\Downloads\01-12-2025 hasta 11-06-2026.xlsx` after formula sanitization:
  - `total_rows = 7736`
  - `guide_rows = 7736`
  - status counts from Boxful column M: `Entregado = 4808`, `No entregado = 2349`, `Recolectado = 275`, `Registrado = 23`, `En ruta a destino = 140`, `Problemas en gestion = 96`, `Guia cancelada = 45`
  - order code shapes: `#MCRC... = 6871`, numeric bot/iConflate aliases = `863`, other = `2`
  This means a dashboard showing only ~800 delivered and ~350 not delivered after importing this file should be investigated as a data-loading/consolidation issue, not as an Excel-source issue.
- `Productos` and the former `Costos SKU` workflow remain unified in one compact product table. Added a `Despachados` product filter and kept `Sin costo` / `Sin producto` filters for cost completion and unknown-product audits.
- Product rows are now consolidated conservatively after Shopify catalog enrichment: rows with the same SKU merge; rows with one missing SKU can merge only when product titles are compatible; rows with conflicting SKUs remain separate. This reduces duplicate rows where one source has the SKU and another source only has the product title.
- Product rates remain order-based, not unit-based: `Tasa despacho = product-orders con guia / product-orders Shopify`; `Efectividad entrega = product-orders entregados / product-orders con guia`. The UI shows numerator/denominator beside each rate so a 100% rate is auditable as, for example, `1/1` rather than an unexplained percentage.

2026-06-11:

- `npm run lint`: passed
- `npm run build`: passed
- `Liquidaciones` now has an imported-file selector below the upload form, recent/oldest sorting, delete-with-confirmation, and Shopify match filters (`Todos`, `Con match`, `Sin match`) for the active settlement file.
- `Pedidos` now separates liquidation state, source file, and amount: `Estado liquidacion` shows only the state, `Archivo liquidacion` shows the exact Excel source, `A liquidar` shows the settlement amount, and liquidation filters support corrective views like `Por reclamar` and `Duplicados`.
- `Cierre mensual` now lists the order-level data behind each month, with month selection, operational/settlement filters, status counts, and CSV export for the visible order list.
- Removed the standalone `Rentabilidad` tab. `Cierre mensual` now owns profitability KPIs, financial anomalies, missing SKU costs, and the stacked cost-composition bar for Boxful, product, ads, payroll, and miscellaneous costs.
- Simplified `Cierre mensual` UI into an executive close view: one month selector, result card, priority-review card, cost card, and collapsed detail sections.
- The first screen of `Cierre mensual` now avoids month tables and giant detail grids by default. It shows only the selected month result, `Que revisar primero`, `Costos registrados`, and expandable sections for orders, anomalies, missing SKUs, and month comparison.
- Shopify historical sync now uses store-specific lower bounds and reads persisted orders in paginated chunks for complete monthly close coverage from each store's first relevant order onward.
- `Archivos Boxful` was renamed to `Logistica Boxful` and now only registers/displays logistics files. Liquidation files stay in `Liquidaciones`.
- Added `Productos` analysis tab for product-level operational performance and cost completion. It uses the same normalized finance order rows as `Pedidos`/`Cierre mensual`, preserves line items on `OrderProfitabilityRow`, and aggregates by SKU when available or by product title otherwise.
- Product-level dispatch rule: `Tasa despacho = product-orders con guia Boxful / product-orders que ingresaron a Shopify`. Product analysis excludes orphan settlement/logistics rows that cannot be tied back to Shopify. A guide means the order left the warehouse with transport, even if it is still in progress and has not reached `Entregado` or `No entregado`. Delivery effectiveness is `Entregados / product-orders con guia Boxful`, so guided orders still in progress count in the denominator until their final outcome arrives.
- Product-level status counts classify Shopify cancelled/voided first as `Anulado`; otherwise they follow tracking as `Entregado`, `No entregado`, or `Pendiente`. The `Productos` tab includes search by product/SKU/order example, status filters, `Sin costo`, `Sin producto`, compact funnel counts, rate bars with numerator/denominator, cost edit/history actions, and CSV export.
- Product-level grouping is catalog-aware: SKU is authoritative when present, and rows without SKU can be merged into a catalog/SKU row only when the product title is compatible and there is no conflicting SKU.
- In `Productos`, `Producto sin registrar` is only a fallback when an order reaches the product analysis without readable line items, package items, or item summary. The table shows an alert with the grouped order count and includes `Pedidos ejemplo` so the user can search those order codes in `Pedidos` and audit whether the source lacked Shopify `line_items` or only arrived through Boxful/liquidacion. The grouping also parses `items_summary` before falling back to `Producto sin registrar`.
- Products without Shopify SKU can still be costed from the `Productos` tab. The UI stores those costs with an internal key derived from the product title (`producto:<slug>`). Cost lookup uses SKU first, then this title key for SKU-less items. `Producto sin registrar` remains uncostable because the real product is unknown.
- `Notas Shopify` now defaults to the actionable alias view: only rows with an extracted bot/order code are shown first. The user can switch to `Todas` to audit notes without extracted codes.
- Large Boxful logistics files can exceed the Vercel function timeout when uploaded from the UI because the serverless route must parse Excel formulas, fetch/index Shopify orders, match rows, and insert thousands of records. On 2026-06-11, `01-12-2025 hasta 11-06-2026.xlsx` was imported directly from the local Codex environment into Supabase in chunks:
  - `logistics_imports.id = 1`
  - `total_rows = 7736`
  - `matched_rows = 7407`
  - `unmatched_rows = 329`
  - `boxful_file_controls.status = importado`
  Future product work should replace this emergency path with an async/background import flow or chunked client upload.
- `Pedidos` consolidates multiple Boxful logistics rows for the same Shopify order into one visible order row. When duplicate logistics rows exist, a final column-M status (`Entregado` or `No entregado`) wins over intermediate states like `Registrado`, `Recolectado`, `En ruta a destino`, or `Problemas en gestión`; if there are multiple final rows, the newest logistics date wins. This prevents the UI from showing a Shopify order as `Pendiente` when the uploaded Boxful history already contains its final delivery outcome.
- `Gastos > Planilla` captures payroll in Peruvian soles (`PEN`) with a required exchange rate to Costa Rican colones (`CRC`). The app stores the converted CRC amount in `business_expenses.amount` so monthly profitability remains comparable; the original PEN amount and exchange rate are persisted in `business_expenses.notes` for audit display.
- `Gastos > Varios` supports expenses paid in `CRC`, `USD`, or `PEN`. If the original currency is not CRC, the modal requires an exchange rate and stores the converted CRC amount in `business_expenses.amount`; the original amount/currency and exchange rate are persisted in `business_expenses.notes`.

2026-06-10:

- `npm run lint`: passed
- `npm run build`: passed
- Added `dynamic = "force-dynamic"` to `/api/shopify/products` because that API should not fetch Shopify during static prerender.
- Added Boxful logistics import model:
  - `logistics_imports`
  - `logistics_rows`
  - `/api/finance/logistics`
  - `/admin/finance` now treats Boxful as the source for operational delivery state.
- Boxful logistics source is not the same as settlement/liquidation source.
- Current Boxful state rule:
  - Boxful column M `Entregado` -> `Entregado`
  - Boxful column M `No entregado` -> `No entregado`
  - Liquidation row `Estado = Entregado` or `No entregado` can update tracking when logistics is still pending
  - Shopify cancelled or `financial_status = voided` -> `Anulado` only if there is no Boxful/liquidation movement
  - Other Boxful states -> `Pendiente`
- Added claim alert in `Pedidos`: delivered Boxful rows missing from liquidations are counted in the top metric `Por reclamar` and listed in an `Entregados sin liquidacion` table with order, guide, customer, courier, and expected COD.
- Added settlement source trace in `Pedidos`: when a logistics row matches a settlement row by order or guide, the table shows the liquidation Excel file name, status, and amount to liquidate. If multiple settlement rows match, the UI shows the first file plus a `+N` badge.
- Added anomaly reporting in `Pedidos`: double settlements are counted in the top metric `Anomalias` and shown in a `Doble liquidacion detectada` table.
- Added cancelled-with-movement handling: if Shopify is cancelled/voided but Boxful or liquidation shows movement, tracking follows Boxful/liquidation and the financial anomaly center reports `Anulado Shopify con movimiento`.
- `Pedidos` now uses status filter buttons (`Todos`, `Pendientes`, `Anulados`, `Entregados`, `No entregados`) instead of treating Boxful/import match counts as the primary controls. Boxful row/match/unmatched counts remain as import diagnostics.
- Improved import reliability: finance upload handlers now surface non-JSON server responses with a readable message, and importers infer date ranges from Excel rows when period dates are omitted.
- `Productos` now fetches `/api/shopify/products` to enrich the product table with catalog variants. Cost lookup reads by SKU first and then by the internal `producto:<slug>` title key, so products that were costed before receiving a SKU do not appear as missing cost.
- Profitability summary now exposes settlement charged-cost breakdown:
  - COD collected
  - COD commission
  - delivery cost
  - Pick&Pack
  - settlement packaging
  - card commission as informational, outside the Boxful charged-cost total
  - net `A Liquidar`

## Session 2026-06-13 additions

### Session 2026-06-14 hotfixes

- The Boxful logistics upload route was hardened for large Honduras files. `/api/finance/logistics` now parses and inserts the Excel using persisted Shopify orders only; it no longer calls Shopify during the upload request. Shopify remains the only order source of truth, and `Sync Shopify` is responsible for refreshing the order base before imports.
- Boxful logistics rows still never become standalone pedidos. They can update status/guide/courier only when they match a Shopify order for the same `store_id`; unmatched rows stay as reconciliation records.
- Honduras courier display/sync is store-aware. `mireva-hn` uses Forza even if a Shopify fulfillment has a stale or generic carrier label such as `Moovin`, `Transportadora`, or `Other`; Costa Rica continues to use Moovin.
- Forza tracking uses the public browser endpoint `https://rastreo.forzadelivery.com/fd2/Home.aspx/API` first with `Tracking/GetNewDeliveryTracking` (full history in `order.milestones`, interpreted by `lib/forza-historial.ts`), then falls back to the older `Tracking/GetTrackingPublic` method and the Honduras portal endpoint. If Forza returns CAPTCHA/HTML, Kairo must report it as blocked by CAPTCHA and should not try to bypass it. Stable automation needs an official Forza API, webhook, or periodic status file.
- The orders table derives the displayed courier from the selected store before rendering actions. Honduras rows with a stale `Moovin` fulfillment label are displayed and acted on as Forza; Costa Rica remains Moovin.
- Local validation of `C:\Users\Pc\Downloads\01-12-2025 hasta 31-12-2025 (1).xlsx`: direct `xlsx.sheet_to_json` fails with `unrecognized type f`, but the app sanitization path parses it successfully. Parsed logistics rows: `847` (`Entregado = 426`, `No entregado = 413`, `Guia cancelada = 8`). This file size should not require async import after removing the Shopify network fetch from the upload path.

### Session 2026-06-15 hotfixes

- Finance API routes now sanitize external HTML errors before returning them to the UI. A Supabase/Cloudflare `522 Connection timed out` page must be shown as a short actionable message, not as raw `<!DOCTYPE html>`.
- `/admin/finance` also sanitizes malformed or HTML API responses client-side via `sanitizeExternalError`, so a future provider timeout cannot fill the error banner with a full HTML page.
- Supabase reads now retry transient read-only failures (`522`, `503`, `504`, etc.) at the shared DB client level. The finance page also staggers heavy base loads instead of firing settlements, logistics, costs, expenses, and summary all at once; settlement/logistics API reads fetch imports and rows sequentially to reduce Supabase pressure.
- `/admin/finance` now paints in phases: product costs, expenses, summary, claims/files, and recent Shopify orders load first; settlements, logistics, and the full Shopify snapshot continue in the background. This prevents the whole dashboard from being blocked by heavy historical reads.
- Performance debug for the slow `/admin/finance` load found three pressure points: the first render waited for multiple independent Supabase reads, the persisted Shopify snapshot requested oversized pages, and every paginated Shopify history request recalculated coverage. The hotfix makes each base source load independently with an 8s fast timeout, moves settlements/logistics/full Shopify history to delayed background work with a 25s timeout, and prevents background failures from freezing the UI.
- Persisted Shopify history now loads as a non-blocking enrichment: the first operational paint asks for only 250 persisted Shopify orders with `coverage=0`; background history continues in 500-row pages, one request at a time, also with `coverage=0`. Exact Supabase coverage/count queries are too expensive to gate the order-tracking UI and should move to a server-side summary/materialized endpoint before being reintroduced.
- Operational-first rule for `/admin/finance`: the `Pedidos` tab must not build the full financial control center, product analysis, or monthly close on initial load. Operational KPIs now calculate directly from normalized Shopify/logistics rows; product profitability and monthly close build only when their tabs are opened. Background Shopify history uses lower concurrency and starts after the first operational paint to reduce Supabase pressure.
- Target UX for finance performance: order tracking/logistics should become usable within ~20 seconds even if Supabase, settlements, or Shopify history are slow. Product costs, expenses, claims, settlements, notes, and monthly close are enrichment layers and should load after the operational view.
- Logistics rows are now paginated. `/api/finance/logistics` accepts `limit`, `offset`, `include_rows=0`, and `include_imports=0`; `/admin/finance` loads the first 500 rows quickly and completes the logistics history in the background. A slow historical logistics read should not show a red blocking error in the operational view.
- Carrier incident rule: if a Moovin/Forza shipment has any delivery-incidence event and no final delivered/not-delivered status, Kairo must show it as `Incidencia`. Later branch/sede/in-progress events do not reset it to `En ruta`; this prevents cases like guide `2533332` from hiding an unresolved delivery issue.
- Next architecture step: replace client-side full-history aggregation with server-side summary/pagination endpoints or materialized views for KPIs, order lists, product analysis, and monthly close. Large Excel imports and historical syncs should use an async job table/queue instead of long-running Vercel requests.

### Architecture / robustness
- **Shared order matching** in `lib/order-matching.ts` (pure, tested) consumed by
  the finance page and both import routes; no more divergent copies. Numeric
  Boxful codes only match via an explicit note alias ("Pedido <code>"), never by
  bare order number. Reshipped guides (`#MCRC10099-V2`) match their base order.
- **Shared finance types** in `lib/finance-types.ts` (no imports), used by server
  and client.
- **Vitest + GitHub Actions CI** (`.github/workflows/ci.yml`): typecheck + lint +
  tests + build on every PR and push to `main`. Tests live in `tests/`.
- **Numbered migrations** in `supabase/migrations/` with a README tracking what is
  applied. Reads paginate past PostgREST's 1000-row cap.
- Shopify history sync is **resumable** (backfill mode walks from the oldest
  synced order back to January) and rate-limit aware; reads avoid detoasting
  `raw_order` by using real `note`/`note_attributes`/`line_items` columns.

### Finance/logistics features
- **Comparativo por periodo y paqueteria**: la tarjeta `Entrega por paqueteria` y su detalle usan exactamente la misma cohorte temporal seleccionada en los KPIs (`Hoy`, `Ayer`, `7 dias`, `30 dias`, `Mes`, `Todo` o `Rango`). El filtro se aplica sobre `shopify_created_at` con limite superior exclusivo; Shopify sigue siendo la fuente unica y las filas logisticas solo enriquecen guia, transportadora y estado.
- **En ruta** tracking status: an order with a Boxful guide/courier is "En ruta"
  (dispatched, in transit), distinct from "Pendiente" (confirmed, not shipped).
  Aggregations treat en_route as pending-like via `isPendingLike`.
- **Customer first/last name** as real columns (migration 0005); the orders table
  shows the surname.
- **Payroll staff catalog** (migration 0004): register people once with their
  role; payroll entries pick from a dropdown. Payment type is a fixed select.
  Expense tabs have dynamic month/person/category filters and sortable headers.
- **Daily exchange rate** for expenses: `/api/finance/exchange-rate` (open.er-api.com,
  6h cache) auto-fills the CRC rate for USD/PEN, still editable.
- **Cierre mensual** is a full COD P&L cascade (ingresos → margen bruto → operativo
  → contribución → utilidad), with %-of-revenue, MoM deltas, unit economics, COD
  funnel, claim aging, month-maturity badges, KPI strip and automatic alerts.
- **SKU cost editing** moved into the Productos table (pencil + history); tables are
  sortable by header.

### Moovin courier tracking (lib/moovin.ts, migration 0006)
- Moovin's public tracking is a Next.js Server Action (the page bails out to CSR, so
  the data only comes from the action POST, body `[idPackage,"",""]` — the lastName
  rides in the URL only). Replicated server-side with the `next-action` header.
- The action id rotates on every Moovin redeploy, which silently broke every lookup
  ("No se pudo interpretar"). It now **self-heals**: if the known id fails to parse,
  `discoverActionIds` scrapes the current id from Moovin's JS bundle, caches the one
  that works, and retries. `MOOVIN_NEXT_ACTION` is just the seed default (optional
  `MOOVIN_COOKIE`).
- `GET /api/finance/moovin-tracking?idPackage=&lastName=` — on-demand lookup, caches
  result. `POST/GET /api/finance/moovin-sync` — batch update of en-route Moovin
  orders (rate-limited, skips guides checked within 6h) and cache read.
- Orders table "Transportadora" column shows the cached Moovin status (colored,
  incident-flagged) with a button to open the full timeline; "Actualizar Moovin"
  batch-updates all en-route Moovin orders.
- **Estado de seguimiento buckets** for in-transit orders are driven by the latest
  Moovin state via `moovinTransitPhase` (`lib/moovin-status.ts`, pure/tested):
  `despacho_solicitado` (Registrado · Por preparar · Recolección solicitada/programada),
  `recolectado` (Recolectado · Precoordinación · Sede de Moovin · En sede local),
  `en_route` (Coordinado · En ruta a lo largo del día). Applied in
  `resolveDispatchState`/`mergeDispatchIntoTracking` (`lib/dispatch.ts`); an
  uncatalogued in-transit state defaults to `en_route` and logs a warn. This
  replaced the old time-based "Standby" tracking bucket (the iComfly `is_standby`
  marker and its Despacho tab are unaffected). Terminal states (delivered/incident/
  cancelled/returned) and Pendientes are unchanged.
- **Reconciliation** (`lib/moovin-reconcile.ts`, tested): flags Moovin-vs-system
  mismatches (Moovin delivered but unrecorded, returned not reflected, unresolved
  incident, system-delivered while Moovin not confirmed) as a clickable alert +
  modal in Pedidos.

### WYN courier tracking (`lib/wyn.ts`)
- Mireva Costa Rica puede usar Moovin y WYN simultaneamente. La transportadora se
  resuelve por la guia: cualquier guia `MLCR...` pertenece a WYN, incluso si Shopify
  conserva una etiqueta antigua de Moovin. Shopify sigue siendo la unica fuente de
  pedidos; WYN solo enriquece guia, estado e historial.
- `GET /api/finance/wyn-tracking?store=mireva-cr&guide=MLCR...` consulta el endpoint
  publico `POST https://wynexpress.com/api/tracking`, normaliza el historial y guarda
  cache por `(store_id, courier_code, guide_number)` en `courier_shipments`, con
  `courier_code=wyn`. La ruta rechaza Honduras y guias que no sean WYN para impedir
  cruces entre tiendas o couriers.
- Estados: `Devuelto`/`returned` se clasifica como `No entregado`; `Entregado` como
  `Entregado`; llegada, transito, ultima milla o retiro como `En ruta`; fallos e
  incidencias permanecen visibles. La palabra "entregado" dentro de "entregado en
  direccion de retorno" nunca debe sobreescribir la devolucion.
- Las guias WYN se excluyen explicitamente del lote masivo de Moovin. En Pedidos, el
  boton de estado y el modal cambian a WYN, muestran el ultimo estado, el historial y
  un enlace al rastreo oficial.
- El historial de eventos queda dentro de `raw_payload` y la vista operativa lee el
  mismo registro comun de transportadoras. No requiere una tabla WYN separada.

### Comparativo por periodo y paqueteria

- En Mireva Costa Rica, la tarjeta superior que antes mostraba un lead time sin
  muestras ahora resume la efectividad de entrega de **WYN / MailAmericas** y
  **Moovin**. Al abrirla muestra la comparacion completa por estados Kairo.
- El reporte usa la misma cohorte Shopify elegida en los KPIs superiores: `Hoy`,
  `Ayer`, `7 dias`, `30 dias`, `Mes`, `Todo` o las fechas de `Rango`. Shopify es
  la unica fuente de pedidos: las filas logisticas solo agregan guia, paqueteria y
  estado. Una fila WYN/Boxful sin pedido Shopify asociado no aumenta ningun conteo.
- Cada pedido se deduplica por codigo Shopify. `Despachados` significa pedidos de
  la cohorte con guia identificada para esa paqueteria. `Efectividad` se calcula
  como `Entregados / Despachados`, no como entregados entre casos finalizados.
- Los estados se muestran normalizados al flujo Kairo: Pendiente, Despacho
  solicitado, Recolectado, En ruta, Reintento, incidencias solucionables/no
  solucionables, Anulado, Entregado y No entregado.
- Una guia con transportadora desconocida queda en el contador de auditoria
  `Guias sin paqueteria identificada`; nunca se asigna por aproximacion.
- El calculo se incorpora a `GET /api/finance/kpis` y reutiliza el dataset operativo
  ya cargado. No crea una lectura historica adicional de Supabase.

### iComfly Estado de Despacho (lib/icomfly.ts, lib/dispatch.ts, migration 0010)
Supervisa el despacho de pedidos COD en dos momentos atribuibles a personas:
1. la **asesora** confirma el pedido y luego **solicita el despacho / genera la
   guía de transporte** en iComfly; 2. el **almacén** (ShipHero/Boxful) genera la
   **guía final** en su horario (corte 15:00 CR). Entre ambos hay un limbo que se
   vigila como **standby**.

- **Fuente:** `lib/icomfly.ts` consume la API de iComfly (read-only). Auth por
  `ICOMFLY_TOKEN` o login `ICOMFLY_EMAIL`/`ICOMFLY_PASSWORD` (POST /auth/login).
  `GET /orders?withAttribution=1` (atribución `confirmo`/`genero_guia`/`envio` con
  nombre+correo) y `GET /metrics/agents`. Normalización tolerante de campos.
- **Lógica pura** en `lib/dispatch.ts` (testeada, `tests/dispatch.test.ts`):
  sub-estado `pendiente → despacho_solicitado → despachado`; guía final detectada
  por iComfly (status/tracking/shipped) **y** Boxful (`logistics_rows.guide_number`);
  standby a las **15:00 CR**; match con la planilla (`payroll_staff`) por
  `icomfly_user_id` → correo → nombre normalizado.
  - **Pendiente de confirmar con iComfly:** si `genero_guia` o `envio` es la
    "solicitud de despacho" → constante `DISPATCH_REQUEST_FIELD` (configurable).
- **Almacén no atribuible por persona** (ShipHero no se extrae): la guía final se
  mide "hecha + cuándo", sin nombre. Productividad por persona = solo asesoras.
- **Migración 0010:** tablas `icomfly_orders` e `icomfly_agents`; enriquece
  `payroll_staff` con `email` + `icomfly_user_id` (el sync los auto-completa por
  match de nombre). Diseño multi-tienda/courier/usuario (cada fila lleva
  `store_id`, `carrier_name`, `*_user_id`).
- **Sync** (`lib/icomfly-sync.ts`): `POST /api/icomfly/sync` (manual, dashboard) y
  `GET/POST /api/cron/icomfly` (cron cada 30 min, público como los demás crons).
  `GET /api/icomfly/sync` lee lo persistido + resumen.
- **UI:** tab **“Despacho”** en `/admin/finance` (`components/DispatchTab.tsx`):
  resumen por estado, **alertas de standby**, **tablero diario** (hora CR),
  **productividad por persona de la planilla** y lista de pedidos con estado +
  atribución (Confirmó/Solicitó). Marca personas con actividad **no registradas
  en la planilla**.

### Leads de WhatsApp: gráfico diario de pendientes

- `/admin/leads` muestra los leads sin gestión manual agrupados por
  `first_seen_at` en UTC-6 (con `created_at` como respaldo): una barra **+14
  días** acumula los históricos y las 14 barras siguientes detallan cada día.
- El gráfico se recalcula sobre la búsqueda global, etapa o Agenda activa. Una
  barra filtra la lista a los leads sin llamar de esa fecha o del acumulado
  histórico; el filtro convive con las etapas y puede retirarse desde la barra
  o desde **Quitar filtro**. El total suma todos esos buckets y, si hay leads ya
  gestionados dentro de la etapa, muestra el denominador por separado.
- El buscador incorpora a su derecha un rango inclusivo **Desde / Hasta** sobre
  `last_interaction_at` en UTC-6, exactamente la fecha mostrada encima de
  **Ver chat**. El rango actualiza lista, etapas, Agenda y gráfico.
- “Sin llamar” se deriva de `status_source = 'auto'`; no se hace una consulta
  extra a `lead_calls`, Supabase o Icomfly para pintar el gráfico.

### Leads de WhatsApp: reparto automático entre asesoras (noviembre 2026)

- Interruptor por tienda en **Configuración → Reparto automático de leads**
  (apagado por defecto; solo `config` o `usuarios`). API
  `GET/POST /api/leads/assignment-settings`; tabla `lead_assignment_settings`
  (migración `20261107120000_lead_assignment.sql`).
- Encendido, el cron `leads-assignment` (cada 5 min) pone dueña en
  `leads.claimed_by` (= `kairo_users.id`) / `claimed_at` a los leads abiertos que
  el tablero muestra en **Hoy** y **Seguimiento** (ventana de 30 días), en el
  mismo orden de la cola (`buildWorkQueue`, luego Seguimiento del más reciente).
  Reglas puras en `lib/leads-assignment.ts`; base en
  `lib/leads-assignment-server.ts`.
- Reciben leads las personas con `leads` en la tienda, sin `leads_equipo` ni
  `usuarios`, que Productividad muestra como **Activa**. Los sin dueña van a la
  activa que menos recibió de ese tipo en las últimas 2 h (ver abajo). Si las
  cargas difieren en más de 10 se emparejan (diferencia ≤ 1) moviendo solo leads
  que su dueña no trabajó desde `claimed_at` y que nadie trabajó en 30 min
  (`lead_calls` y llamadas). Una dueña Desconectada más de 2 h devuelve lo no
  trabajado al reparto. Sin ninguna activa, no se toca nada.
- Tablero: con el reparto encendido la asesora arranca en **Mis leads** (puede
  ver **Todos**); supervisión ve todos con filtro por asesora y **Sin asignar**.
  Las tarjetas dicen «Asignado a …», Productividad suma la columna
  **Asignados** y el buscador sigue buscando en todos los leads. Apagado, todo
  se ve como antes y `claimed_by` se ignora.

#### Tope, mezcla y leads atrapados (23/12/2026)

El 22/12 a las 8:23 una asesora de Costa Rica recibió 14.681 leads de golpe por
ser la única activa; como los nuevos iban a la de menor total, después casi no
recibía ninguno. En Honduras pasaba lo mismo. Reglas en `lib/leads-assignment.ts`:

- **Tope:** `ASSIGNMENT_MAX_PER_ADVISOR_PER_RUN` (25) por asesora y corrida, sin
  dueña primero. Lo que no entra espera: los liberables siguen a nombre de su
  dueña y los sin dueña los ven todas en «Mis leads». `stats.en_espera` lo cuenta.
- **Nuevos por lo recibido, no por el total:** `receivedInWindow` cuenta, por tipo
  (pago o segmento), los leads que entraron en las últimas 24 h y se asignaron en
  las últimas 2 h. Va a la que menos recibió de ese tipo. La ventana es corta para
  que quien entra tarde no se lleve seguidos los pagos y carritos. El rebalanceo
  no quita esos leads recién recibidos (`esRecienRecibido`).
- Los liberados no van a quien ya carga más que el promedio de las activas. Lo ya
  acumulado se corrige solo con el rebalanceo (40 por corrida).
- **Trabajados que quedan atrapados:** si la dueña no vuelve, lo que toca hoy se
  libera a las 24 h y el resto a las 72 h; si ya no está en Leads, enseguida.
  Nunca lo que alguien tocó en los últimos 30 min. Necesita la migración
  `20261223120000_lead_assignment_worked_release.sql`; sin ella no se liberan.
- **Tablero:** `components/AsignacionDetalle.tsx` explica qué tiene cada persona
  (sin llamar, trabajados, urgentes, recibidos hoy) con los mismos leads que
  cuentan los botones (`assignmentDetails`).

#### Quién ha tenido cada lead (26/12/2026)

- `lead_owner_history` (migración `20261226120000_lead_owner_history.sql`): una
  fila por traspaso con quién lo tenía y desde cuándo, a quién pasó y el motivo
  (`nuevo`, `liberado`, `trabajado`, `rebalanceo`). La escribe
  `lead_assignment_apply` en la misma sentencia que cambia `claimed_by`: si algún
  día otra cosa escribe esa columna, debe anotar también el traspaso.
- La ficha del lead lo muestra en **Quién lo ha tenido**
  (`components/LeadOwners.tsx`, reglas en `lib/leads-duenas.ts`), con lo que hizo
  cada persona mientras lo tuvo. Llega en `GET /api/leads/[leadId]/history`
  (`duenas`). Sin la migración solo sale quién lo tiene ahora.
- Lo anterior a la migración no se puede reconstruir.

## Telefonía Telnyx (reemplazo de Zadarma, noviembre 2026)

Se cambia con `TELEFONIA=telnyx` en Vercel (sin la variable sigue Zadarma). Solo
se monta UN teléfono por página (`components/TelefonoWeb.tsx`): con los dos, la
asesora quedaría registrada en dos centralitas a la vez.

### Por qué Telnyx

Con Zadarma el botón "Llamar" pide un callback: la centralita timbra primero el
navegador de la asesora y solo cuando ella contesta marca al cliente. Casi todos
los problemas de telefonía salieron de esa primera pata (ver abajo: "el cliente
nunca sonó", la extensión que sale pero no entra, el widget que tapa la
pantalla). Con Telnyx el navegador marca al cliente **directo**, una sola
llamada, con `@telnyx/webrtc` y una barra de llamada nuestra.

### Cómo funciona

1. Cada asesora tiene una credencial en la Credential Connection
   (`TELNYX_CONNECTION_ID`). Kairo la crea sola la primera vez que abre Leads
   y la guarda en `payroll_staff.telnyx_credential_id`: no hay extensiones que
   asignar a mano.
2. `components/TelnyxPhone.tsx` pide un token (`/api/telnyx/token`, JWT de esa
   credencial) y se conecta.
3. "Llamar" pide `/api/telnyx/llamada`: el número sale del lead o del pedido
   (`lib/llamada-destino.ts`, el mismo que usa Zadarma; nunca de la pantalla),
   el caller ID del país de la tienda (`TELNYX_CALLER_ID_CR`, `_HN`, `_MX`), y
   se crea la fila de la llamada. El navegador marca con un `clientState` que
   lleva solo el id aleatorio de esa fila.
4. Telnyx avisa `call.initiated / answered / hangup / recording.saved` a
   `/api/telnyx/webhook`, firmado con Ed25519 (`TELNYX_PUBLIC_KEY`; sin llave
   no se acepta nada). El webhook encuentra la fila por el `clientState` y la
   completa.

Las llamadas van a la **misma tabla** que las de Zadarma (`zadarma_calls`,
`provider = 'telnyx'`) y con las mismas palabras de estado (`answered`, `busy`,
`no answer`, `cancel`...): el historial del lead, la "última llamada" y la
productividad no cambian. La duración se cuenta desde `answered_at` (cuando
contestó el cliente) hasta el colgado.

Grabar: `TELNYX_GRABAR=1` (apagado por defecto: hay que avisarle al cliente).
Arranca con `record_start` al contestar (mp3, dos canales). Encendido en
Vercel desde el 07/11/2026; las asesoras avisan de palabra que la llamada se
graba (no hay mensaje automático).

Grabaciones guardadas en Kairo (`lib/grabaciones.ts`, migración
`20261107130000_call_recordings.sql`): los enlaces de Telnyx vencen en ~10
minutos, así que el mp3 se copia al bucket **privado** `call-recordings`
(`<tienda>/<yyyy>/<mm>/<id de la llamada>.mp3`, columna
`zadarma_calls.recording_path`):

1. Al llegar `call.recording.saved`, el webhook guarda `recording_id`,
   `is_recorded` y `record_url` y copia el mp3 **después de responder**
   (`lib/segundo-plano.ts`, el `waitUntil` de Vercel; Next 14 no tiene `after()`).
2. El cron `call-recordings` (cada 15 min, minutos 4/19/34/49) copia lo que
   faltó: pide un enlace nuevo con `GET /v2/recordings/{recording_id}`
   (`data.download_urls.mp3`) y, con el cupo que quede, intenta las viejas de
   Zadarma cuyo enlace siga vigente. Un 4xx (enlace vencido) o 6 fallas dejan la
   llamada como «Grabación no disponible» (`recording_attempts`). Sin
   `TELNYX_API_KEY` solo intenta las de Zadarma.
3. Escuchar: `GET /api/calls/[id]/recording` (Leads, Gestión o Novedades + la
   tienda de la llamada) redirige a una URL firmada de 10 minutos. Si todavía no
   se copió responde 409 «Grabación procesándose»; nunca entrega el enlace del
   proveedor. En el historial del lead, la bitácora del pedido y la novedad cada
   llamada grabada muestra «Escuchar» (`components/GrabacionLlamada.tsx`).

Las llamadas hechas desde Gestión de pedidos o Novedades guardan el pedido en
`zadarma_calls.order_name`; el historial del pedido y de la novedad
(`lib/llamadas-historial.ts`) las busca por pedido **o** por teléfono, sin
repetir. Las de Zadarma (las crea su webhook) no llevan pedido.

El número que ve el cliente tiene que ser local: un +1 de Estados Unidos en
Costa Rica u Honduras se contesta mucho menos.

Una tienda sin número de su país (El Salvador, 04/12/2026) llama con el número
de Estados Unidos de la cuenta: `TELNYX_CALLER_ID_US` si existe, o el +1 que
tenga la variable de otra tienda (`callerIdDeEstadosUnidos` en `lib/telnyx.ts`).
Nunca toma el número local de otro país. Al crear su variable propia
(`TELNYX_CALLER_ID_SV`) deja de usar el prestado; la tarjeta "Telefonía Telnyx"
dice cuál está usando cada tienda.

Diagnóstico: tarjeta "Telefonía Telnyx" en `/admin/settings` (qué variable
falta, qué número ve cada tienda, si graba).

## Telefonía Zadarma (llamadas desde la laptop de la asesora)

### Decisión: Zadarma directo, no Teamsale

Teamsale es el CRM propio de Zadarma. Su API (`/v1/zcrm/...`: clientes, leads,
acuerdos, tareas) sirve para leer/escribir datos **dentro de Teamsale**, no para
marcar un teléfono. Adoptarlo significaría un segundo CRM en paralelo a Kairo,
con los leads y pedidos duplicados y las asesoras trabajando en dos pantallas.

Kairo ya es el CRM: tiene el lead, la conversación, el historial y el pedido.
Lo único que falta es el teléfono, y eso lo da la **centralita de Zadarma**
directamente (API `/v1/...` + widget WebRTC). Teamsale solo tendría sentido si
en algún momento se decide que el equipo viva dentro de Teamsale, y entonces la
integración sería la inversa: Teamsale como fuente y Kairo consumiendo
`/v1/zcrm/customers`.

### Cómo llama la asesora

1. Cada asesora tiene una extensión de la centralita (`499499-100`, `-101`, …)
   guardada en `payroll_staff.zadarma_sip`.
2. Al abrir `/admin/leads`, `ZadarmaWebphone` pide a
   `/api/zadarma/webphone` la llave temporal del widget WebRTC
   (`/v1/webrtc/get_key/`, vive 72 h, se cachea 12 h en memoria del proceso) y
   monta el widget: **el navegador queda registrado como su teléfono**.
3. `CallButton` (encabezado del drawer del lead) llama a `/api/zadarma/call`,
   que ejecuta `/v1/request/callback/` con `from` = su extensión y `to` = el
   teléfono del lead. Zadarma timbra la extensión (suena el navegador, la
   asesora contesta con su diadema) y enseguida marca al cliente.
4. La centralita reporta el ciclo de vida a `/api/zadarma/webhook`, que escribe
   el CDR en `zadarma_calls`.

El teléfono del cliente **no se toma del cuerpo del request** cuando hay
`lead_id`: se lee del lead en Supabase, para que el navegador no pueda pedir
llamadas a números arbitrarios contra el saldo de la cuenta.

### Dos formatos de extensión (no son intercambiables)

Zadarma no usa el mismo formato en todos sus métodos y el castigo por
equivocarse no siempre es un error:

| Dónde | Formato | Si te equivocas |
| --- | --- | --- |
| Widget WebRTC y `/v1/webrtc/get_key/` | login completo (`499499-100`) | el widget no carga |
| `sip` de `/v1/request/callback/` | extensión corta (`100`) | `Field "sip" could be only SIP or PBX number` |
| `from` de `/v1/request/callback/` | extensión corta (`100`) | **responde `success` y no timbra nada** |
| URL de `/v1/pbx/internal/<ext>/status/` | extensión corta (`100`) | el estado queda siempre en "sin dato" |
| `internal` que llega en los webhooks | extensión corta (`100`) | el CDR no atribuye la llamada a nadie |

Los tres últimos son los peligrosos porque **no dan error**: la petición se
acepta, o el dato simplemente llega vacío. Esta integración falló cuatro veces
por lo mismo antes de que quedara centralizado. Se guarda el login
completo (es lo que muestra el área personal) y `toShortExtension` convierte
en el único lugar que lo necesita.

### El teléfono se monta oculto

El widget tiene que estar **montado** siempre: es lo que registra la extensión
en la centralita, y sin registro no hay dónde timbrar. Pero no tiene que estar
**visible** siempre — flotando sobre el tablero todo el día solo estorba.

Se monta oculto (`display:none`, que no corta el registro SIP ni el audio: eso
es red, no pintado) y aparece cuando:

- la asesora pulsa **Llamar** — `CallButton` emite `kairo:webphone-show`, y por
  eso el teléfono ya está a la vista cuando la centralita timbra unos segundos
  después;
- ella lo abre con el botón redondo de teléfono de la esquina.

**No se oculta solo al colgar.** Se intentó, envolviendo `RTCPeerConnection`
para saber cuándo terminaba la llamada, y se revirtió: el widget dejó de
inicializarse (`WebrtcPhoneInterface is not defined`) y sin teléfono no hay
nada que ocultar. La lección: el widget depende de globales del navegador y es
frágil a que se los toquen, aunque el envoltorio sea transparente. Poder
llamar vale más que la comodidad de que se cierre solo.

Si en el futuro alguien quiere que se cierre solo: el problema es saber cuándo
terminó la llamada, y el widget no lo dice. **No lo busques en
`RTCPeerConnection`** — ya se probó envolverlo y rompió la carga del widget.
Cualquier intento nuevo tiene que probarse contra una llamada real antes de
llegar a producción, porque el fallo no aparece en tests ni en el build.

**Las llamadas entrantes se escuchan pero hay que abrir el teléfono para
contestar**: el audio suena aunque esté oculto. El botón redondo existe también
para eso.

### El widget va por encima de los drawers

El script de Zadarma inyecta el widget en `<body>` con su propio `z-index` y
no expone forma de configurarlo, así que los drawers de Kairo (`z-50`) lo
tapaban.

El desplazamiento **suma** al `z-index` que cada nodo ya traía, no lo
reemplaza. Fijar el mismo valor a todos aplana el apilado interno del widget:
sus capas quedan empatadas, decide el orden del DOM, y una capa que debía ir
detrás termina delante comiéndose los clicks — así se rompió el botón de
colgar la primera vez.

Antes de este arreglo, los drawers lo tapaban: para contestar había que cerrar el pedido y se perdía lo que se
estaba leyendo. `ZadarmaWebphone` observa lo que el script agrega al montar y
le fija un `z-index` por encima de todo lo nuestro. Se observa por markup
añadido y no por clases/ids de Zadarma a propósito: esas cambian con cada
versión del widget y el fallo volvería sin que nadie lo note.

La esquina donde aparece sale del área personal (`GET /v1/webrtc/`), así que
si tapa algo importante se mueve desde Zadarma, sin deploy.

### "No me timbra": cómo se diagnostica

La tarjeta de telefonía de `/admin/settings` lista **cada extensión con su
dueña y si tiene un teléfono registrado** (`/v1/pbx/internal/<SIP>/status/`).
Es la distinción que más cuesta ver, porque el widget puede estar abierto y
verse perfecto sin haber registrado la extensión — y en ese caso la centralita
responde `failed` sin explicar nada.

"Sin registrar" con el widget abierto: revisar permiso de micrófono del
navegador y la contraseña / restricción por IP de esa extensión en Zadarma.

**Ojo: el estado es una foto del momento en que se carga la página.** Si esa
asesora no tiene Kairo abierto, "sin registrar" es lo esperado y no significa
nada. Confirmar siempre con ella dentro de `/admin/leads`.

#### Separar "es su máquina" de "es la extensión"

Cuando a una asesora no le timbra, **reasignarle una extensión libre** resuelve
la duda en 30 segundos: si con la nueva le timbra, el problema es la
configuración de la extensión anterior en Zadarma; si tampoco, es su navegador.

Pasó con la extensión 103 (agosto 2026): podía **marcar** sin problema
—conversaciones reales de varios minutos— pero la centralita nunca pudo
**entregarle** una llamada: 11 intentos, 11 `failed`, mientras la 100 y la 104
timbraban bien. La misma persona en la 102 funcionó al primer intento. Una
extensión puede estar sana para salir y rota para entrar, y desde Kairo se ve
igual.

El mismo estado aparece junto al selector del catálogo de personal, para verlo
al asignar. En ambos sitios va **con texto y no como un punto de color**: un
punto sin etiqueta no se encuentra ni se entiende, y este dato solo sirve si
se lee de un vistazo.

### Las dos patas del click-to-call

`/v1/request/callback/` **no marca al cliente de una**: primero timbra la
extensión de la asesora y solo cuando ella descuelga marca al cliente. Para la
centralita son dos llamadas distintas, cada una con su `pbx_call_id`, y las dos
llegan como `NOTIFY_OUT_*`.

En la pata de timbrado Zadarma **invierte los papeles**: `destination` es la
extensión y `internal` trae el número del **cliente**, porque ese es el
identificador que se le muestra a la asesora para que sepa a quién va a llamar.
`readOutgoingLegRoles()` lo endereza: si el destino es una extensión (100–999)
y el origen no, están cambiados.

Sin eso, la pata de timbrado quedaba en el CDR como una llamada “al número
100”: sin lead (ningún cliente tiene ese teléfono) y sin asesora (el campo de
la extensión traía un celular). Y es justo el caso que hay que poder ver —
**la asesora no contesta su propio teléfono y el cliente nunca suena**. Pasó en
agosto 2026: dos llamadas aparecían como `cancel · 0s` y se leían como “el
cliente colgó”, cuando el cliente jamás fue marcado.

Los estados `agent_ringing` / `agent_answered` / `agent_no_answer` los pone
Kairo, no Zadarma, y se cuentan **desde la asesora**: el timeline dice “tu
teléfono web no contestó: el cliente nunca sonó” en vez de “Saliente ·
cancelada”, que echaba al cliente la culpa de algo que pasó de este lado. La
pata que sí contestó se guarda pero no se muestra: la llamada real al cliente
viene enseguida como su propia fila y se vería cada llamada dos veces.

Como efecto secundario esto también separa dos fallas que se veían iguales: la
extensión que **marca** bien pero a la que **nadie puede llamar** (caso 103,
arriba) ahora se distingue en el CDR sin tener que mirar si `phone` son tres
dígitos.

### Dónde se puede llamar

El botón vive en dos pantallas, y cada una **necesita también el widget
montado** (`ZadarmaWebphone`): sin él la centralita timbra una extensión que
ningún navegador tiene registrada.

- `/admin/leads` → drawer del lead: llama con `lead_id`.
- `/admin/finance` → drawer de Gestión de pedidos: llama con `order_name`.

En ambos casos el teléfono se lee de la base (del lead o de `shopify_orders`),
nunca de lo que manda el navegador. El resultado de la llamada lo sigue
registrando la asesora a mano con los botones que ya existían
(Contestó / No contesta / Buzón…): la centralita reporta `answered` también
cuando contesta un buzón, así que no se pre-selecciona nada.

### Kairo es solo para llamadas SALIENTES

Decisión de negocio (agosto 2026): **las asesoras no atienden llamadas
entrantes desde Kairo**. El seguimiento entrante va por WhatsApp; el teléfono
web existe solo para llamar.

Eso **no se implementa en Kairo, se configura en Zadarma**: en el escenario de
llamadas entrantes se sacan las extensiones de las asesoras, y así la
centralita nunca les timbra. Hacerlo del lado de Kairo sería tapar el síntoma —
la extensión seguiría registrada, la centralita seguiría timbrándola y el
sonido igual sonaría, solo que con el widget escondido.

Las entrantes **se siguen registrando** en `zadarma_calls`: el webhook recibe
`NOTIFY_START` de todas las llamadas de la cuenta, timbre donde timbre. O sea
que se puede ver quién llamó y no fue atendido aunque nadie conteste.

Consecuencia útil: con las entrantes apagadas, **si el teléfono web suena es
siempre la propia llamada saliente de la asesora**. Deja de haber ambigüedad y
el aviso del botón puede ser tajante: "contestá el verde".

### Por qué el timbre intermedio no se puede quitar

La pregunta sale sola: si solo hay salientes, ¿para qué timbrar primero a la
asesora? Porque así funciona `/v1/request/callback/`, y la única forma de
evitarlo sería que el widget marcara él mismo desde el navegador.

**No se puede: Zadarma no expone API para eso.** Verificado en el navegador —
`window.ZadarmaWebphoneAPI` y `window.zdrmWebrtcPhoneInterface` son clases
cuyo prototipo tiene solo `constructor`, y las instancias (`zdrmWebPhone`,
`zdrmWebrtcPhone`, `webRTCSocket`) están `undefined` a nivel de ventana: el
teléfono vive en un closure.

Llegar a él exigiría hurgar en las tripas del widget, que es exactamente lo
que rompió producción dos veces (ver la nota de `lib/webphone.ts`). El timbre
intermedio se queda, y lo que se arregla es que el aviso lo explique.

### La extensión la tiene quien llama (26/12/2026)

Las extensiones se prestan (`zadarma_prestamos`, `lib/zadarma-prestamos.ts`). Con
5 extensiones y 5 personas con Kairo abierto, la sexta no podía llamar aunque
hubiera como mucho 3 llamadas a la vez. Reglas (migración
`20261226190000_zadarma_extension_al_llamar.sql`):

- **Al abrir Kairo** se toma una solo si hay libres. Si no, el teléfono queda en
  **reposo** (`EstadoTelefono.reposo`), sin avisar nada: no es un error.
- **Al pulsar «Llamar»** sin extensión, el servidor toma la de quien lleva más
  tiempo sin llamar (primero quien no ha llamado) y el botón marca solo. Se pide
  el número a la vez que se conecta. Un clic siempre basta.
- **Nunca** la de alguien en llamada: `llamada_hasta` se renueva cada minuto
  mientras dura (`en_llamada` en la señal de vida) y se borra al colgar (`fin`).
- A quien se la tomaron se entera al marcar (`extension_perdida`, 409) o en la
  siguiente señal de vida; consigue otra igual, al llamar.
- A una página abierta antes de este cambio (`dinamica = false`) solo se le quita
  tras 20 min sin llamar.
- En reposo no entran llamadas de clientes a ese navegador.
- La llamada queda a nombre de quien tenía la extensión al marcar
  (`asesoraConExtension`), con 5 s de tolerancia: `call_start` viene sin fracciones.
- Una extensión nueva de Zadarma se agrega en `zadarma_extensiones` (`activa`).

### Asignar extensiones

`/api/zadarma/extensions` lee las extensiones reales de la centralita con
`/v1/pbx/internal/` (devuelve `pbx_id` + números cortos; el login del widget es
la unión: `499499` + `100` → `499499-100`) y marca cuál ya tiene dueño. El
catálogo de personal en `/admin/finance` muestra un selector por persona, así
que asignar una extensión no requiere SQL. Un índice único parcial impide que
dos personas compartan extensión: dos navegadores registrados en la misma línea
se roban las llamadas entre sí.

Si la telefonía no está configurada, la lista llega vacía y el selector no
aparece: el catálogo sigue sirviendo para la planilla igual que antes.

### Seguridad del widget

Zadarma advierte explícitamente que el widget **no debe quedar en una página
pública**: quien la abra puede llamar a cuenta tuya. En Kairo vive solo en
`/admin/leads`, detrás del login del middleware. Mientras el acceso sea una
contraseña de admin compartida, quien la tenga tiene teléfono — otra razón para
mover esto a Supabase Auth.

### Identidad de la asesora

Kairo todavía entra con una sola contraseña de admin, así que "quién soy" sigue
siendo el selector de asesora (`payroll_staff`) que ya usaban el composer, la
barra de gestión y crear pedido. Esa clave vivía duplicada en tres componentes
y ahora está en `lib/vendedora.ts`, que además emite un evento: el teléfono web
necesita enterarse en el acto de que cambió la asesora para registrarse con SU
extensión. Cuando llegue Supabase Auth, esto se reemplaza por el usuario real.

Cambiar de asesora con el widget ya montado exige recargar la página (el widget
de Zadarma no se reinicializa dos veces sin dejar dos teléfonos peleando por la
línea); el aviso lo dice explícitamente.

### Archivos

- `lib/zadarma.ts`: cliente firmado (`Authorization: key:base64(hex(hmac_sha1(
  metodo + params + md5(params))))`), extensiones, widget key, callback, enlace
  de grabación, verificación de firma de webhooks.
- `lib/zadarma-calls.ts`: extensión por asesora, CDR y cruce teléfono → lead.
- `lib/vendedora.ts`: asesora activa en el navegador.
- `components/ZadarmaWebphone.tsx`, `components/CallButton.tsx`.
- `app/api/zadarma/{webphone,call,extensions,webhook}/route.ts`.
- `PATCH /api/finance/payroll-staff`: asigna/libera la extensión.
- `supabase/migrations/0029_zadarma_calls.sql`.

Los scripts del widget (`webphoneWebRTCWidget/v9/...?sub_v=1`) y la firma de
`zadarmaWidgetFn` salen del código que Zadarma publica en el área personal
(`my.zadarma.com/marketplace/#tab-webRtc` → "Código del widget"); si suben la
versión, se cambia en `ZadarmaWebphone.tsx`. Ojo con el sexto argumento: ahí se
pasa un **objeto** `{right:'10px',bottom:'5px'}`, no una cadena.

La forma y la esquina no se fijan en el código: se leen de `GET /v1/webrtc/`,
que devuelve los ajustes del área personal. Cambiar la apariencia es un click
en Zadarma, no un deploy.

### Diagnóstico

`/admin/settings` muestra una tarjeta de telefonía que responde "por qué no
timbra" sin entrar a Zadarma: saldo (sin saldo la centralita responde
`disposition: "no money"` y la asesora solo ve que no entra la llamada),
dominio autorizado para el widget, URL y eventos de notificación, huso horario
frente a `ZADARMA_TIMEZONE_OFFSET`, y cuántas extensiones están asignadas.

El botón **Configurar notificaciones** apunta la centralita a
`/api/zadarma/webhook` y enciende los seis eventos del ciclo de vida vía
`POST /v1/pbx/callinfo/url/` y `/v1/pbx/callinfo/notifications/`, en vez de
hacerlo a mano en el panel. Zadarma valida la URL con `zd_echo`, así que solo
funciona contra un deploy ya publicado.

### Límites de la API

100 solicitudes por minuto en general y 3 por minuto en los métodos de
estadística. Por eso la llave del widget se cachea 12 h en memoria del proceso
y el CDR se arma con los webhooks en vez de sondear `/v1/statistics/pbx/`.

### Reglas

- `zadarma_calls` es el CDR técnico (quién marcó, a quién, duración,
  grabación). **No reemplaza a `lead_calls`**, que sigue siendo la gestión
  comercial que registra la asesora ("no contestó", "casi cierra"). El timeline
  del drawer (`getLeadHistory`) mezcla ambos: las llamadas aparecen con
  `kind: "phone"` y las gestiones con su `kind` de siempre. Si la migración
  0028 no está aplicada, el timeline sigue mostrando solo las gestiones.
- El webhook se autentica con la firma HMAC del propio evento, no con la cookie
  de sesión, por eso está en `PUBLIC_PATHS` del middleware. La IP de origen
  (185.45.152.40/30) se registra como señal, pero no es la única defensa porque
  depende de la cadena de proxies.
- El webhook responde 200 aunque falle la escritura: reintentar no arregla un
  error de base y Zadarma deja de mandar el resto del ciclo si recibe un error.
- Los eventos llegan en varias partes y pueden desordenarse; el upsert solo
  escribe los campos presentes para que un evento tardío no borre lo ya sabido.
- Sin `ZADARMA_API_KEY`/`ZADARMA_API_SECRET`, o sin extensión asignada, el
  tablero funciona igual: solo desaparece el teléfono.

### Pendiente

- Reproducir la grabación desde el timeline (`zadarma_calls.record_url` ya se
  guarda; falta el reproductor y decidir quién puede oírla).
- Marcar llamadas perdidas entrantes como leads que requieren atención.
- Productividad por asesora con datos de la centralita (hoy solo cuenta
  gestiones manuales).

### Pending Supabase migrations (run in SQL Editor, idempotent)
At the time of writing these were not yet confirmed applied in production — check
`supabase/migrations/README.md` for current state:
- `0003_shopify_orders_note_columns.sql` — fixes the statement-timeout on page load.
- `0005_customer_name_parts.sql` — first/last name columns (Moovin tracking needs
  `last_name`).
- `0006_moovin_tracking.sql` — Moovin status cache. Until applied, Moovin works
  on-demand but nothing is cached and reconciliation stays empty.
- `0010_icomfly_dispatch.sql` — Estado de Despacho (icomfly_orders / icomfly_agents
  + columnas en payroll_staff). Hasta aplicarla, el tab “Despacho” queda vacío.
- `0029_zadarma_calls.sql` — Telefonía Zadarma (`payroll_staff.zadarma_sip` +
  `zadarma_calls`). Hasta aplicarla, el botón “Llamar” y el teléfono web quedan
  deshabilitados; el resto del tablero de leads no se ve afectado.

## Open Questions

- Should product cost be counted only when an order is delivered?
- How should inventory loss be handled for not-delivered orders?
- Are numeric-only settlement orders from another store/source?
- Should weekly settlements map to a calendar week, a custom date range, or both?

## Incident 2026-07-18: 504 on finance orders

### Symptom

- Vercel reported a high-severity increase in 504 responses for
  `/api/finance/orders` while Supabase was timing out.
- The Orders screen could remain loading, show a partial history, or temporarily
  drop to zero rows.

### Root cause

- The first Orders render made three concurrent requests for the same assembled
  historical dataset: table rows, operational counts, and courier guides.
- A failed read of `finance_dataset_cache` was indistinguishable from a confirmed
  cache miss. Every request therefore attempted to rebuild the complete history.
- Single-flight protected one warm Vercel process only; parallel cold instances
  could still rebuild the same store at the same time.

### Fix and invariants

- The first Orders request now returns the first table page, operational counts,
  settlement counts, and courier guides together with `metadata=1`.
- KPI loading waits for the operational dataset instead of starting another
  reconstruction at the same time.
- Only a confirmed L2 cache miss may trigger a cold build.
- A Supabase/L2 read failure serves the last L1 value when available. Without a
  stale value it returns HTTP 503 with `Retry-After`, never a full rebuild.
- L2 reads, writes, and cold builds have explicit time limits and a short failure
  backoff. The browser preserves the last valid table after transient failures.

### Runbook

1. Check Vercel errors for `/api/finance/orders` and Supabase project health.
2. Confirm `finance_dataset_cache` is readable for the affected `store_id`.
3. Do not purge the cache while Supabase is degraded; stale operational data is
   safer than forcing concurrent historical rebuilds.
4. After recovery, use Refresh once and verify that the initial Orders request
   includes `metadata=1` and returns HTTP 200.

## Incident 2026-07-21: finance orders 503 / "0 pedidos" (table bloat)

### Symptom

- `/admin/finance` showed **0 pedidos**, all operational KPIs at `0/0`, and the
  banner **"Datos operativos temporalmente no disponibles. Reintenta en unos
  segundos."** — even though Supabase reported Healthy and the metadata line still
  recognised ~15,558 Shopify orders. The data existed; reading it failed.

### Root cause

- **Severe table bloat / stale planner stats** on the finance tables. They are
  rewritten wholesale very often, and autovacuum was not keeping up (Postgres logs
  showed `autovacuum worker took too long to start; canceled`):
  - `finance_dataset_cache`: 62 MB for 18 live rows (hourly cron × 8 sections × 2
    stores, each a multi-MB payload → dead versions piled up).
  - `moovin_tracking`: 19 MB for ~10k rows; `logistics_rows`: 63 MB;
    `settlement_rows`: 19 MB. Several reported `n_live_tup = 0` (never analysed),
    so the planner seq-scanned inflated heaps.
- Effect: the L2 cache read (`SELECT payload …`) and the source-table scans took
  **10–46 s**, exceeding the 20 s L2 read timeout and the 45 s cold-build timeout.
- A **database restart** (`the database system is starting up` /
  `terminating connection due to administrator command` in the logs) left caches
  cold; the first reads hit disk over the bloated heaps and every finance read
  fell to HTTP 503.
- Secondary bug: the L2 write fallback `writeL2LegacyFull` upserted with
  `onConflict: "store_id"`, but the post-0021 PK is `(store_id, section)`. Postgres
  rejected it (`there is no unique or exclusion constraint matching the ON CONFLICT
  specification`), so when the per-section write timed out under load, the fallback
  also failed and nothing was persisted.

### Fix and invariants

- **Reclaimed the bloat (production, one-off):** `VACUUM (FULL, ANALYZE)` on
  `finance_dataset_cache`, `moovin_tracking`, `logistics_rows`, `settlement_rows`,
  plus `ANALYZE` on `shopify_orders` / `icomfly_orders` / `forza_tracking`. Reads
  dropped from 10–18 s to ~80 ms; the `logistics_rows` store scan from 14–46 s to
  ~33 ms.
- **Prevented recurrence:** migration `0023_finance_autovacuum_tuning.sql` lowers
  the autovacuum/analyze thresholds on those churny tables so vacuum runs long
  before 20% of the table is dead (the default is far too late for tables rewritten
  in full).
- **Write path repaired:** `writeL2LegacyFull` now conflicts on
  `(store_id, section)`, so the degraded-mode write actually persists.
- **UI never shows a false zero:** the Orders table keeps the last valid result on
  a transient failure and shows an inline **Reintentar** button. If a store has
  never loaded successfully it renders an explicit error state instead of an empty
  "0 pedidos" table, and switching stores clears the previous store's rows so a
  failure never leaks another store's data.

### Runbook

1. If finance reads are slow or 503, check table bloat first:
   `SELECT relname, n_live_tup, n_dead_tup, pg_size_pretty(pg_total_relation_size(relid))
    FROM pg_stat_user_tables WHERE relname IN
    ('finance_dataset_cache','moovin_tracking','logistics_rows','settlement_rows','shopify_orders');`
2. If a table is far larger than its live-row count implies (or `last_analyze` is
   null), run `VACUUM (FULL, ANALYZE) <table>;` (small tables, seconds; brief lock).
3. Confirm migration `0023` is applied (`SELECT reloptions FROM pg_class WHERE
   relname='finance_dataset_cache';` should list the autovacuum overrides).
4. Reload `/admin/finance`; the initial Orders request should return HTTP 200 in
   well under 20 s.

## Escalabilidad de /api/finance/orders (rediseño por fases)

### Problema

El endpoint hoy baja TODO el dataset de la tienda (blob JSONB en
`finance_dataset_cache`), lo descomprime en memoria y **filtra, cuenta y pagina
en JavaScript** sobre las ~15k filas. El estado de seguimiento y el de
liquidación son campos DERIVADOS (`getEffectiveTrackingStatus` +
`mergeDispatchIntoTracking` + trazas), por eso hoy se calculan en memoria sobre
el dataset completo. Es O(todo) por request: a 100k pedidos el parse pasa de
>10MB, la RAM y los cold builds se disparan y el módulo vuelve a caer.

### Solución: índice materializado + SQL (O(página))

Materializar por pedido los campos derivados como FILAS reales indexables y mover
filtro/paginación/conteos a SQL:

- **`finance_order_index`** (migración 0024): una fila por pedido con
  `tracking_filter`, `effective_status`, `settlement_count`, `is_delivered`,
  `order_date`, `shopify_created_at`, `cod_amount`, `guide_number`, `courier`,
  `search_lower` / `search_compact` (búsqueda GIN trigram) y `detail` JSONB (el
  `RowWithTraces` que pinta la tabla). PK e índices liderados por `store_id`
  (aislamiento por tienda). Autovacuum agresivo (misma rotación que 0023).
- **Derivación con paridad exacta**: `lib/finance-order-index.ts`
  (`buildOrderIndexRecords`) replica byte a byte `resolveRows` del endpoint y
  `matchesOrderSearch`. Cubierto por `tests/finance-order-index.test.ts`.
- **Búsqueda en servidor sin cambiar semántica**: `search_lower` (campos en
  minúscula unidos por `\n`) reproduce `text.includes(rawQuery)` y
  `search_compact` (campos `normalizeSearchText` unidos por `\n`) reproduce
  `compactText.includes(compactQuery)`; como ni `rawQuery` ni `compactQuery`
  contienen `\n`, un `LIKE '%q%'` no cruza el separador → equivale al match por
  campo.

### Fases

- **Fase 1 (hecha, aditiva):** tabla + el cron `finance-index` la puebla
  `refreshFinanceDatasetCache(store, { writeOrderIndex: true })`, 1/hora/tienda.
  Las mutaciones NO la escriben (no cargan 15k filas por cambio) y **nada la lee
  todavía** — riesgo cero. Sirve para validar paridad contra la implementación en
  memoria.
- **Fase 2 (pendiente):** reescribir `/api/finance/orders` para leer de la tabla
  (WHERE store_id + filtros, `LIMIT/OFFSET` o keyset, conteos con
  `COUNT(*) FILTER (...)`), detrás de un flag, verificando que los números salen
  idénticos a la UI actual.
- **Fase 3 (pendiente):** activar el flag, borrar el camino en memoria y la
  sección `rows` del blob. Operativo (índice) y financiero (`/summary`,
  `product-costs`, `expenses`) quedan totalmente desacoplados.

## WYN tracking sync (Costa Rica)

- WYN is isolated to store `mireva-cr` (`store_id=1`) and guides beginning with
  `MLCR`. Honduras and future stores are never included in this job.
- `GET/POST /api/cron/wyn` reviews at most 12 uncached or stale guides per run,
  sequentially and with a three-second pause between requests. Vercel schedules
  it every 30 minutes; `CRON_SECRET` protects the endpoint when configured. This
  pacing is intentional because WYN starts responding with HTTP 429 after bursts
  of roughly 15 tracking requests.
- Results are persisted in the shared `courier_shipments` registry by
  `(store_id, courier_code, guide_number)`, always with `courier_code=wyn`. This
  keeps WYN isolated from Moovin and from every other store without an extra table.
- Terminal results are not requested again: `delivered`, `returned`,
  `not_delivered`, and `cancelled`. Non-terminal results are eligible again after
  three hours.
- The provider result is authoritative. Only `delivered` becomes Kairo
  `Entregado`. `Devuelto` and phrases such as `Entregado en direccion de retorno`
  become `No entregado` and must never inflate delivery effectiveness.
- If WYN returns an access-control or rate-limit response, the job stops
  immediately and reports `blocked=true`; every successful result from that run
  is still persisted, and no order status is guessed or changed.
- The courier KPI/report uses the active UI period selector (`Hoy`, `Ayer`,
  `7 dias`, `30 dias`, `Mes`, `Todo`, or `Rango`). The recurring sync only keeps
  the underlying operational state current and does not impose a monthly period.
- Audit 2026-07-18: 165 unique WYN guides were found in Costa Rica Shopify orders.
  The first production sweep confirmed one effective delivery, two shipments in
  route, eleven pending and one unclassified result before WYN rate-limited the
  original burst configuration.
- Paced production validation 2026-07-18: a second run checked 12 guides without
  failures or provider blocking. The persistent WYN cache then contained 27 guides:
  seven `delivered`, one `returned`, five `en_route`, eleven `pending`, and three
  `unknown`. Guide `MLCR000131292SD` is the returned shipment and therefore remains
  `No entregado`; it is not included in the seven effective deliveries.

### Marketing: dashboard del PDF (2026-10-29)

Dashboard con tres vistas, fechas en Costa Rica (hoy, ayer, esta semana, este mes, mes anterior, 7/14/28/30 días y rango hasta 93 días), comparación previa, tendencias de pedidos y productos, alertas y reposición. Campañas: asignación editable a un producto del catálogo persistida por tienda/plataforma/cuenta/campaña; presupuesto diario actual de campaña o suma de conjuntos activos. CPA principal = inversión consultada / pedidos creados; CPA por producto usa gasto asignado / pedidos con ese producto, sin atribución por campaña. Compras Meta reportadas se muestran aparte. Prioridad de productos, CPA USD 8.50 y stock mínimo 100, sin metas manuales adicionales. Planificación por proveedor, plazo, cobertura y entrantes, sin emitir compras; exige stock real para sugerir cantidad. Tablas marketing_campaign_products y marketing_product_plans, migración 20261029212108 aplicada, RLS y acceso exclusivo del servidor. GET/PATCH /api/marketing/settings exige Marketing y Mireva Costa Rica. TikTok y ShipHero siguen pendientes. Ver docs/marketing-mireva-cr.md para fórmulas y verificación.

### Marketing Charlie (2026-10-29)

Cuatro vistas principales en Marketing CR: Decisión financiera, Matriz 4Pi, Control/Testing y Sustracción. Todos los importes del panel en USD con referencia Hacienda vigente y alternativa manual. Ingreso de pedidos creados siempre potencial, no efectivo/utilidad. Roles por nombre con corrección interna; Hero Offer indefinida. Harvest no verificable por combinación en la consulta actual de Meta. Ver docs/marketing-charlie.md. Migración 20261029214847 aplicada con RLS y acceso exclusivamente service_role. No cambiar publicidad automáticamente.


## Upsell durante la confirmación (2026-10-31)

Gestión incorpora «Añadir upsell» en `OrderDrawer`, con producto y variante de
iComfly, cantidad, precio y vista del nuevo total. `POST /api/finance/order-upsell`
crea un pedido nativo con las líneas originales y el upsell, verifica productos,
dirección, total y recaudo, anula el original y confirma el nuevo. Conserva el
importe original (incluidos descuentos) y añade solo el precio acordado del upsell.
El flujo inicial admite contraentrega, antes de cualquier envío a logística.
Exige acceso a Gestión y creación de pedidos según el modelo de permisos activo; rechaza solo lectura.

`order_upsell_replacements` guarda el intento antes de llamar a iComfly, con una
llave única por original y un bloqueo de diez minutos para solicitudes concurrentes.
Tras una respuesta incierta se recupera el pedido por su referencia exacta, sin
repetir la creación. «Continuar y verificar upsell» retoma los pasos pendientes.
`finish_order_upsell` escribe las dos entradas de bitácora y el cierre en una sola
transacción. Tabla y función son exclusivas del servidor/service role. Las pruebas
SQL usan datos ficticios con rollback; la comprobación del navegador usa un
servidor aislado de iComfly. La implementación se publica junto con el conteo de productividad.

El popup «Productividad de despacho» incluye una columna `Upsells` por asesora
y su total. Lee únicamente los reemplazos con `completed_at` dentro del mismo
rango y tienda del reporte; cada reemplazo completado cuenta una vez, sin sumar
unidades adicionales ni intentos pendientes. Una asesora con solo upsells también
aparece en el resumen. La consulta pagina los cierres y conserva los contadores
existentes de despachos y confirmaciones.

El detalle REST de iComfly puede omitir `items` aunque el listado sí incluya las
líneas vinculadas. La lectura del upsell recupera el pedido completo por ID y
tienda desde ese listado en vivo, con paginación acotada; no reconstruye carritos
con la cabecera ni usa líneas de una caché antigua. La búsqueda del pedido
original también acepta `order_number` con `#` inicial y conserva las referencias
largas como texto. Casos de regresión: `IC-74456` y la referencia larga del pedido
interno `821191`.

El subtotal de catálogo se verifica por producto y variante antes de crear cada
upsell y se guarda en `expected.catalog_subtotal`. iComfly puede conservar el
precio negociado en las líneas y recalcular el total con precios de catálogo;
solo ese subtotal previamente verificado (o el subtotal solicitado) autoriza
reconciliar total y recaudo antes de anular el original. Otros importes siguen
bloqueando el reemplazo.

Si alguien cancela el reemplazo en iComfly, no se reactiva automáticamente.
«Iniciar otro upsell» verifica que el reemplazo esté cancelado y sin logística,
y que el original siga siendo reemplazable; archiva el intento con `abandoned_at`
y muestra un formulario nuevo sin crear otro pedido todavía. Índices únicos
parciales conservan un solo intento activo por original y mantienen el historial.

## Conector MCP: Marketing (2026-12-04; publicar en pausa y operar en vivo desde 2026-12-30)

Para que un asistente externo (el Grok Bot del dueño) lea los datos de Marketing
sin entrar a la pantalla. Es un servidor MCP por HTTP: `POST /api/mcp` con
JSON-RPC 2.0 y respuesta JSON, sin sesiones ni streaming (`GET` responde 405).

- **Claves:** se crean y se apagan en Kairo, en Usuarios y accesos › Claves para
  asistentes (permiso `usuarios`; `components/McpKeysSection.tsx`,
  `/api/mcp-keys`). Una por asistente, con nombre y con las tiendas que puede
  leer (solo tiendas con Marketing que quien la crea también ve). La clave
  (`kmcp_` + 43 caracteres) se muestra una vez; en `kairo_mcp_keys` queda solo su
  huella sha256. Apagarla es definitivo y se nota en menos de 30 segundos (la
  comprobación se guarda ese tiempo por instancia). La pantalla muestra el último
  uso (se anota como mucho cada 5 minutos). Crear y apagar quedan en
  `kairo_user_events`.
- **Cómo se manda:** `Authorization: Bearer <clave>` o `X-Api-Key`; para un
  asistente que solo acepta una URL, `/api/mcp/<clave>`. Una clave inválida o
  apagada responde 401; si la base no responde, 503.
- **Clave fija opcional:** `KAIRO_MCP_TOKEN` (32 caracteres o más, Sensitive)
  sigue valiendo si existe, con las tiendas de `KAIRO_MCP_STORES`.
- **Herramientas** (`lib/kairo-mcp-marketing.ts`), todas de lectura:
  `kairo_tiendas` (tiendas, metas y definiciones), `marketing_resumen`,
  `marketing_tendencia_cpa`, `marketing_productos`, `marketing_campanas` (con la
  puja de COST CAP), `marketing_anuncios` (07/12/2026: cada anuncio con conjunto,
  gasto, compras y CPA del píxel, frecuencia, CTR y pedidos con UTM, en 7 y 30
  días; `lib/kairo-mcp-anuncios.ts`, lee `/api/marketing/charlie?scope=ads`) y
  `marketing_gasto_por_cuenta`. Devuelven agregados: ningún nombre, teléfono ni
  número de pedido. Siempre traen CPA real y CPA con todos los pedidos.
- **Mismos números que la pantalla:** cada herramienta lee las rutas
  `/api/marketing/{summary,sources,control,settings,changes,charlie-settings,target,charlie}` y
  arma las cifras con las mismas funciones puras que los componentes. No hay una
  segunda implementación de los cálculos.
- **Cómo lee por dentro** (`lib/kairo-mcp-acceso.ts`, `lib/kairo-mcp-server.ts`):
  una sesión de servicio firmada (id `-1`, permiso `marketing`, 5 minutos) que
  nunca sale del servidor. El middleware le deja pasar solo `GET` a esas
  rutas (`MCP_READ_ROUTES`); cualquier otra ruta o método responde 403. La dirección a la que se lee
  sale de la configuración (`NEXT_PUBLIC_APP_URL` o `VERCEL_PROJECT_PRODUCTION_URL`
  en producción, `VERCEL_URL` en una vista previa), nunca de la petición.
  Lo leído se guarda 2 minutos por instancia.
- **Reglas:** una clave es de solo lectura salvo que se le dé el permiso de
  publicar o el de operar (son dos, y ninguno trae al otro). Una herramienta de lectura nueva devuelve solo agregados; si necesita
  otra ruta, se agrega a `MCP_READ_ROUTES` (solo `GET`) con su prueba en
  `tests/kairo-mcp.test.ts`.
- **Publicar en pausa (30/12/2026):** `kairo_mcp_keys.tiendas_publicar` dice en qué
  tiendas la clave crea anuncios (vacío = solo lectura, como todas las anteriores y
  como `KAIRO_MCP_TOKEN`, que nunca publica). Lo da, al crear la clave, quien tiene
  `usuarios`, `marketing` y `marketing_publicar` y no es solo lectura; siempre dentro
  de las tiendas que la clave lee. Suma cinco herramientas
  (`lib/kairo-mcp-publicador.ts`): `marketing_pub_listar_recursos`
  (con los textos, el botón y el enlace de cada plantilla, y las subcarpetas de
  Drive), `marketing_pub_crear_lote` (hasta 200 archivos), `marketing_pub_estado_lote`,
  `marketing_pub_reintentar_fallidos` y `marketing_pub_cancelar_lote` (descarta lo
  pendiente y lo fallido; no borra nada en Meta). Pasan por la misma cola que la
  pantalla. **Con este permiso no se activa nada**: todo queda en `PAUSED`.
  `tests/kairo-mcp-publicador.test.ts` falla si alguien importa
  `activarPublicacion` ahí. El conjunto base puede ser de otra campaña de la misma
  cuenta si tiene el mismo objetivo y el presupuesto en el mismo lugar.
- **Operar en vivo (30/12/2026):** `kairo_mcp_keys.tiendas_operar`, otro permiso,
  vacío en todas las claves anteriores y siempre en `KAIRO_MCP_TOKEN`. Lo da quien
  puede dar el de publicar. Sin él, estas herramientas no se listan ni se pueden
  llamar (`lib/kairo-mcp-operador.ts`; lo que toca Meta, en
  `lib/marketing-operador-server.ts`): `marketing_pub_activar_lote`,
  `marketing_ads_cambiar_estado` (ACTIVE o PAUSED, hasta 50 ids),
  `marketing_ads_actualizar_presupuesto` (CBO en la campaña, ABO en el conjunto) y
  `marketing_pub_duplicar_campana` (sin conjuntos y en pausa). Nada borra ni archiva.
  - Cada id se lee en Meta antes de tocarlo: si no es de esa cuenta o es de otro
    tipo, no se toca.
  - **Tope:** `presupuesto_max_diario_usd` por clave (vacío = 300 USD al día; máximo
    10 000), por campaña o conjunto. Vale para lo que pone (también al crear un lote)
    y para lo que enciende: cuenta el presupuesto que se gastaría, esté en el
    conjunto o en la campaña (un anuncio dentro de una CBO de 2 000 USD no se enciende
    con un tope de 300), y los conjuntos que arrancarían con una campaña ABO. Un presupuesto total no se puede comparar: lo enciende una
    persona. Otra moneda se convierte con la tasa de Marketing; sin tasa se
    rechaza (`lib/kairo-mcp-tope.ts`; la tasa que fijó el equipo no vence). Pausar no tiene tope. La suma de
    varias campañas la limita otro tope, opcional (ver «Surf scaling»).
  - **Duplicar no deja dos:** cada copia nace con la marca de su renglón de auditoría
    en el nombre. Repetir el mismo pedido sigue con la copia que quedó a medias.
  - Una clave que solo opera ve además las dos herramientas de consulta del Publicador.
  - **Auditoría:** `kairo_mcp_audit_log`, un renglón por escritura, guardado ANTES
    de escribir. `ok` null = no se supo el resultado. Si no se puede guardar, no se
    escribe (`lib/kairo-mcp-auditoria.ts`). No tiene pantalla. Los cambios de
    presupuesto salen además en el historial de Marketing, y comparten su reserva
    con el botón de Kairo.

## Surf scaling: datos intradía, presupuesto base y topes (2027-01-02)

Para que un asistente revise cada hora y suba o devuelva presupuestos según el CPA
del día. **Kairo guarda los datos y calcula una sugerencia; no cambia presupuestos
solo.** Migración `20270102120000_marketing_surf_scaling.sql`; sin ella todo lo
anterior sigue igual, los dos crons responden «pendiente» y los campos nuevos van en
`null` con una nota.

- **Cron `marketing-meta`** (cada 15 min, `lib/marketing-meta-sync.ts`): por cada
  cuenta, campañas, conjuntos y anuncios. En cada corrida, el estado y hoy por hora y
  por día; en la primera de cada hora, además, los 3 días anteriores (7 la primera
  vez), las ventanas de 3, 7 y 30 días, el historial de Meta, la foto de la hora
  (`meta_objetos_hora`) y el cierre del día anterior. Si el cupo de Meta pasa de 75 %
  deja lo de una vez por hora; con 95 %, para. Tablas: `meta_insights_hourly`,
  `meta_insights_daily` (`dias` = 1, 3, 7 o 30, con `date` = último día), `meta_objetos`,
  `meta_cambios`, `meta_sync_cuentas` (cuándo se leyó y `cuadre`: suma por hora contra
  el día). Un trigger no reescribe una fila de insights igual a la guardada.
- **Meta no da por hora** alcance, frecuencia ni `video_*`: solo por día o ventana. El
  alcance nunca se suma.
- **Cron `marketing-pedidos`** (cada hora, `lib/marketing-pedidos-guardar.ts`):
  `marketing_pedidos`, anónimos (valor local y en USD con su tipo de cambio, hora,
  estado, unidades, oferta, UTM, canal, `atribucion` = `utm` o `reparto`) y, una vez al
  día, `marketing_rentabilidad_diaria`.
- **Ventas** (`lib/marketing-ventas.ts`): los mismos pedidos de Gestión y Finanzas, y el
  mismo reparto que los pedidos reales: con UTM a su campaña; el resto, por producto
  según el gasto del día. Las campañas suman el total y las horas suman el día. Sin tipo
  de cambio guardado (lempira), usa el de referencia de open.er-api.com y lo dice
  (`lib/marketing-tasa.ts`); metas y CPA no lo usan.
- **«Hoy» y las horas** van en la zona de la cuenta publicitaria. `null` = sin dato;
  `0` = se leyó y no hubo nada.
- **Conector** (`lib/kairo-mcp-surf.ts`): campos nuevos en `marketing_campanas`,
  `marketing_productos` y `marketing_anuncios` (ninguno anterior cambió), y dos
  herramientas de lectura: `marketing_intradia` y `marketing_historial_cambios` (claves,
  pantalla de Kairo y Ads Manager, unidos sin repetir; `lib/marketing-historial.ts`).
- **Reglas** (`lib/marketing-surf.ts`): `decision.surf_scaling` en `marketing_campanas`.
  Umbrales por tienda en Usuarios y accesos › Reglas de surf scaling
  (`marketing_surf_reglas`, permiso de editar Marketing); el conector las lee, no las
  cambia.
- **Presupuesto base** (`meta_presupuesto_base`): lo fija una clave
  (`marketing_ads_fijar_presupuesto_base`), la primera subida (el valor de antes) o el
  cierre del día. El cierre no toca lo fijado a mano ni lo que una clave movió hoy o
  ayer. `marketing_ads_restaurar_presupuesto_base` vuelve a ella; si eso es subir, valen
  todos los topes.
- **Topes por clave** (`lib/kairo-mcp-limites.ts`), opcionales, además del tope por
  objeto: suma de presupuestos diarios activos de la cuenta, subidas por objeto al día y
  % por subida. Se ponen al crear la clave y se cambian después con «Topes»
  (`PATCH /api/mcp-keys/[id]`). Subir y encender reservan la cuenta
  (`kairo_mcp_turnos`) para que dos llamadas a la vez no pasen juntas; bajar y pausar
  no tienen estos topes. Un presupuesto total no tiene valor diario: no suma.

## Gestión: guías detrás de cada cifra de «Efectividad por paquetería» (2026-12-05)

Pedido de logística (Leny): en el reporte por paquetería, hacer clic en una cifra
(Despachados, Entregados, No entregados o cualquier estado de seguimiento) abre
la lista de guías de esos pedidos dentro de la misma ventana, con «Volver».

- La lista y la cifra salen de la misma cohorte (`courierCohort` en
  `lib/finance-orders.ts`): un pedido del periodo cuenta una vez, con su
  paquetería y su estado de Kairo. `listCourierGuides` devuelve guía, pedido,
  estado, fecha del pedido y último movimiento de la paquetería, las más antiguas
  primero. No devuelve datos del cliente.
- Ruta: `GET /api/finance/kpis/guias?store=&period=&courier=&status=` (`status`
  es un estado de Kairo o `dispatched`). Mismos permisos que `/api/finance/kpis`.
- Pantalla: `components/CourierGuidesPanel.tsx` (buscar por guía o pedido,
  «Copiar guías» y «Descargar» en CSV; ambas toman lo que se ve). Una cifra en
  cero no es un botón. Si un pedido cambió de estado después de calcular el
  reporte, la lista lo dice en vez de mostrar una cifra que no cuadra.

La tasa de entrega del cliente (mejora N.º 7) se ve también en el encabezado de
la ficha del lead, junto al teléfono (05/12/2026): logística no la encontraba en
la columna «Resumen del cliente», y en teléfono esa columna queda debajo del
chat. Es el mismo chip (`ClienteHistorialChip`), con el detalle por
transportadora al tocarlo; un cliente sin pedidos dice «Primer pedido».

## Leads: huella del cliente en la red de iComfly (2026-12-05)

Logística reportó un cliente con 0 devueltos en Kairo y «Muy baja · 0
entregados · 2 devueltos» en iComfly. Las dos cosas eran ciertas: Kairo cuenta
los pedidos del teléfono **en esta tienda** (`lib/cliente-historial.ts`) y las
dos devoluciones eran de **otras tiendas** de la red de iComfly.

- `lib/icomfly-huella.ts` lee la huella con la herramienta `ver_huella_cliente`
  del conector de la tienda: pedidos, entregados, devueltos y nivel de confianza
  en toda la red, y cuántos pedidos son de otras tiendas (el número, nunca
  cuáles).
- La ficha del lead la pide aparte (`/api/leads/[leadId]/huella`) y solo si el
  cliente ya tiene un pedido en la tienda. Se muestra «Red iComfly: …» en el
  encabezado y en «Resumen del cliente», con aviso rojo si en la red devuelve más
  de lo que recibe; «Crear pedido» repite el aviso. Avisa, no bloquea.
- Solo se pinta cuando hay pedidos en otras tiendas: si todos son de esta, el
  historial de Kairo ya lo cuenta.
- **Límites de iComfly:** responde solo por teléfonos con un pedido en la tienda
  (de un lead sin pedidos no hay huella: antes del primer pedido no se puede
  saber) y tiene un tope de consultas por hora y por día. Por eso cada huella se
  guarda 6 horas por instancia y un «sin huella» 5 minutos; si iComfly no
  responde, la ficha se ve como antes.

## Marketing: de dónde nació el lead de cada pedido creado desde Leads (2026-12-06)

En «De dónde salieron los pedidos», los pedidos creados desde Leads en Kairo
estaban todos juntos en WhatsApp («Desde Leads en Kairo»). Un lead no aparece de
la nada: llegó por un anuncio de WhatsApp, por la página web o escribió solo.

**Por qué no se sabía:** el cron `icomfly-whatsapp-ads` pregunta a iComfly por
pedido (`/orders/{id}/whatsapp-ad-origin`), y para un pedido creado por el
conector iComfly no enlaza el chat: respondía «sin anuncio» en el 100 % de los
de Leads. El anuncio sí está guardado en el **contacto** del chat (herramienta
`producto_del_anuncio_de_contacto` del conector de la tienda).

**Medición del 1 al 5/12/2026 (Costa Rica, 117 pedidos de Leads):** 39 con
anuncio de Meta en el contacto (33 %); 42 con carrito o formulario de la página
sin anuncio (36 %); 15 con el mensaje del botón de WhatsApp de la página (13 %);
15 con saludo típico de anuncio pero sin anuncio registrado (13 %); 6 sin señal.

**Reglas** (`lib/lead-order-origin.ts`), en orden:
1. `anuncio`: el contacto trae un anuncio que llegó antes del pedido y hasta 30
   días antes → «Leads · desde anuncio», canal WhatsApp, fuente Meta.
2. `web`: sin anuncio, y el lead traía carrito/formulario de la página o su
   primer mensaje es el del botón de la página («Quiero más información acerca
   de…», «Tengo una consulta…») → «Leads · desde la página web», **canal Página
   web** (la pauta que lo trajo fue hacia la página). Fuente: sin dato.
3. `sin_anuncio`: lo demás → «Leads · sin anuncio registrado», canal WhatsApp.
   Los chats con saludo de anuncio sin anuncio registrado caen aquí: no se dan
   por orgánicos ni por anuncio.
Sin revisar todavía, o sin dato del conector: «Leads · sin dato de anuncio»
(clave interna `conector_ia`).

**Cómo se llena** (`lib/lead-order-origin-db.ts`, tabla `lead_order_origins`):
un segundo paso del cron `icomfly-whatsapp-ads` lee los recibos de pedidos
creados desde Leads de los últimos 45 días (`lead_icomfly_receipts`), pregunta
al conector por el contacto del lead (≤ 30 por tienda cada 10 min) y guarda el
anuncio (enlace, título, fecha) junto con las señales del lead en ese momento
(carrito y clase del primer mensaje; el texto no se guarda). Un fallo se
reintenta hasta 3 veces y no se guarda como «sin anuncio».

**Honduras (comprobado el 06/12/2026):** ahí el conector no entrega el anuncio
por contacto. Contactos cuyo pedido del bot sí tiene anuncio confirmado responden
«sin anuncio» (0 de 60 pedidos de Leads y 3 de 3 controles). Por eso, mientras
una tienda no tenga ni un contacto con anuncio guardado, sus «sin anuncio» no se
usan: esos pedidos se ven «Leads · sin dato de anuncio» (`storeGivesReferrals`).
La señal de la página web sí vale en cualquier tienda, porque sale de Kairo.

En Costa Rica un «sin anuncio» tampoco es prueba: de 6 contactos con anuncio
confirmado en su pedido del bot, 2 respondieron sin anuncio (posiblemente el chat
está en otro contacto del mismo cliente). «Desde anuncio» es un piso, no un
conteo exacto; por eso la otra fila dice «sin anuncio *registrado*».

**Límites:** el contacto guarda solo su último anuncio, así que en pedidos
viejos «desde anuncio» puede quedar corto (si el cliente tocó otro anuncio
después de comprar, el anterior ya no está). Por contacto iComfly da el título y
el enlace del anuncio, no su ID: se sabe que vino de un anuncio, no de qué
campaña. El gasto se sigue separando solo por canal.

## Marketing: frenos para bajar o apagar una campaña (2026-12-06)

Las decisiones de campaña (`decideCampaign` en `lib/marketing-decisions.ts`:
escalar, bajar, apagar) siguen leyendo el CPA real de los últimos 3 días
completos, pero un corte (bajar o apagar) ahora pasa dos frenos:

- **Muestra mínima:** con menos de 3 × el CPA objetivo de gasto en los 3 días
  (`cutMinSpendUsd`, USD 25,50 con la meta de 8,50) no se baja ni se apaga:
  uno o dos pedidos mueven el CPA de «apagar» a «escalar». El apagado por gasto
  sin pedidos usa el mismo mínimo (antes 2 ×, USD 17).
- **Los 7 días:** si el CPA real de los últimos 7 días completos (`row.days7`,
  sin días faltantes y con pedidos) está dentro de la meta, los 3 días malos son
  una racha: queda «Mantener» con las dos cifras en el detalle
  (`window.cpaReal7`). Unos 7 días incompletos o sin pedidos no frenan nada.

Los frenos solo evitan cortes: no convierten nada en «Escalar», y el gasto
mínimo no frena un escalado. El aviso de «Hoy» conserva su umbral de 2 × la
meta (`todayNoOrdersSpendUsd`) y sigue sin cambiar la acción. El conector MCP
publica la regla en `reglas_de_decision.frenos_para_bajar_o_apagar`.

## Marketing: meta de CPA por tienda, 16 % del ticket promedio (2026-12-06)

La meta de CPA ya no es USD 8,50 fija para todas las tiendas. El dueño la
define como el **16 % del ticket promedio** (confirmado el 06/12/2026, con el
ticket de todos los pedidos generados, como el «Ticket promedio» del Panel):

- **Cálculo** (`lib/marketing-cpa-target.ts`, `cpaTargetOf`): ticket de los
  últimos 30 días completos (hoy − 30 … ayer) con
  `computeOpMetricsFromTrackableRows` (anulados incluidos, solo pedidos con
  valor), pasado a USD con el tipo de cambio de Marketing (CRC de Hacienda o la
  tasa del equipo; HNL la tasa del equipo; USD sin conversión), × 0,16.
- **Meta fija de respaldo:** con menos de 100 pedidos en 30 días (El Salvador al
  inicio), sin tipo de cambio o sin pedidos con valor, queda USD 8,50 y se dice
  por qué.
- **Ruta:** `GET /api/marketing/target?store=` (permiso Marketing; caché de 10
  min por instancia). También la lee el conector MCP (`MCP_READ_ROUTES`).
- **Pantallas:** `MarketingGoalProvider` (`components/marketing/GoalContext.tsx`)
  la reparte; `useMarketingGoal()` da `targets` (las metas con `cpaUsd` de la
  tienda), `rules` (`decisionRulesFor`) y el origen. El Resumen muestra debajo
  del CPA real de dónde sale («Meta: 16 % del ticket promedio de 30 días …»).
  La usan las decisiones, la cola de Acciones, la tabla de acciones, la
  tendencia del CPA, CPA por producto, Charlie (techo) y el análisis de
  productos y campañas.
- **Reglas** (`decisionRulesFor` en `lib/marketing-decisions.ts`): lo que
  depende de la meta se mueve en la misma proporción: tope para bajar
  (11 × meta / 8,50), gasto mínimo para cortar y apagado sin pedidos (3 × meta),
  aviso de hoy (2 × meta). No cambian: la puja por defecto de COST CAP (8,50,
  confirmado por el dueño), la regla de «Pasar a COST CAP» (compras de Meta y
  costo por compra menor a USD 7), escalado (+20 %, 5 pedidos) ni ventanas.
- **Conector MCP:** `kairo_tiendas` publica por tienda `meta_cpa_real_usd`,
  `de_donde_sale_la_meta` y sus `reglas_de_decision`; resumen, tendencia,
  productos y campañas usan la meta de la tienda.

Pedidos por día (200) y gasto por día (USD 1 700) siguen siendo las metas de
Costa Rica para todas las tiendas.

## Boxful: lectura de liquidaciones con la cuenta de la tienda (2026-12-06)

Boxful no publica una API de liquidaciones; `lib/boxful.ts` usa la misma que su
página (vista en sus scripts públicos): `POST https://api-web.goboxful.com/auth/client`
con correo y contraseña → `accessToken`, y `GET /settlement/client?begin&end&search=`
con `Authorization: Bearer` (y el encabezado `x-frontend-source` de la página).
El botón de descarga del Excel no consulta nada más: arma el archivo con esa lista.

- Variables: `BOXFUL_HN_EMAIL` y `BOXFUL_HN_PASSWORD` (Sensitive) en el proyecto
  de Kairo; `BOXFUL_ENV_PREFIX` suma otras tiendas. Nunca se escriben en logs ni
  respuestas, tampoco el token.
- Diagnóstico: `GET /api/boxful/diagnostico?store=mireva-hn` (permisos `config` o
  `usuarios`): variables, inicio de sesión (o si pide un código) y la forma de la
  lista de los últimos 45 días (`formaDe`: campos y tipos, fechas, estados y
  montos de la liquidación; nunca nombres, teléfonos ni tokens).
- Comprobado el 06/12/2026 con la cuenta de Honduras: inicia sesión sin código
  (≈ 0,3 s) y la lista trae cada liquidación con todos sus envíos
  (`shipments`), sus totales (`codAmount`, `comissionAmount`, `shipmentAmount`,
  `pickAndPackCostAmount`, `packingCostAmount`, `storageAmount`, `total` = lo
  pagado) y `confirmationNumber` / `createdAt`.

### Importación automática (`lib/boxful-sync.ts`)

- Cron `/api/cron/boxful` una vez al día (15:26 UTC, 09:26 en CR y HN) y el botón
  «Traer de Boxful» de Liquidaciones (`POST /api/finance/boxful-sync`,
  permiso finanzas). El diagnóstico con `?simular=1` dice qué haría sin guardar.
- Lee los últimos 45 días. Una liquidación ya está en Kairo si un archivo tiene
  su número de confirmación en el nombre (`esLaMismaLiquidacion`, «(1)»
  incluido) o si la mitad o más de sus guías ya está liquidada. Se importa con
  nombre `Liquidación <confirmación>.xlsx`, corte = día de `createdAt` en la hora
  de la tienda, por `importSettlement` (`lib/settlement-import.ts`, el mismo
  guardado que el Excel subido a mano).
- **Cuadre** (`lib/boxful-settlements.ts`, `cuadreDe`): cada columna del Excel
  sale del campo del envío cuya suma da el total de la liquidación (Colectado →
  `codAmount` de los entregados; Com. Colectado, Tarifa, Pick&Pack y Empaque
  entre sus candidatos), y lo liquidado por envío menos lo que Boxful descuenta
  aparte (almacenamiento, extras, préstamos, créditos) tiene que dar lo pagado.
  Si algo no cuadra la liquidación no se importa («no cuadra») y queda la
  subida manual.
- Cada fila guarda en `raw_row` las columnas con los nombres del Excel nuevo
  (`Origen: Boxful (lectura automática)`), para que Re-emparejar y los informes
  la lean igual.
- **Colectado de respaldo** (`COLECTADO_DERIVADO`): si el monto a cobrar de los
  envíos entregados no suma el colectado de la liquidación (visto en la del
  18/11/2026), cada fila lo calcula como liquidado + comisión + tarifa +
  pick&pack + empaque; las filas donde el monto a cobrar da lo mismo lo
  conservan.
- **Historial:** el botón acepta «Desde» (`POST /api/finance/boxful-sync?desde=YYYY-MM-DD`,
  desde 2025-01-01). Lee por tramos de 30 días (`tramos`), del más viejo al más
  nuevo, con ~200 s por pedido; lo que no alcance se informa
  (`tramosPendientes`) y se sigue pulsando otra vez (lo ya importado se salta).
  Los pedidos del cruce se leen una sola vez por corrida, sin consultar Shopify.
- Validado el 06/12/2026 con la simulación: las liquidaciones del 05/11 y 11/11
  (subidas a mano) salieron iguales fila por fila (208 y 228, cero
  diferencias). El primer uso importó 28/10, 25/11 y 04/12 con todas sus filas
  cruzadas y los totales de Boxful.

## Ads automático en el cierre mensual (06/12/2026)

- La línea "Ads" del cierre (`/api/finance/monthly-close`) ya no depende solo de los gastos tipo "ads" cargados a mano.
- Meses con Ads cargados en Gastos: manda lo cargado (no se suma lo automático encima).
- Meses sin nada: gasto real de Meta (insights `level=account`, `time_increment=monthly`, todas las cuentas `META_<PAIS>_AD_ACCOUNT_IDS`) + TikTok (`tiktok_ads_diario`), pasado a la moneda de la tienda con el tipo de cambio de Marketing de hoy (`readCharlieSettings().fx`). Sin tasa, el importe queda fuera y se lista como "sin convertir".
- Puro: `lib/finance-ads-auto.ts` (tests/finance-ads-auto.test.ts). Servidor: `lib/finance-ads-auto-server.ts` (caché 30 min, timeout 20 s; si una fuente falla, el mes lo dice en `ads_errors`).
- La utilidad neta del mes descuenta el gasto automático.

## Imagen y video desde el chat de Leads (07/12/2026)

- Pedido de Leny (CR): mandar imagen y video desde Kairo sin ir a iComfly.
- Botón de clip en `components/ChatComposer.tsx`; el texto del mensaje va como pie de foto.
- Ruta `POST /api/leads/[leadId]/send/media?store=` (multipart: archivo, mensaje, vendedora_id, origen). Mismo permiso, reserva de lead y auditoría que la nota de voz; sale por `sendChatMedia` con `mediaType` image/video.
- Tope 4 MB (Vercel corta en 4,5 MB). Imágenes pesadas o WEBP/GIF se pasan a JPG ≤ 2048 px en el navegador (`lib/achicar-imagen.ts`); videos de más de 4 MB o .MOV no salen y se avisa. Reglas puras en `lib/chat-adjuntos.ts` (tests/chat-adjuntos.test.ts).
- Pendiente si hace falta: videos hasta 16 MB vía almacenamiento temporal en Supabase.

## Metas diarias por tienda en Marketing (07/12/2026)

- `STORE_DAILY_GOALS` en `lib/marketing-targets.ts`: El Salvador 30 pedidos reales y USD 150 por día. Las demás tiendas siguen con `MARKETING_TARGETS` (200 y USD 1 700).
- `targetsForStore(store)` / `targetsWithCpa(cpa, store)`; `MarketingGoalProvider` recibe `store`. Lo usan el Resumen (meta del período y ritmo de hoy), el simulador del camino a la meta, "Stock sin publicidad" y el conector MCP.
- Pruebas: tests/marketing-store-goals.test.ts.

## Boxful de Costa Rica (09/12/2026)

- `BOXFUL_ENV_PREFIX` incluye `"mireva-cr": "BOXFUL_CR"`: el cron diario y el botón "Traer de Boxful" de Liquidaciones también leen Costa Rica cuando existen `BOXFUL_CR_EMAIL` y `BOXFUL_CR_PASSWORD` (Vercel, Production, Sensitive). Sin ellas, el botón dice qué variables faltan.
- Resguardo: una liquidación con 3 o más envíos y ninguno que cruce con un pedido de la tienda queda como `otra_tienda` y no se importa (p. ej. si BOXFUL_CR usara la cuenta de Honduras).

## Liquidaciones: sin duplicados y sin reconstruir al subir (09/12/2026)

- `lib/settlement-duplicates.ts` + `importSettlement`: no entra una liquidación con el mismo nombre de archivo (sin extensión ni " (n)", sin mayúsculas) ni una con la mitad o más de sus guías ya liquidadas en la tienda. La subida responde 409 con el motivo; el jalado de Boxful la marca "ya estaba". Caso: «Liquidación E6354D.xlsx» (CR) quedó dos veces.
- Subir, borrar, corregir el corte, vincular filas, el cobro y "Traer de Boxful" ya no reconstruyen el dataset en la misma petición (más de 60 s en CR → FUNCTION_INVOCATION_TIMEOUT aunque se guardaba): `marcarDatasetPendiente` y el cron finance-pendientes (cada 3 min) lo hace.

## Planilla: dar de baja con fecha de salida (09/12/2026)

- Migración `20261209120000_payroll_staff_fecha_salida.sql` (columna `payroll_staff.fecha_salida`). Sin ella, Kairo funciona como antes y "Dar de baja" avisa que falta.
- "Personal y salarios" → **Dar de baja** con el último día de trabajo: `active=false` y `fecha_salida`. `crearQuincena` incluye a una persona solo si `entraEnQuincena` (activa, o con salida en o después del inicio de la quincena). De las quincenas abiertas que empiezan después de la salida se la quita si no tiene abonos. **Reactivar** lo deshace.

## Gastos recurrentes (09/12/2026)

- Migración `20261209130000_recurring_expenses.sql` (tabla `recurring_expenses`, una plantilla por cobro fijo). Sin ella, el panel avisa que falta y el cron no hace nada.
- Gestión › Gastos › Varios › **Gastos recurrentes** (`components/GastosRecurrentes.tsx`, `/api/finance/gastos-recurrentes`): proveedor, categoría, monto, moneda, día del cobro (31 = último día) y tipo de cambio. Pausar, reanudar, borrar (los gastos ya creados se quedan).
- Cron diario `gastos-recurrentes` (12:37 UTC, `lib/gastos-recurrentes-db.ts`): crea el gasto del mes en `business_expenses` el día del cobro, en la moneda de la TIENDA (CRC, HNL, USD), con la nota "Monto original / Tipo de cambio / gasto recurrente #id". USD→CRC sin tasa usa Hacienda del día; otra conversión sin tasa no se crea y se reporta. Solo el mes en curso, una vez (marca `last_month` antes de insertar).
- El formulario manual de Gastos convertía siempre "a colones"; los gastos en USD de Honduras quedaron con tasas equivocadas (7.84 ene–jun; 443–453 jul–sep). Corregido el 21/12/2026: ver «Gastos y abonos en la moneda de la tienda».

## Planilla en un solo lugar y verificada contra el cierre (09/12/2026)

- La planilla se registra solo en la pestaña **Planilla**. Cada abono crea su gasto `payroll` en `business_expenses` (enlazado por `payroll_payments.expense_id`) y de ahí lo toma el Cierre mensual.
- `app/api/finance/expenses/route.ts`: POST de tipo `payroll` → 409 (`MENSAJE_PLANILLA_SOLO_EN_PLANILLA`). PATCH/DELETE de un gasto enlazado a un abono → 409 (`MENSAJE_GASTO_DE_ABONO`): se corrige anulando el abono. Las filas de planilla antiguas cargadas a mano se pueden corregir o borrar, pero ningún otro gasto puede pasar a tipo `payroll`. GET marca `from_payroll: true` en los gastos que vienen de un abono (`gastosQueVienenDeAbonos` en `lib/planilla-db.ts`).
- Gastos → Planilla: sin botón de carga manual (“Registrar en Planilla” lleva a la pestaña), aviso de que es solo lectura y las filas de abonos con candado en vez de editar/borrar.
- `lib/planilla-cierre.ts` (`verificarCierre`): por quincena compara los colones de cada abono vigente con su gasto (sin gasto, gasto borrado o monto distinto). `leerQuincena` devuelve `cierre` y `PlanillaTab` muestra “Los N abonos ya están en el Cierre mensual de <mes>” o la lista de abonos que no cuadran.
- Al 09/12/2026 no había abonos registrados: la planilla del cierre eran filas manuales hasta 2026-08 (CR) y 2026-07 (HN).
- Pruebas: `tests/planilla-cierre.test.ts`, `tests/expenses-route-planilla.test.ts`.

## Marketing: anuncios creados por día (11/12/2026)

- En Resumen › CPA real › Tendencia del CPA, debajo de "Gasto por día", un tercer panel de barras: **Anuncios creados en Meta por día** (mismo eje de días, su propia escala). Tooltip, leyenda y la tabla "Ver los datos por día" incluyen el conteo.
- Tocar un día (clic o Enter) abre la lista de los anuncios creados ese día: nombre, campaña, cuenta, estado y gasto en el rango, más el reparto por cuenta.
- Ruta `GET /api/marketing/anuncios-creados?store&from&to` (permiso marketing por el prefijo de `lib/permisos.ts`). Lee de cada cuenta Meta de la tienda `act_X/ads?updated_since=…` con `created_time` y filtra por el día en la hora de la tienda; el gasto sale de `insights?level=ad` en lotes de 50. Caché de 5 min por tienda+rango. Si una cuenta falla se dice cuántas faltaron; sin configuración de Meta, dice qué variables faltan.
- Código: `lib/marketing-anuncios-creados.ts` (puro), `lib/marketing-anuncios-creados-server.ts`, `components/marketing/charts.tsx` (`CpaSpendChart` acepta `created` por día y `onPick`), `components/marketing/CpaTrend.tsx`. Pruebas: `tests/marketing-anuncios-creados.test.ts`.
- Solo Meta: TikTok llega por Make como gasto diario, sin la lista de anuncios.

## Leads en menos de un minuto: aviso de iComfly + refresco automático (11/12/2026)

Antes un lead nuevo tardaba hasta ~6 min en verse: Kairo iba a buscar los chats cada 5 min (cron `leads`) y la pantalla solo cargaba al abrirla o con "Actualizar" (caso medido: "Mi mamá Linda", 3 min 16 s).

**1. Aviso de iComfly (webhook saliente) → pasada rápida**
- Ruta pública `POST /api/icomfly/webhook?store=mireva-cr|mireva-hn|mireva-sv` (`lib/permisos.ts`, PUB). Verifica `X-Icomfly-Signature` (HMAC-SHA256 del cuerpo; hex o base64, con o sin `sha256=`) con la clave de la tienda: `ICOMFLY_WEBHOOK_SECRET_CR`, `_HN`, `_SV` (Vercel, Sensitive). Sin clave → 503; firma mala → 401.
- Anota el aviso en `lead_webhook_events` (tienda + id único; un reintento no se procesa dos veces; se guardan 7 días), responde 200 y trabaja después de responder (`lib/segundo-plano.ts`).
- Pasada rápida (`runLeadsSync({ maxPages: 1, rapido: true })`): lee solo los 50 chats más recientes, carga el estado solo de esos teléfonos, **escribe solo los leads que cambiaron** (`lib/leads-sin-cambios.ts`) y no mueve la marca del cron. Si entró un lead nuevo, corre el reparto de esa tienda (`runLeadAssignment`) en vez de esperar al cron.
- Como mucho una pasada por tienda cada 8 s (`lead_sync_state`, clave `icomfly_webhook:<storeId>`, UPDATE condicional). Un aviso sin turno espera a que cierre la ventana y reintenta, salvo que otra pasada haya empezado después de su llegada (ya lo cubre): ningún mensaje queda para el cron.
- En iComfly, por tienda: suscripción a `message_received`, `chat_human_required` y `chat_bot_toggled` con la URL de arriba. El cron `leads` de 5 min sigue de respaldo.
- Código: `lib/icomfly-webhook.ts` (puro), `lib/icomfly-webhook-server.ts`, `app/api/icomfly/webhook/route.ts`.

**2. Refresco automático del tablero**
- `GET /api/leads?store&desde=<ISO>[&conteos=1]` devuelve solo los leads escritos después de `desde` con actividad en la última media hora (`listLeadChanges`, índice `store_id,last_interaction_at`; ~9 ms), los candados vigentes y `ahora` (hora del servidor). Cada fila trae `en_archivo`.
- `components/LeadsBoard.tsx` lo pide cada 25 s (y al volver a la pestaña; no con la pestaña oculta) y mezcla: nuevos arriba, cambiados en su lugar, archivados fuera (`lib/leads-cambios.ts`). Conteos de pestañas cada 2 min. "Actualizar" sigue haciendo la carga completa.
- Pruebas: `tests/icomfly-webhook.test.ts`, `tests/icomfly-webhook-route.test.ts`, `tests/leads-cambios.test.ts`, `tests/leads-sync-rapido.test.ts`, `tests/leads-sin-cambios.test.ts`.

## Marketing: anuncios nuevos con historial y TikTok; Equipo de pauta (11/12/2026)

**Corrección del conteo de Meta.** La gráfica "Anuncios creados por día" (PR #460) contaba los anuncios que Meta todavía lista (`act_X/ads`), y Meta no devuelve los ELIMINADOS. El equipo sube lotes y los borra días después: esos días salían en cero (verificado en el historial de dos cuentas de Honduras: creaciones en 9 de 14 días; ~67 anuncios del 4 y 7 de diciembre borrados el 7). Ahora se une la lista con los eventos `create_ad` del historial de cambios (`act_X/activities`): el que solo está en el historial entra como "Eliminado", con su nombre, quién lo creó y la campaña (por el id de campaña o conjunto del evento); su gasto queda "Sin dato". Si el historial no se puede leer, se cuentan solo los que existen y se avisa (`historial: "sin_historial"`).

**TikTok en la gráfica.** Make manda `tiktok_anuncios_diario` (una fila por anuncio y día con entrega) sin fecha de creación: "nuevo" = primer día en que el anuncio aparece. Lo calcula la función SQL `tiktok_anuncios_nuevos(p_store_id, p_from, p_to)` (migración `20261211120000_tiktok_anuncios_nuevos.sql`; ~150 ms en Costa Rica; el primer día de datos de la tienda no cuenta). Sin la función, la gráfica avisa y sigue con Meta. Solo Costa Rica recibe TikTok por anuncio. Las barras van apiladas por plataforma con los colores de Meta y TikTok; la lista del día tiene columna Plataforma y "Lo creó".

**Equipo de pauta** (Marketing › Detalle › Equipo de pauta, `?view=equipo`). Productividad por persona y por día desde el mismo historial de Meta: anuncios, conjuntos y campañas creados, cambios de presupuesto y de puja, activaciones, pausas, eliminaciones y otras ediciones; días con actividad; matriz persona × día (toca un número para ver el detalle con hora, primera y última acción). No cuenta lo que hace Meta solo (actor 0, revisión, entrega) ni los pasos automáticos de un anuncio recién creado ("en proceso → en revisión"), que inflarían a quien más sube. Período de hasta 31 días (uno más largo se recorta a los últimos 31). Solo Meta: Make no informa quién hizo cada cambio en TikTok.

- Código: `lib/marketing-pauta.ts` (puro: `clasificarEvento`, `resumirPorPersona`), `lib/marketing-pauta-server.ts` (`leerPautaDeTienda`, caché 5 min por tienda+rango, compartido por la gráfica y el tablero), `lib/marketing-anuncios-creados*.ts`, `lib/tiktok-anuncios-nuevos.ts`, `app/api/marketing/pauta-equipo/route.ts` (con `?actor=&dia=` devuelve el detalle), `components/marketing/EquipoPautaView.tsx`, `components/marketing/equipo.module.css`, `components/marketing/charts.tsx` (`created` apilado).
- Pruebas: `tests/marketing-pauta.test.ts`, `tests/marketing-pauta-equipo-route.test.ts`, `tests/tiktok-anuncios-nuevos.test.ts`, `tests/marketing-anuncios-creados.test.ts`.

## Finanzas: menos memoria en el caché del dataset (12/12/2026)

Las funciones se cortaban por memoria (11 cortes en 16 h en `/api/finance/kpis`, `orders`, `logistics`, `settlements`, `moovin-sync` y el cron `shiphero-inventario`; como las rutas comparten instancia, se cae la que esté corriendo). Tamaños medidos en `finance_dataset_cache` (JSON sin comprimir): Costa Rica `rows` 33 MB, `shopifyOrders` 54 MB, `matchedSettlementRows` 19 MB, `logisticsRows` 11 MB, `settlementTraceByKey` 6 MB; Honduras 25 / 44 / 11 / 18 / 4 MB. Ya parseado ocupa varias veces eso.

Qué pasaba en `app/api/finance/_shared/orders-dataset.ts`:
- La copia en memoria (L1) vencía a los 60 s y se **volvía a bajar y parsear entera** aunque la base no hubiera cambiado, con la copia vieja todavía viva.
- Una copia que nadie usaba **nunca se soltaba**.
- Cada reconstrucción (crons de Moovin, iComfly, Shopify, Forza, WYN, Boxful, finance-index y finance-pendientes) dejaba el dataset **completo** fijado en la memoria de esa instancia (`setL1All`).
- Si la lectura por secciones fallaba, se bajaba la fila vieja `full` (el dataset entero, 19 MB comprimidos, congelada el 09/12) y se servían datos de días atrás.

Qué cambia:
1. **Revalidar por marca:** vencida la copia, se piden solo `section, refreshed_at`; la sección con la misma marca se reusa y solo se baja la que cambió (`separarPorMarca`).
2. **Soltar la copia vieja antes de parsear la nueva** (bloque sincrónico: ninguna ruta lee en el medio).
3. **Soltar lo que no se usa hace 10 minutos** (`clavesOciosas`, `L1_IDLE_MS`).
4. **Reconstruir ya no fija el dataset en memoria:** `reconstruirDataset` solo marca vencidas las copias de la tienda (`vencerL1`).
5. **La fila `full` ya no se lee ni se escribe.** Si la base no contesta: copia vencida si la hay, o 503 protegido. Las filas `full` del 09/12 siguen en la tabla sin uso (34 MB): se pueden borrar.

No cambia qué datos ve cada pantalla ni su frescura (L2 sigue siendo la fuente). Pruebas: `tests/orders-dataset-memoria.test.ts`.

Pendiente, fuera de este cambio: el armado del dataset sigue leyendo todos los pedidos de la tienda (y `moovin_tracking` / `forza_tracking` completos, con eventos). La lista de guías que bajaba la pantalla se resolvió en la sección siguiente.

## Finanzas: la lista de guías de Moovin y Forza viaja sin historial (12/12/2026)

`GET /api/finance/moovin-sync` y `GET /api/finance/forza-sync` devolvían la tabla entera con `events` cada vez que se abría Finanzas (cualquier pestaña: lo dispara `reloadCarrierTracking` al elegir tienda). Medido el 12/12/2026: Moovin 18 376 guías = **62,5 MB** de JSON (55 MB son `events`); Forza Honduras 7 711 guías = **18 MB**. La función los cargaba completos para serializarlos (era una de las rutas que se cortaba por memoria) y el navegador los guardaba completos para pintar una etiqueta por fila.

Qué usa la pantalla de esa lista: el estado, el grupo, la fecha y si hay novedad (botón de cada fila y dos columnas del export). El historial solo hacía falta en dos lugares, que ahora lo piden aparte:

- **Lista liviana** (`lib/courier-tracking-resumen.ts`, tipos `MoovinTrackingResumen` / `ForzaTrackingResumen`): solo `id_package|guide_number, tracking_number (Forza), latest_status, latest_group, latest_at, has_incident`. Moovin baja a 2,7 MB y Forza a 1,4 MB. Paginada por la clave primaria (antes por `checked_at`, que cambia mientras el cron reconsulta).
- **Modal de una guía de Moovin:** sigue consultando a Moovin en vivo; si falla, pide `GET /api/finance/moovin-tracking?idPackage=…&guardado=1`, que devuelve la fila guardada sin llamar a Moovin. Antes ese respaldo salía de la lista completa.
- **Export de pedidos, columna «Fecha de ingreso a "Por preparar"»:** `?preparado=1` en las dos rutas devuelve `{ preparado: { guía: fecha } }`. El servidor recorre la tabla de a una página (paginado por clave, en serie) y de cada una se queda solo con la fecha, así el pico es una página y no la tabla. Si esa lectura falla, el export se corta con un aviso en vez de salir con la columna en blanco.

`listMoovinTracking` / `listForzaTracking` (tabla completa) quedan solo para el armado del dataset y el cron de novedades. Pruebas: `tests/courier-tracking-resumen.test.ts`, `tests/courier-tracking-routes.test.ts`.

## Finanzas: el armado del dataset le pide menos a la base (13/12/2026)

El 12/12/2026 a las 21:17 UTC la base (2 GB) dejó de responder y se reinició sola a las 21:25: ocho minutos sin Leads, telefonía, Finanzas ni inicio de sesión (139 cortes por tiempo en Vercel). Los errores 521/525 de Supabase ya habían aparecido el 26/11 (20:22), el 07/12 (18:21) y el 10/12 (14:24): **siempre entre el minuto :17 y el :25**, justo después del cron `finance-index` (:15).

Qué corría en ese minuto (registros de Supabase):
- `finance-index` reconstruye las tres tiendas seguidas y, solo él, **reescribía entero `finance_order_index`**: 54 176 filas, 283 MB con 8 índices, ninguna actualización HOT (`n_tup_hot_upd = 0`), 56 lotes de 1 000 filas por hora. Antes de la caída la base escribió unos 800 MB de WAL en dos minutos (lo normal: 40–90 MB cada cinco). **Nadie lee esa tabla** (era la Fase 1 de un rediseño que no siguió: ni código, ni funciones, ni vistas la consultan).
- Cada reconstrucción leía `moovin_tracking` completa con `select *` (62 MB), **también para Honduras y El Salvador**, que no reparten con Moovin: la tabla no tiene `store_id`. Con 18 reconstrucciones por hora (6 por tienda, de día y de noche), 12 de esas lecturas eran para nada. Era la segunda tabla que más tiempo de base consumía (257 s por hora).

Qué cambia:
1. **El índice por pedido ya no se escribe.** `finance-index` llama a `refreshFinanceDatasetCache(store)` sin `writeOrderIndex`. El código queda (apagado) en `orders-dataset.ts` con la advertencia: antes de encenderlo para la Fase 2, escribir solo las filas que cambiaron.
2. **Moovin se lee solo para las tiendas que lo usan** (`usaMoovin`, hoy Costa Rica). No cambia ningún dato: `isMoovinCourier` ya descartaba a las tiendas de Forza, y ninguna guía de Honduras o El Salvador coincide con una de Moovin (comprobado en `logistics_rows`, `forza_tracking` e `icomfly_order_payloads`).

Pruebas: `tests/dataset-armado-carga.test.ts`.

Pendiente, fuera de este cambio:
- La tabla `finance_order_index` (283 MB) y las filas `full` de `finance_dataset_cache` (34 MB) quedan sin uso: se pueden vaciar.
- Las 18 reconstrucciones por hora siguen corriendo aunque nada haya cambiado (a las 4 a. m. igual que al mediodía), y cada una reescribe las 9 secciones de la caché: los lectores las vuelven a bajar aunque sean idénticas. Escribir solo la sección que cambió ahorraría las dos cosas.
- `icomfly_order_payloads` es la tabla que más tiempo de base consume (275 s por hora, consultas de hasta 6,5 s).

## Marketing › Publicar: anuncios en Meta desde una carpeta de Drive (15/12/2026)

Pestaña nueva **Publicar** en Marketing. Toma los videos e imágenes de una carpeta de Google Drive y crea en Meta **un anuncio por archivo**, siempre **en pausa**; activar es otro clic. Es la tercera escritura de Kairo en Meta (las otras: «Pasar a COST CAP» y «Cambiar presupuesto») y la única que crea anuncios desde cero.

Para replicarlo en otro sistema: `docs/marketing-publicador-meta.md` explica las llamadas a la Marketing API de Meta paso a paso, sin depender del stack, con los errores que ya nos pasaron (al 23/12/2026).

**Qué hace esta primera entrega**
- Destino: anuncios en un **conjunto existente**, o un **conjunto nuevo dentro de una campaña existente** (por defecto). El conjunto nuevo es una copia en pausa de uno que la persona elige (`POST /<conjunto>/copies`): hereda segmentación, exclusiones, píxel o WhatsApp y puja. En una **CBO** usa el presupuesto de la campaña y no puede llevar uno propio; en una **ABO** (desde el 30/12/2026) lleva su `daily_budget`, obligatorio y no menor que el mínimo de la cuenta.
- **Campaña nueva: todavía no.** La opción aparece deshabilitada.
- Textos, botón, enlace, UTM, página, Instagram y dominio de conversión se **copian de un anuncio plantilla** del conjunto elegido; los textos y el enlace del sitio se pueden editar antes de publicar. Nunca se copia el video ni la imagen de la plantilla.

**Reglas que el código hace cumplir**
- Todo nace en `PAUSED` (anuncio y conjunto nuevo). No hay carpeta vigilada: cada lote lo pide una persona, o un asistente con una clave que tiene el permiso. Activar siempre es de una persona.
- Tope de **20 anuncios por lote** en la pantalla y **200** desde el conector; **50 por conjunto** (Meta): un lote más grande se reparte en varios conjuntos nuevos.
- El trabajo lo hace el **servidor**, no la pestaña (30/12/2026, ver «La cola»).
- Solo cuentas publicitarias **activas** de la tienda. Solo la Marketing API oficial, con el token de la tienda.
- Permiso propio **`marketing_publicar`** («Marketing: publicar anuncios»), además de Marketing, la tienda y no ser solo lectura. Sin él no se ve ni la carpeta.
- **Sin filtros de contenido**, por decisión del dueño (15/12/2026): Kairo no revisa textos ni videos contra las políticas. La revisión es la de Meta; la pantalla muestra su resultado y el motivo de un rechazo.

**Cómo viaja el video** (`lib/marketing-publicador-server.ts`)
1. Kairo lee el archivo de Drive **por tramos** (`Range`) y lo pasa a Meta con la subida por partes de `POST /act_X/advideos` (`upload_phase` start → transfer → finish). Nunca está entero en memoria.
2. Una llamada trabaja hasta 90 s (más el tramo en curso) y devuelve el control; la cola vuelve a llamar y la subida **retoma** donde quedó (la sesión y el byte van en `marketing_publicaciones.avance`).
3. Cuando Meta termina de procesarlo, la **portada** (la miniatura que eligió Meta; si no se puede leer, la de Drive) se sube como imagen a la cuenta y se usa su `image_hash`: la referencia pide no pasar direcciones del CDN de Meta en `image_url`.
4. Se crea el creativo y el anuncio. Cada id que devuelve Meta se guarda antes del paso siguiente, y antes de crear el anuncio se mira si ya está en el conjunto: un corte a mitad no crea nada dos veces.

**El creativo nuevo** (`creativoNuevo`): tiene la forma de los anuncios de la tienda, leída de uno real: `object_story_spec` con `video_data` (video, portada y botón) y las opciones de texto en `asset_feed_spec` con `optimization_type: "DEGREES_OF_FREEDOM"`. Esa combinación es la que arma Ads Manager pero **no está documentada** en la referencia; si Meta la rechaza, el renglón queda con error y el botón «Reintentar con un solo texto» publica la forma básica (un texto dentro de `video_data`, sin `asset_feed_spec` ni mejoras). `standard_enhancements` (obsoleta desde la v22) nunca se reenvía.

**Drive** (`lib/drive.ts`, `lib/drive-server.ts`): cuenta de servicio de solo lectura; la clave va en `GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON` (el JSON de Google Cloud, sensible) y la carpeta se comparte como lector con su correo. Sin librería de Google: el token se firma con `node:crypto`. La cuadrícula usa la miniatura que Drive ya generó (`/api/marketing/publicador/miniatura`), no baja videos; al abrir uno se reproduce reenviando el `Range` del navegador (`/video`). «Ya publicado» se decide por contenido (md5), no por nombre.

**La cola** (30/12/2026; `lib/marketing-publicador-cola.ts`, migración `20261230120000`)
- La usan por igual la pantalla, el conector MCP y el cron `/api/cron/marketing-publicador` (cada minuto). La pantalla la empuja al crear el lote (`impulsar`) y después solo lee el progreso de la base cada 5 s: se puede cerrar.
- **Un anuncio a la vez por cuenta publicitaria** (turno en `marketing_publicador_cuentas`), y hasta 4 cuentas en paralelo.
- **Como mucho 25 creaciones por cuenta en cualquier ventana de 5 minutos** (conjunto, creativo y anuncio cuentan uno cada uno; `publicador_reservar_creacion` lo decide dentro de la base). Un anuncio son 2 creaciones: 200 anuncios piden al menos 80 minutos por cuenta.
- **Pausas de cuenta sin gastar intentos:** el límite de solicitudes de Meta y el código 31 / subcódigo 3858385 («Autentica tu cuenta»). Este último empieza en 30 minutos y se duplica hasta 4 horas si se repite; el lote lo muestra en grande, porque puede pedir que una persona complete la verificación en Ads Manager.
- Un fallo pasajero se reintenta solo hasta 5 veces, con espera creciente. Un rechazo de Meta queda con error hasta que alguien lo reintenta.
- El conjunto nuevo lo crea la cola, una sola vez por conjunto (`marketing_publicador_conjuntos`): si la respuesta de Meta se pierde, primero lo busca antes de copiar otra vez. En una ABO la copia nace con el presupuesto del original y en pausa; ningún anuncio entra hasta que Meta acepta el presupuesto pedido.
- **Nunca toma por propio lo de otro lote** (revisión independiente del 30/12/2026): al buscar un conjunto o un anuncio que Meta quizá creó, descarta los que ya son de otro renglón de Kairo y exige que coincida con lo pedido. El id del lote lo pone la pantalla: repetir el pedido devuelve el mismo lote. Un fallido no se reintenta si su archivo ya se pidió después en otro lote. Si se descarta un lote cuyo conjunto ya existía en Meta, la pantalla y el conector lo avisan.
- Los renglones de antes de la migración quedan con `en_cola = false`: la cola no los toca sola.

**Tabla** `marketing_publicaciones` (migración `20261215120000`, aplicada en producción el 15/12/2026 con aprobación del dueño): cola y registro, un renglón por anuncio (archivo de origen, destino, plantilla, paso, ids de Meta, quién lo publicó y quién lo activó). `tomado_hasta` evita que dos clics o dos pestañas trabajen el mismo renglón.

**Rutas**: `GET/POST /api/marketing/publicador` (estado, destinos, progreso, lote, impulsar, reintentar, cancelar, cancelar_lote, activar; `paso` queda para pestañas abiertas de antes y solo encola), `/carpeta`, `/miniatura`, `/video`.

**Sin probar contra Meta ni Drive reales.** Lo que se envía está fijado por pruebas con un Graph de mentira (`tests/marketing-publicador*.test.ts`, `tests/drive.test.ts`), armado con la documentación oficial y con la forma de un anuncio real de la tienda. Puntos que solo confirma la primera publicación real: las respuestas de la subida por partes (la referencia lista los parámetros pero ya no describe el protocolo), el `asset_feed_spec` de solo textos, si el token puede leer las miniaturas del video, y si Meta revisa un anuncio en pausa dentro de un conjunto en pausa.

**Revisión independiente antes de abrir el PR (15/12/2026)** — una segunda lectura del código encontró y se corrigió:
- **Seguridad:** `/video` servía cualquier `image/*` o `video/*` de Drive desde el dominio de Kairo, incluido un SVG (que puede llevar código). A la cuenta de servicio le puede compartir archivos cualquiera que conozca su correo, así que «solo ve lo que le compartieron» no es una frontera. Ahora hay lista cerrada (mp4, mov, jpeg, png), `nosniff` y `Content-Security-Policy: … sandbox`; la miniatura igual (`tests/marketing-publicador-archivos.test.ts`).
- **Tiempo:** el presupuesto por llamada bajó a 90 s y cada tramo está acotado (75 s Drive + 90 s Meta), así que una llamada no pasa de los 300 s de la función; tras el `finish` y entre portada, creativo y anuncio se devuelve el control si el tiempo se acabó.
- **Duplicados:** no se arma un lote con un archivo que ya tiene un anuncio sin terminar en la misma campaña (hoy lo decide `publicador_crear_lote` dentro de la base); el anuncio propio se reconoce por su creativo o por nombre + fecha; si el conjunto copiado no se puede renombrar, el lote sigue en él y avisa, en vez de dejarlo suelto en Meta.
- **Pantalla:** un renglón cuyo paso se cortó (504, red) ofrece «Continuar» y «Descartar» en vez de quedar atascado; descartar o reintentar algo que se está trabajando avisa.
- **Plantilla:** también se copia `page_welcome_message` (el saludo o texto prellenado del chat de WhatsApp) y el enlace visible.
- `leerDestino` comprueba que el conjunto devuelto sea el pedido; el conjunto que se copia tiene que ser de la campaña de destino; si Drive ignora el `Range`, se corta sin leer el archivo entero; un video que Meta no pudo procesar se suelta para subirlo de nuevo.

**Límites conocidos**
- La cuenta de servicio es una sola para las tres tiendas: no hay lista de carpetas por tienda. Quien tenga el permiso de publicar en una tienda y el enlace de una carpeta compartida con la cuenta puede verla desde su tienda.
- Si una llamada se corta justo mientras Meta recibía un tramo, al retomar se reenvía ese tramo; qué responde Meta a un tramo repetido no está documentado. Si lo rechaza, «Reintentar» empieza la subida de cero.
- El aviso de lote repetido no es una traba atómica: dos personas que pulsen «Crear» en el mismo segundo con el mismo archivo pueden pasar las dos. Todo nace en pausa.

**Puesta en marcha**
1. Google Cloud: crear un proyecto (o usar uno), habilitar «Google Drive API», crear una cuenta de servicio y descargar su clave JSON.
2. Vercel: variable `GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON` con el contenido del JSON, marcada como sensible, en Producción; volver a desplegar.
3. Drive: compartir la carpeta de creativos, como lector, con el correo de la cuenta de servicio.
4. ~~Aplicar la migración `20261215120000_marketing_publicaciones.sql`.~~ Hecho el 15/12/2026.
5. Usuarios: dar «Marketing: publicar anuncios» a quien vaya a publicar.
6. Primera prueba: un solo video, en un conjunto nuevo, y revisarlo en Ads Manager antes de activarlo.

## Chat de leads: quién envió cada mensaje (16/12/2026)

Todo lo que sale desde Kairo (texto, nota de voz, imagen o video) va a iComfly con **una sola cuenta** (`ICOMFLY_EMAIL`), así que en iComfly aparece «Respondido por» el dueño de esa cuenta y no la asesora. La API interna de iComfly (`POST /api/chat/conversations/:id/send`) no recibe un autor: lo toma del usuario que inició sesión. Cuando una asesora escribe desde iComfly con su propio usuario (por ejemplo, Leonor), iComfly sí muestra su nombre.

En Kairo cada mensaje saliente del chat ahora dice quién lo envió (`lib/chat-autores.ts`, aplicado en `GET /api/leads/[leadId]/messages`):
- **Nombre de la asesora**: el mensaje se empareja por hora con la gestión «WhatsApp enviado: …» que Kairo guarda en `lead_calls` al enviar (de 5 s antes a 90 s después; cada gestión sirve a un solo mensaje, el más cercano). En dos chats reales la diferencia fue menor a 0,1 s.
- **IA**: lo mandó el bot de iComfly (`sender_type` bot).
- **Desde iComfly**: un humano lo mandó desde iComfly, no desde Kairo.

Si la consulta de autores falla, el chat se muestra igual, sin autores. Para que iComfly muestre a la asesora haría falta que Kairo envíe con el usuario de iComfly de cada una: se armó y se quitó el 16/12/2026, porque el dueño decidió que basta con verlo en Kairo.

## Productividad de Leads: los clientes detrás de «Pedidos» (16/12/2026)

El número de la columna **Pedidos** de Productividad se puede apretar, igual que el de **Leads**: abre la lista de los clientes a los que esa asesora les creó un pedido en el período, con el número de cada pedido (por ejemplo «Pedido IC-1234567») y la ficha para abrirlos.
- Misma ruta que la lista de Leads, con `?solo=pedidos` (`GET /api/leads/productivity/leads`); mismos permisos: supervisión ve a cualquiera, la asesora solo lo suyo.
- Solo lee las gestiones de pedido (`lead_calls.kind = 'sale'`) con su nota, de donde sale el número (`numeroDePedido`, nota «Pedido <número> creado desde el tablero de Leads»; en el último mes todas tienen esa forma).
- La lista cuenta pedidos, no clientes: un cliente con dos pedidos suma dos, y la ventana dice «2 pedidos en 1 cliente». Si el número cambió desde que se cargó la tabla, lo avisa.

## Upsell: pedidos web sin variante (17/12/2026)

«No se pudo verificar el precio de catálogo de un producto del pedido» salía al añadir un upsell a IC-W1871 (Honduras). La línea original llegó de la web SIN variante (`variant_id` null, la variante solo en el nombre: «… - Negro / L»), pero el producto en el catálogo tiene variantes, y Kairo buscaba el precio de una opción «sin variante» que no existe. Ahora `opcionDeLaLinea` (`lib/order-upsell-catalog.ts`) toma, para una línea sin variante de un producto con variantes: la variante con ese nombre; si no, el precio cuando todas las variantes valen lo mismo; si no, el precio base del producto. Una línea CON variante que ya no está en el catálogo sigue dando el error (no se adivina). En los últimos 14 días hubo 5 líneas así (4 HN, 1 CR).

## Gestión › Productividad de despacho: los pedidos detrás de cada número (18/12/2026)

En la ventana Productividad de despacho, cada número de Despachados, Entregados, No entregados, Confirmados, Anulados, No cuentan y Upsells se puede apretar: abre la lista de esos pedidos (número IC-…, cliente, teléfono, monto, productos, estado, guía, la fecha que lo puso en esa columna y, en anulados, el motivo; en upsells, el pedido original y el nuevo). Cada pedido abre su ficha de Gestión (`OrderDrawer`) encima; Esc cierra solo la ficha.
- Regla única: `pedidosDeLaCelda` y `upsellsDeLaPersona` (`lib/productividad-despacho.ts`) usan lo mismo que `resumenDespacho`, así que la lista tiene tantos pedidos como el número (`tests/productividad-despacho-pedidos.test.ts`). Comprobado en producción: Sandra (CR, 01–17/12) 113 despachados y 109 confirmados; Jeanny 11 upsells.
- `GET /api/finance/productividad/pedidos?store&from&to&persona&celda` (`lib/productividad-despacho-pedidos.ts`), con el periodo exacto de la tabla; mismo permiso que la tabla. Datos del pedido desde `icomfly_order_payloads` y la guía desde `icomfly_orders`, en tandas de 150; hasta 500 pedidos con ficha por lista.

## Marketing › Publicar en Costa Rica: un token por portafolio comercial (18/12/2026)

Mireva Costa Rica tiene cuentas publicitarias en dos portafolios comerciales de Meta, y el token de un usuario del sistema solo ve las cuentas de su portafolio. La configuración de Meta (`lib/marketing-meta-config.ts`) acepta un segundo juego por tienda: `META_<PAÍS>_2_ACCESS_TOKEN` y `META_<PAÍS>_2_AD_ACCOUNT_IDS` (`grupos`, `metaTokenGroups`). El juego 2 solo cuenta con sus dos variables; con una sola queda en `gruposIncompletos` y el Publicador avisa qué falta. Una cuenta repetida en los dos juegos se queda en el primero.

El Publicador (`lib/marketing-publicador-server.ts`) arma un Graph por token (`graphsOf`) y cada lectura o escritura usa el token del portafolio de su cuenta (`graphOf(deps, cuenta)`): campañas, conjuntos, plantillas, subida de video e imagen, creativo, anuncio, activación y estados. La lista de cuentas junta las de los dos portafolios. `permisoDeEscritura` revisa `ads_management` en cada token y devuelve `{ permiso, sinPermiso }` con el nombre de la variable que no tiene permiso (nunca su valor); la pantalla lo muestra. `copiarConjunto` ahora recibe la cuenta.

Los reportes de Marketing siguen leyendo solo el primer juego. Cada token necesita `ads_management`, `ads_read`, `pages_show_list`, `pages_read_engagement` y `pages_manage_ads`, con las páginas e Instagram de su portafolio asignados al usuario del sistema. Pruebas: «dos portafolios» en `tests/marketing-publicador-server.test.ts` y el estado en `tests/marketing-publicador-route.test.ts`.

## Planilla solo en la pestaña Planilla (20/12/2026)

Gastos tenía una subpestaña «Planilla» además de la pestaña Planilla, y confundía. Desde el #459 los dos lados ya eran el mismo dato, pero al revisar la base se vio que nunca se registró un abono en la pestaña Planilla: la 2.ª quincena de noviembre se cerró sin abonos y la 1.ª de diciembre sigue abierta sin abonos. El último gasto de planilla cargado a mano en Gastos es de agosto de 2026, así que el Cierre mensual de septiembre a diciembre no tiene planilla hasta que se registren esos abonos.

- **Gastos** queda con Ads y Varios (`GASTOS_EN_GASTOS`, tipo `GastoEnGastos`). Se quitaron la subpestaña, su formulario de planilla y el botón «Personal».
- **Pestaña Planilla** (`components/PlanillaTab.tsx`):
  - Botón «Personal»: abre el mismo catálogo de personal de antes (`PayrollStaffModal`, ahora a nivel de la página). Al cerrarlo, la quincena se vuelve a leer (`revision`).
  - «Pagos anteriores»: los pagos cargados a mano en Gastos antes de la pestaña, agrupados por mes y solo de lectura (`pagosAnterioresPorMes`). Siguen contando en el Cierre mensual de su mes.
  - Aviso cuando una quincena se cerró sin abonos (`avisoSinAbonos` en `lib/planilla.ts`).
- **API de gastos:** un gasto de planilla no se crea, ni se edita, ni se borra desde Gastos. Si viene de un abono, se anula el abono; si es un pago anterior, queda fijo (`MENSAJE_PAGO_ANTERIOR`). Ads y Varios se siguen editando.
- Pruebas: `tests/planilla.test.ts` y `tests/expenses-route-planilla.test.ts`.

## Planilla › «Aplicar salarios» (20/12/2026)

La quincena 1–15 de diciembre se creó con las 34 personas en base 0, porque nadie tenía salario cargado en «Personal y salarios». Para arreglarla había que cambiar cada base a mano y quitar una por una a quien ya no trabajaba.

Botón **Aplicar salarios** en una quincena abierta (acción `aplicar_salarios` de `/api/finance/planilla`). El plan es puro (`planAplicarSalarios` en `lib/planilla.ts`) y la base lo aplica con `aplicarSalarios` en `lib/planilla-db.ts`:

- **Cada persona sin abonos** toma su salario y moneda de «Personal y salarios».
  - Si la persona no tiene salario, no se pone su base en 0.
  - La moneda solo cambia si la persona no tiene ajustes.
- **Quien ya no trabaja** (según `entraEnQuincena`) se quita si no tiene abonos.
- **Quien trabaja y no estaba** en la quincena se agrega.
- **Quien ya tiene abonos no se toca.** Además, la llave `on delete restrict` de `payroll_payments` impide borrar una línea con abonos.
- Queda **un evento** `salarios_aplicados` en la bitácora, con el detalle de cada cambio, y la pantalla muestra el resumen (`resumenAplicarSalarios`).

Pruebas: `tests/planilla-aplicar-salarios.test.ts`.

## Planilla: la tienda de cada persona (20/12/2026)

El personal era una sola lista para todas las tiendas. Una asesora que cobra en Mireva Honduras salía en la planilla de Costa Rica, y «Aplicar salarios» la volvía a agregar.

- **Migración** `20261220120000_payroll_staff_tienda.sql` (aplicada el 20/12 con aprobación del dueño): agrega `payroll_staff.store_id`, que no puede quedar vacío. Por omisión es Costa Rica, y las 34 personas existentes quedaron ahí.
- **Quincenas de cada tienda.** Al crearse, con «Aplicar salarios» (`esDeLaTienda` en `planAplicarSalarios`) y con «Agregar persona», solo toman a la gente de esa tienda. Quien es de otra tienda se quita de la quincena si no tiene abonos.
- **«Personal y salarios»:**
  - cada persona tiene un selector de tienda (acción `tienda` de `/api/finance/planilla`, `cambiarTienda`);
  - la gente de otras tiendas aparece aparte, en una lista plegable.
- **Personal nuevo:** se crea en la tienda de la pestaña (`store` en el POST de `/api/finance/payroll-staff`).
- **El resto de Kairo no cambia:** Leads, llamadas y el resto siguen viendo a todo el personal.
- **Avisos:** al cambiar de quincena se borra el aviso. Antes, «Abono registrado a…» de diciembre seguía visible en noviembre.

Pruebas: «cada planilla solo toma a la gente de su tienda» en `tests/planilla-aplicar-salarios.test.ts`.

## Planilla: el aviso flota abajo a la derecha (20/12/2026)

El aviso de lo que se acaba de hacer («Abono registrado a…») quedaba fijo arriba de la quincena hasta cerrarlo a mano, y detrás del panel de la persona. Ahora es un aviso flotante (`AvisoFlotante` en `components/PlanillaTab.tsx`), abajo a la derecha y por encima del panel:

- Un aviso corto se va solo a los **5 segundos**.
- Uno largo (el resumen de «Aplicar salarios») dura lo que toma leerlo, hasta 20 segundos (`duracionDelAviso` en `lib/planilla.ts`).
- Un **error no se va solo**: se cierra a mano.
- Con el puntero encima no se va.

Pruebas: «cuánto dura el aviso flotante» en `tests/planilla.test.ts`.

## Planilla: «Personal y salarios» se caía al abrirla (20/12/2026)

Desde el #483 (la tienda de cada persona), al pulsar «Personal y salarios» la página mostraba «Application error: a client-side exception has occurred». El panel `Salarios` armaba sus filas con la lista de la tienda **antes** de declararla (`Cannot access 'personas' before initialization`). TypeScript no lo marca dentro de una función, y ninguna prueba dibujaba el panel.

- Las filas se arman con todas las personas (`filaDeSalario`), y una persona sin fila usa lo guardado. Así, quien llega desde otra tienda con el selector tampoco rompe la pantalla.
- `tests/planilla-pantallas.test.ts` dibuja de verdad `Salarios`, `AvisoFlotante` y `PagosAnteriores`. Con el código anterior falla con ese mismo error.

Regla para lo que sigue: una pantalla nueva o cambiada lleva una prueba que la dibuje (`renderToStaticMarkup`), no solo pruebas de su lógica.

## Gastos y abonos en la moneda de la tienda (21/12/2026)

El formulario de Gastos → Varios y el abono de Planilla convertían siempre «a colones», en cualquier tienda. En Mireva Honduras (lempiras) un gasto de USD 374 quedó como L 169 679; se corrigieron 36 gastos a mano en la base. Ahora un gasto se guarda en la moneda de SU tienda (`stores.currency`: CRC, HNL en Honduras, USD en El Salvador).

- `lib/gasto-moneda.ts` (puro, con pruebas): monedas que ofrece cada tienda (la suya, USD y PEN, sin repetir), etiquetas, la nota `Monto original… / Tipo de cambio USD->HNL…`, su lectura (`pagoOriginalDeNota`, que también lee las notas viejas con `->CRC`) y `montoParaGuardar`.
- `components/GastoMonedaCampos.tsx`: los campos de moneda del formulario (moneda pagada, monto, tipo de cambio). Al cambiar de moneda se vuelve a precargar el tipo de cambio del día.
- `/api/finance/exchange-rate?from=USD&to=HNL`: `to` es la moneda de la tienda (CRC si no viene). Guarda 6 h la tabla completa de cada `from`.
- Planilla: `registrarAbono` convierte a la moneda de la tienda y guarda el gasto con esa moneda. `payroll_payments.amount_crc` es ese monto en la moneda de la tienda (el nombre viene de cuando solo existía Costa Rica). La bitácora guarda `moneda_gasto`. Las personas pueden cobrar en HNL.
- `business_expenses.currency` dice `CRC` en las filas anteriores al cambio, también en Honduras: no se usa para leer; el monto siempre está en la moneda de la tienda.
- Pruebas: `tests/gasto-moneda.test.ts`, `tests/gasto-moneda-campos.test.ts`, `tests/planilla-abono-moneda.test.ts` y `tests/planilla-pantallas.test.ts`.

## Teléfono: un rechazo 503 se reintenta solo por el respaldo (23/12/2026)

En Mireva El Salvador, Zadarma rechazaba con «503 Service Unavailable» cerca de una de cada ocho llamadas: no tenía ruta a ese número en ese momento, y la llamada siguiente entraba. La asesora tenía que leer el aviso y pulsar «Llamar por Telnyx».

- `lib/telefonia-cliente.ts`: `respaldoParaReintentar` decide el reintento. Solo aplica cuando el proveedor **principal** rechaza con un código de `CODIGOS_DE_REINTENTO` (hoy, 503), la tienda tiene otro proveedor de respaldo y esa llamada no se reintentó ya. Saldo (402), bloqueo (403) y el resto siguen mostrando el aviso con el botón manual.
- `components/ZadarmaPhone.tsx` manda el código SIP en `avisarFalloProveedor`; `components/CallButton.tsx` reintenta y avisa «Zadarma no pudo conectar esta llamada (código 503): llamando por Telnyx.».
- El reintento respeta el freno del buzón de Telnyx («Hoy ya contestó el buzón…» con «Llamar igual»).
- Al colgar, el teléfono vuelve al principal (`volverAlPrincipalAlColgar`): Telnyx cobra por minuto y no debe quedar puesto por un rechazo aislado. Un clic en «Llamar» antes de que vuelva adelanta la vuelta (`adelantarVueltaAlPrincipal`); cambiar de tienda la cancela. El botón manual «Llamar por <respaldo>» no cambia: deja el respaldo hasta recargar.
- Pruebas: `tests/telefonia-reintento.test.ts`.
