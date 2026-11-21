# OpenRepairPOS Chile — nota para retomar

Rama `chile`. Las fases 0 a 3 del plan de adaptación están marcadas en [PLAN-CHILE.md](PLAN-CHILE.md). La búsqueda de repuestos por proveedor configurable está implementada y parte desactivada.

- `b919fc3` — Preparación de la rama y reglas para agentes.
- `6477ef2` — CLP en pesos enteros y valores chilenos por defecto.
- `5f54dfc` — IVA incluido en ventas y en el POS, con descuento prorrateado.
- `9a0c681` — Reportes y márgenes en neto, formato `es-CL`.
- `4c42a4e` — Estados, listas de chequeo, plantillas y datos de ejemplo en español. La migración traduce los estados predeterminados guardados en las OT y en la configuración, y conserva los estados personalizados y las fechas de cierre.
- `b8b7175` — Errores de la API, notas del sistema e instrucciones y descripciones de MCP en español.
- `57bb09e` — Inicio de sesión, navegación, panel, órdenes de trabajo y clientes en español.
- `c1c18cc` — Inventario, POS, ventas, compras, agenda, reportes, configuración y seguimiento público en español.

Al cierre de la fase 2 pasaron 18 pruebas en Node y 18 contra Wrangler local. La prueba con una base de datos de una instalación anterior usa Node SQLite. También se cargaron los datos de ejemplo en una base de prueba separada y se sincronizó CodeGraph.

## Verificación en navegador

Se verificaron las pantallas con datos de ejemplo en una base local separada. Con un ítem afecto de $11.900, uno exento de $5.000 y un descuento de $1.690, la vista previa del POS y la venta guardada como impaga coincidieron al peso. El IVA incluido fue $1.710 y el total, $15.210. En Chrome, el diálogo de efectivo propuso `15210` sin decimales. Se comprobó el contenido generado para la impresión de la etiqueta de OT y los comprobantes de recepción y de venta.

Al cierre de la fase 3 pasaron las 18 pruebas de Node. Se sincronizó CodeGraph.

## Para seguir

Revisa el registro de implementación y los pendientes vigentes en [AUDITORIA-CHILE-2026-11-18.md](AUDITORIA-CHILE-2026-11-18.md).
