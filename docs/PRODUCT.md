# Fixsum Chile · Documentación de producto

- **Versión descrita** · 0.5.0, rama `chile`.
- **Última revisión contra el código** · 2026-11-18.
- **Licencia** · [MIT](../LICENSE).

Fixsum es software libre para talleres de reparación que administran sus equipos, ventas, inventario y finanzas en una instancia propia. Puedes ejecutar una copia local con Node.js. El repositorio también incluye la configuración de Cloudflare Workers y Durable Objects. Las instrucciones de arranque y pruebas están en el [README](../README.md).

## Configuración chilena

La interfaz del personal, el seguimiento al cliente y las descripciones de MCP usan español de Chile. Las instalaciones nuevas usan pesos chilenos enteros, zona horaria `America/Santiago` e IVA de 19% como valores iniciales. Los montos se muestran con separadores de miles en pantallas y formularios. Los precios de venta incluyen IVA cuando corresponde. Las OT, ventas y órdenes de compra parten con los prefijos `OT-`, `V-` y `OC-`.

El modo claro se usa por defecto. Desde **Apariencia** también puedes elegir el modo oscuro o seguir el del sistema. El navegador recuerda la preferencia en ese dispositivo. La paleta violeta adapta el contraste de textos, fondos y avisos al modo elegido. La F modular violeta se mantiene en ambos modos y en el icono de la pestaña. Las confirmaciones y los errores tienen iconos propios y se pueden cerrar.

En el celular, la barra inferior da acceso al panel, las órdenes, el punto de venta y los clientes. **Más** abre el resto del menú según el rol. La aplicación muestra el espacio reservado mientras carga una pantalla y el botón indica cuando está procesando una acción.

El panel y el menú muestran el estado de la jornada, la hora de entrada o de última salida y el botón que corresponde. Los cambios de pantalla y los pasos de la recepción usan transiciones cuando la configuración de movimiento del dispositivo lo permite.

En **Configuración → Taller** se registran la razón social, el RUT, el giro y los datos de contacto. El RUT de clientes, taller, proveedores y trabajadores se normaliza y valida cuando se ingresa.

## Órdenes de trabajo, clientes y agenda

- En el prototipo, el seguimiento saluda por el primer nombre, destaca el estado actual y muestra las etapas, el presupuesto, la fecha estimada y las novedades públicas. La vista responsive se usa también en el seguimiento regular, donde se conserva la proyección sin nombre.

