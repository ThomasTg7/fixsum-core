<p align="center">
  <img src="public/logo.svg" alt="Fixsum" width="72">
</p>

<h1 align="center">Fixsum</h1>

<p align="center">
  Software libre para servicios técnicos en Chile.<br>
  Órdenes de trabajo, punto de venta, inventario, compras, finanzas e impuestos, con API REST y servidor MCP.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licencia-MIT-6d28d9" alt="Licencia MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2022.5-6d28d9" alt="Node.js 22.5 o superior">
  <img src="https://img.shields.io/badge/runtime-Node.js%20%7C%20Cloudflare%20Workers-6d28d9" alt="Node.js o Cloudflare Workers">
  <img src="https://img.shields.io/badge/idioma-espa%C3%B1ol%20de%20Chile-6d28d9" alt="Español de Chile">
</p>

<p align="center">
  <img src="public/fixsum-panel.webp" alt="Panel del taller" width="720">
</p>

Fixsum ayuda a un servicio técnico a recibir equipos, seguir cada reparación, cobrar, controlar repuestos y revisar sus números del mes. Cada taller corre **su propia copia**: en un computador del local, en un servidor con Docker o en Cloudflare Workers. Los datos quedan en la instancia del taller y la aplicación **no envía telemetría** a nadie.

> **Fixsum no se conecta al SII.** Las boletas y facturas impresas son comprobantes internos, los folios se anotan a mano y las estimaciones tributarias son referenciales.

## Contenido

