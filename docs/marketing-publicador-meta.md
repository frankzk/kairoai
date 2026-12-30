# Guía: publicar anuncios en Meta desde otro ERP

Cómo replicar en otro sistema lo que hace **Kairo › Marketing › Publicar**. El Publicador toma videos o imágenes y crea en Meta **un anuncio por archivo, siempre en pausa**. Los textos, el botón y el destino se copian de un anuncio que ya existe (la «plantilla»). Activar es un paso aparte.

Esta guía sale del código de Kairo al 30/12/2026 (`lib/marketing-publicador.ts`, `lib/marketing-publicador-cola.ts`, `lib/marketing-publicador-server.ts`, `app/api/marketing/publicador/route.ts`). No depende del lenguaje: son llamadas HTTP a la Marketing API de Meta (Graph API). Al final hay una lista de los errores que ya nos pasaron y cómo se resolvieron.

---

## 0. Reglas de diseño (las que evitaron problemas)

1. **Todo nace en pausa**: el conjunto nuevo y cada anuncio (`status: PAUSED`). Activar es un clic aparte, con confirmación.
2. **Un anuncio por archivo.** Nunca se copia el video ni la imagen de la plantilla, solo sus textos, botón, enlace, página e Instagram.
3. **Guardar cada id que devuelve Meta antes del paso siguiente** (video, imagen, creativo, anuncio). Si el proceso se corta, se retoma sin crear nada dos veces.
4. **El trabajo lo hace una cola del servidor**, no el navegador: un cron por minuto toma lo pendiente. Un fallo pasajero se reintenta solo (hasta 5 veces), siempre mirando antes si Meta ya lo creó. Un rechazo espera a una persona.
5. **Topes**: 20 anuncios por lote en la pantalla (200 por API), 50 anuncios por conjunto (límite de Meta), 5 textos principales, 5 títulos y 5 descripciones por anuncio, **un anuncio a la vez por cuenta** y como mucho **25 creaciones por cuenta cada 5 minutos** (sección 5).
6. **El token nunca va en la URL ni en los registros**: va en la cabecera `Authorization: Bearer <token>`. Al registrar un error, borra el token del texto.

---

## 1. Lo que hay que preparar en Meta

### 1.1 App y token

- Una **app de Meta** de tipo negocio, con el producto **Marketing API**.
- Un **usuario del sistema** en la Configuración del negocio (Business Manager) y un **token** generado para él con estos permisos:
  - `ads_management` (crear y activar)
  - `ads_read` (leer)
  - `pages_show_list`, `pages_read_engagement`, `pages_manage_ads` (ver la página y anunciar con ella)
- Fija una **versión del Graph** en la configuración (la más reciente cuando empieces) y usa siempre `https://graph.facebook.com/<versión>/…`. No dejes la versión sin fijar.
- Guarda el token como secreto del servidor (variable de entorno marcada como sensible). Nunca en el navegador.

### 1.2 Accesos del usuario del sistema

Sin esto Meta crea el conjunto pero **rechaza cada anuncio** al crear el creativo (código 200, subcódigo 1815199):

- **Cuentas publicitarias**: asignadas con permiso de gestionar.
- **Página de Facebook** de los anuncios: asignada con la tarea de **anunciar** (ADVERTISE o MANAGE).
- **Cuenta de Instagram**: conectada a la página y a la cuenta publicitaria.
- Si la página es **de otro negocio** (otro Business Manager), ese negocio tiene que compartirla con el tuyo como socio. Si no, no aparece para asignarla.

### 1.3 Nivel de acceso de la app (importante)

Una app nueva tiene **acceso de desarrollo** (`development_access`): Meta frena cada cuenta tras **pocas solicitudes** (código 17, subcódigo 2446079) y a veces bloquea más de 2 minutos. Con eso se puede trabajar, pero lento. El **acceso estándar** (`standard_access`) llega pidiendo **Ads Management Standard Access** en la revisión de la app. El nivel viene en cada respuesta, en las cabeceras de uso (`ads_api_access_tier`; ver la sección 5).

### 1.4 Comprobar el token al arrancar

```
GET /me/permissions
```

