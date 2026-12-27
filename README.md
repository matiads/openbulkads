<p align="center">
  <img src="docs/banner.jpg" alt="OpenBulkAds" width="100%">
</p>

<p align="center">
  <strong>Tu agente de IA carga los anuncios de Meta en lote. Vos aprobás.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href=".github/workflows/ci.yml"><img alt="CI" src="https://github.com/matiads/openbulkads/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Self-hosted" src="https://img.shields.io/badge/deploy-self--hosted-6b4fbb.svg">
</p>

<p align="center">
  <a href="#in-english">English summary below</a>
</p>

## ¿Qué es OpenBulkAds?

Una herramienta **gratuita y de código abierto** para que tu agente de IA (Claude Code, Codex, Cursor u otro compatible con MCP, el estándar para conectar agentes con herramientas) **cree muchos anuncios de Meta a la vez**. Le pasás los archivos y le contás qué querés, ves la vista previa completa y, cuando la aprobás, los anuncios se crean **en pausa**.

<p align="center"><img src="docs/demo.gif" alt="Chat con un agente de IA: se le piden 3 anuncios, muestra la vista previa completa, la persona aprueba y los 3 anuncios quedan creados en pausa" width="100%"></p>

<p align="center"><sub>Recreación con datos ficticios, aprobando desde el chat (opcional). Sin esa opción, se aprueba con un clic en el panel.</sub></p>

**Corre en tu propia máquina o servidor.** Tu token de Meta se guarda cifrado ahí y el agente nunca lo ve. ¿Preferís hacerlo a mano? El **panel web** hace las mismas cargas, y es donde conectás Meta, aprobás y mirás el historial.

## Instalación