- Recepción de equipos con problema informado, IMEI o serie, prioridad, técnico asignado y fecha estimada. Las OT incluyen lista de chequeo, campos personalizables, notas internas, repuestos, mano de obra, firma y garantía.
- La recepción guía por cliente, equipo y problema, y presupuesto y entrega. Las marcas, los modelos, los problemas frecuentes y los tipos de reparación se eligen del catálogo. **Otro…** permite escribir un valor para esa orden. **Agregar al catálogo…** lo deja disponible para las siguientes.
- El catálogo trae más de 450 modelos de celular de las 11 marcas iniciales. En **Equipo y problema**, al elegir **Celular** y una marca, el selector sugiere sus modelos. Las listas largas se pueden filtrar por nombre. También aparecen los modelos que el taller haya guardado en el catálogo o en su lista de precios.
- **Lista de precios** se recorre por servicio: primero se elige el servicio (por ejemplo, Cambio de pantalla), luego la marca o el modelo, y se ven sus opciones de repuesto con precio, tiempo, garantía y repuesto de inventario opcional. Un encargado puede crear un servicio nuevo desde la misma pantalla y publicar o despublicar cada opción. Al aplicar un precio a una orden, el detalle identifica la variante elegida.
- Cada precio de celular puede publicarse en **/cotizar**. El cliente abre el enlace sin cuenta, elige marca, modelo, reparación y tipo de repuesto, y ve el precio de referencia. El taller puede copiar el enlace desde **Lista de precios**.
- **Cargar precios de referencia** agrega 188 variantes editables para 38 modelos de celular, con pantallas, baterías, puertos de carga y tapas. Se cargan como borradores y se pueden publicar uno por uno tras revisar los valores. Volver a cargar conserva los precios que ya existen.
- El detalle muestra al comienzo el estado, el técnico y la fecha estimada. Permite buscar repuestos y servicios existentes. Los encargados pueden crear el ítem completo, registrar su compra y agregarlo a la orden en la misma operación.
- Vista de lista o tablero. El tablero muestra una columna por estado; las OT se mueven arrastrando la tarjeta o, en el celular, con el selector de cada tarjeta. En la vista de lista, cada OT tiene un selector para cambiar su estado sin abrirla. La vista y los filtros elegidos se recuerdan en ese equipo. Estados editables, etiquetas y comprobantes de recepción. El personal puede usar un temporizador por OT o registrar tiempo manualmente.
- Cada OT tiene un enlace privado con vigencia. El cliente puede ver estado, equipo, presupuesto, fecha estimada y notas marcadas explícitamente como diagnóstico público. Encargados y administradores pueden revocar o renovar el enlace. Los enlaces existentes al migrar mantienen una ventana de 90 días. El plazo de las nuevas emisiones se puede cambiar en **Configuración → Privacidad**.
- Cada nueva firma registra las condiciones mostradas, la fecha y el usuario que capturó la aceptación. El comprobante reimprime las condiciones de esa firma. Las firmas anteriores a la migración muestran una indicación cuando no existe una copia verificable de las condiciones.
- El taller puede publicar su aviso de privacidad en `/privacidad`. El administrador registra solicitudes por cliente, acuse, verificación de identidad, prórroga, resolución y excepciones de conservación. Para supresión, la vista previa indica si se puede limpiar el perfil y los datos operativos seleccionados conservando sus movimientos. Las fichas con RUT, saldo a favor, OT abiertas, firmas o una excepción registrada requieren revisión individual. El taller configura el aviso y opera las solicitudes y sus respuestas por su canal seguro.
- Si el taller configura el llavero del servidor, puede guardar una clave de desbloqueo opcional y enmascarada al recepcionar. La clave se cifra y se quita al entregar o cancelar la OT. El técnico asignado, el encargado y el administrador pueden mostrarla explícitamente con su sesión en una OT abierta. Fixsum registra la fecha, el usuario y la OT. Las etiquetas, comprobantes, vistas generales, integraciones y el seguimiento del cliente omiten la clave.
- Al crear una venta desde una orden, la vista previa muestra el total, los abonos anteriores y el saldo. Se puede dejar saldo, registrar un abono adicional o pagar lo que queda. Si los montos cambiaron desde que se abrió el cobro, la app pide revisarlos antes de guardar. El comprobante muestra los abonos de la orden y los otros pagos en líneas propias. Un excedente queda como saldo a favor del cliente.
- La ficha del cliente muestra sus OT, ventas y saldo, y la búsqueda acepta nombre, contacto, empresa o RUT.
- En REST y MCP, la ficha devuelta a una llave de API incluye el historial de OT o ventas cuando la llave tiene permiso de lectura para esa área.
- Los ajustes manuales de saldo a favor guardan en la misma operación el cambio y su auditoría, con el saldo anterior y el nuevo.
- Agenda semanal tipo horario: cada cita aparece como un bloque en su día y hora, con su duración. Se navega por semana, se agenda tocando una hora libre y al tocar una cita se puede marcar como realizada, no asistida o cancelarla. En el celular se ve un día a la vez. Avisos por correo, SMS o webhook en los estados configurados. Se ponen en cola con la transacción y se procesan por canal. La OT indica si el proveedor aceptó el aviso, si falló o si está pendiente. Los encargados pueden reintentar un fallo. La aceptación del proveedor indica recepción de la solicitud de envío.
- La agenda valida la fecha y hora local del taller al agendar o reprogramar. Si el teléfono coincide con más de una ficha, pide elegir al cliente antes de guardar. Puedes buscar y seleccionar al cliente directamente al agendar.

## Ventas, inventario y compras

