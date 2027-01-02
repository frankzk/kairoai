# Migraciones de base de datos

Reglas:

1. **Un archivo por cambio**, con prefijo numerico incremental:
   `0003_agregar_columna_x.sql`, `0004_indice_y.sql`, etc.
2. **Nunca editar un archivo ya aplicado** en produccion; los cambios van en
   una migracion nueva (los `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ...
   ADD COLUMN IF NOT EXISTS` permiten reaplicar sin romper).
3. Aplicar en orden en el editor SQL de Supabase (o con `supabase db push`
   si se adopta el CLI).

Estado actual:

Origen del lead de los pedidos creados desde Leads: `20261206120000_lead_order_origins.sql`.
Aplicada el 06/12/2026. Sin ella el paso del cron responde ok con `pendiente` sin
llamar a iComfly y Marketing muestra esos pedidos como "Leads · sin revisar", en
WhatsApp, igual que antes. Crea `lead_order_origins` (una fila por pedido creado
desde Leads: lead, fecha del pedido, si el contacto trae un anuncio con su
enlace, título y fecha, si el lead traía carrito de la página y la clase de su
primer mensaje; PK `(store_id, icomfly_order_id)`, índice
`(store_id, order_created_at)`), con FK a `stores(id)` y RLS sin políticas: solo
service role. No guarda datos del cliente ni el texto de sus mensajes.
Re-ejecutable.

RLS de cuatro tablas internas: `20270102030027_rls_tablas_internas.sql`.
Aplicada en producción el 02/01/2027. `zadarma_calls`, `order_events`, `quick_replies` y
`finance_order_index` quedan sin acceso para la clave pública; `service_role` sigue igual.
No cambia datos. Toda tabla nueva nace con RLS y sin permisos para `anon` y `authenticated`.

Surf scaling (métricas de Meta por hora, pedidos con valor y topes): `20270102120000_marketing_surf_scaling.sql`.
Aplicada en producción el 02/01/2027. Solo agrega: 12 tablas (`meta_insights_hourly`, `meta_insights_daily`,
`meta_objetos`, `meta_objetos_hora`, `meta_cambios`, `meta_presupuesto_base`,
`marketing_surf_reglas`, `marketing_pedidos`, `marketing_rentabilidad_diaria`,
`meta_sync_cuentas`, `marketing_sync_tiendas`, `kairo_mcp_turnos`), tres topes opcionales en
`kairo_mcp_keys` (vacío = sin tope, como hoy), `kairo_mcp_audit_log.motivo` y las funciones
`mcp_tomar_turno` y `mcp_soltar_turno`. Sin aplicarla, los crons `marketing-meta` y
`marketing-pedidos` responden ok con `pendiente` y el conector sigue como antes, con los
campos nuevos en `null`. Ningún dato de clientes. RLS sin políticas: solo service role. Las
métricas no se borran solas: la tabla por hora es la que más crece. Se puede correr dos veces.

Claves MCP que operan en vivo: `20261230200000_kairo_mcp_operar.sql`.
Aplicada en producción el 30/12/2026. Solo agrega: a
`kairo_mcp_keys`, `tiendas_operar` (vacío = no opera; siempre dentro de `tiendas`) y
`presupuesto_max_diario_usd` (vacío = 300 USD); y la tabla `kairo_mcp_audit_log`, un
renglón por escritura en vivo. Ninguna clave existente gana el permiso. Sin
aplicarla, las claves siguen como hoy y nadie opera. Se puede correr dos veces.

Cola del Publicador y claves MCP que publican: `20261230120000_marketing_publicador_cola.sql`.
Aplicada el 30/12/2026, antes de publicar el código (la pantalla de antes seguía
funcionando con ella). Sin ella, Marketing › Publicar dice que falta la migración,
el cron `marketing-publicador` no hace nada y las claves MCP siguen, todas de solo
lectura. Crea `marketing_publicador_conjuntos` (los conjuntos nuevos que arma cada
lote), `marketing_publicador_cuentas` (turno y pausa por cuenta publicitaria) y
`marketing_publicador_creaciones` (para las 25 creaciones cada 5 minutos); agrega a
`marketing_publicaciones` `conjunto_id`, `en_cola` (falso en lo anterior: la cola no
lo toca), `simple`, `intentos` y `siguiente_intento`, y deja `adset_id` sin valor
hasta que exista el conjunto; agrega `kairo_mcp_keys.tiendas_publicar` (vacío = solo
lectura) y las funciones `publicador_*`. RLS sin políticas y funciones solo para
service role. Re-ejecutable.

