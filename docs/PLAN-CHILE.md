# OpenRepairPOS Chile — Plan de implementación

> **Para el agente que ejecuta (GPT):** ejecuta **una fase por sesión**, en orden. Antes de empezar lee `AGENTS.md` y este archivo completo. Marca cada `- [ ]` como `- [x]` cuando lo termines. No avances de fase si `npm test` no está en verde. Si una instrucción de este plan choca con el código real, detente y explica el conflicto en vez de improvisar.

**Objetivo:** convertir OpenRepairPOS en un sistema para servicios técnicos chilenos, 100% en español de Chile, con precios en CLP con IVA incluido, boleta/factura con RUT (sin conexión al SII) y un módulo de finanzas que estime IVA mensual (F29), PPM, impuesto a la renta, gastos, honorarios y sueldos.

**Arquitectura:** fork con reemplazo directo de textos (sin capa i18n). La lógica nueva de finanzas vive en archivos nuevos (`src/rut.js`, `src/chile.js`, `src/finance.js`, `public/finanzas.js`) para no inflar más `src/services.js` (63 KB) ni `public/app.js` (97 KB). Las tablas nuevas entran como migraciones nuevas al final de `MIGRATIONS` en `src/db.js`.

**Stack:** Node.js 22.5+ (`node:sqlite`), Cloudflare Workers + Durable Objects (SQLite), JavaScript plano CommonJS, frontend vanilla sin build, tests `node --test`.

**Spec:** las secciones "Decisiones tomadas" y "Valores chilenos por defecto" de este archivo. Son la fuente de verdad.

---

## Decisiones tomadas (spec)

| Tema | Decisión |
|---|---|
| Idioma | Reemplazo directo a español de Chile. Sin inglés, sin capa i18n. |
| Precios de venta | **Con IVA incluido** (bruto). El IVA se desglosa hacia adentro. |
| Costos de compra | **Netos** (sin IVA). El IVA de las compras se registra aparte como IVA crédito. |
| Moneda | CLP fijo, **pesos enteros** (sin decimales). |
| Documentos de venta | Cada venta es `boleta` o `factura`. RUT validado (módulo 11) del taller y del cliente. Folio SII manual opcional. **No se emite nada al SII.** Todo documento impreso dice que es un comprobante interno. |
| Régimen tributario | Configurable: Pro Pyme General (14 D N°3), Pro Pyme Transparente (14 D N°8), General (14 A). Tasas editables. |
| Módulos de finanzas | IVA mensual (F29 estimado), gastos y costos, PPM e impuesto a la renta estimado, honorarios (con retención) y sueldos. |
| Sueldos | Dos modos: **simple** (se ingresa el costo empresa total) y **avanzado** (calcula los aportes del empleador desde el sueldo imponible, con tasas editables). |
| Parts4Cells | Se elimina el bloqueo. Pasa a ser un **proveedor configurable** (nombre + URL de búsqueda con `{query}`), apagado por defecto. |
| Hosting | Desarrollo y pruebas **en local** (Node). El código compartido debe seguir siendo compatible con Cloudflare. La verificación en Cloudflare es la última fase. |
| Conexión SII | Ninguna. Cero llamadas externas nuevas (regla 1 de `AGENTS.md`). UF, UTM y tasas se ingresan a mano. |

## Valores chilenos por defecto

Revisados el 2026-11-17. Todos son **editables en Configuración** y la UI debe mostrar "Valores referenciales: confírmalos con tu contador".

| Clave | Valor | Nota |
|---|---|---|
| `tax_rate` (IVA) | `19` | |
| `tax_regime` | `'14D3'` | |
| Tasa IDPC 14D3 | `12.5` | Rebaja transitoria para los años comerciales 2025–2027 (Ley 21.755 / Circular SII 53-2025). Vuelve a subir desde 2028. |
| Tasa IDPC 14D8 | `0` | La renta se atribuye a los dueños (Global Complementario). La app no lo calcula. |
| Tasa IDPC 14A | `27` | |
| PPM 14D3 | `0.25` | 0,5% si los ingresos del año anterior superan 50.000 UF. KPMG informa una baja a 0,23% desde 2027: **verificar**. |
| PPM 14D8 | `0.2` | 0,5% si se superan 50.000 UF. |
| PPM 14A | `0` | Lo determina el SII según el año anterior. El usuario debe ingresarlo. |
| `honorarios_retention_rate` | `15.25` | Retención de boletas de honorarios en 2026 (Ley 21.133). En 2027 sube a 16. |
| `payroll_rates.uf_value` | `40845` | UF de referencia (julio 2026). Se actualiza a mano. |
| `payroll_rates.tope_imponible_uf` | `90` | Tope AFP, salud y accidentes del trabajo desde feb-2026. |
| `payroll_rates.tope_cesantia_uf` | `135.2` | |
| `payroll_rates.cesantia_indefinido` | `2.4` | Aporte del empleador. |
| `payroll_rates.cesantia_plazo_fijo` | `3.0` | |
| `payroll_rates.aporte_empleador_pension` | `3.5` | Reforma de pensiones (Ley 21.735) desde ago-2026. Según ChileAtiende, incluye el financiamiento del SIS. |
| `payroll_rates.sis` | `0` | Desde ago-2026 va dentro del 3,5%. Hasta jul-2026 era 1,62%. **Verificar**. |
| `payroll_rates.mutual_basica` | `0.93` | Ley 16.744. |
| `payroll_rates.mutual_adicional` | `0` | Depende de la actividad o la mutual. |

## Restricciones globales (aplican a todas las tareas)

