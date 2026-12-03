// Every tool selects the fields it needs, including fields inside arrays and nested objects.
function fields(names, nested = {}) {
  const keys = names.split(' ').filter(Boolean);
  return (row) => Object.fromEntries([
    ...keys.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]),
    ...Object.entries(nested).filter(([key]) => row[key] != null).map(([key, pick]) => [key, pick(row[key])]),
  ]);
}
const list = (pick) => (rows) => rows.map(pick);
const ticketSummary = 'id number status priority device_type brand model repair_type due_date estimate assigned_to assigned_name customer_id invoice_id created_at overdue';
const customerSummary = 'id first_name last_name company ticket_count';
const saleSummary = 'id number status total paid created_at';
const item = fields('id name sku supplier_sku category kind stock min_stock price cost taxable');
const line = fields('id item_id description name sku qty kind unit_cost unit_price taxable received_qty');
const ticket = fields(ticketSummary + ' issue items_total deposit_total minutes_total warranty_days updated_at closed_at', {
  items: list(line),
  deposits: list(fields('id amount method invoice_id created_at')),
  time: list(fields('id user_id user_name started_at stopped_at minutes')),
  notes: (rows) => rows.filter((row) => row.type === 'diagnostic').map(fields('id type body created_at')),
});
const customer = fields(customerSummary + ' store_credit', {
  tickets: list(fields(ticketSummary)),
  invoices: list(fields(saleSummary)),
});
const invoice = fields(saleSummary + ' customer_id ticket_id ticket_number subtotal discount tax tax_rate net exempt balance overpaid deposit_total doc_type folio warranty_days', {
  lines: list(line),
  payments: list(fields('id method amount deposit_id created_at')),
});
const appointment = fields('id customer_id starts_at minutes title status source');
const purchase = fields('id number supplier status total created_at received_at', { lines: list(line) });
const replacement = fields('item_id name sku supplier_sku stock min_stock suggested_qty supplier supplier_url');
const results = list(fields('id title url'));
const salesTax = fields('count total net iva');
const purchases = fields('count net iva with_credit without_credit undocumented');
const taxResult = fields('ingresos_netos costo_ventas costo_no_deducible gastos sueldos honorarios utilidad');
const monthlyTax = fields('period anuladas retencion_honorarios impuesto_unico iva_debito iva_credito iva_sin_credito iva_retenido remanente_anterior iva_a_pagar remanente_siguiente ppm_base ppm_rate ppm ppm_pagado total_f29 disclaimer pendientes', {
  ventas: fields('exento', { boletas: salesTax, facturas: salesTax }),
  compras: purchases,
  resultado: taxResult,
  caja: fields('received paid balance'),
  renta: fields('percibidos pagados ajuste base'),
});
const annualTax = fields('year regime ingresos_netos costo_ventas costo_no_deducible gastos sueldos honorarios renta_liquida_estimada idpc_rate idpc ppm_acumulado ppm_pagado ppm_actualizado saldo_estimado pendientes nota_regimen disclaimer', {
  meses: list(monthlyTax),
});
const report = fields('from to currency timezone deposits_held tickets_created tickets_closed low_stock inventory_value', {
  sales: fields('invoices revenue net_revenue tax outstanding cogs gross_profit'),
  cash: fields('received paid balance'),
  daily: list(fields('day revenue invoices')),
  payments_by_method: list(fields('method amount refunded net')),
  purchases,
  tickets_by_status: list(fields('status n')),
  top_repairs: list(fields('device n')),
  top_items: list(fields('description qty revenue')),
  by_repair_type: list(fields('repair_type jobs revenue cost profit profit_per_job margin_pct')),
  by_technician: list(fields('id tech commission_rate closed hours invoiced_jobs revenue profit commission_basis commission')),
});

const recordTypes = {
  ticket: { area: 'tickets', title: (row) => row.number, pick: ticket },
  customer: { area: 'customers', title: (row) => `${row.first_name} ${row.last_name}`.trim(), pick: customer },
  item: { area: 'inventory', title: (row) => row.name, pick: item },
  invoice: { area: 'sales', title: (row) => row.number, pick: invoice },
};

const toolOutputs = {
  search: results,
  fetch: fields('id title text', { metadata: fields('type') }),
  find_customers: list(fields(customerSummary)),
  get_customer: customer,
  create_customer: fields(customerSummary + ' rut giro'),
  list_tickets: list(fields(ticketSummary)),
  get_ticket: ticket,
  create_ticket: ticket,
  record_deposit: ticket,
  log_repair_time: ticket,
  update_ticket_status: ticket,
  add_ticket_note: ticket,
  add_part_to_ticket: ticket,
  quote_repair: fields('note', { matches: list(fields('device repair price currency variant est_minutes warranty_days part_in_stock')) }),
  search_inventory: list(item),
  adjust_stock: item,
  parts_reorder_list: list(replacement),
  create_purchase_order: purchase,
  create_invoice: invoice,
  get_invoice: invoice,
  record_payment: invoice,
  list_appointments: list(appointment),
  book_appointment: appointment,
  shop_report: report,
  tax_summary: (row) => row.meses ? annualTax(row) : monthlyTax(row),
  shop_info: fields('statuses repair_types custom_ticket_fields', {
    store: fields('name phone address hours currency tax_rate'),
    team: list(fields('id name role')),
    today: fields('open_tickets overdue ready_for_pickup revenue appointments low_stock_items'),
  }),
};

module.exports = { recordTypes, toolOutputs };
