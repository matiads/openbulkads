# Configuración

Si usaste el [instalador](deploy.md), no hace falta tocar nada: genera un `.env` privado con claves seguras y volver a correrlo no las cambia. Sus propias opciones están en [Opciones del instalador](deploy.md#opciones-del-instalador).

Estas son las variables principales de la app. El ejemplo comentado, con las del despliegue en VPN, está en [`.env.example`](../.env.example).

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
| `MCP_TOKEN` | no | Activa la conexión para agentes en `/api/mcp`: secreto de 32+ caracteres. Sin él, queda apagada. El instalador lo genera solo. Ver [la guía para agentes](mcp.md). |
| `MCP_OWNER_EMAIL` | con más de un usuario | Usuario de OpenBulkAds cuyo token de Meta usa el agente. Con un solo usuario se usa ese. |
| `MCP_ALLOWED_ACCOUNTS` | no | Limita al agente a estas cuentas. Sin lista, usa las elegidas en Configuración. |
| `MCP_APPROVER_TOKEN` | no | Segundo secreto, distinto de `MCP_TOKEN`, para aprobar cargas desde un chat. |
| `MCP_STATUS_CHANGES` | no | Con `true`, la clave aprobadora puede encender y apagar anuncios. |
| `MCP_FILES_ROOT` | no | Carpeta absoluta desde la que el agente puede subir archivos. |