Claves del conector MCP: `20261204120000_kairo_mcp_keys.sql`.
Aplicada el 04/12/2026. Sin ella, Usuarios y accesos › Claves para asistentes dice
"pendiente" y no deja crear claves; el conector MCP sigue funcionando solo con la
variable `KAIRO_MCP_TOKEN`, si existe. Crea `kairo_mcp_keys` (una fila por clave:
nombre, `key_prefix` para reconocerla, `key_hash` sha256 único, `tiendas`, quién y
cuándo la creó, `last_used_at`, `revoked_at` y `revoked_by`) con RLS sin
políticas: solo service role. Nunca guarda la clave completa. Re-ejecutable.

Pedidos de Drop (El Salvador): `20261202120000_drop_orders.sql`.
Aplicada el 02/12/2026. Sin ella el cron `drop` responde ok con `pendiente` sin
llamar a Drop, Gestión/Novedades se ven como antes y el Inventario de El
Salvador igual funciona (lee el catálogo directo de Drop, no usa tablas). Crea
`drop_orders` (un registro por pedido de Drop: número `DRP-…`,
`external_order_id` que mandó iComfly, estado y texto de Drop, guía
`shipment_number`, enlace de rastreo, transportadora, COD, costo de envío,
comisión COD, fechas de Drop, `raw` y `synced_at`; PK `(store_id, drop_id)`,
índices `(store_id, external_order_id)` y `(store_id, shipment_number)`) y
`drop_sync_state` (por tienda: hasta dónde leyó el cron y la ventana a medio
leer). Las dos con FK a `stores(id)` y RLS sin políticas: solo service role.
Re-ejecutable.

Mireva El Salvador: `20261201120000_tienda_mireva_sv.sql`.
Aplicada el 01/12/2026. Va ANTES de configurar las variables de El Salvador en Vercel
(`ICOMFLY_SV_STORE_ID` + su clave): casi todas las tablas referencian
`stores(id)` y sin la fila la primera escritura de El Salvador (leads, pedidos
de iComfly, novedades) falla por FK. Mientras falten las variables la tienda
está apagada (los crons la saltan, el admin no la ve), así que aplicarla antes
no cambia nada visible. Inserta la fila `stores` id 6 (`mireva-sv`, «Mireva El
Salvador», `SV`, `USD`, `America/El_Salvador`, `es-SV`, courier `forza`, sin
`shopify_created_at_min`, metadata `{"sin_shopify": true,
"plataforma_despacho": "Drop"}`) con `ON CONFLICT DO NOTHING`, mueve
`stores_id_seq` después del máximo y agrega su `courier_accounts` Forza (como
Honduras, `ON CONFLICT DO NOTHING`). Sin secretos. Re-ejecutable.

Leads, una asesora a la vez por lead: `20261128120000_lead_holds.sql`
Aplicada el 27/11/2026. Sin ella los leads se abren y se gestionan como
siempre (la app detecta que falta, no reserva, no muestra candados ni avisos y
deja de preguntar por 5 minutos). Crea `lead_holds` (una fila por lead
reservado: id y nombre de quien lo abrió, desde y hasta cuándo; máximo 1 hora
por la restricción, la app usa 10 minutos), con PK `lead_id` (lo que leen las
escrituras de un lead para responder 409), índice `(store_id, expires_at)`
(las reservas vigentes que muestra el tablero) e índice `(holder_user_id)`
(limpieza de las vencidas de la misma persona). Y la función
`lead_hold_acquire` (una sentencia `insert … on conflict do update … where`:
toma la reserva si no hay o venció; la de la misma persona no se alarga; la de
otra solo cambia con `p_takeover`, que la app manda únicamente con el permiso
`leads_equipo`). `security invoker`, `search_path = ''`, sin permiso para
anon/authenticated; RLS sin políticas: solo service role, como
`lead_presence`. Re-ejecutable.