- Punto de venta con búsqueda, lectura de códigos de barras, cantidades, descuentos, vuelto y registro de pagos. Se pueden guardar ventas impagas o con pagos parciales.
- Si se interrumpe la respuesta al guardar una venta de mesón, el punto de venta permite reintentar el mismo registro mientras la pestaña siga abierta y sin recargar. El reintento recupera la venta guardada sin duplicar el pago ni descontar stock de nuevo. Las integraciones REST y MCP pueden enviar un `operation_id` de 16 a 80 caracteres (letras, números, guion o guion bajo) y repetirlo con los mismos datos y la misma llave.
- Si se interrumpe la respuesta al registrar un abono en una OT existente o un pago de una venta, la pantalla ofrece reintentar con el mismo monto y medio de pago, mientras la pestaña siga abierta y sin recargar. Reintentar confirma el registro y muestra el saldo actualizado sin agregar otro movimiento. REST y MCP admiten el mismo formato de `operation_id` para estos registros.
- En el celular, el catálogo y el carro tienen vistas propias. Al cobrar, el formulario muestra el total, el medio de pago y el vuelto para pagos en efectivo.
- Boleta o factura interna desde el POS o una OT. La boleta es la opción inicial. Para una factura se requiere un cliente con RUT válido y giro. El comprobante de boleta muestra precios con IVA incluido. El de factura muestra precios unitarios netos, neto afecto, exento, IVA y total. Encargados y administradores pueden anotar el folio SII.
- Inventario de repuestos, productos y servicios con SKU, códigos de barras, costos netos, stock bajo, historial de movimientos, series, conteos e importación CSV. La lista de precios puede vincular una reparación a un repuesto.
- Al anular una venta, el inventario repone las salidas registradas para esa venta. Cada reposición queda vinculada a la salida original. Los repuestos que siguen en una orden conservan su movimiento.
- Órdenes de compra con recepción total o parcial, hasta la cantidad pendiente. Se puede registrar la compra desde la recepción, la ficha de un repuesto o al crear el repuesto en una orden. El registro guarda el respaldo en Gastos y suma el stock en la misma transacción.
- El costo promedio ponderado excluye el IVA recuperable e incluye el IVA no recuperable. Las compras sin respaldo quedan en el costo operativo y en Gastos. Su parte del costo se excluye del cálculo tributario. También se puede registrar una factura de compra sin IVA para equipos usados cuando corresponda.
- Al recepcionar con respaldo, el costo documentado se reparte entre las unidades de esa recepción según el valor de sus líneas en la orden de compra. Si las líneas no tienen costo, se reparte por cantidad. La API aplica el mismo cálculo cuando recibe la factura en el formato anterior.
- Los gastos vinculados a una compra de stock permiten corregir el respaldo, como fecha o folio. El monto y el tratamiento tributario forman parte de la valorización registrada.
- La lista de reposición sugiere cantidades y permite crear una orden de compra o descargar un CSV. En **Configuración → Proveedor**, cada taller puede habilitar una búsqueda mediante una URL HTTPS que contiene `{query}`. La consulta se arma con el SKU del proveedor o el nombre del ítem y la búsqueda parte desactivada.

## Gastos, honorarios y sueldos

- **Gastos** muestra los montos netos, IVA, total e IVA crédito del mes. Permite registrar, editar, eliminar y exportar gastos. Cada registro guarda el documento, el proveedor y los indicadores de IVA crédito y deducibilidad. En facturas se puede revisar el IVA calculado o ingresar el monto del documento.
- Gastos, Reportes e Impuestos muestran por separado los pagos con IVA crédito, los documentados sin crédito y los sin respaldo tributario.
- **Honorarios** usa la tasa por fecha, distingue la retención del taller del PPM del prestador y permite una excepción respaldada. Cada boleta conserva la tasa con que se registró.
- **Sueldos**, disponible para administradores, registra el costo empresa directamente en modo simple o estima los aportes del empleador en modo avanzado. El modo avanzado requiere UF y topes respaldados para el mes. Los registros avanzados guardan sus tasas y desglose. Se puede registrar el impuesto único retenido.

## Reportes e Impuestos