Busca `ads_management` con `status: granted`. Si falta, avisa en la pantalla en vez de fallar al publicar.

```
GET /me/accounts?fields=id,name,tasks,instagram_business_account{id,username}&limit=100
```

Son las páginas que ve el token. Si la página de la plantilla no aparece, o aparece sin `ADVERTISE` ni `MANAGE` en `tasks`, avisa **antes** de crear nada: «el usuario del sistema no tiene acceso a la página X».

---

## 2. Lo que hay que guardar (una tabla, un renglón por anuncio)

Kairo usa `marketing_publicaciones`. Lo mínimo:

| Campo | Para qué |
|---|---|
| `id`, `lote` | El renglón y el grupo que se armó junto |
| `account_id`, `campaign_id`, `adset_id`, `adset_nuevo`, `adset_origen` | Dónde va el anuncio |
| `archivo_id`, `archivo_nombre`, `archivo_md5`, `archivo_tamano`, `tipo` (video/imagen) | El archivo de origen. El **md5** sirve para saber si ya se publicó (por contenido, no por nombre) y para detectar si el archivo cambió |
| `plantilla_ad_id` | El anuncio del que se copian textos y botón |
| `ad_name`, `textos` (JSON) | Nombre del anuncio y textos editados (vacío = los de la plantilla) |
| `estado` | `pendiente` → `subiendo` → `procesando` → `creado` → `activo`; o `error` / `cancelado` |
| `avance` (JSON) | La subida del video: `sesion`, `desde`, `hasta`, `consultas` |
| `video_id`, `image_hash`, `creative_id`, `ad_id` | Los ids de Meta, guardados en cuanto llegan |
| `error` | El texto para la persona |
| `tomado_hasta` | Un bloqueo corto para que dos pestañas no trabajen el mismo renglón |
| `created_by`, `activated_by`, `activated_at` | Quién publicó y quién activó |

---

## 3. El flujo, paso a paso

En los ejemplos, `act_<CUENTA>` es la cuenta publicitaria. Los parámetros de un `POST` van como formulario (`application/x-www-form-urlencoded`), salvo las subidas de archivos, que van como `multipart/form-data`. Los valores que son objetos van como **texto JSON** dentro del formulario.

### 3.1 Cuentas, campañas y conjuntos

```
GET /act_<CUENTA>?fields=id,name,account_status,currency
```

`account_status = 1` es una cuenta activa. Trabaja solo con cuentas activas.

```
GET /act_<CUENTA>/campaigns
    ?fields=id,name,effective_status,objective,daily_budget,lifetime_budget,bid_strategy
    &effective_status=["ACTIVE","PAUSED"]&limit=200
```

Una campaña es **CBO** (presupuesto en la campaña) si `daily_budget` o `lifetime_budget` es mayor que 0. Si no, es **ABO**: cada conjunto lleva el suyo.

- **Conjunto nuevo en una CBO**: no le mandes presupuesto.
- **Conjunto nuevo en una ABO**: `daily_budget` es obligatorio. `/copies` no lo acepta (la copia nace con el del original), así que inmediatamente después va `POST /<conjunto nuevo>` con `name`, `daily_budget` y `status=PAUSED`. No metas ningún anuncio hasta que Meta lo acepte.
- El valor va en la **unidad mínima** de la moneda: `1500` son 15,00 USD. Las monedas sin centavos (CRC, CLP, COP…) van enteras: `7500` son 7500 colones.
- El mínimo de la cuenta se lee con `GET /act_<CUENTA>?fields=min_daily_budget`.

```
GET /act_<CUENTA>/adsets
    ?fields=id,name,campaign_id,effective_status,optimization_goal,destination_type,promoted_object
    &filtering=[{"field":"campaign.id","operator":"IN","value":["<CAMPAÑA>"]}]&limit=200
```

- `destination_type` dice a dónde lleva: `WEBSITE`, `WHATSAPP`, etc.
- En los de WhatsApp, `promoted_object.whatsapp_phone_number` dice a qué número llegan los chats.

Todas las listas se paginan con `paging.cursors.after` (Kairo lee hasta 5 páginas).

### 3.2 La plantilla: leer un anuncio que ya existe