Anuncio de WhatsApp de los pedidos: `20261127120000_icomfly_whatsapp_ad_origins.sql`
aplicada el 27/11/2026. Sin ella el cron `icomfly-whatsapp-ads`
responde ok con `pendiente` y no consulta nada, y Marketing muestra las ventas
del bot como «Bot · sin revisar». Crea `icomfly_whatsapp_ad_origins` (un
registro por pedido revisado: anuncio de Meta que inició el chat según
iComfly, también los sin anuncio, y la campaña del anuncio leída en Meta), con
índices `(store_id, order_created_at)`, `(store_id, ad_id)` parcial y el
parcial de anuncios con campaña pendiente. RLS sin políticas: solo service
role. Re-ejecutable.

Reparto de leads, personas que no reciben: `20261109120000_lead_assignment_excluded.sql`
aplicada el 09/11/2026 (columna `excluded_user_ids` en `lead_assignment_settings`).

Grabaciones de llamadas: `20261107130000_call_recordings.sql` aplicada el
07/11/2026 (va con el deploy que activa `TELNYX_GRABAR=1`). Sin ella todo sigue
como antes: las llamadas salen y se ven en los historiales, solo sin «Escuchar»
ni búsqueda por pedido, y el cron `call-recordings` responde ok sin hacer nada.
Agrega a `zadarma_calls` `recording_id`, `recording_path`, `recording_saved_at`,
`recording_error` (≤300 caracteres, sin enlaces), `recording_attempts` (0 por
defecto; a los 6 el cron deja de intentar) y `order_name` (pedido por el que se
llamó desde Gestión o Novedades), con índices parciales `(store_id, order_name,
started_at)` y de pendientes de copia. Crea el bucket PRIVADO `call-recordings`
(50 MB, solo `audio/mpeg`, sin políticas: solo service role). Re-ejecutable.

Reparto automático de leads: `20261107120000_lead_assignment.sql` aplicada el 07/11/2026.
Sin ella el interruptor de Configuración dice «Pendiente: aplicar la migración
del reparto de leads», el cron `leads-assignment` responde ok sin hacer nada y el
tablero de Leads se ve como siempre. Crea `lead_assignment_settings` (interruptor
por tienda, apagado por defecto, quién lo cambió, turno del cron y resumen de la
última corrida; RLS sin políticas, solo service role); cambia la FK de
`leads.claimed_by` de `payroll_staff` a `kairo_users` (la columna nunca se usó; la
primera vez limpia valores sueltos) con índice parcial `(store_id, claimed_by)`; y
las funciones `lead_assignment_lease` / `_release` (una corrida a la vez por
tienda), `lead_assignment_activity` (leads que no se pueden mover y quién trabajó
hace poco los que no tienen dueña, en un jsonb) y `lead_assignment_apply` (aplica
la corrida en una sentencia, solo con el turno vigente y el reparto encendido).
Re-ejecutable.

ShipHero: aplicada el 06/11/2026. Si faltara, Marketing funciona igual con el
CSV y la tarjeta dice «Pendiente: aplicar migración de ShipHero»:

- `20261106120000_marketing_shiphero_connection.sql`: tabla
  `marketing_shiphero_connection` (una fila por tienda; refresh y access token
  de ShipHero cifrados en la app con `SHIPHERO_TOKEN_KEY`, nunca la
  contraseña; sin permiso de DELETE) y las funciones
  `marketing_shiphero_connect_attempt` (5 intentos cada 15 min),
  `marketing_shiphero_lease` / `marketing_shiphero_release` (una
  sincronización a la vez) y `marketing_replace_shiphero_snapshot(…,
  p_generation, p_scope)` (reemplaza solo la foto `source='shiphero'` del día
  y solo si la conexión no cambió durante la lectura; no toca CSV ni días
  anteriores). Agrega `marketing_inventory_snapshots.scope_key` (alcance de
  cada foto ShipHero). Solo service role. Es re-ejecutable: si se aplicó una
  versión anterior de este archivo, volver a aplicarlo agrega la columna y la
  función con guardia y deja sin permisos la de 4 argumentos.

Mejoras de Marketing, módulos 4–12: las tres se aplicaron el 05/11/2026, en
este orden. Si faltara alguna, Marketing funciona igual que antes y la parte
nueva lo dice ("Pendiente: aplicar migración"):

