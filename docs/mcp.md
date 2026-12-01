# Servidor MCP: lanzar campañas con lenguaje natural

OpenBulkAds expone un servidor [MCP](https://modelcontextprotocol.io) en `/api/mcp`. Con él, un agente (Claude Code, Claude Desktop, Cursor u otro cliente MCP) puede hacer lo mismo que hacés en la pantalla de carga: leer un anuncio modelo, listar los creativos de una carpeta de Drive, armar una carga (anuncios en un conjunto existente, un conjunto nuevo o una campaña nueva) y crearla **en pausa**.

> El agente propone y vos aprobás. Nada se crea sin un plan que hayas visto, y nada se activa: activar sigue siendo tuyo, en Ads Manager.

## Cómo funciona

1. Le pedís al agente algo como: *"Subí lo de esta carpeta de Drive a Demo Store, una campaña por producto, copiando el anuncio 900000000000007, con este copy y link a la home"*.
2. El agente usa las herramientas de lectura (`get_ad`, `list_drive_folder`) y arma un plan con `plan_campaign`. **No crea nada.**
3. Te muestra el resumen: estructura (conjunto existente, conjunto nuevo o campaña nueva), tipo de campaña, presupuesto heredado del modelo, cantidad de imágenes, videos y creativos existentes, y el link y botón de cada anuncio.
4. El agente usa `execute_plan` para enviar el plan a **Historial**. Abrí la carga, revisá el contenido y elegí **Aprobar y crear en pausa**. La ejecución continúa en el servidor.
5. Sigue el avance con `get_run` y, si algo quedó pendiente, lo retoma con `retry_run`.

## Configuración

El servidor MCP está **apagado** hasta que configures estas variables en el servidor de OpenBulkAds y lo reinicies:

| Variable | Para qué sirve |
| --- | --- |
| `MCP_TOKEN` | Secreto de al menos 32 caracteres que el cliente manda como `Authorization: Bearer <token>`. Generalo con `openssl rand -base64 48`. Sin esta variable (o con menos de 32 caracteres) `/api/mcp` responde 404. |
| `MCP_OWNER_EMAIL` | Email del usuario de OpenBulkAds cuyo token de Meta usa el MCP. |
| `MCP_ALLOWED_ACCOUNTS` | IDs de cuentas permitidas, separados por coma. Sin lista, MCP no accede a cuentas. Si el usuario limita sus cuentas en Configuración, se aplica también ese límite. |

Tratá `MCP_TOKEN` como una contraseña: quien lo tenga puede leer las cuentas permitidas y enviar planes a Historial. La escritura requiere una aprobación desde la sesión web del titular. Para revocarlo, cambiá el valor y reiniciá. Es un acceso provisorio: más adelante se reemplaza por claves por usuario.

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
| `list_accounts` | Cuentas publicitarias habilitadas en Configuración. | No |
| `list_campaigns` | Campañas de una cuenta, con búsqueda por nombre. Presupuestos en la moneda de la cuenta. | No |
| `list_ads` | Anuncios de una campaña con su conjunto, para elegir el modelo. | No |
| `get_ad` | Describe un anuncio modelo: campaña, conjunto, conversión, Página/Instagram y copy. | No |
| `list_drive_folder` | Imágenes y videos de una carpeta **pública** de Drive, con su link de archivo y tamaño. Marca los que superan el límite de OpenBulkAds. | No |
| `plan_campaign` | Arma el plan de una carga desde un anuncio modelo (hasta 20 anuncios) y devuelve un `planId`. `placement`: `ads` (estructura existente), `adset` (conjunto nuevo, `adsetName`) o `campaign` (campaña nueva, `campaignName` + `adsetName`). Cada anuncio puede usar un archivo de Drive (`type` + `drive`), un creativo existente (`creative`) o una publicación de Instagram (`instagramPost`). | No |
| `execute_plan` | Envía el plan exacto a Historial para revisión y aprobación. | No |
| `get_run` | Estado de una carga: campaña y conjunto creados y cada anuncio. | No |
| `retry_run` | Retoma una carga: sigue lo pendiente y reintenta sólo lo que no puede duplicar objetos (por ejemplo, una descarga de Drive que falló). | Sí, en pausa |

No hay herramientas para activar, borrar ni editar objetos existentes.

Para usar una publicación de Instagram, pasá en `instagramPost` su ID de medio o un enlace `/p/` o `/reel/`. Indicá un destino HTTPS en `link` y elegí un botón web en `cta` (por defecto `LEARN_MORE`). La publicación debe pertenecer a la cuenta profesional vinculada a la Página del anuncio modelo. El plan muestra el texto original y el destino. La ejecución referencia el medio original y crea el anuncio en pausa.

## Garantías

- **Plan aprobado = plan ejecutado.** El `planId` es una firma del plan exacto hecha con una clave que sólo conoce el servidor (derivada de `TOKEN_ENCRYPTION_KEY`, no de `MCP_TOKEN`), así que un cliente no puede fabricar planes salteando `plan_campaign`. Si el agente cambia algo, `execute_plan` rechaza el envío. La firma verifica la integridad y la sesión web del titular aprueba la ejecución. Los planes pendientes vencen a las 24 horas.
- **Sin duplicados por repetir.** Ejecutar dos veces el mismo plan retoma la misma carga en lugar de crear otra.
- **Mismo motor que la UI.** El MCP crea las mismas operaciones que la pantalla de carga, con las mismas validaciones (cuenta, identidad del anuncio modelo, destino HTTPS, tipo de archivo) y los mismos estados dudosos que no se reintentan solos.
- **Respeta los límites de Meta.** Si Meta pide una pausa, la carga espera y sigue sola en vez de fallar.

## Límites actuales

- `plan_campaign` cubre sitio web, WhatsApp, Messenger, Instagram Direct y formularios instantáneos, con las mismas validaciones que la UI (botón, número de WhatsApp, identidad de Instagram, formulario). Todavía no cubre el modo "Crear campaña y conjuntos" (varios conjuntos con presupuesto y segmentación propios) ni archivos subidos desde la computadora: para eso usá la UI.
- `list_drive_folder` lee la página pública de la carpeta (no usa la API de Google). La carpeta tiene que estar compartida como "Cualquier persona con el enlace" y no recorre subcarpetas. Si no se puede leer, el agente te pide los links de cada archivo.
- Los archivos tienen que pesar menos que el límite de OpenBulkAds (`NEXT_PUBLIC_MEDIA_LIMIT_MB`, 250 MB por defecto). Comprimí los videos más pesados antes de cargarlos.
- Todo el MCP actúa como un único usuario (`MCP_OWNER_EMAIL`).