```
GET /act_<CUENTA>/ads
    ?fields=id,name,effective_status,adset_id,created_time,conversion_domain,
            creative{id,name,object_type,thumbnail_url,url_tags,object_story_spec,
                     asset_feed_spec,degrees_of_freedom_spec}
    &filtering=[{"field":"campaign.id","operator":"IN","value":["<CAMPAÑA>"]}]&limit=100
```

Kairo ofrece como plantilla cualquier anuncio de la campaña: primero los del conjunto elegido, después los de otros conjuntos.

**Un anuncio NO sirve de plantilla si:**
- no tiene `creative.object_story_spec.page_id` (usa una publicación existente o un catálogo);
- no tiene `video_data` ni `link_data`;
- es carrusel (`link_data.child_attachments`);
- su `asset_feed_spec` trae más de un video o imagen, o `asset_customization_rules` (creatividad flexible o dinámica);
- no tiene botón (`call_to_action`) ni enlace.

**Qué se copia:**

| Dato | De dónde sale |
|---|---|
| Página | `object_story_spec.page_id` |
| Instagram | `object_story_spec.instagram_user_id` (o el antiguo `instagram_actor_id`) |
| Botón | `video_data.call_to_action` o `link_data.call_to_action`, con su `type` y `value` |
| Enlace | `link_data.link` o `call_to_action.value.link` |
| Destino | WhatsApp si el botón es `WHATSAPP_MESSAGE` o el enlace es `api.whatsapp.com` / `wa.me`; web si es `https://…` |
| Textos | `asset_feed_spec.bodies[].text`, `.titles[].text`, `.descriptions[].text`, **sin repetidos y como máximo 5 de cada uno**. Si no hay `asset_feed_spec`: `message`, y `title`/`link_description` (video) o `name`/`description` (imagen) |
| Mejoras de Advantage+ | `degrees_of_freedom_spec.creative_features_spec`, cada una con `enroll_status` `OPT_IN` u `OPT_OUT`. **Quitar** `standard_enhancements` (obsoleta desde la v22) e `image_background_gen` (solo vale con catálogo) |
| UTM | `creative.url_tags` |
| Dominio de conversión | `ad.conversion_domain` (Meta lo exige si la campaña comparte datos con un píxel) |
| Saludo del chat | `page_welcome_message` (texto prellenado de WhatsApp o Messenger), tal cual |
| Enlace visible | `link_data.caption` (solo imagen) |

> Ojo: la API a veces devuelve **más de 5** textos (las variaciones que agrega Meta). Si los reenvías, el anuncio se crea pero Ads Manager ya no deja editarlo («Demasiados activos del mismo tipo»). Corta siempre a 5.

### 3.3 El destino

**a) Conjunto existente.** Cuenta sus anuncios antes de armar el lote (Meta admite 50 por conjunto):

```
GET /act_<CUENTA>/ads?fields=id&filtering=[{"field":"adset.id","operator":"IN","value":["<CONJUNTO>"]}]
```

**b) Conjunto nuevo de sitio web (u otro destino que no sea WhatsApp): copiarlo.**

```
POST /<CONJUNTO_ORIGEN>/copies
  campaign_id=<CAMPAÑA_CBO>
  deep_copy=false
  status_option=PAUSED
  rename_options={"rename_strategy":"NO_RENAME"}
→ { "copied_adset_id": "…" }

POST /<NUEVO_CONJUNTO>
  name=<nombre elegido>
```

La copia hereda la segmentación, las exclusiones, el píxel y la puja, y usa el presupuesto de la campaña. Si el nombre no se puede poner, **sigue con la copia** y avisa (ya existe en Meta: no la dejes suelta).

**c) Conjunto nuevo de WhatsApp: crearlo desde cero**, no con `/copies`. Hay dos motivos:
- Meta **no deja cambiar el número** (`promoted_object`) de un conjunto que ya existe, y con la copia no se puede elegir otro número.
- El 17/12/2026 Meta **rechazó la copia** de un conjunto de WhatsApp por la ventana de atribución («usa uno de estos intervalos admitidos: 1 días»), aunque el original tenía 7 días por clic.

