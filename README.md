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

---

## ¿Qué es OpenBulkAds?

OpenBulkAds es una herramienta **gratuita y de código abierto** para que un agente de IA (Claude Code, Codex, Cursor u otro compatible con MCP, el estándar para conectar agentes con herramientas) **cree muchos anuncios de Meta a la vez**. Le pasás los archivos y le contás qué querés; el agente arma la carga, vos ves la vista previa completa y, cuando la aprobás, los anuncios se crean **en pausa**.

**Corre en tu propia máquina o servidor.** Tu token de Meta se guarda cifrado ahí, el agente nunca lo ve, y tus archivos van directo a Meta.

¿No usás agentes o preferís hacerlo a mano? El **panel web** hace las mismas cargas, y es donde conectás Meta, aprobás y mirás el historial.

> **Proyecto independiente.** OpenBulkAds no está afiliado ni respaldado por Meta. Lo usás bajo tu responsabilidad y respetando las políticas de Meta.

## ¿Cómo funciona?

1. **Le pedís al agente** algo como: *"Subí estos 12 videos a la campaña de Demo Store, copiando el anuncio que ya funciona, con este texto"*.
2. **El agente arma el plan** y te muestra campaña, conjunto y, por anuncio, archivo, texto, botón y destino. Todavía no se creó nada.
3. **Vos aprobás** en el panel (o en el chat, si lo habilitás) y OpenBulkAds crea todo en pausa.

<p align="center"><img src="docs/demo.gif" alt="OpenBulkAds creando anuncios de Meta en lote, en pausa" width="100%"></p>

<p align="center"><sub>Demo con datos ficticios: 3 anuncios creados en pausa en pocos clics.</sub></p>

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

---

## Instalación

