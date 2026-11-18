# OpenRepairPOS Chile · Documentación de producto

- **Versión descrita** · 0.5.0, rama `chile`, hasta la fase 9.
- **Última revisión contra el código** · 2026-11-18.
- **Licencia** · [MIT](../LICENSE).

OpenRepairPOS es software libre para talleres de reparación que administran sus equipos, ventas, inventario y finanzas en una instancia propia. Puedes ejecutar una copia local con Node.js. El repositorio también incluye la configuración de Cloudflare Workers y Durable Objects. Las instrucciones de arranque y pruebas están en el [README](../README.md).

## Configuración chilena

La interfaz del personal, el seguimiento al cliente y las descripciones de MCP usan español de Chile. Las instalaciones nuevas usan pesos chilenos enteros, zona horaria `America/Santiago` e IVA de 19% como valores iniciales. Los precios de venta incluyen IVA cuando corresponde y los costos de compra se registran netos. Las OT, ventas y órdenes de compra parten con los prefijos `OT-`, `V-` y `OC-`.

En **Configuración → Taller** se registran la razón social, el RUT, el giro y los datos de contacto. El RUT de clientes, taller, proveedores y trabajadores se normaliza y valida cuando se ingresa.

## Órdenes de trabajo, clientes y agenda

- Recepción de equipos con problema informado, IMEI o serie, prioridad, técnico asignado y fecha estimada. Las OT incluyen lista de chequeo, campos personalizables, notas internas, repuestos, mano de obra, firma y garantía.
- Vista de lista o tablero, estados editables, etiquetas y comprobantes de recepción. El personal puede usar un temporizador por OT o registrar tiempo manualmente.
- Cada OT tiene un enlace privado de seguimiento. El cliente puede ver el estado, la fecha estimada y las novedades de diagnóstico. La clave de desbloqueo y las notas internas quedan reservadas al personal.
- Los abonos se aplican al crear la venta. Un excedente puede quedar como saldo a favor del cliente. La ficha del cliente muestra sus OT, ventas y saldo, y la búsqueda acepta nombre, contacto, empresa o RUT.
- Agenda de dos semanas y avisos automáticos por correo o SMS en los estados que el taller configure.

## Ventas, inventario y compras

- Punto de venta con búsqueda, lectura de códigos de barras, cantidades, descuentos, vuelto y registro de pagos. Se pueden guardar ventas impagas o con pagos parciales.
- Boleta o factura interna desde el POS o una OT. La boleta es la opción inicial. Para una factura se requiere un cliente con RUT válido y giro. El comprobante de boleta muestra precios con IVA incluido. El de factura muestra precios unitarios netos, neto afecto, exento, IVA y total. Encargados y administradores pueden anotar el folio SII.
- Inventario de repuestos, productos y servicios con SKU, códigos de barras, costos netos, stock bajo, historial de movimientos, series, conteos e importación CSV. La lista de precios puede vincular una reparación a un repuesto.
- Órdenes de compra con recepción total o parcial. Al recepcionar se actualizan stock y costo, y se puede registrar la factura del proveedor como gasto de inventario asociado a la orden.
- La lista de reposición sugiere cantidades y permite crear una orden de compra o descargar un CSV. En **Configuración → Proveedor**, cada taller puede habilitar una búsqueda mediante una URL HTTPS que contiene `{query}`. La consulta se arma con el SKU del proveedor o el nombre del ítem y la búsqueda parte desactivada.

## Gastos, honorarios y sueldos

- **Gastos** muestra los montos netos, IVA, total e IVA crédito del mes. Permite registrar, editar, eliminar y exportar gastos. Cada registro guarda el documento, el proveedor y los indicadores de IVA crédito y deducibilidad. En facturas se puede revisar el IVA calculado o ingresar el monto del documento.
- **Honorarios** incluye una vista previa de la retención y del líquido, totales mensuales y exportación CSV. Cada boleta de honorarios conserva la tasa con que se registró.
- **Sueldos**, disponible para administradores, registra el costo empresa directamente en modo simple o estima los aportes del empleador en modo avanzado. Se puede ingresar manualmente el impuesto único retenido. Los registros avanzados guardan sus tasas y desglose. La pantalla está pensada para registrar costos del empleador.

## Reportes e Impuestos

- **Reportes** presenta ventas netas, IVA, utilidad bruta, costo de ventas, stock valorizado, saldos pendientes, ventas diarias, medios de pago, reparaciones y rendimiento por técnico. Incluye filtro por fechas y exportación CSV.
- **Impuestos** muestra el F29 estimado por mes, con IVA débito de boletas y facturas, IVA crédito, remanente, PPM, retención de honorarios e impuesto único. La vista anual reúne los doce meses y estima la renta líquida, el IDPC y el saldo después de descontar los PPM acumulados. Incluye exportación CSV.
- En **Configuración → Tributario**, el administrador ajusta régimen, tasas de PPM e IDPC, retención predeterminada, parámetros de sueldos, remanente inicial y período de inicio.

**No hay conexión con el SII.** Las ventas impresas son comprobantes internos y las estimaciones son referenciales. Las declaraciones y los documentos tributarios electrónicos se tramitan con el SII.

## Acceso, integraciones y datos de ejemplo

| Rol | Acceso principal |
|---|---|
| Técnico (`tech`) | OT, clientes, punto de venta, agenda y consulta de inventario. |
| Encargado (`manager`) | Gestión de inventario y compras, anulaciones, gastos, honorarios, reportes e Impuestos. |
| Administrador (`admin`) | Sueldos, configuración, usuarios, llaves de API y webhooks. |

Las llaves de API actúan con permisos de encargado. MCP ofrece herramientas de consulta y operación. Con `tax_summary` se pueden consultar estimaciones por mes o año. La clave de desbloqueo de los equipos se omite de las respuestas MCP. El taller puede configurar correos, SMS y webhooks. La aplicación conserva los datos en la instancia del taller y no incorpora telemetría.

Al marcar **Cargar datos de ejemplo** en una instalación nueva, el asistente agrega clientes, OT, repuestos, precios y ventas. También crea cuatro gastos, un honorario y dos sueldos por mes para el mes actual y el anterior. Los ejemplos incluyen una factura de inventario vinculada a una orden de compra y un sueldo de cada modo.
