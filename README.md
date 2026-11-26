# Fixsum Chile

Fixsum es software libre para servicios técnicos. Permite recepcionar equipos, seguir órdenes de trabajo (OT), vender en el punto de venta, controlar inventario y compras, y revisar las finanzas del taller. La interfaz y el seguimiento al cliente están en español de Chile.

- **Operación del taller** — clientes y equipos, OT con abonos y garantías, agenda, lista de precios y enlaces de seguimiento.
- **Ventas y compras** — boleta o factura interna, pagos parciales, inventario, órdenes de compra y búsqueda de repuestos configurable.
- **Finanzas** — gastos, honorarios, sueldos, estimación mensual del F29 y estimación anual de renta. Los montos se muestran en pesos chilenos enteros.
- **Integraciones** — API REST, servidor MCP y webhooks configurables.

Las boletas y facturas impresas son comprobantes internos. **Fixsum no se conecta al SII.** Los folios se anotan manualmente y las estimaciones tributarias son referenciales.

## Probar el MVP

Con Node.js 22.5 o superior, ejecuta:

```bash
npm ci
npm run demo
```

Abre [http://127.0.0.1:3100](http://127.0.0.1:3100). La portada muestra la vitrina de un taller de ejemplo, con su cotizador. Desde ahí puedes probar el taller con datos ficticios. Los planes y el formulario de contacto están en `/planes`.

Para alojar la demo con Docker, ejecuta:

```bash
docker compose -f compose.mvp.yml up --build -d
```

El servicio escucha en el puerto 3100 de la máquina y mantiene los datos de prueba en memoria. Para compartirlo, configura un dominio HTTPS en un proxy inverso hacia ese puerto. Activa `FIXSUM_DEMO_TRUST_PROXY=1` cuando el proxy sea el único punto de entrada y configure los encabezados reenviados. Define `FIXSUM_CONTACT_EMAIL` para que el formulario pueda abrir el correo del visitante con la consulta preparada.

En Vercel, ejecuta la demo con `FIXSUM_DEMO=1`, `FIXSUM_DEMO_STATE=blob` y `TRUST_PROXY=1`. Usa un almacén privado de Vercel Blob conectado al proyecto para que los navegadores conserven su sesión aunque las solicitudes lleguen a instancias distintas. Los datos de prueba dejan de estar accesibles a los 30 minutos y el sistema retira las sesiones vencidas al iniciar nuevas sesiones.

## Instalar el sistema de taller

Necesitas Node.js 22.5 o superior y npm. Ejecuta estos comandos desde la carpeta del repositorio.

```bash
npm install
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Copia `.env.example` a `.env` y guarda el código generado en `SETUP_CODE`. Ejecuta `node --env-file=.env server.js` y abre [http://localhost:3000](http://localhost:3000). Usa ese código para crear la primera cuenta de administrador. Termina el alta antes de compartir la URL del taller. Puedes quitar el código del entorno después del alta.

Con Docker, configura el mismo archivo `.env` y ejecuta `docker compose up --build -d`. El puerto se publica en `127.0.0.1`. Si necesitas abrirlo en otra interfaz, configura `FIXSUM_BIND` y habilita HTTPS en el proxy. Si antes publicaste imágenes del taller, revisa su inventario e historial y rota las credenciales que pudieran haberse incluido.

Para explorar la aplicación, marca **Cargar datos de ejemplo** al configurar una instalación de prueba. Los datos incluyen OT y ventas, más gastos, honorarios y sueldos del mes actual y del anterior. Abre **Gastos** e **Impuestos** para revisar ambos períodos.

En Node.js la base de datos SQLite queda en `./data/fixsum.db` en instalaciones nuevas. Las instalaciones existentes siguen abriendo su archivo anterior. Para conservar una copia local, detén el servidor y respalda la carpeta `./data`.

## Planes, contacto y taller demo

Ejecuta `npm run demo` y abre [http://127.0.0.1:3100](http://127.0.0.1:3100). La portada muestra la vitrina de un taller de ejemplo, con el cotizador de reparaciones y el acceso al taller de prueba. Los planes de Fixsum y el formulario de contacto están en `/planes`. El taller usa datos ficticios en memoria y cada navegador tiene su propia sesión de 30 minutos.

En una instalación regular, la portada comercial está en `/planes` y el acceso habitual del taller queda en `/`. Configura `FIXSUM_CONTACT_EMAIL` en el entorno de Node.js, en el `.env` de Docker o como variable de entorno del Worker. El formulario de `/contacto` prepara un borrador y permite abrirlo en la aplicación de correo del visitante. Si falta el correo de destino, permite revisar y copiar el mensaje. Fixsum no guarda el contenido del formulario.

## Ejecutar las pruebas

La suite levanta una instancia temporal de Node.js y prueba la API y las herramientas MCP.

```bash
npm test
```

Si el entorno no permite conexiones a localhost, puedes ejecutar el mismo handler de Node por medio de solicitudes en memoria con `TEST_IN_PROCESS=1`.

Para probar el runtime de Cloudflare local, crea un archivo `.dev.vars` local con estas credenciales ficticias y usa una carpeta de almacenamiento de prueba nueva. Si ya usas el archivo, conserva su contenido y haz la prueba en una copia aislada.

```dotenv
SETUP_CODE=fixsum-prueba-inicial-1234567890
DEVICE_PASSCODE_KEYS=test:1717171717171717171717171717171717171717171717171717171717171717
```

```bash
npm run cf:dev -- --persist-to .wrangler-test
```

Corre la suite en otra terminal.

```bash
TEST_URL=http://localhost:8787 npm test
```

En PowerShell, usa estos comandos.

```powershell
$env:TEST_URL = 'http://localhost:8787'
npm test
Remove-Item Env:TEST_URL
```

Si configuraste otro código de prueba, pasa el mismo valor en `TEST_SETUP_CODE` al ejecutar la suite.

## API y MCP

En **Configuración → IA y API**, un administrador puede crear y revocar llaves. La API REST y MCP usan `Authorization: Bearer <llave>`. El cliente MCP requiere Streamable HTTP en `/mcp` y la posibilidad de enviar el encabezado. Usa HTTPS para conexiones remotas.

Las llaves nuevas son de solo lectura por defecto. El perfil operativo habilita las operaciones de integración de lectura y escritura. El perfil personalizado permite seleccionar permisos por área en la interfaz o enviar una lista `scopes` a `POST /api/api-keys` con la sesión de administrador. Usa `área:read` y `área:write` según la operación. Las áreas son `tickets`, `customers`, `inventory`, `prices`, `sales`, `purchases`, `appointments`, `reports`, `finance` y `shop`. Las áreas `reports` y `shop` admiten solo lectura. Las funciones de personal, configuración y acceso a claves de equipos requieren sesión humana.

Las llaves anteriores pasan a solo lectura. Si alguna se usó en una URL, crea una llave nueva con los permisos necesarios, configura el encabezado y revoca la anterior. La compatibilidad temporal para clientes existentes se configura con `MCP_LEGACY_URL_UNTIL` como fecha UTC en formato ISO 8601. Usa un plazo corto y retira esa variable cuando completes el cambio. Las llaves nuevas usan el encabezado.

Las rutas están en [src/api.js](src/api.js). La herramienta MCP `tax_summary` consulta las estimaciones tributarias por mes o año.

Para reintentar un abono de una orden existente o un pago de una venta, envía el mismo `operation_id` y los mismos datos con la misma llave. Las rutas son `POST /api/tickets/:id/deposits` y `POST /api/invoices/:id/payments`. Las herramientas equivalentes son `record_deposit` y `record_payment`. El identificador admite de 16 a 80 caracteres (letras, números, guion o guion bajo). Si un registro ya se guardó, el reintento devuelve la orden o la venta actual sin otro movimiento. Si se reutiliza el identificador para un abono o pago distinto, REST responde con un conflicto y MCP devuelve un error.

## Claves de equipos y respaldos

Para guardar claves de desbloqueo, genera 32 bytes aleatorios con el mismo comando que para el código inicial y configura `DEVICE_PASSCODE_KEYS` como `identificador:64_dígitos_hexadecimales`. Usa un secreto distinto del código inicial y guarda una copia del llavero fuera del respaldo SQLite. Restringe cada copia a quien corresponda en el taller. En Workers configura el llavero como secreto.

Tras actualizar una instalación anterior, guarda un respaldo consistente antes de migrar claves. En Node o Docker, detén la instancia y copia el directorio de datos completo para conservar también los archivos auxiliares de SQLite. Restaura la copia en un directorio nuevo. En Workers, verifica primero el punto de recuperación disponible del Durable Object y ensaya la recuperación con un taller de prueba. Usa el llavero de la fecha de ese respaldo y verifica que puedas entrar y abrir órdenes conocidas.

Luego abre **Configuración → Claves de equipos → Ver impacto**. Revisa los recuentos y confirma la restauración de prueba para aplicar. Las claves activas antiguas pasan al almacenamiento cifrado y las de OT cerradas se quitan de los registros activos. Las copias antiguas, respaldos y archivos históricos de SQLite pueden conservar datos previos. Aplica la política de conservación del taller a esas copias.

Para rotar el llavero, agrega la nueva llave al comienzo, seguida de una coma y las llaves anteriores. Repite la vista previa y la confirmación con un respaldo restaurado. Cuando el recuento de rotación llegue a cero, puedes retirar las llaves anteriores del entorno activo. Conserva aparte las llaves asociadas a respaldos que aún debas poder restaurar.

## Cloudflare y licencia

El repositorio incluye una configuración para Workers con Durable Objects. Agrega `SETUP_CODE` como secreto del Worker antes de abrir el asistente. Puedes configurarlo desde el panel de Cloudflare o con `npx wrangler secret put SETUP_CODE`. Para actualizar una instalación que ya tiene datos en Cloudflare, usa el nombre de su Worker actual para conservar el mismo almacenamiento. El despliegue desde una copia propia del repositorio está descrito en la [Fase 10 del plan](docs/PLAN-CHILE.md#fase-10--verificación-en-cloudflare).

Consulta la [documentación de producto](docs/PRODUCT.md) para ver el alcance de las funciones. Fixsum se distribuye bajo la [licencia MIT](LICENSE).