```
GET /<CONJUNTO_ORIGEN>?fields=optimization_goal,billing_event,destination_type,targeting,
    promoted_object,attribution_spec,bid_amount,bid_constraints,
    daily_min_spend_target,daily_spend_cap,is_dynamic_creative

POST /act_<CUENTA>/adsets
  name=<nombre>
  campaign_id=<CAMPAÑA_CBO>
  status=PAUSED
  optimization_goal=<del original>          (p. ej. CONVERSATIONS)
  billing_event=<del original>              (p. ej. IMPRESSIONS)
  destination_type=<del original>           (WHATSAPP)
  targeting=<JSON del original>
  promoted_object=<JSON del original con whatsapp_phone_number = número elegido>
  attribution_spec=<JSON del original>      (p. ej. [{"event_type":"CLICK_THROUGH","window_days":7}])
  bid_amount / daily_min_spend_target / daily_spend_cap   (solo si son > 0)
  bid_constraints                            (solo si trae algo)
  is_dynamic_creative=true                   (solo si el original lo es)
```

- Si cambias el número, **quita `page_whatsapp_number_id`** del `promoted_object`: es el id del número del original.
- Si Meta rechaza **solo la atribución** (el texto del error menciona «atribución» o «attribution»), vuelve a crearlo **sin** `attribution_spec`. Meta pone la suya. Después léela (`GET /<NUEVO>?fields=attribution_spec`) y **dile a la persona cuál quedó**. Un rechazo no crea nada, así que el segundo intento no duplica.
- Cualquier otro rechazo se muestra tal cual, sin reintentar.
- Solo sirven números **conectados a la página** en Meta. Kairo tiene la lista de números de cada tienda escrita a mano, porque no hay forma de leerla de Meta ni del CRM.

### 3.4 Subir el video (por partes, retomable)

```
POST /act_<CUENTA>/advideos
  upload_phase=start
  file_size=<bytes>
→ { video_id, upload_session_id, start_offset, end_offset }
```

Guarda `video_id`, `upload_session_id`, `start_offset` y `end_offset` **antes de seguir**. Mientras `start_offset < end_offset`:

```
POST /act_<CUENTA>/advideos        (multipart/form-data)
  upload_phase=transfer
  upload_session_id=<sesión>
  start_offset=<desde>
  video_file_chunk=<bytes [desde, hasta) del archivo>
→ { start_offset, end_offset }     ← el siguiente tramo que pide Meta
```

- Lee el archivo **por tramos** (por ejemplo, con `Range` desde Drive o S3): nunca lo cargues entero en memoria. Meta decide el tamaño de cada tramo; Kairo corta si pide más de 64 MB.
- Guarda el avance después de cada tramo. Si el proceso se corta, se retoma desde el último `start_offset` guardado.
- Un tramo puede tardar: Kairo da 90 s por tramo y trabaja hasta 90 s por llamada, y después devuelve el control y vuelve a llamar.

Cuando ya no quedan tramos:

```
POST /act_<CUENTA>/advideos
  upload_phase=finish
  upload_session_id=<sesión>
  title=<nombre del anuncio>
```

Después espera a que Meta lo procese:

```
GET /<VIDEO_ID>?fields=status
→ status.video_status: "ready" | "processing" | "error" | "expired"
```

- `ready` → sigue.
- `processing` → espera y vuelve a consultar.
- `error` / `expired` → marca el error («Meta no pudo procesar el video: revisa formato, códec, duración») y **suelta el `video_id`**, para que reintentar lo suba de cero.

### 3.5 La portada del video

El creativo de video necesita una portada (`image_hash`). La referencia pide **no** pasarle una dirección del CDN de Meta en `image_url`, así que:

1. `GET /<VIDEO_ID>/thumbnails?fields=uri,is_preferred` → toma la `is_preferred` (o la primera).
2. Descarga esa `uri` **sin el token** (es un archivo público de `fbcdn.net`; el token solo viaja al Graph). Verifica que sea `https`, de `fbcdn.net` o `facebook.com`, `image/*` y de menos de 8 MB.
3. Súbela como imagen (3.6) y usa su hash.