- **Reportes** presenta ventas netas, IVA, utilidad bruta, costo de ventas, stock valorizado, saldos pendientes, ventas diarias, medios de pago, reparaciones y rendimiento por técnico. Incluye filtro por fechas y exportación CSV.
- El desglose de caja por medio muestra cobros, devoluciones y neto, con la fecha de cada movimiento. Los abonos de una orden se cuentan una vez, aunque después se apliquen a una venta. Al anular, el cobro se conserva y la devolución se registra por separado en **Impuestos → Conciliación**, con el medio por el que salió el dinero. Las devoluciones históricas sin medio quedan identificadas como tales.
- El conteo de stock bajo incluye todos los repuestos y productos activos que alcanzaron su umbral o quedaron por debajo.
- **Impuestos** muestra IVA de documentos externos conciliados, retenciones, renta anual estimada y Pagos Provisionales Mensuales (PPM) estimados y registrados. El Impuesto de Primera Categoría (IDPC) estimado se muestra según el régimen. La caja y los indicadores comerciales se consultan en **Reportes**. En Conciliación se pueden registrar documentos con folio, notas de ajuste, pagos a proveedores y devoluciones, UTM o remanente reajustado confirmado, y guardar revisiones mensuales. El CSV incluye indicadores faltantes y pendientes. Una anulación registra su fecha y conserva la venta original en el mes comercial correspondiente.
- Una compra conciliada y vinculada a un gasto marcado sin derecho a IVA crédito muestra ese IVA como informativo. Sus notas de ajuste heredan la clasificación del gasto. Esos montos quedan fuera del IVA crédito y del cálculo del remanente.
- En **Configuración → Tributario**, el administrador confirma régimen, tramo de PPM e IDPC para cada año comercial, y UF y topes para cada mes previsional. Los períodos anteriores sin respaldo aparecen pendientes. La base del régimen general, los anticipos, las compensaciones y las excepciones deben quedar conciliados profesionalmente antes de declarar.

**No hay conexión con el SII.** Las ventas impresas son comprobantes internos y las estimaciones son referenciales. Las declaraciones y los documentos tributarios electrónicos se tramitan con el SII.

## Acceso, integraciones y datos de ejemplo

| Rol | Acceso principal |
|---|---|
| Técnico (`tech`) | OT, clientes, punto de venta, agenda y consulta de inventario. |
| Encargado (`manager`) | Gestión de inventario y compras, anulaciones, gastos, honorarios, reportes e Impuestos. |
| Administrador (`admin`) | Sueldos, configuración, usuarios, llaves de API y webhooks. |

La primera cuenta de administrador requiere el código de instalación del servidor. Las llaves de API usan el encabezado Bearer y permisos de consulta y operación por área, tanto para REST como para MCP. Las llaves anteriores pasan a solo lectura. Con `tax_summary` se pueden consultar estimaciones por mes o año. Las herramientas MCP y las consultas de OT con llave devuelven los campos definidos para la operación y omiten firmas, notas internas y códigos de seguimiento. El taller puede configurar correos, SMS y webhooks. La aplicación conserva los datos en la instancia del taller y no incorpora telemetría.

Al marcar **Cargar datos de ejemplo** en una instalación nueva, el asistente agrega clientes, OT, repuestos, precios y ventas. El cotizador muestra los precios de la demostración. También crea cuatro gastos, un honorario y dos sueldos por mes para el mes actual y el anterior. Los ejemplos incluyen una factura de inventario vinculada a una orden de compra y un sueldo de cada modo.

## Planes y demostración

En Node.js, `npm run demo` abre la página de planes en `http://127.0.0.1:3100`. En una instalación regular, la página comercial está en `/planes`. Compara los servicios de apoyo Esencial, Profesional y Equipo, con precios mensuales en CLP. Cada enlace preselecciona un plan en `/contacto`. El formulario prepara un borrador que el visitante puede enviar desde su aplicación de correo si se configuró el destinatario.

En la demo, la portada (`/`, también en `/servicio-tecnico`) es la vitrina de reparación de ejemplo; los planes quedan en `/planes`. La vitrina incluye un cotizador por servicio, marca, modelo y repuesto. Al elegir una opción, WhatsApp abre un mensaje con el presupuesto referencial. La opción **Otro** permite escribir el equipo y la falla y enviarlos por WhatsApp. **Quiénes somos** presenta el taller con cifras de ejemplo, y **Cómo llegar** muestra la dirección, el horario de ejemplo, un mapa de Google Maps y un botón con la ruta.

**Entrar al taller demo** abre la interfaz de encargado sin escribir credenciales. Cada navegador recibe sus propios datos ficticios por 30 minutos. La demo local los mantiene en memoria. En Vercel, un almacenamiento privado mantiene la sesión disponible cuando cambia la instancia que la atiende. **Ver orden de ejemplo** abre una orden de esa misma base. Si cambias el estado en el taller y recargas el seguimiento, se muestra el nuevo estado. El enlace copiado desde una OT se puede abrir en otro navegador mientras dure la sesión de demostración. La demo entrega únicamente datos de su base y no procesa los avisos de correo, SMS ni webhook. El arranque regular conserva su acceso habitual.