Lo único que necesitás es [Docker](https://docs.docker.com/get-docker/), en tu PC, un servidor o un VPS.

### Que lo instale tu agente

Pegale esto a tu agente de IA (Claude Code, Codex, etc.):

```text
Instalá OpenBulkAds siguiendo https://raw.githubusercontent.com/matiads/openbulkads/main/INSTALL-AGENT.md, conectate y pasame el enlace para crear mi usuario.
```

El agente instala, comprueba cada paso y se conecta. A vos te quedan dos cosas en el navegador: crear tu usuario y pegar tu [token de Meta](docs/meta-token.md).

### O en un comando

```bash
curl -fsSL https://raw.githubusercontent.com/matiads/openbulkads/main/install.sh | sh
```

- Baja la imagen publicada y arma la app con su base de datos en `~/openbulkads`.
- Genera claves seguras en un `.env` privado. Volver a correrlo no las cambia.
- Al terminar te muestra un **enlace personal** para crear tu administrador y el comando para conectar tu agente.

Por defecto sólo se puede entrar desde esa misma máquina. Acceso con Tailscale, actualizar, backup y desinstalar: [docs/deploy.md](docs/deploy.md).

### Ponerlo en producción

Hay dos modalidades:

1. **Red privada / VPN (recomendado):** la app y tus datos quedan aislados de internet (por ejemplo con [Tailscale](https://tailscale.com/)). Un solo `docker compose` levanta la app y un proxy interno (Caddy con HTTPS y certificados privados) en la IP de tu VPN.
2. **Dominio público con reverse proxy (avanzado, bajo tu responsabilidad):** detrás de Caddy, Nginx, Traefik o Cloudflare Tunnel. Antes de exponerla, leé los requisitos mínimos en [SECURITY.md](SECURITY.md#alcance) y completá `/setup` **antes** de publicarla. Si no usaste el instalador, definí `SETUP_CODE`: sin ese código, cualquiera que llegue a la URL puede crear la cuenta administradora. Servila solo por HTTPS, mantené PostgreSQL y el puerto de la app fuera de internet, y configurá `APP_DOMAIN=ads.mi-dominio.com` y `BETTER_AUTH_URL=https://ads.mi-dominio.com`.

La guía completa —secretos, certificados, proxies externos y límite de subida de archivos, **backups**, actualizaciones y rollback— está en **[deploy/README.md](deploy/README.md)** (en inglés).

### Requisitos

- [Docker](https://docs.docker.com/get-docker/) para instalar o desplegar.
- Un token de usuario de Meta con permisos `ads_management` y `ads_read`. Seguí la [guía para generar, conectar y extender el token de Meta](docs/meta-token.md).
- Para desarrollar: Node.js >= 22.13 y PostgreSQL 16 (hay uno listo en Docker).

### Configuración

Las variables están documentadas en [`.env.example`](.env.example). Las principales:

| Variable | Requerida | Para qué sirve |
| --- | --- | --- |
| `TOKEN_ENCRYPTION_KEY` | sí | Clave AES (exactamente 32 bytes en base64) para cifrar los tokens. Generar con `openssl rand -base64 32`. |
| `DATABASE_URL` | sí | Conexión a PostgreSQL de la app. |
| `MIGRATION_DATABASE_URL` | sí (prod) | Credenciales solo para migraciones; la app en marcha nunca migra. |
| `BETTER_AUTH_SECRET` | sí (prod) | Secreto aleatorio de 32+ caracteres para las sesiones. Generar con `openssl rand -hex 32`. |
| `BETTER_AUTH_URL` | sí (prod) | URL pública/interna de la app (p. ej. `http://servidor.ts.net:3000` o `https://ads.midominio.com`). |
| `ALLOWED_DEV_ORIGINS` | no | Hostnames adicionales permitidos en `next dev` (opcional; el host de `BETTER_AUTH_URL` se incluye automáticamente). |
| `MEDIA_ROOT` | sí | Carpeta privada donde se guardan los archivos, fuera del web root. |
| `NEXT_PUBLIC_MEDIA_LIMIT_MB` | no | Límite de tamaño por archivo en MB (default 250). Cambiarlo requiere reconstruir. |
| `SETUP_CODE` | no | Código que pide `/setup` para crear el primer administrador. El instalador lo genera solo. |
| `MCP_TOKEN` | no | Activa la conexión para agentes en `/api/mcp`: secreto de 32+ caracteres. Sin él, queda apagada. El instalador lo genera solo. Ver [docs/mcp.md](docs/mcp.md). |
| `MCP_OWNER_EMAIL` | con más de un usuario | Usuario de OpenBulkAds cuyo token de Meta usa el agente. Con un solo usuario se usa ese. |
| `MCP_ALLOWED_ACCOUNTS` | no | Limita al agente a estas cuentas. Sin lista, usa las elegidas en Configuración. |
| `MCP_APPROVER_TOKEN` | no | Segundo secreto, distinto de `MCP_TOKEN`, para aprobar cargas desde un chat. |
| `MCP_STATUS_CHANGES` | no | Con `true`, la clave aprobadora puede encender y apagar anuncios. |
| `MCP_FILES_ROOT` | no | Carpeta absoluta desde la que el agente puede subir archivos. |

### Desarrollo local

```bash
npm install
cp .env.example .env            # completar claves y MEDIA_ROOT
docker compose -f compose.dev.yaml up -d postgres
npm run db:migrate
npm run dev                     # http://localhost:3000 → /setup
```

La guía completa —claves de seguridad, `MEDIA_ROOT`, acceso por Tailscale/LAN, el asistente `/setup`, diagnóstico del servidor de desarrollo y verificación (tipos, lint, tests, build)— está en [CONTRIBUTING.md](CONTRIBUTING.md).

## Arquitectura

Next.js (runtime Node, *standalone*) + Better Auth (registro cerrado) + PostgreSQL/Drizzle + medios en disco local, detrás de un proxy interno en una VPN. Detalle completo en [docs/architecture/self-hosted.md](docs/architecture/self-hosted.md).

## Contribuir

Las contribuciones son bienvenidas. Leé [CONTRIBUTING.md](CONTRIBUTING.md) y el [Código de Conducta](CODE_OF_CONDUCT.md) antes de abrir un issue o PR.

## Seguridad

¿Encontraste una vulnerabilidad? No abras un issue público: seguí [SECURITY.md](SECURITY.md).

## Licencia

[MIT](LICENSE) © 2026 Matias Aguirre