Si no hay miniatura todavía, usa una propia (Kairo usa la que generó Drive) o espera unos segundos y vuelve a consultar. Guarda el `image_hash` en el renglón para no subirla dos veces.

### 3.6 Subir una imagen

```
POST /act_<CUENTA>/adimages        (multipart/form-data)
  bytes=<archivo en Base64>
→ { "images": { "<nombre>": { "hash": "…" } } }
```

### 3.7 El creativo

```
POST /act_<CUENTA>/adcreatives
  name=<nombre del anuncio>
  object_story_spec=<JSON>
  asset_feed_spec=<JSON>             (solo si hay varios textos)
  degrees_of_freedom_spec=<JSON>     (solo si la plantilla trae mejoras)
  url_tags=<de la plantilla>         (si trae)
→ { "id": "<CREATIVE_ID>" }
```

**Video a WhatsApp, con varios textos** (la forma que arma Ads Manager):

```json
{
  "page_id": "<PÁGINA>",
  "instagram_user_id": "<INSTAGRAM>",
  "video_data": {
    "video_id": "<VIDEO_ID>",
    "image_hash": "<HASH_PORTADA>",
    "call_to_action": { "type": "WHATSAPP_MESSAGE", "value": { "link": "https://api.whatsapp.com/send" } },
    "page_welcome_message": "<de la plantilla, si trae>"
  }
}
```

```json
{
  "bodies": [{ "text": "Texto 1" }, { "text": "Texto 2" }],
  "titles": [{ "text": "Título 1" }],
  "descriptions": [{ "text": "Descripción 1" }],
  "optimization_type": "DEGREES_OF_FREEDOM"
}
```

**Imagen a sitio web, con un solo texto** (sin `asset_feed_spec`; los textos van dentro de `link_data`):

```json
{
  "page_id": "<PÁGINA>",
  "instagram_user_id": "<INSTAGRAM>",
  "link_data": {
    "image_hash": "<HASH_IMAGEN>",
    "link": "https://tu-sitio.com/producto",
    "caption": "<enlace visible de la plantilla, solo si el enlace no cambió>",
    "call_to_action": { "type": "SHOP_NOW", "value": { "link": "https://tu-sitio.com/producto" } },
    "message": "Texto principal",
    "name": "Título",
    "description": "Descripción"
  }
}
```

En video con un solo texto: `message`, `title` y `link_description` dentro de `video_data`.

**Reglas:**
- Con varios textos, los textos **no** van dentro de `video_data` o `link_data`: van solo en `asset_feed_spec`.
- El enlace solo se puede cambiar en anuncios a **sitio web** (en `link` y en `call_to_action.value.link`). El de WhatsApp es fijo.
- Mejoras: `degrees_of_freedom_spec={"creative_features_spec":{ …las de la plantilla… }}`.

**Si Meta rechaza el creativo**, Kairo prueba en este orden. Solo reintenta ante un **rechazo** (un rechazo no crea nada); nunca ante un error de red o de permisos:
1. con todas las mejoras de la plantilla;
2. solo con las que la plantilla **apaga** (`OPT_OUT`);
3. sin mejoras;
4. (botón «Reintentar con un solo texto») la forma básica: un texto dentro de `video_data` o `link_data`, sin `asset_feed_spec` ni mejoras.

> La combinación `object_story_spec` + `asset_feed_spec` con `DEGREES_OF_FREEDOM` es la que arma Ads Manager, pero **no está documentada** en la referencia. Por eso existe la forma básica como plan B.

### 3.8 El anuncio (en pausa)

Antes de crear, **mira si ya existe**. Si un intento anterior se cortó (timeout), no sabes si Meta lo creó:

```
GET /act_<CUENTA>/ads?fields=id,name,created_time,creative{id}
    &filtering=[{"field":"adset.id","operator":"IN","value":["<CONJUNTO>"]}]
```

Es tuyo si su `creative.id` es el tuyo, o si tiene el mismo nombre y nació después que tu renglón. Si no está:

```
POST /act_<CUENTA>/ads
  name=<nombre>
  adset_id=<CONJUNTO>
  creative={"creative_id":"<CREATIVE_ID>"}
  status=PAUSED
  conversion_domain=<de la plantilla, si trae>
→ { "id": "<AD_ID>" }
```