- `20261105120400_marketing_inventory_extra_columns.sql`: columnas
  `backorder` (pedidos esperando stock) e `incoming` (unidades en camino) en
  `marketing_inventory_items`, el encabezado usado en
  `marketing_inventory_snapshots` y la función
  `marketing_replace_inventory_snapshot` que ahora las guarda (misma firma).
- `20261105120500_marketing_repeat_orders.sql`: función
  `marketing_repeat_orders(tienda, desde, hasta, días)` con pedidos no anulados
  por día de Costa Rica y cuántos son de un teléfono que ya había comprado.
  Solo conteos; solo service role.
- `20261105120600_marketing_charlie_pen_rate.sql`: `pen_per_usd` y
  `pen_rate_date` en `marketing_charlie_config` (tasa manual de soles por dólar
  para TikTok; null = BCRP).

Mejoras de Marketing: las cuatro se aplicaron el 05/11/2026, en este orden.
Si faltara alguna, Marketing sigue funcionando y la parte nueva muestra
"Pendiente: aplicar migración":

- `20261105120000_marketing_inventory_snapshots.sql`: tablas
  `marketing_inventory_snapshots` y `marketing_inventory_items` (foto diaria
  del CSV product_table) y la función `marketing_replace_inventory_snapshot`
  (reemplaza la foto del día en una transacción). Solo service role.
- `20261105120100_marketing_campaign_changes.sql`: tabla
  `marketing_campaign_changes` (registro manual de cambios y lanzamientos por
  campaña, para las reglas de 72 h y el límite de lanzamientos de TikTok).
- `20261105120200_marketing_keywords_and_account_labels.sql`: tablas
  `marketing_campaign_keywords` (palabra del nombre de campaña → producto) y
  `marketing_ad_account_labels` (Madre, CR2…CR5).
- `20261105120300_tiktok_campaign_lifetime.sql`: vista
  `tiktok_ads_campanas_resumen` (gasto y conversiones acumuladas por campaña de
  TikTok y primer día con gasto), `security_invoker`, solo service role.

TikTok por anuncio: `20261103230000_tiktok_anuncios_diario.sql` aplicada el
03/11/2026. Tabla `tiktok_anuncios_diario` (una fila por tienda, anunciante,
anuncio y día; RLS sin políticas). La llena POST `/api/marketing/tiktok-anuncios`
(clave `KAIRO_MAKE_SECRET`) y la Matriz 4Pi de Marketing la suma a Meta.

Gasto de TikTok desde Make: `20261103200000_tiktok_ads_diario.sql` aplicada el
03/11/2026. Tabla `tiktok_ads_diario` (una fila por tienda, anunciante,
campaña y día; RLS sin políticas). La llena POST `/api/marketing/tiktok-diario`
con la clave `KAIRO_MAKE_SECRET` y Marketing la usa como fuente de TikTok.

Motivo de anulación: `20261103180000_icomfly_motivo_anulacion.sql` aplicada el
03/11/2026. Agrega a `icomfly_orders` `cancelled_at` y `cancellation_reason`
(copiados del pedido completo; el sync los mantiene) con índice parcial por
tienda y fecha de anulación. Con eso la tasa de confirmación deja fuera los
anulados que no eran un pedido real (`lib/anulacion-motivos.ts`).

Costo de llamadas Telnyx: `20261103120000_telnyx_costo_llamada.sql` aplicada el
03/11/2026. Agrega a `zadarma_calls` `cost`, `cost_currency`, `billed_seconds`
(los llena el evento `call.cost` de Telnyx) y `telnyx_call_control_id` (con
índice parcial). Solo agrega columnas: Zadarma queda en NULL.

Turno del dataset: `20261102120000_finance_dataset_turno.sql` aplicada el
02/11/2026. Tabla `finance_dataset_turno` (RLS sin políticas) y tres funciones
solo para service role: una reconstrucción del dataset de Gestión a la vez en
toda la plataforma; las demás quedan pendientes para el cron
`finance-pendientes`. Motivo: el 02/11 a las 15:52 UTC Postgres se reinició por
memoria con varias reconstrucciones juntas.