- Todas las reglas de `AGENTS.md` siguen vigentes, excepto la regla 3 (Parts4Cells), que la Fase 4 reemplaza.
- Node ≥ 22.5. **No agregar dependencias de runtime.**
- El código en `src/` no puede usar APIs solo de Node. Las migraciones no pueden usar `BEGIN`/`SAVEPOINT` (Durable Objects). `migrate()` ya envuelve cada migración en `tx()`.
- Las migraciones nuevas **se agregan al final** de `MIGRATIONS`. Nunca se edita una existente.
- Todo cambio de dinero o stock pasa por `tx()`. El dinero se redondea con `money()`, que en este fork redondea a **pesos enteros**.
- Los textos visibles van en español de Chile: tuteo en la interfaz del personal ("Guarda", "Busca"); "usted" en los mensajes al cliente final (email, SMS, página de seguimiento). Sin modismos ("cachai", "po").
- **No se traducen** los identificadores internos: nombres de funciones, claves JSON y de API, columnas, nombres de herramientas MCP y sus argumentos, roles (`tech`/`manager`/`admin`), códigos (`cash`, `card`, `transfer`, `store_credit`, `other`, `unpaid`, `partial`, `paid`, `void`, `draft`, `ordered`, `received`, `booked`, `done`, `cancelled`, `no_show`, `part`, `product`, `service`, `internal`, `diagnostic`). Solo se traducen sus **etiquetas** visibles mediante mapas en el frontend.
- Los estados de las OT **sí** son texto visible guardado como dato: se cambian los valores por defecto a español (Fase 2).
- Formato: `Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' })` y fechas con `'es-CL'`.
- Commits en español con prefijo convencional (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`), uno por tarea.
- Antes de leer un archivo grande, usa CodeGraph: `codegraph explore "<símbolos o pregunta>"`. Al terminar cada fase corre `codegraph sync`.

## Glosario obligatorio (inglés → español de Chile)

Usa siempre el mismo término:

| Inglés | Español |
|---|---|
| Ticket / repair ticket | Orden de trabajo (OT) |
| Check in (a device) | Recepcionar equipo |
| Invoice | Venta (genérico) · Boleta / Factura (según `doc_type`) |
| Receipt (doc) | Comprobante |
| Walk-in customer | Cliente ocasional |
| Deposit | Abono |
| Store credit | Saldo a favor |
| Balance (due) | Saldo pendiente |
| Void | Anular |
| Refund | Devolución |
| Part / Product / Service | Repuesto / Producto / Servicio |
| Labor | Mano de obra |
| Inventory | Inventario |
| Low stock | Stock bajo |
| Purchase order | Orden de compra (OC) |
| Supplier | Proveedor |
| Price list (repairs) | Lista de precios |
| Appointment(s) | Agenda / Cita |
| Dashboard | Panel |
| Reports | Reportes |
| Settings | Configuración |
| Technician / Manager / Admin | Técnico / Encargado / Administrador |
| Passcode | Clave de desbloqueo |
| Warranty | Garantía |
| Pickup / Ready for pickup | Retiro / Listo para retiro |
| Tracking link | Enlace de seguimiento |
| Clock in / out | Marcar entrada / salida |
| Sales tax / Tax | IVA |
| Subtotal / Discount / Total | Subtotal / Descuento / Total |
| Cash / Card / Bank transfer / Other | Efectivo / Tarjeta / Transferencia / Otro |
| Sign in / Sign out | Iniciar sesión / Cerrar sesión |
| Expense | Gasto |
| Fees (boleta de honorarios) | Honorarios |
| Payroll | Sueldos |

---

## Foco de revisión

Fallos que ningún test de las tareas cubre por sí solo y que más le dolerían al dueño del taller. Cada uno tiene su test en la tarea indicada.

1. **Descuento con líneas afectas y exentas mezcladas:** el IVA se calcula solo sobre la parte afecta después de prorratear el descuento, y la vista previa del POS coincide al peso con lo que guarda el servidor. Test en Tarea 1.2 (`iva incluido con exento y descuento`).
2. **Venta anulada en un mes ya cerrado:** desaparece del IVA débito y del PPM de ese mes, y la UI advierte que una factura ya emitida en el SII requiere nota de crédito. Test en Tarea 8.1 (`venta anulada sale del F29`).
3. **Remanente de IVA crédito arrastrado entre meses:** un mes con más crédito que débito deja remanente y el mes siguiente lo descuenta. Test en Tarea 8.1 (`remanente se arrastra`).
4. **RUT escrito de cualquier forma** (`11.111.111-1`, `111111111`, `1.000.005-k`, con espacios): se normaliza o se rechaza con un mensaje claro, nunca se guarda mal. Test en Tarea 5.1.
5. **Cambiar una tasa en Configuración no reescribe el pasado:** honorarios y sueldos guardan la tasa y el desglose usados en cada registro. Test en Tarea 7.1 (`cambiar tasa no altera honorarios guardados`).

---

## Fase 0 — Preparación

### Tarea 0.1: Rama, ignorados y reglas para agentes

**Archivos:**
- Modificar: `.gitignore`, `AGENTS.md`
- Commit: `package-lock.json` (lo modificó `npm install`)

- [x] **Paso 1:** crea la rama de trabajo: `git checkout -b chile`.
- [x] **Paso 2:** agrega `.codegraph/` en una línea nueva de `.gitignore`.
- [x] **Paso 3:** corre `npm test`. Esperado: `pass 13`, `fail 0`. Es la línea base; si falla, detente y repórtalo.
- [x] **Paso 4:** actualiza `AGENTS.md`:
  - En "Rules that must not be broken", reemplaza la regla 3 por: "**Proveedor de repuestos configurable.** No existe ningún proveedor fijo. El enlace de búsqueda lo define el taller (`supplier_search_*`) y está apagado por defecto. Nunca agregues a esos enlaces datos que identifiquen al taller, usuarios o clientes."
  - Agrega la regla 11: "**Chile:** precios de venta con IVA incluido, costos netos, CLP en pesos enteros (`money()` redondea a entero). No hay conexión con el SII; los documentos impresos son comprobantes internos."
  - Agrega la regla 12: "**Idioma:** todo texto visible en español de Chile según el glosario de `docs/PLAN-CHILE.md`. Los identificadores internos quedan en inglés."
  - En "Style", cambia "User-facing text: short, plain English" por "Textos visibles: cortos y simples, en español de Chile, escritos para el dueño de un servicio técnico".
- [x] **Paso 5:** commit:
```bash
git add .gitignore AGENTS.md package-lock.json
git commit -m "chore: preparar fork chileno (rama, reglas para agentes)"
```

---

## Fase 1 — CLP entero e IVA incluido

### Tarea 1.1: Helpers chilenos y `money()` entero

**Archivos:**
- Crear: `src/chile.js`
- Modificar: `src/services.js:26` (`money`), `src/services.js:79-111` (`DEFAULT_SETTINGS`)
- Test: `test/app.test.js` (nuevo `test()` de nivel superior al final del archivo)

**Interfaces:**
- Produce: `src/chile.js` exporta
  - `splitGross(gross: number, ratePct: number) -> { net: number, iva: number }`, con `net = Math.round(gross / (1 + ratePct/100))` e `iva = gross - net`. `gross` se redondea a entero antes de calcular.
  - `addIva(net: number, ratePct: number) -> { net, iva, total }`, con `iva = Math.round(net * ratePct / 100)` y `total = net + iva`.
  - `netPrice(grossPrice: number, taxable: boolean|number, ratePct: number) -> number`: `taxable ? splitGross(grossPrice, ratePct).net : Math.round(grossPrice)`.
  - `REGIME_DEFAULTS = { '14D3': { ppm_rate: 0.25, idpc_rate: 12.5 }, '14D8': { ppm_rate: 0.2, idpc_rate: 0 }, '14A': { ppm_rate: 0, idpc_rate: 27 } }`.
  - `DISCLAIMER = 'Estimación referencial. No reemplaza a tu contador ni al SII.'`

- [x] **Paso 1: test que falla.** Al final de `test/app.test.js` crea un `test('chile: helpers de IVA', ...)` que haga `require('../src/chile')`, una función pura que sirve también en modo `TEST_URL`:
```js
const { splitGross, addIva, netPrice } = require('../src/chile');
assert.deepEqual(splitGross(11900, 19), { net: 10000, iva: 1900 });
assert.deepEqual(splitGross(10000, 19), { net: 8403, iva: 1597 });
assert.deepEqual(splitGross(0, 19), { net: 0, iva: 0 });
assert.deepEqual(addIva(10000, 19), { net: 10000, iva: 1900, total: 11900 });
assert.equal(netPrice(11900, 1, 19), 10000);
assert.equal(netPrice(5000, 0, 19), 5000);
```
- [x] **Paso 2:** corre `npm test`. Esperado: FAIL con `Cannot find module '../src/chile'`.
- [x] **Paso 3:** crea `src/chile.js` (CommonJS) con las exportaciones de arriba.
- [x] **Paso 4:** cambia `money` en `src/services.js:26` a `(n) => Math.round(Number(n) || 0)`.
- [x] **Paso 5:** cambia en `DEFAULT_SETTINGS` (solo estas claves; los textos van en la Fase 2): `currency: 'CLP'`, `timezone: 'America/Santiago'`, `tax_rate: 19`, `ticket_prefix: 'OT-'`, `invoice_prefix: 'V-'`, `po_prefix: 'OC-'`, `diagnostic_fee: 15000`.
- [x] **Paso 6:** corre `npm test`. El test nuevo pasa. Los tests antiguos que fallen por `T-` → `OT-`, IVA o redondeo a entero se ajustan **solo en el valor esperado**, con un comentario `// Chile: <motivo>`. Cualquier otro fallo es un bug tuyo: corrígelo en el código.
- [x] **Paso 7:** commit `feat: CLP entero y valores por defecto de Chile`.

### Tarea 1.2: IVA incluido en ventas (servidor + POS)

**Archivos:**
- Modificar: `src/services.js:576` (`calcTotals`), `public/app.js:576-581` (`totals` del POS) y `public/app.js:606` (prompt de efectivo con `toFixed(2)`)
- Test: `test/app.test.js`

**Interfaces:**
- Consume: `splitGross` de Tarea 1.1.
- Produce: `calcTotals(lines, discount, taxRate) -> { subtotal, discount, tax, total, net, exempt }`. Solo `subtotal`, `discount`, `tax` y `total` se guardan (columnas existentes). Significado nuevo: `subtotal` = suma bruta de líneas; `total = subtotal - discount`; `tax` = IVA contenido en la parte afecta; `net = total - tax`.

Algoritmo (el mismo en servidor y POS):
```
subtotal = money(Σ qty*unit_price)
d        = min(max(0, money(discount)), subtotal)
taxableG = money(Σ afectas - (subtotal ? d * Σafectas / subtotal : 0))
{iva}    = splitGross(taxableG, taxRate)
total    = subtotal - d ;  tax = iva ;  exempt = total - taxableG ; net = total - tax
```

- [x] **Paso 1: tests que fallan** (`test('chile: iva incluido', ...)`, inicia sesión al comienzo con las credenciales del primer test):
```js
let inv = (await call('POST', '/api/invoices', { lines: [{ description: 'Pantalla', unit_price: 11900, taxable: 1 }] })).body;
assert.equal(inv.total, 11900); assert.equal(inv.tax, 1900);
inv = (await call('POST', '/api/invoices', { lines: [{ description: 'Batería', unit_price: 10000, taxable: 1 }] })).body;
assert.equal(inv.total, 10000); assert.equal(inv.tax, 1597);
// iva incluido con exento y descuento (Foco de revisión 1)
inv = (await call('POST', '/api/invoices', { discount: 1690, lines: [
  { description: 'Afecto', unit_price: 11900, taxable: 1 }, { description: 'Exento', unit_price: 5000, taxable: 0 }] })).body;
assert.equal(inv.subtotal, 16900); assert.equal(inv.total, 15210); assert.equal(inv.tax, 1710);
```
- [x] **Paso 2:** corre `npm test`. Esperado: FAIL (hoy el IVA se suma encima).
- [x] **Paso 3:** reescribe `calcTotals` con el algoritmo de arriba.
- [x] **Paso 4:** replica el algoritmo en `totals()` del POS (`public/app.js`). No se puede hacer `require` en el frontend: copia una `splitGross` mínima en `app.js` con el comentario `// Igual que src/chile.js — mantener sincronizado`. Cambia `total.toFixed(2)` por `String(total)`. En el cuadro de totales muestra: Subtotal, Descuento, **"IVA incluido (19%)"** y Total.
- [x] **Paso 5:** corre `npm test`. Esperado: todo PASS.
- [x] **Paso 6:** commit `feat: precios con IVA incluido en ventas y POS`.

### Tarea 1.3: Reportes, márgenes y comisiones en neto

**Archivos:**
- Modificar: `src/services.js:882` (`report` → `sales`), `src/services.js:905` (`repairRows`), `public/app.js:525` (margen del ítem), página de reportes en `public/app.js` (`pageReports`)
- Test: `test/app.test.js`

- [x] **Paso 1: test que falla** (`test('chile: reportes en neto', ...)`): lee `GET /api/reports`, crea el ítem `{ name: 'Repuesto test', cost: 5000, price: 11900, stock: 5 }`, véndelo con `lines: [{ item_id }]` y vuelve a leer. Asserts sobre la diferencia (antes/después):
```js
assert.equal(after.sales.net_revenue - before.sales.net_revenue, 10000);
assert.equal(after.sales.gross_profit - before.sales.gross_profit, 5000);
```
- [x] **Paso 2:** corre `npm test`. Esperado: FAIL (`net_revenue` no existe).
- [x] **Paso 3:** en `report()` agrega `net_revenue: money(sales.revenue - sales.tax)`. `gross_profit` ya resta el IVA; déjalo así. En `repairRows` cambia `i.subtotal - i.discount AS revenue` por `i.subtotal - i.discount - i.tax AS revenue`, para que la rentabilidad por tipo de reparación y las comisiones "sobre ingresos" sean netas.
- [x] **Paso 4:** en la ficha del ítem, el margen pasa a `(netPrice(price, taxable) - cost) / netPrice(price, taxable)`, usando una copia local de `netPrice`. Muestra "Precio (con IVA)" y "Costo (neto)". En el formulario del ítem usa esas etiquetas y `step="1"`.
- [x] **Paso 5:** en todo `public/app.js` y `public/track.js`, `money` y las fechas usan `'es-CL'` en vez de `undefined`. Cambia `step="0.01"` por `step="1"` en los inputs de dinero. Quita el campo "Currency (ISO code)" de Configuración.
- [x] **Paso 6:** `npm test` PASS. Commit `feat: reportes y márgenes en neto, formato es-CL`.

---

## Fase 2 — Traducción del backend

### Tarea 2.1: Valores por defecto, estados y plantillas

**Archivos:**
- Modificar: `src/services.js` (`DEFAULT_SETTINGS`, `publicTicket` línea 566, `dashboard` línea 935), `src/notify.js` (plantillas, línea ~50), `public/app.js:76` (mapa de colores de `statusPill`), `src/seed.js`, `scripts/seed.js`
- Migración: `src/db.js` actualiza los estados predeterminados en las OT existentes y en la configuración. Conserva los estados personalizados.
- Test: `test/app.test.js`

**Interfaces:**
- Produce: en `src/services.js`, `const READY_STATUS = 'Listo para retiro'` y `const CANCELLED_STATUS = 'Cancelado'`, exportadas. Reemplazan los literales `'Ready for pickup'` y `'Cancelled'`.

Valores exactos en `DEFAULT_SETTINGS`:
- `store_name: 'Mi Servicio Técnico'`, `store_hours: 'Lun–Sáb 10:00–19:00'`
- `ticket_statuses: ['Nuevo', 'En diagnóstico', 'Esperando aprobación', 'Esperando repuestos', 'En reparación', 'Listo para retiro', 'Entregado', 'Cancelado']`
- `closed_statuses: ['Entregado', 'Cancelado']`
- `notify_statuses: ['Esperando aprobación', 'Esperando repuestos', 'Listo para retiro']`
- `checklist: ['Enciende', 'Pantalla / táctil', 'Cámaras', 'Parlantes / micrófono', 'Puerto de carga', 'Botones', 'Face ID / Touch ID', 'Wi‑Fi / señal', 'Indicador de humedad']`
- `repair_types: ['Cambio de pantalla', 'Cambio de batería', 'Puerto de carga', 'Tapa trasera', 'Cámara', 'Daño por líquido', 'Diagnóstico', 'Recuperación de datos', 'Software', 'Otro']`
- `terms: 'No nos hacemos responsables por la pérdida de información. Los equipos no retirados dentro de 60 días podrán ser reciclados. Las reparaciones tienen garantía en repuestos y mano de obra por el plazo indicado; los golpes o el daño por líquido anulan la garantía.'`

- [x] **Paso 1: test que falla** (`test('chile: estados en español', ...)`):
```js
const st = (await call('GET', '/api/settings')).body;
assert.ok(st.ticket_statuses.includes('Listo para retiro'));
// crea cliente + OT, cambia a 'Listo para retiro', lee /api/track/<code> (mismo endpoint que usa el test existente de tracking)
assert.equal(pub.status, 'Listo para retiro');
assert.ok(!pub.statuses.includes('Cancelado'));
assert.ok((await call('GET', '/api/dashboard')).body.ready_for_pickup >= 1);
```
- [x] **Paso 2:** corre `npm test`. Esperado: FAIL.
- [x] **Paso 3:** aplica los valores y las constantes. En `notify.js`, las plantillas de email/SMS usan "usted" y se indexan por los estados nuevos. Ejemplo exacto para retiro: `` `¡Buenas noticias! Su ${device} está listo para retiro.` ``. Actualiza el mapa de `statusPill` con las claves en español.
- [x] **Paso 4:** datos de ejemplo (`src/seed.js`): nombres chilenos, teléfonos `+56 9 XXXX XXXX`, precios en CLP terminados en 990 (p. ej. pantalla iPhone 13 `89990`, batería `39990`, costo neto pantalla `42000`), estados nuevos.
- [x] **Paso 5:** ajusta los tests antiguos que usan `'Ready for pickup'` (líneas ~55-57) a `'Listo para retiro'`. `npm test` PASS.
- [x] **Paso 6:** commit `feat: estados, checklist y plantillas en español`.

### Tarea 2.2: Mensajes de error y MCP

**Archivos:**
- Modificar: `src/services.js`, `src/api.js`, `src/auth.js`, `src/mcp.js`, `src/app.js` (solo textos)

- [x] **Paso 1:** traduce los ~84 `AppError(...)`, `notFound(...)` y `friendlyError()`. `notFound` queda `(what) => new AppError(`${what} no encontrado`, 404)`; pásale nombres en español con género correcto, o usa mensajes completos ("Orden de trabajo no encontrada"). No traduzcas nombres de campos dentro de backticks si el usuario los escribe por API (`starts_at`, etc.): solo la frase.
- [x] **Paso 2:** en `src/mcp.js` traduce `title` y `description` de cada `tool(...)` y el texto de instrucciones del servidor (línea ~22). Agrega allí: "Moneda: CLP en pesos enteros. Los precios incluyen IVA (19%)." **No cambies** los nombres de las herramientas ni de los argumentos.
- [x] **Paso 3:** busca restos: `grep -nE "AppError\('[A-Z][a-z]+ [a-z]+" src/*.js`. Revisa cada coincidencia que siga en inglés.
- [x] **Paso 4:** `npm test` PASS (si algún test compara un texto de error, actualízalo). Commit `feat: mensajes del servidor y MCP en español`.

---

## Fase 3 — Traducción del frontend

`public/app.js` tiene ~97 KB, separado en secciones con comentarios `// ---------- <sección>`. Trabaja **sección por sección** con ediciones puntuales, nunca reescribiendo el archivo completo. Aplica el glosario.

### Tarea 3.1: Shell, login, panel, OT y clientes

**Archivos:** `public/app.js` (secciones: helpers/toast, setup/login, shell/`NAV`, `route`, dashboard, tickets, customers), `public/index.html`

- [x] **Paso 1:** `index.html`: `lang="es-CL"`, `Loading…` → `Cargando…`.
- [x] **Paso 2:** traduce `NAV` (Panel, Órdenes de trabajo, Clientes, Punto de venta, Ventas, Inventario, Lista de precios, Órdenes de compra, Agenda, Reportes, Configuración), las pantallas de setup y login, `route()` ("Sin acceso", "Esta página requiere el rol encargado/administrador…", "Página no encontrada") y `Request failed` → `Error en la solicitud`.
- [x] **Paso 3:** crea `const LABELS = { roles: { tech: 'Técnico', manager: 'Encargado', admin: 'Administrador' }, pay: { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia', store_credit: 'Saldo a favor', other: 'Otro' }, inv: { unpaid: 'Impaga', partial: 'Pago parcial', paid: 'Pagada', void: 'Anulada' }, po: { draft: 'Borrador', ordered: 'Pedida', received: 'Recibida', cancelled: 'Cancelada' }, kind: { part: 'Repuesto', product: 'Producto', service: 'Servicio' }, appt: { booked: 'Agendada', done: 'Realizada', cancelled: 'Cancelada', no_show: 'No asistió' } }` cerca de los helpers. Úsalo en cada lugar donde hoy se muestra un código crudo (incluido `statusPill`, que muestra el texto: los estados de OT se muestran tal cual y los códigos de venta/OC pasan por `LABELS`).
- [x] **Paso 4:** traduce panel, lista/tablero/detalle/formulario de OT (incluida la etiqueta y el recibo imprimibles), clientes y saldo a favor. Placeholder de teléfono: `+56 9 1234 5678`.
- [x] **Paso 5:** verificación manual: `npm start`, abre `http://localhost:3000`, crea el dueño con "datos de ejemplo" y recorre esas pantallas. No debe quedar texto en inglés. Corre `npm test`.
- [x] **Paso 6:** commit `feat: interfaz en español (panel, OT, clientes)`.

### Tarea 3.2: Inventario, POS, ventas, OC, agenda, reportes, configuración y seguimiento

**Archivos:** `public/app.js` (resto de secciones), `public/track.html`, `public/track.js`

- [x] **Paso 1:** traduce las secciones restantes. Botones de pago: "Efectivo", "Tarjeta", "Transferencia", "Guardar impaga", "Limpiar". Prompts: "Total $X — ¿efectivo recibido?", "Vuelto: $X", "Referencia / últimos 4 dígitos (opcional)". Motivos de ajuste de stock: `['Recibido', 'Dañado', 'Devuelto al proveedor (RMA)', 'Perdido', 'Corrección']`.
- [x] **Paso 2:** `track.html`/`track.js`: `lang="es-CL"`, textos con "usted" ("Fecha estimada de entrega", "Presupuesto", "Novedades del técnico").
- [x] **Paso 3:** la API key de MCP (`prompt('Name this key…')`) → "Nombre de la llave (p. ej. "Claude", "ChatGPT", "Zapier")". Mantén las instrucciones de conexión, traducidas.
- [x] **Paso 4:** busca restos con `grep -nE "'(New|Save|Cancel|Edit|Delete|Add|Search|Customer|Ticket|Invoice|Total|Price|Stock|Settings|Loading|Done)\b|>(New|Save|Cancel|Edit|Add|Search)\b" public/*.js public/*.html`. Revisa cada coincidencia.
- [x] **Paso 5:** verificación manual de todas las pantallas (incluida una venta en el POS y la impresión). `npm test` PASS.
- [x] **Paso 6:** commit `feat: interfaz en español (inventario, POS, ventas, configuración, seguimiento)`.

---

## Fase 4 — Proveedor configurable (reemplaza Parts4Cells)

### Tarea 4.1: Proveedor de búsqueda configurable

**Archivos:**
- Modificar: `src/services.js` (`DEFAULT_SETTINGS`, `FIXED_SETTINGS`, `getSettings`, `updateSettings`, `defaultSupplier` línea 810, `partsOrderList` línea 811), `src/mcp.js:112-113`, `public/app.js` (líneas ~186-188, 482-486, 521-522, 652-665 y pestaña de configuración ~805-809)
- Test: `test/app.test.js:165-180` (se reemplaza)

**Interfaces:**
- Produce: settings `supplier_search_enabled: false`, `supplier_search_name: ''`, `supplier_search_url: ''`. Las filas de `partsOrderList()` llevan `supplier_url` (en vez de `parts4cells_url`) solo cuando la búsqueda está habilitada y hay URL.

- [x] **Paso 1:** reemplaza el test "Parts4Cells integration is always on…" por `t.test('proveedor de búsqueda configurable', ...)`:
```js
let st = (await call('GET', '/api/settings')).body;
assert.equal(st.supplier_search_enabled, false);
assert.equal(st.p4c_enabled, undefined);
assert.equal((await call('PUT', '/api/settings', { supplier_search_url: 'http://x.cl/?q={query}' })).status, 400);
assert.equal((await call('PUT', '/api/settings', { supplier_search_url: 'https://x.cl/buscar' })).status, 400); // falta {query}
await call('PUT', '/api/settings', { supplier_search_enabled: true, supplier_search_name: 'Repuestos Chile', supplier_search_url: 'https://x.cl/?q={query}' });
const list = (await call('GET', '/api/parts-order-list')).body;
assert.ok(list.every((r) => r.supplier_url.startsWith('https://x.cl/?q=')));
```
- [x] **Paso 2:** `npm test`. Esperado: FAIL.
- [x] **Paso 3:** elimina `p4c_enabled`, `p4c_search_url` y `p4c_account_email` de `DEFAULT_SETTINGS`; deja `FIXED_SETTINGS = []` (o elimínalo junto con sus usos). Valida en `updateSettings`: si `supplier_search_url` no está vacía, debe empezar con `https://` y contener `{query}`; si no, error 400 "La URL de búsqueda debe empezar con https:// e incluir {query}". `defaultSupplier()` devuelve `s.supplier_search_enabled ? s.supplier_search_name : ''`.
- [x] **Paso 4:** frontend: todo `S.p4c_enabled` → `S.supplier_search_enabled`; "Find on Parts4Cells ↗" → `` `Buscar en ${esc(S.supplier_search_name || 'proveedor')} ↗` ``. La pestaña de configuración "Parts4Cells" pasa a "Proveedor", con los 3 campos. Clase CSS `p4c` → `supplier` (y en `app.css`). CSV de reposición: columna `enlace_proveedor`.
- [x] **Paso 5:** MCP `parts_reorder_list`: título "Lista de reposición" y descripción sin mencionar Parts4Cells.
- [x] **Paso 6:** `grep -rni "parts4cells\|p4c" src public test` debe devolver solo líneas que tú decidiste conservar (idealmente ninguna). `npm test` PASS.
- [x] **Paso 7:** commit `feat: proveedor de repuestos configurable, sin proveedor fijo`.

Verificación de la tarea 4.1: 18 pruebas aprobadas en Node y 18 contra Wrangler local. En Chrome se verificaron la configuración, la descarga del CSV y el formato de $1.000, $15.210 y $1.234.567 en la interfaz y el seguimiento público.

---

## Fase 5 — RUT, boleta y factura

### Tarea 5.1: Módulo RUT y RUT de clientes y del taller

**Archivos:**
- Crear: `src/rut.js`
- Modificar: `src/db.js` (migración nueva al final), `src/services.js` (`saveCustomer`, `searchCustomers`, `DEFAULT_SETTINGS`, `updateSettings`), `public/app.js` (formulario/ficha de cliente, configuración de tienda)
- Test: `test/app.test.js`

**Interfaces:**
- Produce, en `src/rut.js`:
  - `cleanRut(s: string) -> string`: quita puntos, espacios y guion, pasa `k` a `K` y devuelve `'NNNNNNNN-D'`, o `''` si viene vacío.
  - `isValidRut(s: string) -> boolean`: dígito verificador módulo 11 (pesos 2..7 desde la derecha; `11 - r`, donde 11→`0` y 10→`K`); el cuerpo tiene entre 1 y 8 dígitos.
  - `formatRut(s: string) -> string`: `'12.345.678-5'`.
- Produce settings: `store_rut: ''`, `store_legal_name: ''` (razón social), `store_giro: ''`.
- Migración nueva (al final de `MIGRATIONS`):
```sql
ALTER TABLE customers ADD COLUMN rut TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN giro TEXT NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN doc_type TEXT NOT NULL DEFAULT 'boleta';
ALTER TABLE invoices ADD COLUMN folio TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_customers_rut ON customers(rut);
```

- [x] **Paso 1: tests que fallan** (`test('chile: rut', ...)`):
```js
const { cleanRut, isValidRut, formatRut } = require('../src/rut');
assert.equal(cleanRut('11.111.111-1'), '11111111-1');
assert.equal(cleanRut(' 1.000.005-k '), '1000005-K');
assert.equal(cleanRut('111111111'), '11111111-1');
assert.equal(isValidRut('11.111.111-1'), true);
assert.equal(isValidRut('76.086.428-5'), true);
assert.equal(isValidRut('12.345.678-5'), true);
assert.equal(isValidRut('1.000.005-K'), true);
assert.equal(isValidRut('11.111.111-2'), false);
assert.equal(isValidRut('abc'), false);
assert.equal(formatRut('123456785'), '12.345.678-5');
// por API
assert.equal((await call('POST', '/api/customers', { first_name: 'Malo', rut: '11.111.111-2' })).status, 400);
const c = (await call('POST', '/api/customers', { first_name: 'Empresa', rut: '76.086.428-5', giro: 'Comercio' })).body;
assert.equal(c.rut, '76086428-5');
assert.ok((await call('GET', '/api/customers?q=76086428')).body.some((x) => x.id === c.id));
assert.equal((await call('PUT', '/api/settings', { store_rut: '11.111.111-2' })).status, 400);
```
- [x] **Paso 2:** `npm test`. Esperado: FAIL.
- [x] **Paso 3:** implementa `src/rut.js`, la migración, la validación en `saveCustomer` (RUT opcional; si viene, debe ser válido y se guarda limpio; error "RUT inválido") y en `updateSettings` (`store_rut`). `searchCustomers` también busca por `rut`, comparando sin puntos.
- [x] **Paso 4:** frontend: campos RUT y Giro en el formulario de cliente. El RUT se muestra con `formatRut` (copia local de una línea en `app.js`). En Configuración → Tienda: Razón social, RUT y Giro.
- [x] **Paso 5:** `npm test` PASS. Commit `feat: RUT validado para clientes y taller`.

### Tarea 5.2: Tipo de documento, folio e impresión

**Archivos:**
- Modificar: `src/services.js` (`createInvoice`, `getInvoice`, `listInvoices`), `src/api.js` (ruta de folio), `src/mcp.js` (`create_invoice`, `create_customer`), `public/app.js` (POS: selector boleta/factura; `pageInvoice`/`docHead`: impresión; lista de ventas: columna Tipo/Folio)
- Test: `test/app.test.js`

**Interfaces:**
- Consume: `isValidRut`, `formatRut` (5.1); `netPrice` (1.1).
- Produce: `createInvoice({ ..., doc_type = 'boleta', folio = '' })`; `setInvoiceFolio(id, folio) -> invoice`; ruta `POST /invoices/:id/folio` (rol `manager`). `getInvoice()` agrega dos campos calculados (no se guardan): `exempt` (líneas no afectas menos su parte prorrateada del descuento, la misma regla de `calcTotals`) y `net = total - tax`. La Fase 8 reutiliza esta regla.

- [x] **Paso 1: tests que fallan** (`test('chile: boleta y factura', ...)`):
```js
const sin = (await call('POST', '/api/customers', { first_name: 'SinRut' })).body;
let r = await call('POST', '/api/invoices', { doc_type: 'factura', customer_id: sin.id, lines: [{ description: 'X', unit_price: 11900 }] });
assert.equal(r.status, 400);
assert.equal((await call('POST', '/api/invoices', { doc_type: 'nota', lines: [{ description: 'X', unit_price: 1000 }] })).status, 400);
const emp = (await call('POST', '/api/customers', { first_name: 'Emp', rut: '76.086.428-5', giro: 'Comercio' })).body;
const f = (await call('POST', '/api/invoices', { doc_type: 'factura', customer_id: emp.id, lines: [{ description: 'X', unit_price: 11900 }] })).body;
assert.equal(f.doc_type, 'factura');
const b = (await call('POST', '/api/invoices', { lines: [{ description: 'Y', unit_price: 5990 }] })).body;
assert.equal(b.doc_type, 'boleta');
assert.equal((await call('POST', `/api/invoices/${f.id}/folio`, { folio: '1234' })).body.folio, '1234');
```
- [x] **Paso 2:** `npm test`. Esperado: FAIL.
- [x] **Paso 3:** en `createInvoice`, `doc_type` debe estar en `['boleta', 'factura']`; si no, error 400 "Tipo de documento debe ser boleta o factura". Una factura exige un cliente con RUT válido y giro no vacío; si no, error 400 "Para emitir factura el cliente necesita RUT y giro". `folio`: string recortado, de 20 caracteres como máximo. Una venta desde OT acepta `doc_type` igual que una venta directa. El MCP `create_invoice` acepta `doc_type` y `folio`; `create_customer` acepta `rut` y `giro`.
- [x] **Paso 4:** impresión (`pageInvoice`): encabezado con razón social, RUT formateado, giro, dirección y teléfono del taller.
  - **Boleta:** líneas a precio bruto, Total y la línea "IVA incluido en esta compra: $X".
  - **Factura:** datos del cliente (razón social/nombre, RUT, giro, dirección) y líneas a precio unitario neto (`netPrice`). Totales: Neto afecto (`total - tax - exempt`, para que cuadre al peso), Exento (`exempt`), IVA 19% y Total.
  - Pie fijo en ambos: **"Comprobante interno. El documento tributario electrónico se emite en el SII."** Muestra "Folio SII: N" si existe, y un botón "Registrar folio SII" para encargados.
- [x] **Paso 5:** POS: selector Boleta/Factura. Si eliges factura sin un cliente con RUT, muestra el error del servidor tal cual.
- [x] **Paso 6:** `npm test` PASS. Commit `feat: boleta/factura con folio SII manual`.

Verificación de la fase 5: 20 pruebas aprobadas en Node y 20 contra Wrangler local. En Chrome se comprobó el RUT, la emisión interna en POS y desde OT, el folio manual y el contenido de ambos comprobantes. La tasa de IVA se registra al crear cada venta para conservar el desglose al reimprimir.

---

## Fase 6 — Gastos e IVA crédito

### Tarea 6.1: Registro de gastos

**Archivos:**
- Crear: `src/finance.js`
- Modificar: `src/db.js` (migración nueva), `src/services.js` (`DEFAULT_SETTINGS.expense_categories`), `src/api.js`
- Test: `test/app.test.js`

**Interfaces:**
- Consume: `addIva`, `splitGross` (1.1); `isValidRut`, `cleanRut` (5.1); `tx`, `all`, `get`, `run` de `src/db.js`; `AppError`, `audit`, `getSettings` de `src/services.js` (requiérelos dentro de las funciones si hay dependencia circular).
- Produce, en `src/finance.js`: `listExpenses({ from, to, category, q, limit }) -> Expense[]`, `getExpense(id) -> Expense`, `saveExpense(data, actor, id?) -> Expense`, `deleteExpense(id, actor) -> { ok: true }`, `EXPENSE_DOC_TYPES = ['factura', 'factura_exenta', 'boleta', 'sin_documento', 'otro']`.
- Rutas (rol `manager`): `GET /expenses`, `GET /expenses/:id`, `POST /expenses`, `PUT /expenses/:id`, `DELETE /expenses/:id`.
- Migración nueva:
```sql
CREATE TABLE expenses (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Otros', description TEXT NOT NULL DEFAULT '',
  supplier_name TEXT NOT NULL DEFAULT '', supplier_rut TEXT NOT NULL DEFAULT '', doc_type TEXT NOT NULL DEFAULT 'factura',
  folio TEXT NOT NULL DEFAULT '', net REAL NOT NULL DEFAULT 0, iva REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  iva_credit INTEGER NOT NULL DEFAULT 0, deductible INTEGER NOT NULL DEFAULT 1, is_inventory INTEGER NOT NULL DEFAULT 0,
  po_id INTEGER REFERENCES purchase_orders(id), payment_method TEXT NOT NULL DEFAULT '', user_id INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX idx_expenses_date ON expenses(date);
```
- `expense_categories` por defecto: `['Arriendo', 'Servicios básicos', 'Internet y telefonía', 'Repuestos e insumos (inventario)', 'Herramientas y equipos', 'Publicidad', 'Transporte y envíos', 'Contador y asesorías', 'Comisiones bancarias y POS', 'Mantención del local', 'Software y suscripciones', 'Otros']`.

Reglas de normalización (`saveExpense`):

| `doc_type` | Entrada | Resultado |
|---|---|---|
| `factura` | `net` (o `total`, del que se saca el neto con `splitGross`); `iva` opcional | `iva = data.iva ?? addIva(net).iva`; `total = net + iva`; `iva_credit` por defecto 1 (el cliente puede mandar 0 si el gasto no es del giro) |
| `factura_exenta` | `total` o `net` | `net = total`, `iva = 0`, `iva_credit = 0` |
| `boleta`, `otro` | `total` | `net = total`, `iva = 0`, `iva_credit = 0` |
| `sin_documento` | `total` | igual que boleta, y `deductible` por defecto 0 |

Además: `date` es obligatoria (`YYYY-MM-DD`); `supplier_rut`, si viene, debe ser válido y se guarda limpio; los montos deben ser > 0; todo se redondea con `money`. Las escrituras van en `tx()` con `audit()`.

- [x] **Paso 1: tests que fallan** (`test('chile: gastos', ...)`):
```js
let e = (await call('POST', '/api/expenses', { date: '2026-10-05', category: 'Arriendo', doc_type: 'factura', net: 500000 })).body;
assert.deepEqual([e.net, e.iva, e.total, e.iva_credit], [500000, 95000, 595000, 1]);
e = (await call('POST', '/api/expenses', { date: '2026-10-06', doc_type: 'factura', total: 11900 })).body;
assert.deepEqual([e.net, e.iva], [10000, 1900]);
e = (await call('POST', '/api/expenses', { date: '2026-10-07', doc_type: 'boleta', total: 8990 })).body;
assert.deepEqual([e.net, e.iva, e.iva_credit, e.deductible], [8990, 0, 0, 1]);
e = (await call('POST', '/api/expenses', { date: '2026-10-08', doc_type: 'sin_documento', total: 3000 })).body;
assert.equal(e.deductible, 0);
assert.equal((await call('POST', '/api/expenses', { doc_type: 'boleta', total: 1000 })).status, 400); // sin fecha
assert.equal((await call('POST', '/api/expenses', { date: '2026-10-09', doc_type: 'boleta', total: 1000, supplier_rut: '1-1' })).status, 400);
assert.ok((await call('GET', '/api/expenses?from=2026-10-01&to=2026-10-31')).body.length >= 4);
```
- [x] **Paso 2:** `npm test`. Esperado: FAIL.
- [x] **Paso 3:** implementa la migración, `src/finance.js` y las rutas en `src/api.js` siguiendo el patrón `add(method, path, role, handler)`, con los ids de ruta por sobre el body (regla 5 de `AGENTS.md`).
- [x] **Paso 4:** `npm test` PASS. Commit `feat: registro de gastos con IVA crédito`.

### Tarea 6.2: Factura del proveedor al recibir una OC

**Archivos:**
- Modificar: `src/services.js:785` (`receivePO`), `src/api.js:104`, `public/app.js` (modal de recepción de OC)
- Test: `test/app.test.js`

**Interfaces:**
- Produce: `receivePO({ po_id, lines, supplier_invoice }, actor)`, con `supplier_invoice = { folio, date, net, iva? }` opcional. Si viene, crea en la misma `tx()` un gasto `doc_type: 'factura'`, `is_inventory: 1`, `po_id`, `supplier_name: po.supplier` y `category: 'Repuestos e insumos (inventario)'`.

- [x] **Paso 1: test que falla:** crea una OC, recíbela con `supplier_invoice: { folio: '99', date: '2026-10-10', net: 100000 }` y verifica que `GET /api/expenses?from=2026-10-10&to=2026-10-10` incluya un gasto con `po_id` de esa OC, `is_inventory: 1` e `iva: 19000`.
- [x] **Paso 2:** `npm test`. FAIL.
- [x] **Paso 3:** implementa la recepción reutilizando `saveExpense`. Que no sea llamada en `tx()` anidada si el driver no lo soporta: revisa cómo `tx` maneja el anidamiento en `src/drivers/*.js` y, si no lo soporta, extrae una función interna `insertExpense()` sin `tx`.
- [x] **Paso 4:** en el modal de recepción, una sección opcional "Factura del proveedor" con folio, fecha y neto. Bajo el neto, el IVA calculado.
- [x] **Paso 5:** `npm test` PASS. Commit `feat: registrar factura de proveedor al recibir OC`.

### Tarea 6.3: Pantalla de gastos

**Archivos:**
- Crear: `public/finanzas.js` (cargado **antes** de `app.js` en `public/index.html`; usa los helpers globales de `app.js` solo dentro de funciones)
- Modificar: `public/index.html`, `public/app.js` (`NAV`, `ROUTES`, permisos de `route()`), `public/_headers` (solo si hace falta para el nuevo archivo)

**Interfaces:**
- Produce: `pageGastos(el)` en `public/finanzas.js`, ruta `#/gastos` (rol `manager`) con pestañas `?tab=gastos|honorarios|sueldos`. La Fase 7 llena las otras dos pestañas.

- [x] **Paso 1:** lista de gastos del mes (selector `<input type="month">`) con columnas Fecha, Categoría, Proveedor, Documento, Neto, IVA, Total y "IVA crédito" (sí/no). Totales al pie. Botón "+ Registrar gasto" que abre un modal: los campos cambian según `doc_type` (factura pide neto y muestra el IVA calculado; los demás piden total). Categorías por `<datalist>` desde `S.expense_categories`. Editar y eliminar (con `confirm`).
- [x] **Paso 2:** botón "Exportar CSV" del mes (generado en el cliente, como el CSV de reposición existente).
- [x] **Paso 3:** verificación manual en `npm start`. La consola del navegador no debe mostrar errores de CSP. `npm test` PASS.
- [x] **Paso 4:** commit `feat: pantalla de gastos`.

Verificación de la fase 6: 22 pruebas aprobadas en Node y 22 contra Wrangler local. En Chrome se comprobó el registro, edición y eliminación de gastos, los montos del mes, el CSV, la recepción de una orden de compra con factura y el acceso por rol. La consola quedó sin errores.

---

## Fase 7 — Honorarios y sueldos

### Tarea 7.1: Honorarios con retención

**Archivos:**
- Modificar: `src/db.js` (migración nueva con **ambas** tablas, honorarios y sueldos), `src/finance.js`, `src/services.js` (`DEFAULT_SETTINGS.honorarios_retention_rate: 15.25`, validación ≥ 0), `src/api.js`, `public/finanzas.js` (pestaña Honorarios)
- Test: `test/app.test.js`

**Interfaces:**
- Produce: `listHonorarios({ from, to })`, `saveHonorario(data, actor, id?)`, `deleteHonorario(id, actor)`. Rutas `GET/POST /honorarios`, `PUT/DELETE /honorarios/:id` (rol `manager`). `retention_rate` por defecto: `settings.honorarios_retention_rate`. `retention = money(gross * rate / 100)` y `net_paid = gross - retention`. Ambos se **guardan** en la fila.
- Migración nueva:
```sql
CREATE TABLE honorarios (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, provider_name TEXT NOT NULL, provider_rut TEXT NOT NULL DEFAULT '',
  folio TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', gross REAL NOT NULL, retention_rate REAL NOT NULL,
  retention REAL NOT NULL, net_paid REAL NOT NULL, user_id INTEGER REFERENCES users(id), created_by INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX idx_honorarios_date ON honorarios(date);
CREATE TABLE payroll (
  id INTEGER PRIMARY KEY, period TEXT NOT NULL, employee_name TEXT NOT NULL, employee_rut TEXT NOT NULL DEFAULT '',
  contract_type TEXT NOT NULL DEFAULT 'indefinido', mode TEXT NOT NULL DEFAULT 'simple', gross_salary REAL NOT NULL DEFAULT 0,
  non_taxable REAL NOT NULL DEFAULT 0, employer_cost REAL NOT NULL, impuesto_unico REAL NOT NULL DEFAULT 0,
  breakdown TEXT NOT NULL DEFAULT '{}', notes TEXT NOT NULL DEFAULT '', created_by INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX idx_payroll_period ON payroll(period);
```

- [x] **Paso 1: tests que fallan** (`test('chile: honorarios', ...)`):
```js
const h = (await call('POST', '/api/honorarios', { date: '2026-10-15', provider_name: 'Técnico externo', provider_rut: '11.111.111-1', gross: 100000 })).body;
assert.deepEqual([h.retention_rate, h.retention, h.net_paid], [15.25, 15250, 84750]);
// cambiar tasa no altera honorarios guardados (Foco de revisión 5)
await call('PUT', '/api/settings', { honorarios_retention_rate: 16 });
const again = (await call('GET', '/api/honorarios?from=2026-10-15&to=2026-10-15')).body.find((x) => x.id === h.id);
assert.equal(again.retention, 15250);
await call('PUT', '/api/settings', { honorarios_retention_rate: 15.25 });
```
- [x] **Paso 2:** `npm test`. FAIL.
- [x] **Paso 3:** implementa la migración, las funciones, las rutas y la pestaña "Honorarios" en `pageGastos` (lista del mes, modal de alta con vista previa de retención y líquido, totales y CSV).
- [x] **Paso 4:** `npm test` PASS. Commit `feat: boletas de honorarios con retención`.

### Tarea 7.2: Sueldos simple y avanzado

**Archivos:**
- Modificar: `src/chile.js`, `src/finance.js`, `src/services.js` (`DEFAULT_SETTINGS.payroll_rates` con los valores de la tabla "Valores chilenos por defecto"; validación: objeto con números ≥ 0), `src/api.js`, `public/finanzas.js` (pestaña Sueldos, visible solo para `admin`)
- Test: `test/app.test.js`

**Interfaces:**
- Produce, en `src/chile.js`: `payrollEmployerCost({ gross_salary, non_taxable = 0, contract_type }, rates) -> { base_afp, base_cesantia, cesantia_empleador, sis, aporte_empleador, mutual, total_aportes, employer_cost }`:
```
tope_afp = round(rates.tope_imponible_uf * rates.uf_value) ; tope_ces = round(rates.tope_cesantia_uf * rates.uf_value)
base_afp = min(gross, tope_afp) ; base_cesantia = min(gross, tope_ces)
cesantia_empleador = round(base_cesantia * (contract_type === 'plazo_fijo' ? rates.cesantia_plazo_fijo : rates.cesantia_indefinido) / 100)
sis = round(base_afp * rates.sis / 100) ; aporte_empleador = round(base_afp * rates.aporte_empleador_pension / 100)
mutual = round(base_afp * (rates.mutual_basica + rates.mutual_adicional) / 100)
total_aportes = cesantia_empleador + sis + aporte_empleador + mutual
employer_cost = gross + non_taxable + total_aportes
```
- Produce, en `src/finance.js`: `listPayroll({ period })`, `savePayroll(data, actor, id?)`, `deletePayroll(id, actor)` y `previewPayroll(data) -> breakdown`. Modo `simple`: exige `employer_cost > 0` y no calcula nada. Modo `avanzado`: exige `gross_salary > 0` y `contract_type ∈ ['indefinido', 'plazo_fijo']`, calcula con los `payroll_rates` vigentes y guarda el resultado completo en `breakdown` (JSON, con `rates` incluido) y en `employer_cost`. `impuesto_unico` (retenido al trabajador, va al F29) se ingresa a mano en ambos modos. `period` con formato `YYYY-MM`.
- Rutas (rol `admin`): `GET /payroll?period=`, `POST /payroll`, `PUT/DELETE /payroll/:id`, `POST /payroll/preview`.

- [x] **Paso 1: tests que fallan** (`test('chile: sueldos', ...)`):
```js
const { payrollEmployerCost } = require('../src/chile');
const rates = { uf_value: 40000, tope_imponible_uf: 90, tope_cesantia_uf: 135.2, cesantia_indefinido: 2.4, cesantia_plazo_fijo: 3, sis: 0, aporte_empleador_pension: 3.5, mutual_basica: 0.93, mutual_adicional: 0 };
let p = payrollEmployerCost({ gross_salary: 1000000, non_taxable: 50000, contract_type: 'indefinido' }, rates);
assert.deepEqual([p.cesantia_empleador, p.aporte_empleador, p.mutual, p.employer_cost], [24000, 35000, 9300, 1118300]);
p = payrollEmployerCost({ gross_salary: 5000000, contract_type: 'indefinido' }, rates); // tope 90 UF = 3.600.000
assert.deepEqual([p.base_afp, p.cesantia_empleador, p.aporte_empleador, p.mutual, p.employer_cost], [3600000, 120000, 126000, 33480, 5279480]);
p = payrollEmployerCost({ gross_salary: 1000000, contract_type: 'plazo_fijo' }, rates);
assert.equal(p.cesantia_empleador, 30000);
// API
const s1 = (await call('POST', '/api/payroll', { period: '2026-10', employee_name: 'Ana', mode: 'simple', employer_cost: 900000 })).body;
assert.equal(s1.employer_cost, 900000);
assert.equal((await call('POST', '/api/payroll', { period: '2026-10', employee_name: 'X', mode: 'simple' })).status, 400);
const s2 = (await call('POST', '/api/payroll', { period: '2026-10', employee_name: 'Luis', mode: 'avanzado', gross_salary: 1000000, contract_type: 'indefinido', impuesto_unico: 0 })).body;
assert.ok(s2.employer_cost > 1000000);
assert.equal((await call('POST', '/api/payroll', { period: '2026-13', employee_name: 'Y', mode: 'simple', employer_cost: 1 })).status, 400);
```
- [x] **Paso 2:** `npm test`. FAIL.
- [x] **Paso 3:** implementa. En la pestaña Sueldos: selector de modo; en avanzado, una vista previa en vivo (`POST /payroll/preview`) con cada aporte y el aviso "Valores referenciales: confírmalos con tu contador". El modo avanzado **no** genera liquidaciones (descuentos AFP o salud del trabajador): dilo en una nota bajo el formulario.
- [x] **Paso 4:** Configuración → nueva pestaña "Tributario" (admin) con la retención de honorarios y los `payroll_rates`, y la nota "Valores revisados el 2026-11-17". La Tarea 8.3 agrega a esta pestaña régimen, PPM, IDPC y remanente inicial.
- [x] **Paso 5:** `npm test` PASS. Commit `feat: sueldos (costo total y cálculo de aportes del empleador)`.

Verificación de la fase 7: 24 pruebas aprobadas en Node y 24 contra Wrangler local. En Chrome se comprobaron la vista previa y el CSV de honorarios, ambos modos de sueldos, el desglose por contrato, la configuración tributaria y el acceso por rol. Cambiar las tasas conserva las retenciones y los desgloses guardados.

---

## Fase 8 — Panel tributario: F29, PPM y renta

### Tarea 8.1: Cálculo mensual (F29 estimado)

**Archivos:**
- Modificar: `src/finance.js`, `src/services.js` (`DEFAULT_SETTINGS`: `tax_regime: '14D3'`, `ppm_rate: 0.25`, `idpc_rate: 12.5`, `iva_remanente_inicial: 0`, `tax_start_period: ''`; validar `tax_regime ∈ ['14D3', '14D8', '14A']` y `tax_start_period` vacío o `YYYY-MM`), `src/api.js`
- Test: `test/app.test.js`

**Interfaces:**
- Consume: `localDay` de `src/services.js` (los meses de las ventas se cuentan en la zona horaria del taller; si no está exportado, expórtalo).
- Produce: `taxMonth(period: 'YYYY-MM') -> {`
  `period, ventas: { boletas: {count, total, net, iva}, facturas: {count, total, net, iva}, exento }, anuladas,`
  `iva_debito, compras: { count, net, iva }, iva_credito, remanente_anterior, iva_a_pagar, remanente_siguiente,`
  `ppm_base, ppm_rate, ppm, retencion_honorarios, impuesto_unico, total_f29,`
  `resultado: { ingresos_netos, costo_ventas, gastos, sueldos, honorarios, utilidad }, disclaimer }`
- Ruta `GET /tax/month?period=YYYY-MM` (rol `manager`). Sin `period`: el mes local actual.

Reglas:
- Ventas: facturas y boletas con `status <> 'void'` cuyo `localDay(created_at)` cae en el mes. `iva` = `tax`, `net` = `total - tax`. `exento` = Σ `exempt`, calculado con la misma regla de `getInvoice` (Tarea 5.2). `anuladas` = cantidad de ventas `void` del mes.
- `iva_credito` = Σ `iva` de los gastos del mes con `iva_credit = 1` (incluye `is_inventory`).
- Remanente: recorre los meses desde `tax_start_period` (o desde el primer mes con ventas o gastos) hasta el mes anterior, partiendo de `iva_remanente_inicial`. En cada mes: `saldo = debito - credito - rem`; si `saldo < 0`, entonces `rem_sig = -saldo` y `pagar = 0`; si no, `rem_sig = 0` y `pagar = saldo`. Sin reajuste por UTM: nota en la UI.
- `ppm_base` = ingresos netos del mes (Σ `total - tax`); `ppm = money(ppm_base * ppm_rate / 100)` con la tasa vigente; devuelve `ppm_rate` usada.
- `retencion_honorarios` = Σ `retention` de los honorarios del mes. `impuesto_unico` = Σ de `payroll.impuesto_unico` del `period`.
- `total_f29 = iva_a_pagar + ppm + retencion_honorarios + impuesto_unico`.
- `resultado.costo_ventas` = Σ `qty * unit_cost` de las líneas de las ventas no anuladas del mes. `gastos` = Σ, en gastos con `deductible = 1` e `is_inventory = 0`, de `(iva_credit ? net : total)`. `sueldos` = Σ `employer_cost`. `honorarios` = Σ `gross`. `utilidad = ingresos_netos - costo_ventas - gastos - sueldos - honorarios`.

- [x] **Paso 1: tests que fallan** (`test('chile: f29 mensual', ...)`). Las ventas siempre se crean "hoy", así que se miden **diferencias** en el mes actual; el remanente se prueba con gastos en 2001, un año sin otros datos:
```js
const before = (await call('GET', '/api/tax/month')).body; // sin period = mes local del taller
const per = before.period;
const v = (await call('POST', '/api/invoices', { lines: [{ description: 'Pantalla', unit_price: 119000, taxable: 1 }] })).body;
await call('POST', '/api/expenses', { date: `${per}-01`, doc_type: 'factura', net: 10000 });
let after = (await call('GET', `/api/tax/month?period=${per}`)).body;
assert.equal(after.iva_debito - before.iva_debito, 19000);
assert.equal(after.iva_credito - before.iva_credito, 1900);
assert.equal(after.ppm_base - before.ppm_base, 100000);
// venta anulada sale del F29 (Foco de revisión 2)
await call('POST', `/api/invoices/${v.id}/void`, {}); // usa la ruta real de voidInvoice en src/api.js
after = (await call('GET', `/api/tax/month?period=${per}`)).body;
assert.equal(after.iva_debito - before.iva_debito, 0);
// remanente se arrastra (Foco de revisión 3)
await call('POST', '/api/expenses', { date: '2001-01-10', doc_type: 'factura', net: 10000 });
const feb = (await call('GET', '/api/tax/month?period=2001-02')).body;
assert.equal(feb.remanente_anterior, 1900);
assert.equal(feb.iva_a_pagar, 0);
assert.equal(feb.remanente_siguiente, 1900);
```
- [x] **Paso 2:** `npm test`. FAIL.
- [x] **Paso 3:** implementa `taxMonth` y la ruta.
- [x] **Paso 4:** `npm test` PASS. Commit `feat: estimación mensual F29 (IVA, PPM, retenciones)`.

### Tarea 8.2: Estimación anual de renta

**Archivos:** `src/finance.js`, `src/api.js`, `test/app.test.js`

**Interfaces:**
- Produce: `taxYear(year: number) -> { year, regime, meses: taxMonth[12], ingresos_netos, costo_ventas, gastos, sueldos, honorarios, renta_liquida_estimada, idpc_rate, idpc, ppm_acumulado, saldo_estimado, nota_regimen, disclaimer }`. Ruta `GET /tax/year?year=YYYY` (rol `manager`).
- Reglas: los totales son la suma de los 12 `taxMonth(...).resultado` y `ppm`. `renta_liquida_estimada = ingresos_netos - costo_ventas - gastos - sueldos - honorarios`. `idpc = regime === '14D8' ? 0 : money(max(0, renta) * idpc_rate / 100)`. `saldo_estimado = idpc - ppm_acumulado`: positivo es "a pagar en abril (F22)" y negativo, "posible devolución".
- `nota_regimen` por régimen:
  - `14D8`: "En Pro Pyme Transparente la renta se atribuye a los dueños y tributa en su Global Complementario. Los PPM se imputan en la declaración de los dueños."
  - `14D3`: "Tasa Pro Pyme 12,5% transitoria (2025–2027). Confírmala para el año que declaras."
  - `14A`: "Régimen General, tasa 27%."

- [x] **Paso 1: test que falla:** con gastos de 2001 de la tarea anterior y `PUT /api/settings { tax_regime: '14D3', idpc_rate: 12.5, ppm_rate: 0.25 }`, `GET /api/tax/year?year=2001` devuelve `meses.length === 12`, `ingresos_netos === 0`, `gastos === 10000`, `renta_liquida_estimada === -10000`, `idpc === 0`. Con `tax_regime: '14D8'`, `nota_regimen` contiene "Global Complementario". Restaura `14D3` al final.
- [x] **Paso 2:** `npm test`. FAIL. **Paso 3:** implementa. **Paso 4:** PASS. **Paso 5:** commit `feat: estimación anual de impuesto a la renta`.

### Tarea 8.3: Pantalla "Impuestos" y herramienta MCP

**Archivos:** `public/finanzas.js` (`pageImpuestos`), `public/app.js` (`NAV`: "Impuestos", rol `manager`; `ROUTES` `#/impuestos`), `src/mcp.js`, `test/app.test.js`

- [x] **Paso 1:** la pantalla tiene:
  - Un banner fijo con `DISCLAIMER`.
  - Un selector de mes.
  - La tarjeta **"F29 estimado"** con: IVA débito (boletas y facturas por separado), IVA crédito, remanente anterior, IVA a pagar, PPM (con la tasa), retención de honorarios, impuesto único y **Total estimado**. Abajo, una nota según los [plazos del SII](https://www.sii.cl/preguntas_frecuentes/impuestos_mensuales/001_130_1060.htm) "Plazo general el día 12 del mes siguiente, extensión al día 20 con declaración y pago por internet cuando corresponda, y plazo hasta el día 28 para declaraciones sin pago por internet. Remanente sin reajuste UTM."
  - La tarjeta **"Resultado del mes"**: ingresos netos, costo de ventas, gastos, sueldos, honorarios y utilidad.
  - El aviso "Si anulaste una factura ya emitida en el SII, debes emitir una nota de crédito en el SII", visible cuando `anuladas > 0`.
  - En Configuración → Tributario: régimen, `ppm_rate`, `idpc_rate`, `iva_remanente_inicial` y `tax_start_period`. Al elegir un régimen, la UI propone los valores de `REGIME_DEFAULTS` (editables).
  - Un selector de año con la tabla de 12 meses, la tarjeta de renta anual con `nota_regimen` y un "Exportar CSV".
- [x] **Paso 2:** MCP: herramienta `tax_summary` (solo lectura, misma forma de `annotations` que `shop_report`) con argumentos opcionales `period` (YYYY-MM) o `year`. Devuelve `taxMonth` o `taxYear`. Descripción: "Resumen tributario estimado (IVA F29, PPM, retenciones, renta). Estimación referencial, no reemplaza al contador." Test: en el test MCP existente, llama `tax_summary` con `{ period: '2001-02' }` y verifica que la respuesta contenga `remanente_anterior`.
- [x] **Paso 3:** en Reportes agrega "Ventas netas (sin IVA)" y un enlace a Impuestos.
- [x] **Paso 4:** verificación manual completa con datos de ejemplo. `npm test` PASS. Commit `feat: pantalla de impuestos y herramienta MCP tax_summary`.

Verificación de la fase 8: 26 pruebas aprobadas en Node y 26 contra Wrangler local. En Chrome se comprobaron el F29, el remanente entre meses, la estimación anual, el CSV, la configuración tributaria, el aviso de anulación y el acceso por rol. La consola quedó sin errores.

---

## Fase 9 — Datos de ejemplo y documentación

### Tarea 9.1: Datos de ejemplo de finanzas y documentación

**Archivos:** `src/seed.js`, `README.md`, `docs/PRODUCT.md`, `AGENTS.md`, `package.json` (`description`)

- [x] **Paso 1:** `seedDemo` agrega, para el mes actual y el anterior: 4 gastos (arriendo con factura, luz con boleta, insumos con factura de inventario, uno sin documento), 1 honorario y 2 sueldos (uno simple y otro avanzado). Verifica en `npm start` con "datos de ejemplo" que Impuestos muestre números coherentes.
- [x] **Paso 2:** reescribe `docs/PRODUCT.md` en español con lo que la app hace **hoy** (incluye boleta/factura sin SII, gastos, honorarios, sueldos e impuestos estimados) y quita las menciones a Parts4Cells y el texto de marketing que no aplique. Actualiza `Version described` y `Last checked against the code`.
- [x] **Paso 3:** `README.md` en español: qué es, cómo correrlo en local (`npm install`, `npm start`), cómo correr los tests y el aviso de que no se conecta al SII. Quita o cambia el botón "Deploy to Cloudflare" que apunta al repo original (la Fase 10 explica el despliegue).
- [x] **Paso 4:** revisa `AGENTS.md` (tabla Layout con los archivos nuevos: `src/chile.js`, `src/rut.js`, `src/finance.js`, `public/finanzas.js`).
- [x] **Paso 5:** `npm test` PASS. Commit `docs: documentación y datos de ejemplo para Chile`.

Verificación de la fase 9: 27 pruebas aprobadas en Node y 27 contra Wrangler local. Se comprobó la carga de ejemplo en ambos runtimes y, en Chrome, los registros y totales del mes actual y del anterior.

---

## Fase 10 — Verificación en Cloudflare

Hazla **después** de tener todo configurado en local. **Ojo:** los datos de una instalación local (`./data`) no se trasladan a Cloudflare (no hay herramienta de exportación completa). No cargues datos reales hasta decidir dónde vivirá la app.

### Tarea 10.1: Tests en el runtime de Cloudflare

- [x] **Paso 1:** levanta `npx wrangler dev --persist-to .wrangler-test` con almacenamiento nuevo y espera `Ready on http://localhost:8787`. Para repetir, usa una subcarpeta nueva de `.wrangler-test/`.
- [x] **Paso 2:** ejecuta `TEST_URL=http://localhost:8787 npm test` en Bash o `$env:TEST_URL='http://localhost:8787'; npm test` en PowerShell.
- [x] **Paso 3:** comprueba los recursos estáticos, la carga de datos de ejemplo y el flujo de configuración inicial con `SETUP_CODE`. Se corrigió el favicon del seguimiento público y se repitieron las pruebas.
- [x] **Paso 4:** agrega `.wrangler-test/` a `.gitignore` y registra los cambios en el commit `fix: compatibilidad Cloudflare`.

Verificación del 2026-11-18. Pasaron 27 pruebas en Node y 27 contra Wrangler local. El empaquetado con `npm run deploy -- --dry-run` terminó bien. En Chrome se comprobó el rechazo del código inicial incorrecto, el alta con el código válido, la carga de ejemplo, Impuestos y el seguimiento público.

### Tarea 10.2: Despliegue (lo hace el dueño, con guía)

- [ ] **Paso 1:** crea un repositorio en tu cuenta u organización de GitHub. Agrega su URL como remoto `taller` y publica ahí la rama `chile`. Reemplaza la URL de ejemplo por la de tu repositorio.

  ```bash
  git remote add taller https://github.com/TU-USUARIO/TU-REPO.git
  git push -u taller chile
  ```

- [ ] **Paso 2:** en la rama `chile`, instala las dependencias e inicia sesión en Wrangler. Verifica que Wrangler muestre la cuenta del taller y que `openrepairpos` sea el nombre del Worker que quieres publicar.

  ```bash
  npm ci
  npx wrangler login
  npx wrangler whoami
  ```

- [ ] **Paso 3:** publica el Worker con `SETUP_CODE` incluido desde el primer despliegue. Usa un código aleatorio y guárdalo en tu gestor de contraseñas. En PowerShell 7 puedes ingresarlo sin mostrarlo y cargarlo desde un archivo temporal que se elimina al terminar. [Secretos de Cloudflare Workers](https://developers.cloudflare.com/workers/configuration/secrets/)

  ```powershell
  $codigoInicial = Read-Host 'Código para configurar el taller' -MaskInput
  if ([string]::IsNullOrWhiteSpace($codigoInicial)) { throw 'Ingresa un código de configuración.' }
  $archivoSecreto = Join-Path ([IO.Path]::GetTempPath()) ("openrepairpos-$([guid]::NewGuid()).json")
  try {
    @{ SETUP_CODE = $codigoInicial } | ConvertTo-Json -Compress | Set-Content -LiteralPath $archivoSecreto -Encoding utf8NoBOM
    npm run deploy -- --secrets-file $archivoSecreto
    if ($LASTEXITCODE -ne 0) { throw 'Falló el despliegue.' }
  } finally {
    if (Test-Path -LiteralPath $archivoSecreto) { Remove-Item -LiteralPath $archivoSecreto }
    Remove-Variable codigoInicial
  }
  ```

  En la URL de Wrangler, consulta `/api/status` antes de usar el asistente. En una instalación nueva con el código listo, `setup_required`, `setup_code_required` y `setup_ready` deben ser `true`.

- [ ] **Paso 4:** abre la URL del Worker, crea la cuenta de administrador con el código y completa **Configuración → Taller** (razón social, RUT y giro) y **Configuración → Tributario**. Si quieres desplegar automáticamente los cambios futuros, conecta el Worker al repositorio propio en **Workers & Pages → tu Worker → Settings → Builds** y elige `chile` como rama de producción. [Integración con GitHub](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/)

---

## Prompt para cada sesión de GPT

Copia y pega, cambiando `N`:

```
Trabajas en el repo OpenRepairPOS (rama `chile`). Lee AGENTS.md y docs/PLAN-CHILE.md completos.
Ejecuta SOLO la Fase N del plan, tarea por tarea y en orden, siguiendo cada paso tal como está escrito
(test que falla → implementación → test que pasa → commit). Usa `codegraph explore "<símbolos>"` antes
de leer archivos grandes. Marca los checkboxes de la fase en docs/PLAN-CHILE.md a medida que avances.
No cambies nada fuera del alcance de la fase. Si el plan no calza con el código real, detente y explícame
el conflicto. Al terminar: corre `npm test` (debe quedar todo en verde), corre `codegraph sync` y
dame un resumen de lo hecho, los commits y lo que debo revisar a mano en el navegador.
```