### 3.9 Activar

Antes de activar, mira cuántos anuncios activos tiene cada página (Meta pone un tope por página según lo que gasta):

```
GET /act_<CUENTA>/ads_volume?show_breakdown_by_actor=true
    &fields=actor_id,actor_name,ads_running_or_in_review_count,limit_on_ads_running_or_in_review
```

Los anuncios en pausa no cuentan; al activarlos, sí. Avisa si se acerca al tope (90 %) o lo pasa. Si Meta rechaza esos campos, vuelve a leer sin `fields`.

Después:

```
GET  /act_<CUENTA>/adsets?fields=id,status&filtering=[{"field":"id","operator":"IN","value":["<CONJUNTO>"]}]
POST /<CONJUNTO>   status=ACTIVE      ← solo si es nuevo y no está ACTIVE, y UNA sola vez por lote
POST /<AD_ID>      status=ACTIVE
```

> Meta deja cambiar **el mismo conjunto una vez cada 30 segundos** (código 613, subcódigo 4841018). Si enciendes el conjunto una vez por anuncio, del 3.º en adelante quedan en pausa. Enciéndelo una vez y recuerda que ya lo hiciste.

### 3.10 Estado y revisión de Meta

```
GET /act_<CUENTA>/ads?fields=id,status,effective_status,ad_review_feedback
    &filtering=[{"field":"id","operator":"IN","value":["<AD_1>","<AD_2>"]}]
```

- Usa **solo `filtering`**. Si además mandas `effective_status` como parámetro aparte, Meta contesta «Invalid parameter» (código 100, subcódigo 1815001).
- Si Meta rechaza `ad_review_feedback`, vuelve a leer sin ese campo.

| `effective_status` | En pantalla |
|---|---|
| `ACTIVE` | Activo |
| `PAUSED` / `ADSET_PAUSED` / `CAMPAIGN_PAUSED` | En pausa (por el anuncio / el conjunto / la campaña) |
| `PENDING_REVIEW` / `IN_PROCESS` | En revisión de Meta |
| `PREAPPROVED` | Aprobado, sin activar |
| `DISAPPROVED` | Rechazado (el motivo, en `ad_review_feedback.global`) |
| `WITH_ISSUES` | Con problemas |
| `PENDING_BILLING_INFO` | Falta método de pago |

---

## 4. Errores de Meta: cómo clasificarlos

Lee `error.code`, `error.error_subcode`, `error.is_transient`, `error.error_user_title` y `error.error_user_msg`. Este último viene en el idioma de la persona dueña del token; muéstralo.

| Tipo | Cuándo | Qué hacer |
|---|---|---|
| **token** | código 190 o HTTP 401 | «El token venció o no es válido.» Hay que generar otro |
| **permiso** | códigos 3, 10, 200–299, 294 o HTTP 403 | Falta acceso a la cuenta, la página o el Instagram (ver 1.2) |
| **límite** | códigos 4, 17, 32, 613, 80000–80014 o HTTP 429 | Esperar lo que diga Meta (sección 5) y seguir solo. **No** es un error del anuncio |
| **autenticar** | código 31 o subcódigo 3858385, aunque diga ser pasajero | Meta retuvo la cuenta. Parar **toda** la cuenta con una espera larga (Kairo: 30 min, y el doble cada vez hasta 4 h) y avisar: puede hacer falta que la persona dueña complete «Autentica tu cuenta» en Ads Manager. No está en la referencia oficial |
| **temporal** | `is_transient`, códigos 1 y 2, HTTP 5xx o sin respuesta | «No se sabe si lo creó: revisa antes de reintentar.» Por eso el paso 3.8 mira antes de crear |
| **rechazado** | cualquier otro | «Meta rechazó la solicitud. <error_user_title>: <error_user_msg>» |

Registra en el servidor `code`, `error_subcode`, `type`, `fbtrace_id` y `message` (sin el token). Con el `fbtrace_id`, Meta puede rastrear el caso.

---

## 5. Límites de solicitudes (lo que más frena al empezar)

Cada respuesta de Meta trae el uso en dos cabeceras:

- `x-business-use-case-usage`: JSON por cuenta (`{"<id>": [{type, call_count, total_cputime, total_time, estimated_time_to_regain_access, ads_api_access_tier}]}`).
  - Mira las filas con `type = "ads_management"`.
  - El uso es el mayor de `call_count`, `total_cputime` y `total_time` (0–100).
  - `estimated_time_to_regain_access` va en **minutos**.
- `x-ad-account-usage`: de la cuenta de la URL (`acc_id_util_pct`, `reset_time_duration` en **segundos**, `ads_api_access_tier`).

**Qué hace Kairo con eso:**
- Guarda el uso de cada cuenta y lo muestra («Cupo de Meta»: % usado, si está frenada y cuánto falta, y si el acceso es limitado o completo).
- Con el uso **≥ 75 %**, deja más aire entre llamadas. Con **≥ 90 %**, va al mínimo: un tramo de video por llamada y una pausa entre uno y otro.
- Si Meta frena (error de límite), espera lo que dicen las cabeceras. Si no dicen nada, **5 minutos**: reintentar antes solo suma otro error. Después **sigue solo**, sin marcar el anuncio como error; la pantalla muestra la cuenta regresiva.
- Al activar: el conjunto nuevo se enciende una sola vez, y si Meta pide 30 s, se esperan 30 s.
- **Ritmo preventivo por cuenta**, además de lo anterior: un anuncio a la vez y como mucho 25 creaciones (conjunto, creativo o anuncio) en cualquier ventana de 5 minutos. El turno se pide a la base **antes** de cada escritura. Con eso, 200 anuncios tardan al menos 80 minutos.

---

## 6. De dónde salen los archivos (Kairo usa Google Drive)

Si tu ERP usa otra fuente (S3, servidor propio), lo que importa es lo mismo: **leer por rangos** y tener un **md5** para saber si ya se publicó.

- Cuenta de servicio de Google con alcance `https://www.googleapis.com/auth/drive.readonly`. El token se pide con un JWT firmado (`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`).
- La carpeta se comparte, como lector, con el correo de la cuenta de servicio.
- Para listar: `files(id,name,mimeType,size,md5Checksum,modifiedTime,…)`. La cuadrícula usa la miniatura que ya generó Drive; no descarga los videos.
- Para leer un tramo: `GET …/files/<id>?alt=media` con la cabecera `Range: bytes=<desde>-<hasta-1>`. Si Drive devuelve 200 (ignoró el `Range`), corta: no leas el archivo entero.
- «Ya publicado» = existe un renglón con el mismo md5 que no está en error ni cancelado.
- Antes de subir, compara el md5: si el archivo cambió después de armar el lote, marca el error («vuelve a elegirlo»).
- **Seguridad**: a una cuenta de servicio le puede compartir archivos cualquiera que conozca su correo. Si tu ERP sirve los archivos al navegador, usa una lista cerrada de tipos (mp4, mov, jpeg, png), `X-Content-Type-Options: nosniff` y `Content-Security-Policy: sandbox`. Un SVG puede llevar código.

---

## 7. Errores que ya nos pasaron (y la solución)