Telnyx: `20261101120000_telnyx.sql` aplicada el 01/11/2026. Agrega
`payroll_staff.telnyx_credential_id` (única) y en `zadarma_calls` las columnas
`provider` (default `'zadarma'`, las llamadas viejas quedan como estaban) y
`answered_at`. Solo agrega columnas: no cambia nada de Zadarma.

Presencia por período: `20261101015201_leads_presence_periods.sql` aplicada el
31/10/2026 (hora de Lima). Agrega historial diario privado y consulta de conexiones
para Productividad. Solo importa las fechas observadas; no reconstruye conexiones
anteriores. Probada con días locales, conexiones posteriores, separación por tienda
y permisos en una transacción revertida.

Presencia de Leads: `20261101012902_leads_presence.sql` aplicada el 31/10/2026
(hora de Lima). Tablas privadas `lead_presence` y `lead_presence_tabs`, RLS activa
sin políticas públicas y RPC solo para service role. Conserva la última actividad
del usuario real por tienda; limpia sus pestañas vencidas al recibir nuevas señales.
La verificación SQL de permisos, varias pestañas y señales fuera de orden pasó en
una transacción revertida, sin crear usuarios ni actividad de prueba persistentes.

| Archivo | Contenido | Aplicada en produccion |
| --- | --- | --- |
| `0001_schema.sql` | Tablas base del agente de voz (calls, retries, upsell, settings) | Si |
| `0002_finance_schema.sql` | Modulo financiero (shopify_orders, settlements, logistics, costos, gastos, claims) | Si |
| `0003_shopify_orders_note_columns.sql` | Columnas note/note_attributes + backfill line_items (fix statement timeout) | Si (14/06/2026) |
| `0004_payroll_staff.sql` | Catalogo de personal de planilla | Si (12/06/2026) |
| `0005_customer_name_parts.sql` | Columnas first_name/last_name en pedidos, logistica y liquidaciones + backfill | Si (14/06/2026) |
| `0006_moovin_tracking.sql` | Cache de estado Moovin por guia (incidencias incluidas) | Si (14/06/2026) |
| `0007_shopify_tracking.sql` | Guia/transportadora del fulfillment de Shopify (pedidos despachados sin esperar Boxful) | Si (14/06/2026) |
| `0008_product_costs_sku_unique.sql` | Indice unico en product_costs.sku (repara instancias sin el UNIQUE; el codigo ya hace upsert manual, esto es para integridad) | No (opcional) |
| `0009_product_costs_store_id_nullable.sql` | Relaja NOT NULL en product_costs.store_id (columna multi-tienda divergente que bloqueaba el guardado de costos) | Si (14/06/2026) |
| `0010_multi_store_finance.sql` | Dimension `stores` y `store_id` en tablas financieras para separar Costa Rica y Honduras | Pendiente |
| `0011_forza_tracking.sql` | Cache de rastreo Forza para Honduras, separado por `store_id` y guia | Pendiente |
| `0018_icomfly_dispatch.sql` | Estado de Despacho: tablas icomfly_orders / icomfly_agents + columnas email/icomfly_user_id en payroll_staff | No |
| `0019_platform_registry.sql` | Registry multi-tienda: integraciones, couriers, perfiles de archivo, roles por tienda y tracking generico | Pendiente |
| `0020_wyn_tracking.sql` | Cache de rastreo WYN para Costa Rica, separado por `store_id` y guia `MLCR...` | Pendiente |
| `0021_finance_dataset_cache_sections.sql` | Cache L2 por secciones del dataset financiero | Pendiente |
| `0022_leads.sql` | Modulo de Leads de WhatsApp: `leads`, `lead_calls`, `lead_conversations`, `lead_webhook_events` (idempotencia), `lead_sync_state`. Identidad de vendedoras via `payroll_staff`; sin RLS (aislamiento por tienda en el API) | Si (aplicada en produccion) |
| `0023_finance_autovacuum_tuning.sql` | Autovacuum agresivo en `finance_dataset_cache`, `moovin_tracking`, `logistics_rows`, `settlement_rows` para evitar el bloat que dejaba `/admin/finance` en 503 (incidente 2026-07-21) | Si (21/07/2026) |
| `0024_finance_order_index.sql` | Tabla índice por pedido (`finance_order_index`) + pg_trgm para paginación/filtros/búsqueda server-side de `/api/finance/orders` (Fase 1, aditiva; la puebla el cron finance-index) | Si (21/07/2026) |
| `0025_settlement_manual_match.sql` | Columna `manual_match` en `settlement_rows`: permite vincular a mano una liquidación "sin match" a un pedido #MCRC y que persista (el re-emparejar automático la respeta) | Si (22/07/2026) |
| `0025_leads_shopify_order_match.sql` | Índice funcional por teléfono normalizado + RPC `match_leads_to_shopify_orders` (cruce lead↔orden 100% en Postgres; lo corre el cron leads-shopify-match) | Si (24/07/2026) |
| `0026_quick_replies.sql` | Respuestas rápidas del chat de leads (`quick_replies`): plantillas por tienda con contador de uso para los chips del composer | Si (26/07/2026) |
| `0028_order_events.sql` | Bitácora de gestión por pedido (`order_events`): intentos de contacto, notas y decisiones previas al despacho, para el drawer de Gestión de pedidos | Si (23/08/2026) |
| `0029_zadarma_calls.sql` | Telefonía Zadarma: columna `payroll_staff.zadarma_sip` (extensión por asesora) + `zadarma_calls` (CDR que escribe el webhook). Sin ella el botón "Llamar" y el teléfono web quedan deshabilitados; el resto del tablero no se ve afectado | Si (24/08/2026) |
| `0030_leads_purchase_beats_manual.sql` | El cruce lead↔orden ya no ignora los estados manuales (una compra real gana, como dice la ley 2 del clasificador), salvo `lista_negra`/`cancelado_cliente`/`cancelado`; además guarda `shopify_order_name`. Sacó 389 leads ya comprados del tablero | Si (25/08/2026) |
| `0031_leads_inbound_enrichment.sql` | Enriquecimiento del chat para el segmento "Conversó" del tablero: columnas `first_inbound_text` e `inbound_synced_at` (esta última hace de cursor) + RPCs `leads_pending_inbound`/`leads_pending_inbound_count`. Van por RPC porque la condición compara dos columnas entre sí y los filtros de PostgREST no pueden. Las puebla el cron leads-inbound | Si (27/08/2026) |
| `0032_leads_phone_trigram.sql` | Índice GIN trigram en `leads.phone` + RPC `leads_phone_similar`: cuando la búsqueda exacta de un teléfono no encuentra nada (un dígito mal tecleado da 0 resultados y ninguna pista), el tablero ofrece los números parecidos. Caso real: se buscó 5068428896 y el lead estaba como 50684288896 | Si (28/08/2026) |
| `0033_leads_stage_tuples.sql` | RPC `leads_stage_tuples`: agrupa en Postgres las cuatro columnas que deciden el bucket del tablero, para que los contadores salgan en UN viaje en vez de siete (PostgREST corta en 1.000 filas y en Costa Rica hay 6.212 leads elegibles). Devuelve las tuplas sin clasificar a proposito: el mapeo status -> bucket sigue viviendo solo en el catalogo de `lib/leads-classify.ts` | Si (30/08/2026) |
| `0034_leads_stage_tuples_always_visible.sql` | Agrega `p_always_statuses` al RPC de conteos, para que exceptue de la ventana de 30 dias lo mismo que `sinceFilter` (hoy: los pagos por verificar). Borra explicitamente la firma de 2 argumentos: dejar las dos vivas hace que PostgREST no pueda elegir candidata y devuelva 500 en todo el tablero | Si (31/08/2026) |
| `0035_settlement_receipts.sql` | Doble check del cobro de una liquidacion: columnas `received_usd`/`received_at`/`reference_rate`/`receipt_path` en `settlement_imports` + bucket PRIVADO `settlement-receipts` (5 MB, imagenes y PDF). `total_to_liquidate` es lo que Boxful dice que va a pagar en colones y la plata llega a Mercury en dolares; la diferencia contra la tasa de mercado es la perdida por tipo de cambio, que antes no figuraba en ninguna parte | Si (10/09/2026) |

