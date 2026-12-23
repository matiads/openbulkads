# Servidor MCP: lanzar campañas con lenguaje natural

OpenBulkAds expone un servidor [MCP](https://modelcontextprotocol.io) en `/api/mcp`. Con él, un agente (Claude Code, Claude Desktop, Cursor u otro cliente MCP) puede hacer lo mismo que hacés en la pantalla de carga: leer un anuncio modelo, listar los creativos de una carpeta de Drive, armar una carga (anuncios en un conjunto existente, un conjunto nuevo o una campaña nueva) y crearla **en pausa**.

> El agente propone y vos aprobás. Nada se crea sin un plan que hayas visto y nada se enciende sin tu sí. Encender y apagar desde el chat es opcional y viene deshabilitado.

## Cómo funciona

1. Le pedís al agente algo como: *"Subí lo de esta carpeta de Drive a Demo Store, una campaña por producto, copiando el anuncio 900000000000007, con este copy y link a la home"*.
2. El agente usa las herramientas de lectura (`get_ad`, `list_drive_folder`) y arma un plan con `plan_campaign`. **No crea nada.**
3. Te muestra la vista previa completa que escribe el servidor (`preview`): campaña, conjunto y, por anuncio, archivo, texto, botón y destino.
4. El agente usa `execute_plan` para enviar el plan a **Historial**. Con `submit: true`, `plan_campaign` hace los dos pasos juntos. Aprobás en Historial con **Aprobar y crear en pausa** o en el chat (ver "Aprobar desde el chat"). La ejecución continúa en el servidor.
5. Sigue el avance con `get_run` y, si algo quedó pendiente, lo retoma con `retry_run`.

## Configuración

El servidor MCP está **apagado** hasta que configures estas variables en el servidor de OpenBulkAds y lo reinicies:

| Variable | Para qué sirve |
| --- | --- |
| `MCP_TOKEN` | Secreto de al menos 32 caracteres que el cliente manda como `Authorization: Bearer <token>`. Generalo con `openssl rand -base64 48`. Sin esta variable (o con menos de 32 caracteres) `/api/mcp` responde 404. |
| `MCP_OWNER_EMAIL` | Email del usuario de OpenBulkAds cuyo token de Meta usa el MCP. |
| `MCP_ALLOWED_ACCOUNTS` | IDs de cuentas permitidas, separados por coma. Sin lista, MCP no accede a cuentas. Si el usuario limita sus cuentas en Configuración, se aplica también ese límite. |
| `MCP_APPROVER_TOKEN` | Opcional. Segundo secreto de 32+ caracteres, distinto de `MCP_TOKEN`, que habilita aprobar desde un chat. |
| `MCP_STATUS_CHANGES` | Opcional. Con `true`, quien usa `MCP_APPROVER_TOKEN` también puede encender y apagar anuncios. |
| `MCP_FILES_ROOT` | Opcional. Carpeta absoluta del servidor desde la que `plan_campaign` puede tomar archivos (`file`). Sin ella, la opción queda apagada. |

### Aprobar desde el chat

Quien se conecta con `MCP_APPROVER_TOKEN` ve `get_run` y `approve_run` (y, con `MCP_STATUS_CHANGES=true`, las herramientas de "Encender y apagar anuncios"). El agente que arma la carga usa `MCP_TOKEN` y no puede aprobarla. El agente aprobador muestra el `preview` de `get_run` y llama a `approve_run` cuando el titular dice que sí. OpenBulkAds confía en que ese agente transmite la respuesta real: dale esa clave sólo al agente con el que hablás.

### Encender y apagar anuncios

Con `MCP_STATUS_CHANGES=true`, la clave aprobadora suma `pause_ads`, `preview_activation`, `review_activation`, `activate_ads`, `check_delivery` y `get_change`, más las lecturas para encontrar un anuncio (`get_limits`, `list_accounts`, `list_campaigns`, `list_ads`). La clave operadora nunca las ve.

- **Apagar** se hace en el momento, sobre anuncios (no campañas ni conjuntos).
- **Antes de encender** cada anuncio pasa una revisión, sea del tipo que sea: sitio web, WhatsApp, Instagram, Messenger, varios canales, formulario, llamadas, app, tienda o interacción; con imagen, video, carrusel, catálogo, varias versiones o publicación existente.
  - `preview_activation` revisa estado en Meta, destino, página de destino, mensaje inicial, formulario, duplicados del conjunto y presupuesto. Si algo queda en 🔴 responde `blocked` y no hay nada para aprobar.
  - `review_activation` recibe lo que el agente vio en cada imagen y si todo habla del mismo producto. Sin este paso no se puede encender. El servidor no puede comprobar que el agente miró de verdad.
  - 🟡 lo decide el titular. Lo que no se pudo comprobar, o un tipo de anuncio desconocido, queda en 🟡, nunca en verde. ⚪ no aplica o no hay con qué comparar.
  - Las páginas de destino se abren desde el servidor, sólo si son públicas y por HTTPS. No gasta límites de Meta.
- **Media hora después**, `check_delivery` consulta a Meta una sola vez si los anuncios salieron. No apaga nada.
- **Encender** exige una vista previa guardada en el servidor, que vence a las 2 horas y se usa una sola vez. Muestra cuenta, campaña, conjunto, presupuesto y los demás anuncios que también empezarían a salir. Justo antes de encender se vuelve a leer todo: si algo de lo mostrado cambió, no se enciende nada.
- Si la campaña o el conjunto están en pausa, se incluyen en la vista previa y se encienden al final. Con `withParents: false` se enciende sólo el anuncio.
- Son hasta 20 anuncios por pedido. Un pedido de apagar frena cualquier encendido en curso de esa cuenta.
- Al terminar se lee el estado una vez para confirmarlo. Todo queda en Historial.
- El servidor no puede verificar que el titular dijo que sí: confía en el agente que tiene la clave aprobadora. No se la des a ningún otro.

Tratá `MCP_TOKEN` como una contraseña: quien lo tenga puede leer las cuentas permitidas y enviar planes a Historial. La escritura requiere una aprobación desde la sesión web del titular o con `MCP_APPROVER_TOKEN`. Para revocarlo, cambiá el valor y reiniciá. Es un acceso provisorio: más adelante se reemplaza por claves por usuario.

## Conectar un cliente

Usá la URL con la que accedés a OpenBulkAds (por ejemplo, la de Tailscale) seguida de `/api/mcp`.

**Claude Code**

```bash
claude mcp add --transport http openbulkads https://ads.example.com/api/mcp \
  --header "Authorization: Bearer $MCP_TOKEN"
```

**Otros clientes** (configuración JSON con transporte HTTP):

```json
{
  "mcpServers": {
    "openbulkads": {
      "type": "http",
      "url": "https://ads.example.com/api/mcp",
      "headers": { "Authorization": "Bearer <MCP_TOKEN>" }
    }
  }
}
```

El servidor es *stateless*: responde JSON a cada `POST` y no abre un stream con `GET` (devuelve 405).

## Herramientas

| Herramienta | Qué hace | ¿Escribe en Meta? |
| --- | --- | --- |
| `get_limits` | Estado conocido de los límites de Meta, sin consultar a Meta. | No |
| `list_accounts` | Cuentas publicitarias habilitadas en Configuración. | No |
| `list_campaigns` | Campañas de una cuenta, con búsqueda por nombre. Presupuestos en la moneda de la cuenta. | No |
| `list_ads` | Hasta 50 anuncios de un conjunto (`adset`), de una campaña (`campaign`) o por nombre en una cuenta (`account` + `search`). | No |
| `get_ad` | Describe un anuncio modelo: campaña, conjunto, conversión, Página/Instagram, copy y, en WhatsApp, el saludo y el mensaje que manda el cliente. | No |
| `list_drive_folder` | Imágenes y videos de una carpeta **pública** de Drive, con su link de archivo y tamaño. Marca los que superan el límite de OpenBulkAds. | No |
| `plan_campaign` | Arma el plan de una carga desde un anuncio modelo (hasta 20 anuncios) y devuelve un `planId`. `placement`: `ads` (estructura existente), `adset` (conjunto nuevo, `adsetName`) o `campaign` (campaña nueva, `campaignName` + `adsetName`). Cada anuncio puede usar un archivo del servidor (`file`, dentro de `MCP_FILES_ROOT`), un archivo de Drive (`type` + `drive`), un creativo existente (`creative`) o una publicación de Instagram (`instagramPost`). | No |
| `execute_plan` | Envía el plan exacto a Historial para revisión y aprobación. | No |
| `get_run` | Estado de una carga: campaña y conjunto creados y cada anuncio. | No |
| `approve_run` | Sólo con `MCP_APPROVER_TOKEN`: aprueba una carga pendiente y la crea. | Sí, en pausa |
| `retry_run` | Retoma una carga: sigue lo pendiente y reintenta sólo lo que no puede duplicar objetos (por ejemplo, una descarga de Drive que falló). | Sí, en pausa |
| `pause_ads` | Sólo clave aprobadora con `MCP_STATUS_CHANGES`: apaga anuncios. | Sí, apaga |
| `preview_activation` | Ídem: vista previa de un encendido. | No |
| `activate_ads` | Ídem: enciende lo que mostró la vista previa. | Sí, enciende |
| `get_change` | Ídem: resultado de un encendido o apagado, sin consultar a Meta. | No |

No hay herramientas para borrar ni para editar presupuestos, copys o segmentación.

En los anuncios de WhatsApp, el mensaje ya escrito que manda el cliente y el saludo se heredan del anuncio modelo. Para usar otros, pasá `whatsappMessage` (una línea, hasta 80 caracteres) y `whatsappGreeting` (hasta 300), en común o por anuncio. Sólo vale para anuncios con un archivo nuevo y si el modelo usa el formato de texto con mensajes sugeridos; si no, el plan se rechaza. La vista previa muestra siempre el mensaje y dice cuándo es el del modelo. Al terminar, la carga comprueba que Meta haya guardado el mensaje propio.

Para usar una publicación de Instagram, pasá en `instagramPost` su ID de medio o un enlace `/p/` o `/reel/`. Indicá un destino HTTPS en `link` y elegí un botón web en `cta` (por defecto `LEARN_MORE`). La publicación debe pertenecer a la cuenta profesional vinculada a la Página del anuncio modelo. El plan muestra el texto original y el destino. La ejecución referencia el medio original y crea el anuncio en pausa.

## Garantías

- **Plan aprobado = plan ejecutado.** El `planId` es una firma del plan exacto hecha con una clave que sólo conoce el servidor (derivada de `TOKEN_ENCRYPTION_KEY`, no de `MCP_TOKEN`), así que un cliente no puede fabricar planes salteando `plan_campaign`. Si el agente cambia algo, `execute_plan` rechaza el envío. La firma verifica la integridad y el titular aprueba la ejecución. Los planes pendientes vencen a las 24 horas.
- **Sin duplicados por repetir.** Ejecutar dos veces el mismo plan retoma la misma carga en lugar de crear otra.
- **Mismo motor que la UI.** El MCP crea las mismas operaciones que la pantalla de carga, con las mismas validaciones (cuenta, identidad del anuncio modelo, destino HTTPS, tipo de archivo) y los mismos estados dudosos que no se reintentan solos.
- **Respeta los límites de Meta.** Si Meta pide una pausa, la carga espera y sigue sola en vez de fallar. Además, las lecturas repetidas se recuerdan hasta 5 minutos y las consultas se espacian desde el 50% de uso, antes de llegar al límite.

## Límites actuales

- `plan_campaign` cubre sitio web, WhatsApp, Messenger, Instagram Direct y formularios instantáneos, con las mismas validaciones que la UI (botón, número de WhatsApp, identidad de Instagram, formulario). Todavía no cubre el modo "Crear campaña y conjuntos" (varios conjuntos con presupuesto y segmentación propios): para eso usá la UI.
- `list_drive_folder` lee la página pública de la carpeta (no usa la API de Google). La carpeta tiene que estar compartida como "Cualquier persona con el enlace" y no recorre subcarpetas. Si no se puede leer, el agente te pide los links de cada archivo.
- Los archivos tienen que pesar menos que el límite de OpenBulkAds (`NEXT_PUBLIC_MEDIA_LIMIT_MB`, 250 MB por defecto). Comprimí los videos más pesados antes de cargarlos.
- Todo el MCP actúa como un único usuario (`MCP_OWNER_EMAIL`).