| Fecha | Qué pasó | Causa | Solución |
|---|---|---|---|
| 16/12 | Cada anuncio fallaba al crear el creativo: código 200, subcódigo 1815199 | El usuario del sistema no tenía acceso a la página o al Instagram de la plantilla | Asignar la página (tarea de anunciar) y el Instagram al usuario del sistema, y dar al token `pages_read_engagement` y `pages_manage_ads`. Mostrar el diagnóstico antes de publicar (1.4) |
| 16/12 | La página no aparecía para asignarla | Era de otro Business Manager | El negocio dueño la comparte con el tuyo como socio |
| 16/12 | Un Instagram nunca se dejaba leer: código 100, subcódigo 33 | Instagram de otro negocio | No reintentar; recordar el resultado unas horas |
| 16/12 | Creativo rechazado: «generación de fondos de imágenes», código 100, subcódigo 3858293 | La plantilla traía `image_background_gen`, que solo vale con catálogo | Quitarla al copiar las mejoras (3.2) |
| — | Creativo rechazado por mejoras | `standard_enhancements` está obsoleta desde la v22 | No reenviarla nunca |
| 16/12 | Al activar un lote de 4, el 3.º y el 4.º quedaban en pausa | El conjunto se encendía una vez por anuncio. Meta permite 1 cambio por conjunto cada 30 s (código 613, subcódigo 4841018) | Encender el conjunto una sola vez por lote |
| 16/12 | «Invalid parameter», código 100, subcódigo 1815001, al leer estados | Se mandaba `effective_status` como parámetro aparte junto con `filtering` | Usar solo `filtering` por id |
| 17/12 | Frenado tras pocas llamadas: código 17, subcódigo 2446079, sin decir cuánto esperar | La app tiene acceso de desarrollo | Esperar 5 min por defecto, ir de a 2, mostrar el cupo; pedir acceso estándar en la revisión de la app |
| 17/12 | Ads Manager no dejaba editar anuncios («Demasiados activos del mismo tipo») | Se publicaron 10 textos, 10 títulos y 10 descripciones; la API los devolvía de la plantilla con las variaciones de Meta | Cortar a 5 de cada uno, sin repetidos (3.2) |
| 17/12 | «El intervalo de atribución no es válido… 1 días» al copiar un conjunto de WhatsApp | La copia (`/copies`) de ese conjunto de WhatsApp no aceptó 7 días por clic; desde Ads Manager sí | Crear el conjunto de WhatsApp desde cero y, si rechaza la atribución, crear sin ella y avisar cuál quedó (3.3 c) |
| 17/12 | Se quería otro número de WhatsApp en un conjunto | Meta no deja cambiar `promoted_object` de un conjunto que ya existe | Elegir el número al crear el conjunto nuevo |
| — | Error de red a mitad de crear | No se sabe si Meta lo creó | Guardar cada id al recibirlo y mirar si el anuncio ya está antes de crearlo (3.8) |

---

## 8. Puesta en marcha (lista)

1. App de Meta con Marketing API; usuario del sistema; token con `ads_management`, `ads_read`, `pages_show_list`, `pages_read_engagement` y `pages_manage_ads`.
2. Asignar al usuario del sistema las cuentas publicitarias, la página (anunciar) y el Instagram (conectado a la página y a la cuenta).
3. Guardar en el servidor, como secretos: el token, los ids de las cuentas permitidas y la versión del Graph.
4. Crear la tabla del punto 2.
5. Fuente de archivos con lectura por rangos y md5 (Drive u otra).
6. Permiso propio en tu ERP para publicar (en Kairo, «Marketing: publicar anuncios»), separado de ver Marketing.
7. **Primera prueba**: un solo video, en un conjunto nuevo, en pausa. Revísalo en Ads Manager (textos, botón, destino, número de WhatsApp, atribución, portada) antes de activarlo.

## 9. Lo que no está documentado por Meta (prueba con cuidado)

- Las respuestas exactas de la subida por partes (`start` / `transfer` / `finish`): la referencia lista los parámetros pero ya no describe el protocolo. Lo de esta guía es lo que funciona en Kairo.
- Qué responde Meta si se reenvía un tramo que ya había recibido. Si lo rechaza, empieza la subida de cero.
- `asset_feed_spec` de solo textos con `DEGREES_OF_FREEDOM` (ver 3.7).
- Crear desde cero un conjunto de WhatsApp: ya se usó en Meta real (21 y 22/12/2026). El del 21/12 quedó igual que el original: destino WhatsApp, optimizado a conversaciones y 7 días por clic de atribución. Aun así, revisa el número de WhatsApp y la atribución en Ads Manager las primeras veces.

## 10. Referencias de Meta

- Objeto promocionado del conjunto (incluye `whatsapp_phone_number`): https://developers.facebook.com/docs/marketing-api/reference/ad-promoted-object
- Anuncios que llevan a WhatsApp: https://developers.facebook.com/docs/marketing-api/ad-creative/messaging-ads/click-to-whatsapp
- Creativos: https://developers.facebook.com/docs/marketing-api/reference/ad-creative
- Límites de solicitudes: https://developers.facebook.com/docs/graph-api/overview/rate-limiting