| `0036_lead_calls_prev_state.sql` | Columna `prev_state` (JSONB) en `lead_calls`: la instantanea de los siete campos del lead ANTES de cada gestion, para poder deshacerla. "Resultado de la llamada" es la unica accion destructiva del tablero de Leads, se dispara con un clic sin confirmar, y el historial solo guardaba el estado NUEVO: no habia con que volver. Las filas anteriores quedan en NULL y no se pueden revertir | Si (14/09/2026) |
| `0019_demora_entrega.sql` | Agrega la categoria `demora_entrega` al CHECK de `incidents`: los envios en camino hace mas de 14 dias desde el pedido, o sin movimiento hace 7, entran a Novedades | Si (15/09/2026) |
| `0020_moovin_deliveredcomplete.sql` | Pasa a entregadas 2 guias de Moovin cerradas con "Entrega completa" (DELIVEREDCOMPLETE) que habian quedado como en curso porque el clasificador no conocia ese codigo | Si (23/09/2026) |
| `0038_cron_runs.sql` | Salud de los procesos automaticos: tabla `cron_runs`, una fila por cron que se sobreescribe en cada corrida (inicio, fin, ultima corrida buena, ultimo error, resumen). La lee la tira de aviso que aparece arriba de todas las pantallas cuando un proceso lleva mas del doble de su intervalo sin terminar bien. Sin siembra a proposito: sembrar con la hora de la migracion prenderia la tira en falso si el deploy llega horas despues. RLS activa sin politicas (solo service role) | Si (04/10/2026) |
| `0037_moovin_entregas_revertidas.sql` | Pasa a "Cancelado" 5 guias de Moovin guardadas como entregadas cuando Moovin revirtio la entrega (las liquidaciones de Boxful confirman que no se cobraron). Deja a proposito como entregadas otras 2 con el mismo patron a las que Boxful si les liquido el COD | Si (26/09/2026) |
| `0039_incidents_source_wyn.sql` | Agrega `wyn` al CHECK de `incidents.source`: la bandeja de Novedades ahora detecta tambien las guias de WYN (MLCR...). Sin esto el primer insert de WYN rompia la corrida completa del cron de incidencias. Solo amplia los valores permitidos | Si (06/10/2026) |
| `0040_lead_chat_snapshots.sql` | Copia compacta del chat de los leads con carrito (`lead_chat_snapshots`, una fila por lead, se sobreescribe) para poder analizarlos fuera de Icomfly. La llena `/api/leads/chat-snapshots` a mano. Son mensajes de clientes: RLS activa sin politicas, solo service role | Si (08/10/2026) |
| `0041_kairo_users.sql` | Accesos personales: `kairo_users` (usuario, nombre, hash scrypt, roles, permisos, tiendas, asesora de planilla vinculada, version de sesion, bloqueo por intentos) y `kairo_user_events` (bitacora de altas, cambios, reseteos e ingresos). RLS activa sin politicas, solo service role | Si (12/10/2026) |
| `0042_kairo_users_email.sql` | Correo opcional en `kairo_users` para entrar con el correo además del usuario corto. En minúscula (CHECK) y único | Si (12/10/2026) |
| `0043_novedades_hn_limpieza.sql` | Descarta 73 novedades de Honduras de pedidos de enero a marzo cuya guia de Forza quedo en "Creado" (29 con el pedido cancelado). Entraron como demora con la regla de 14 dias de Costa Rica. Deja a proposito otras 76 de pedidos de mas de 60 dias (julio-agosto y paquetes "En instalaciones"), que pueden tener mercaderia para recuperar | Si (12/10/2026) |
| `0044_incidents_source_cargoexpreso.sql` | Agrega `cargoexpreso` al CHECK de `incidents.source`: Novedades de Honduras ahora detecta tambien los intentos fallidos, demoras y devoluciones de las guias de Cargo Expreso (BH...-1). Solo amplia los valores permitidos | Si (13/10/2026) |
| `0045_incidents_source_c807.sql` | Agrega `c807` al CHECK de `incidents.source`: Novedades de Honduras ahora detecta tambien los intentos fallidos, demoras (incluidas las guias que c807 nunca recogio) y devoluciones de c807 Xpress (guias 6595-13968-...). Solo amplia los valores permitidos | Si (13/10/2026) |
| `0046_leads_pedido_parecido.sql` | Segunda pasada del cruce lead↔pedido: RPC `leads_order_candidates_near` (solo lectura) propone pedidos cuyo teléfono difiere en UN dígito del lead, o con los mismos dos primeros nombres; `kairo_nombre_clave` normaliza el nombre. La decisión (nombre o producto que confirmen, y fechas) vive en `lib/leads-pedido-parecido.ts`. Medido el 14/10: 21 leads con pedido que el cruce exacto no veía. ~0,8 s en Costa Rica | Si (14/10/2026) |
| `0047_order_events_confirmacion.sql` | Cola de confirmación de los pendientes: `order_events` suma `canal` (llamada, llamada WhatsApp, mensaje), `fecha_pactada` (Volver a contactar y el nuevo Pendiente de abono) y `recordatorio_at` (No contestó y Se deja mensaje, a 2 horas hábiles de 08:00 a 22:00). Resultado nuevo de decisión: `ultimo_intento`. Índice `(store_id, kind, created_at)` para que la cola lea la tienda de una vez. Las reglas viven en `lib/confirmacion.ts` | Si (15/10/2026) |
| `0048_forza_tracking_historial.sql` | Columna `historial` en `forza_tracking`: `true` cuando los eventos son el historial completo de Forza (incidencias con su motivo, devoluciones, anulaciones, en hora de Honduras) y no los 5 hitos de antes. El cron relee, con el cupo que le sobra, las guias cerradas de los ultimos 90 dias que siguen en `false`. Solo agrega una columna con default | Si (23/10/2026) |
| `0049_shopify_archivo.sql` | Respaldo completo de Shopify antes de que se suspendan las tiendas (28/10/2026): `shopify_archivo` guarda el objeto ENTERO del Admin API de cada pedido, cliente y producto (descuentos, envío cobrado, reembolsos, transacciones, tags, canal/UTM, variantes); `shopify_archivo_estado` lleva el cursor para reanudar; `shopify_archivo_imagenes` + bucket privado `shopify-archivo` guardan las fotos del catálogo. Lo llena el cron `/api/cron/shopify-archivo` (`lib/shopify-archivo.ts`) | Si (23/10/2026) |
| `0050_icomfly_order_payloads.sql` | Pedido COMPLETO de iComfly tal como lo devuelve su API (`GET /orders`): `icomfly_order_payloads` guarda el objeto entero por pedido para conocer cliente, productos y total antes de reemplazar Shopify (28/10/2026). Tabla aparte de `icomfly_orders` para no cargar el JSON en cada reconstrucción del dataset. Lo llena el sync de iComfly (`lib/icomfly-sync.ts`) | Si (23/10/2026) |
| `0051_icomfly_historial.sql` | `icomfly_historial_estado`: por dónde va la pasada completa de iComfly (página siguiente, pasadas, pedidos, último error). El cron `/api/cron/icomfly-historial` (`lib/icomfly-historial.ts`) recorre todas las páginas para tener el pedido completo de toda la historia y actualizar los viejos; al terminar, la siguiente pasada empieza 12 h después | Si (24/10/2026) |
| `0052_shopify_archivo_todo.sql` | Respaldo de Shopify COMPLETO antes del cierre (28/10/2026): `shopify_archivo` acepta carritos abandonados, colecciones, páginas, blog/artículos, políticas, tienda, redirecciones, descuentos y sus códigos, borradores, bodegas, inventario y metacampos; `padre_actual` en `shopify_archivo_estado` para recorrer los recursos que cuelgan de otro; y las tiendas de SOLO respaldo Kenku México/Argentina/Italia (ids 3-5, `active = false`, `TIENDAS_SOLO_RESPALDO` en `lib/stores.ts`). Solo agrega | Si (25/10/2026) |
| `0053_lead_calls_autor.sql` | Quién registró cada gestión de Leads: `lead_calls` suma `kairo_user_id` (usuario conectado; NULL para el admin de contraseña compartida y el sistema) y `actor` (su nombre en ese momento). `vendedora` dice a nombre de qué asesora quedó, no quién la hizo. Lo llena `insertLeadCall`, que sigue funcionando sin estas columnas (reintenta sin ellas). Solo agrega | Si (27/10/2026) |

Contexto: la columna `line_items` de `shopify_orders` quedo vacia para filas
sincronizadas antes de existir — ese tipo de deriva es lo que este esquema de
migraciones busca evitar.