- [Qué incluye](#qué-incluye)
- [Probar la demo](#probar-la-demo)
- [Instalar en un taller](#instalar-en-un-taller)
- [Roles y permisos](#roles-y-permisos)
- [API REST y MCP](#api-rest-y-mcp)
- [Claves de equipos y respaldos](#claves-de-equipos-y-respaldos)
- [Pruebas](#pruebas)
- [Estructura del proyecto](#estructura-del-proyecto)
- [Privacidad y principios](#privacidad-y-principios)
- [Contribuir](#contribuir)
- [Licencia](#licencia)

## Qué incluye

### Órdenes de trabajo (OT)

- Recepción guiada en tres pasos: cliente, equipo y problema, presupuesto y entrega.
- Catálogo con más de 450 modelos de celular de 11 marcas. Marcas, modelos, problemas y reparaciones se eligen de listas; **Otro…** permite un valor libre y **Agregar al catálogo…** lo guarda para las siguientes.
- IMEI o serie, prioridad, técnico asignado, fecha estimada, lista de chequeo, campos personalizables, notas internas, repuestos, mano de obra, firma del cliente y garantía.
- Cada firma guarda las condiciones mostradas, la fecha y quién la capturó; el comprobante las reimprime.
- **Editar orden** reúne todo lo capturado en la recepción en un solo formulario. Las líneas de repuestos y mano de obra se corrigen en descripción, cantidad y precio, y el stock sigue a la cantidad. Cada cambio queda en el historial.
- Vista de lista o tablero por estado. En el tablero se arrastran las tarjetas; en la lista, cada OT tiene un selector de estado. Estados editables, etiquetas imprimibles y comprobantes de recepción.
- Temporizador por OT o registro manual de tiempo.
- Abonos al recepcionar o después. Al cobrar, la venta muestra total, abonos y saldo; un excedente queda como saldo a favor del cliente.

### Seguimiento para el cliente

<img src="public/fixsum-seguimiento.webp" alt="Seguimiento de reparación" width="260" align="right">

- Cada OT tiene un enlace privado con vigencia, sin cuenta ni contraseña para el cliente.
- Muestra el estado actual y las etapas, el equipo, el presupuesto, la fecha estimada, las notas marcadas como diagnóstico público y los abonos y pagos con total, pagado y saldo.
- Nunca muestra referencias de pago, nombres del personal ni claves del equipo.
- Encargados y administradores pueden revocar o renovar el enlace. El plazo se ajusta en **Configuración → Privacidad**.
- Avisos por correo, SMS o webhook en los estados que el taller elija, con estado de envío visible en la OT y reintento manual.

<br clear="right">

### Lista de precios y cotizador público

- Lista de precios por servicio, marca y modelo, con opciones de repuesto (precio, tiempo, garantía y repuesto de inventario vinculado).
- Precios para **Cualquier marca** o **Cualquier modelo** de una marca, que aparecen en todos los equipos que calcen.
- Cotizador público en `/cotizar`: el cliente elige marca, modelo, reparación y tipo de repuesto y ve el precio de referencia.
- **Cargar precios de referencia** agrega 188 variantes editables para 38 modelos, como borradores que se publican uno a uno.

### Clientes y agenda

- Ficha con OT, ventas y saldo a favor. Búsqueda por nombre, contacto, empresa o RUT.
- RUT de clientes, taller, proveedores y trabajadores normalizado y validado.
- Ajustes de saldo a favor con auditoría (saldo anterior y nuevo).
- Agenda semanal tipo horario: se agenda tocando una hora libre y cada cita se marca como realizada, no asistida o cancelada. En el celular se ve un día a la vez.

### Punto de venta

- Búsqueda, lector de códigos de barras, cantidades, descuentos, vuelto y pagos parciales. Se pueden guardar ventas impagas.
- Boleta (precios con IVA incluido) o factura interna (neto, exento, IVA y total; requiere cliente con RUT y giro).
- Folio SII anotado una vez por quien vende; cambiarlo requiere encargado. El comprobante reimpreso conserva los datos del día de la venta.
- Reintento seguro: si se corta la conexión al guardar una venta, un abono o un pago, el reintento recupera el registro sin duplicar el cobro ni descontar stock dos veces.
- Al anular una venta, el inventario repone las salidas vinculadas.

### Inventario y compras

- Repuestos, productos y servicios con SKU, códigos de barras, costos netos, stock bajo, series, conteos, historial de movimientos e importación CSV.
- Costo promedio ponderado que excluye el IVA recuperable.
- Órdenes de compra con recepción total o parcial. La compra se registra en Gastos y suma stock en la misma transacción.
- Lista de reposición con cantidades sugeridas, creación de orden de compra o descarga CSV.
- Búsqueda de repuestos en un proveedor configurable por el taller (URL HTTPS con `{query}`), apagada por defecto. Fixsum no trae ningún proveedor fijo.

### Gastos, honorarios y sueldos

- **Gastos** con neto, IVA, total e IVA crédito del mes; documento, proveedor, deducibilidad y exportación.
- **Honorarios** con la tasa de retención vigente a la fecha y excepciones respaldadas.
- **Sueldos** en modo simple (costo empresa) o avanzado (aportes del empleador con UF y topes del mes) e impuesto único.
- Pagos de honorarios y sueldos vinculados a cada registro en **Impuestos → Conciliación**.

### Reportes e impuestos

- **Reportes**: ventas netas, IVA, utilidad bruta, costo de ventas, stock valorizado, saldos pendientes, ventas diarias, medios de pago, reparaciones y rendimiento por técnico, con filtro de fechas y CSV.
- **Impuestos**: estimación mensual del F29 (IVA débito y crédito, retenciones, PPM) y estimación anual de renta con IDPC según régimen.
- Conciliación de documentos con folio, notas de ajuste, pagos a proveedores, devoluciones, UTM y remanente, con revisiones mensuales.
- Tasas legales por año según las Leyes 21.755 y 21.850 (Pro Pyme General y Régimen General), con tasa especial respaldada opcional.

### Experiencia de uso

- Interfaz completa en español de Chile, CLP en pesos enteros, zona horaria `America/Santiago` e IVA 19% por defecto.
- Modo claro, oscuro o del sistema.
- Pensado para celular (barra inferior), tablet (iPad en vertical y horizontal) y escritorio.
- Control de jornada: entrada y salida del personal desde el panel.

### Privacidad del cliente

- Aviso de privacidad publicable en `/privacidad`.
- Registro de solicitudes de clientes (por ejemplo rectificación, portabilidad o supresión) con acuse, verificación, prórroga, resolución y excepciones de conservación.
- Vista previa de supresión que indica qué se puede limpiar sin romper los movimientos contables.

### Integraciones

- API REST completa con llaves por área y nivel (lectura o escritura).
- Servidor MCP para usar el taller desde Claude, ChatGPT u otros clientes compatibles.
- Webhooks firmados, correo (Resend o SMTP) y SMS (Twilio) configurados por el propio taller.

## Probar la demo

Con Node.js 22.5 o superior:

```bash
npm ci
npm run demo
```

Abre [http://127.0.0.1:3100](http://127.0.0.1:3100). La portada muestra la vitrina de un taller de ejemplo con su cotizador. **Entrar al taller demo** abre la interfaz de encargado con datos ficticios en memoria; cada navegador tiene su propia sesión de 30 minutos. Los planes y el formulario de contacto están en `/planes`.

Con Docker:

```bash
docker compose -f compose.mvp.yml up --build -d
```

El servicio escucha en el puerto 3100. Para publicarlo, pon un proxy inverso con HTTPS delante y activa `FIXSUM_DEMO_TRUST_PROXY=1`. `FIXSUM_CONTACT_EMAIL` define el destinatario del formulario de contacto.

En Vercel, usa `FIXSUM_DEMO=1`, `FIXSUM_DEMO_STATE=blob` y `TRUST_PROXY=1` con un almacén privado de Vercel Blob conectado al proyecto.

## Instalar en un taller

### Node.js

```bash
npm install
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

1. Copia `.env.example` a `.env` y guarda el código generado en `SETUP_CODE`.
2. Ejecuta `node --env-file=.env server.js` y abre [http://localhost:3000](http://localhost:3000).
3. Usa el código para crear la primera cuenta de administrador antes de compartir la URL.

Marca **Cargar datos de ejemplo** si es una instalación de prueba. La base SQLite queda en `./data/fixsum.db`; para respaldar, detén el servidor y copia la carpeta `./data` completa.

### Docker

Configura el mismo `.env` y ejecuta:

```bash
docker compose up --build -d
```

El puerto se publica en `127.0.0.1`. Para abrirlo en otra interfaz, configura `FIXSUM_BIND` y usa HTTPS en el proxy.

### Cloudflare Workers

El repositorio incluye `wrangler.jsonc` para Workers con Durable Objects (SQLite). Agrega `SETUP_CODE` como secreto antes de abrir el asistente:

```bash
npx wrangler secret put SETUP_CODE
npm run deploy
```

Para actualizar una instalación que ya tiene datos, usa el nombre de su Worker actual. Más detalles en la [Fase 10 del plan](docs/PLAN-CHILE.md#fase-10--verificación-en-cloudflare).

### Variables de entorno principales

| Variable | Para qué sirve |
|---|---|
| `SETUP_CODE` | Código para crear la primera cuenta de administrador. |
| `DEVICE_PASSCODE_KEYS` | Llavero para cifrar claves de desbloqueo de equipos (`id:64_hex`, varias separadas por coma). |
| `PORT`, `HOST` | Puerto y dirección del servidor Node. |
| `TRUST_PROXY` | `1` cuando hay un proxy inverso confiable delante. |
| `FIXSUM_BIND` | Interfaz donde Docker publica el puerto. |
| `FIXSUM_CONTACT_EMAIL` | Destinatario del formulario de `/contacto`. |
| `MCP_LEGACY_URL_UNTIL` | Fecha límite (ISO 8601) para llaves antiguas en la URL de MCP. |
| `RESEND_API_KEY` o `SMTP_*` | Envío de avisos por correo. |
| `TWILIO_*` | Envío de avisos por SMS. |
| `NOTIFY_WEBHOOK_URL`, `WEBHOOK_SECRET` | Avisos por webhook y firma `X-Fixsum-Signature`. |

Revisa `.env.example` para la lista completa.

## Roles y permisos

| Rol | Acceso principal |
|---|---|
| Técnico (`tech`) | OT, clientes, punto de venta, agenda y consulta de inventario. |
| Encargado (`manager`) | Además: inventario y compras, anulaciones, gastos, honorarios, reportes e impuestos. |
| Administrador (`admin`) | Además: sueldos, configuración, usuarios, llaves de API y webhooks. |

El inicio de sesión tiene límite de intentos. Las funciones de personal, configuración y claves de equipos requieren sesión humana, nunca una llave de API.

## API REST y MCP

En **Configuración → IA y API**, un administrador crea y revoca llaves. REST y MCP usan el encabezado:

```http
Authorization: Bearer <llave>
```

- Las llaves nuevas son de **solo lectura** por defecto. El perfil operativo habilita lectura y escritura; el personalizado permite elegir por área.
- Áreas: `tickets`, `customers`, `inventory`, `prices`, `sales`, `purchases`, `appointments`, `reports`, `finance` y `shop` (`reports` y `shop` solo lectura). Permisos `área:read` y `área:write`.
- Las rutas REST están en [src/api.js](src/api.js).

### Servidor MCP

Endpoint Streamable HTTP en `/mcp`. Usa HTTPS para conexiones remotas.

| Grupo | Herramientas |
|---|---|
| Búsqueda | `search`, `fetch` |
| Clientes | `find_customers`, `get_customer`, `create_customer` |
| Órdenes de trabajo | `list_tickets`, `get_ticket`, `create_ticket`, `update_ticket_status`, `add_ticket_note`, `add_part_to_ticket`, `log_repair_time`, `record_deposit`, `quote_repair` |
| Inventario y compras | `search_inventory`, `adjust_stock`, `parts_reorder_list`, `create_purchase_order` |
| Ventas | `create_invoice`, `get_invoice`, `record_payment` |
| Agenda | `list_appointments`, `book_appointment` |
| Reportes | `shop_report`, `tax_summary`, `shop_info` |

Las respuestas MCP usan proyecciones explícitas: omiten firmas, notas internas, códigos de seguimiento y claves de equipos.

### Reintentos sin duplicar

Ventas, abonos (`POST /api/tickets/:id/deposits`, `record_deposit`) y pagos (`POST /api/invoices/:id/payments`, `record_payment`) aceptan un `operation_id` de 16 a 80 caracteres (letras, números, `-` o `_`). Repetirlo con los mismos datos y la misma llave devuelve el registro existente sin otro movimiento. Reusarlo con datos distintos responde con conflicto.

## Claves de equipos y respaldos

Fixsum puede guardar una clave de desbloqueo opcional al recepcionar. La clave se cifra con `DEVICE_PASSCODE_KEYS`, se borra al entregar o cancelar la OT y solo el técnico asignado, el encargado o el administrador pueden verla con una acción auditada. Nunca aparece en etiquetas, comprobantes, seguimiento, webhooks ni MCP.

- Genera el llavero con el mismo comando del código inicial y guárdalo **fuera** del respaldo SQLite.
- Para rotar, agrega la llave nueva al comienzo, seguida de una coma y las anteriores. Revisa **Configuración → Claves de equipos → Ver impacto** y confirma.
- Conserva aparte las llaves de respaldos que todavía debas poder restaurar.
- En Workers, configura el llavero como secreto y verifica el punto de recuperación del Durable Object antes de migrar.

## Pruebas

La suite levanta una instancia temporal y prueba la API REST y las herramientas MCP de punta a punta.

```bash
npm test
```

Sin acceso a localhost, usa `TEST_IN_PROCESS=1`.

Contra el runtime de Cloudflare, crea un `.dev.vars` con valores de prueba:

```dotenv
SETUP_CODE=fixsum-prueba-inicial-1234567890
DEVICE_PASSCODE_KEYS=test:1717171717171717171717171717171717171717171717171717171717171717
```

```bash
npm run cf:dev -- --persist-to .wrangler-test
TEST_URL=http://localhost:8787 npm test
```

En PowerShell:

```powershell
$env:TEST_URL = 'http://localhost:8787'
npm test
Remove-Item Env:TEST_URL
```

## Estructura del proyecto

| Ruta | Contenido |
|---|---|
| `server.js` / `src/worker.mjs` | Entrada Node.js / entrada Cloudflare Worker y Durable Object |
| `src/app.js` | Handler `fetch` compartido por ambos runtimes y encabezados de seguridad |
| `src/api.js` | Rutas REST y manejo de errores |
| `src/mcp.js` | Servidor MCP y definición de herramientas |
| `src/services.js` | OT, ventas, pagos, stock, abonos, saldo a favor, reportes y configuración |
| `src/finance.js` | Gastos, honorarios, sueldos y estimaciones tributarias |
| `src/chile.js`, `src/rut.js` | CLP, IVA, aportes del empleador, régimen tributario y RUT |
| `src/auth.js` | Usuarios, roles, sesiones, llaves de API y límite de intentos |
| `src/db.js`, `src/drivers/` | Helpers de base de datos, migraciones y drivers SQLite (Node y Durable Objects) |
| `public/` | Aplicación web (JavaScript sin build), seguimiento, cotizador, vitrina y planes |
| `test/app.test.js` | Pruebas de punta a punta sobre HTTP y MCP |
| `docs/PRODUCT.md` | Alcance detallado de cada función |

Stack: JavaScript plano (CommonJS), sin paso de compilación, SQLite (`node:sqlite` o Durable Objects), `Request`/`Response` estándar. Dependencias mínimas: SDK de MCP, `nodemailer` y validación de esquemas.

## Privacidad y principios

- **Cero recolección de datos.** Sin analítica, telemetría ni reportes de errores externos. Las únicas llamadas salientes son el correo, SMS y webhooks que configura el propio taller.
- **Las claves de equipos no salen del taller.**
- **Dinero y stock en transacciones**: si algo falla, no queda nada a medias.
- **Content-Security-Policy estricta**: sin scripts en línea; todo texto de usuario se escapa.
- **Sin conexión con el SII**: los documentos son comprobantes internos y las estimaciones son referenciales; las declaraciones se hacen con el SII.

## Contribuir

Las contribuciones son bienvenidas.

1. Haz un fork y crea una rama.
2. Agrega o actualiza una prueba en `test/app.test.js` que falle sin tu cambio.
3. Ejecuta `npm test` (y contra `wrangler dev` si tocas base de datos, transacciones, el handler o MCP).
4. Actualiza [docs/PRODUCT.md](docs/PRODUCT.md) si cambia lo que hace la app.
5. Abre un pull request describiendo el cambio visible.

Las reglas del proyecto para personas y agentes de IA están en [AGENTS.md](AGENTS.md). Los textos visibles van en español de Chile según el glosario de [docs/PLAN-CHILE.md](docs/PLAN-CHILE.md).

## Licencia

Fixsum es software libre bajo la [licencia MIT](LICENSE). Puedes usarlo, copiarlo, modificarlo, distribuirlo y venderlo, también con fines comerciales, siempre que conserves el aviso de copyright y de licencia. Se entrega "tal cual", sin garantía.

Fixsum nació como derivado de [OpenRepairPOS](https://github.com/turkert/openrepairpos), también bajo licencia MIT.
