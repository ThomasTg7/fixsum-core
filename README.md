# OpenRepairPOS Chile

OpenRepairPOS es software libre para servicios técnicos. Permite recepcionar equipos, seguir órdenes de trabajo (OT), vender en el punto de venta, controlar inventario y compras, y revisar las finanzas del taller. La interfaz y el seguimiento al cliente están en español de Chile.

- **Operación del taller** — clientes y equipos, OT con abonos y garantías, agenda, lista de precios y enlaces de seguimiento.
- **Ventas y compras** — boleta o factura interna, pagos parciales, inventario, órdenes de compra y búsqueda de repuestos configurable.
- **Finanzas** — gastos, honorarios, sueldos, estimación mensual del F29 y estimación anual de renta. Los montos se muestran en pesos chilenos enteros.
- **Integraciones** — API REST, servidor MCP y webhooks configurables.

Las boletas y facturas impresas son comprobantes internos. **OpenRepairPOS no se conecta al SII.** Los folios se anotan manualmente y las estimaciones tributarias son referenciales.

## Ejecutar en local

Necesitas Node.js 22.5 o superior y npm. Ejecuta estos comandos desde la carpeta del repositorio.

```bash
npm install
npm start
```

Abre [http://localhost:3000](http://localhost:3000) y crea la cuenta de administrador. Si quieres explorar la aplicación, marca **Cargar datos de ejemplo** al configurar una instalación de prueba. Los datos incluyen OT y ventas, más gastos, honorarios y sueldos del mes actual y del anterior. Abre **Gastos** e **Impuestos** para revisar ambos períodos.

En Node.js la base de datos SQLite queda en `./data`. Para conservar una copia local, detén el servidor y respalda esa carpeta.

## Ejecutar las pruebas

La suite levanta una instancia temporal de Node.js y prueba la API y las herramientas MCP.

```bash
npm test
```

Para probar el runtime de Cloudflare local, inicia Wrangler con una carpeta de almacenamiento de prueba nueva.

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

## API y MCP

En **Configuración → IA y API**, un administrador puede crear y revocar llaves. La API REST acepta `Authorization: Bearer <llave>` y MCP usa Streamable HTTP en `/mcp`. Las llaves tienen permisos de encargado. Un cliente MCP remoto necesita que la instancia sea accesible por HTTPS.

Las rutas están en [src/api.js](src/api.js). La herramienta MCP `tax_summary` consulta las estimaciones tributarias por mes o año.

## Cloudflare y licencia

El repositorio incluye una configuración para Workers con Durable Objects. El despliegue desde una copia propia del repositorio está descrito en la [Fase 10 del plan](docs/PLAN-CHILE.md#fase-10--verificación-en-cloudflare).

Consulta la [documentación de producto](docs/PRODUCT.md) para ver el alcance de las funciones. OpenRepairPOS se distribuye bajo la [licencia MIT](LICENSE).