Necesitás [Docker](https://docs.docker.com/get-docker/) y un [token de Meta](docs/meta-token.md) con permisos `ads_management` y `ads_read`.

**Que lo instale tu agente.** Pegale esto:

```text
Instalá OpenBulkAds siguiendo https://raw.githubusercontent.com/matiads/openbulkads/main/INSTALL-AGENT.md, conectate y pasame el enlace para crear mi usuario.
```

**O en un comando:**

```bash
curl -fsSL https://raw.githubusercontent.com/matiads/openbulkads/main/install.sh | sh
```

Al terminar te queda un **enlace personal** para crear tu usuario y pegar el token de Meta. Con el comando, también te muestra cómo conectar tu agente. Por defecto sólo se puede entrar desde esa misma máquina. Para entrar desde otros dispositivos, actualizar, hacer backups o desinstalar, seguí la [guía de instalación](docs/deploy.md).

## ¿Cómo funciona?

1. **Le pedís al agente** algo como: *"Subí estos 12 videos a la campaña de Demo Store, copiando el anuncio que ya funciona"*.
2. **El agente arma el plan** y te muestra campaña, conjunto y, por anuncio, archivo, texto, botón y destino. Todavía no se creó nada.
3. **Vos aprobás** en el panel, o en el chat [si lo habilitás](docs/mcp.md#aprobar-desde-el-chat), y OpenBulkAds crea todo en pausa.

Al conectarse, el agente recibe las [reglas para preparar una carga](docs/mcp.md#reglas-para-preparar-una-carga): usar el nombre exacto del archivo, reutilizar el copy que ya funciona y no inventar textos, condiciones ni destinos.

## ¿Qué puede hacer el agente?

- 📦 **Cargar hasta 20 anuncios por vez** con imágenes (JPG/PNG) y videos (MP4/MOV, hasta 250 MB): archivos de tu máquina, links públicos de Google Drive, creativos existentes o publicaciones de Instagram.
- 🆕 **Usar un conjunto existente, crear uno nuevo o una campaña nueva**, copiando la configuración de un anuncio que ya funciona.
- 💬 **Personalizar WhatsApp**: el saludo y el mensaje ya escrito que manda el cliente, por anuncio.
- 🔎 **Buscar** cuentas, campañas y anuncios, y seguir el estado de cada carga.
- 🔌 **Encender y apagar anuncios**, con una revisión previa. Es [opcional](docs/mcp.md#encender-y-apagar-anuncios) y viene deshabilitado.

Desde el panel también podés copiar una campaña con sus conjuntos, guardar presets y ver el historial con los IDs y errores de Meta. Destinos soportados: sitio web, WhatsApp, Instagram Direct, Messenger y formularios instantáneos. Carruseles, catálogos y creativos dinámicos nuevos requieren adaptación. Detalle en la [guía para agentes (MCP)](docs/mcp.md).

## Pensado para no romper nada

- **El agente propone, vos aprobás.** La clave que recibe el agente sólo prepara cargas: el servidor le rechaza aprobarlas.
- **Se crea lo que viste.** El plan va firmado: si algo cambia después de la vista previa, no se ejecuta.
- **Nunca** borra anuncios ni edita sus textos, presupuesto o segmentación.
- Si una operación queda dudosa (se cortó internet, Meta respondió raro), **no la reintenta sola**: avisa para que revises y evites duplicados.
- **Cuida los límites de Meta**: espacia las consultas y espera cuando hace falta.

## ¿Y el conector oficial de Meta?

Meta tiene su propio [conector para agentes](https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-mcp-server/ads-mcp-server-overview). Sirve para reportes, audiencias, catálogos y cambios puntuales, y no hay que instalar nada. OpenBulkAds se ocupa de otra parte: **cargar muchos anuncios desde tus archivos**, con una aprobación que exige el servidor y un historial que evita duplicados. Se pueden usar juntos.

## Guías

| Quiero… | Guía |
| --- | --- |
| Instalar, actualizar, hacer backups o entrar desde otros dispositivos | [docs/deploy.md](docs/deploy.md) |
| Conectar un agente y ver todo lo que puede hacer | [docs/mcp.md](docs/mcp.md) |
| Generar y conectar el token de Meta | [docs/meta-token.md](docs/meta-token.md) |
| Cambiar la configuración | [docs/configuration.md](docs/configuration.md) |
| Ponerlo en producción con VPN y HTTPS (en inglés) | [deploy/README.md](deploy/README.md) |
| Entender la arquitectura | [docs/architecture/self-hosted.md](docs/architecture/self-hosted.md) |
| Desarrollar o contribuir | [CONTRIBUTING.md](CONTRIBUTING.md) y [Código de Conducta](CODE_OF_CONDUCT.md) |
| Reportar una vulnerabilidad (nunca en un issue público) | [SECURITY.md](SECURITY.md) |

## In English

OpenBulkAds is a **free, open-source, self-hosted tool that lets your AI agent create Meta (Facebook/Instagram) ads in bulk**. Give your agent the files and the brief; it prepares the load over MCP, you review the full preview and approve it, and the ads are created **paused**. A web panel covers the same loads by hand, and is where you connect Meta, approve and check history.

- **Bulk creation:** up to 20 ads per run from local files, public Google Drive links, existing creatives or Instagram posts, into an existing ad set, a new ad set or a new campaign.
- **The agent proposes, you approve:** the agent's key can only prepare loads. Approval happens in the panel, or in a chat if you create a second key.
- **Safe by design:** signed plans, no deletes, no edits to copy, budget or targeting, and no automatic retry of an uncertain write. Turning ads on or off is optional and disabled by default.
- **Your infrastructure:** your Meta token is encrypted at rest on your machine and the agent never sees it.

**Install in one command** (needs Docker; listens on `127.0.0.1` by default):

```bash
curl -fsSL https://raw.githubusercontent.com/matiads/openbulkads/main/install.sh | sh
```

AI agents: follow [INSTALL-AGENT.md](INSTALL-AGENT.md). The UI and most guides are in Spanish; production deployment is documented in English in [deploy/README.md](deploy/README.md). OpenBulkAds is an independent project, not affiliated with or endorsed by Meta.

## Licencia

[MIT](LICENSE) © 2026 Matias Aguirre

OpenBulkAds es un proyecto independiente: no está afiliado ni respaldado por Meta. Lo usás bajo tu responsabilidad y respetando las políticas de Meta.
