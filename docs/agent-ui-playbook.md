# Cargar anuncios con un agente desde la UI

Cómo un agente (Claude Code u otro con Playwright) carga anuncios manejando la pantalla de OpenBulkAds, igual que lo harías vos. Es la forma recomendada mientras el [servidor MCP](mcp.md) no cubra todos los casos de la UI.

> El agente arma la carga y vos aprobás. Nada se crea sin que hayas visto el resumen de **Revisar carga**, y nada se activa: desde la UI, activar sigue siendo tuyo, en Ads Manager.

## Reglas

1. **Todo pasa por la UI.** El agente nunca crea imágenes, creativos, anuncios, conjuntos ni campañas llamando directo a la API de Meta. Así cada carga usa el mismo motor, las mismas validaciones y queda en el **Historial**.
2. **Leer no habilita escribir.** Si le das al agente acceso de lectura (por ejemplo, para listar nombres), no puede usarlo para crear o modificar nada.
3. **Sin OK no se crea nada.** El agente abre **Revisar carga**, te muestra el resumen completo y espera tu confirmación antes de apretar el botón de crear.
4. **Una sola carga.** Si algo falla, el agente no reintenta sin preguntarte, para no duplicar anuncios.
5. **Mínimas llamadas a Meta.** Cada selección en la UI consulta a Meta. El agente va directo a la cuenta, la campaña y el anuncio que le indicaste, sin recorrer otras.

## Qué tenés que pasarle al agente

- **Cuenta** publicitaria.
- **Campaña base** y **anuncio modelo** (nombre o ID). Del modelo se heredan la Página, el Instagram, el destino, el botón y el copy.
- **Destino**: la misma estructura, uno o varios conjuntos nuevos, o una campaña nueva.
- **Creativos**: links de Drive o una carpeta.
- **Copy**: qué cambia respecto del modelo (por ejemplo, el precio según la imagen).
- **Nomenclatura**: si no le das una, copia la de los anuncios que ya tiene la campaña.

## Flujo

1. **Iniciar sesión** en la URL con la que accedés normalmente (la de `BETTER_AUTH_URL`, por ejemplo la de Tailscale). Por `localhost` el login responde `INVALID_ORIGIN` y parece que la contraseña está mal. Si el navegador del agente corre sin pantalla, vas a tener que pasarle las credenciales: no deben guardarse en ningún lado, y conviene cambiarlas después.
2. **Habilitar la cuenta** si no aparece en el selector: **Configuración** → **Cuentas de trabajo** → marcarla → **Guardar cuentas de trabajo**.
3. **Elegir el modelo**: cuenta, campaña, conjunto y anuncio en **Seleccioná un anuncio de Meta**.
4. **Elegir la estructura de destino**:
   - **Usar estructura existente**: los anuncios van a los conjuntos de la campaña.
   - **Crear conjunto nuevo**: copia el conjunto base. Con **Distribución → Personalizado**, cada fila tiene el campo **Conjunto nuevo para este anuncio**; las filas con el mismo texto van al mismo conjunto, y así se crean varios conjuntos en una sola carga.
   - **Crear campaña nueva**: copia la campaña y el conjunto base.
5. **Cargar los creativos**. Si los links de Drive no son públicos, OpenBulkAds no puede descargarlos: hay que compartirlos como "Cualquier persona con el enlace", o el agente los baja (por ejemplo, con `rclone`) y los sube como archivos de la computadora.
6. **Nombrar cada anuncio** y, si el copy cambia por anuncio, desmarcar **Usar texto común del lote** en esa fila y editar el texto o el título.
7. **Revisar el copy completo** que viene del modelo, no sólo lo que cambiaste. El agente te señala frases pegadas sin espacio, bloques repetidos o un título duplicado en el texto antes de seguir.
8. **Revisar carga**: el agente te muestra cuenta, campaña, estructura, modelo, cada anuncio con su conjunto y el copy. Con tu OK, aprieta **Crear … en pausa**.
9. **Seguir la carga** en el **Historial** (o en `/api/jobs`) hasta que todas las operaciones terminen.

## Para quien automatiza con Playwright

- Agrandá el navegador (por ejemplo, 1600×1000). En una ventana angosta los campos de nombre quedan con ancho 0 y no se pueden completar.
- El botón **Elegir archivos** no abre un selector que Playwright pueda capturar: cargá los archivos directamente en el `input[type=file]`.
- Los nombres de anuncio pueden tener `/`, que no se puede usar en un nombre de archivo. Subí los archivos numerados (`01`, `02`, …) y renombrá las filas en el mismo orden.
- Los jobs de cada anuncio se crean recién después del plan de la carga. Para saber si terminó, seguí todos los jobs con el mismo `runId`.

## Convenciones por cliente

Los nombres de cuentas, campañas y la nomenclatura de cada cliente no van en este repositorio. Guardalos en un archivo local no publicado (por ejemplo, `odd/clientes.md`, que está en `.gitignore`) o en la memoria de tu agente.
