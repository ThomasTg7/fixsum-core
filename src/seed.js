// Sample data so a new shop can try every screen. Used by `npm run seed` and the setup wizard.
const S = require('./services');
const F = require('./finance');
const { tx } = require('./db');

function seedFinance(admin, supply) {
  const today = S.localToday();
  const period = today.slice(0, 7);
  const prior = new Date(period + '-01T00:00:00Z');
  prior.setUTCMonth(prior.getUTCMonth() - 1);
  const previousPeriod = prior.toISOString().slice(0, 7);

  tx(() => {
    for (const [month, lastDay, power, fees] of [
      [previousPeriod, 5, 26990, 75000],
      [period, Number(today.slice(8)), 29990, 80000],
    ]) {
      const date = (day) => month + '-' + String(Math.min(day, lastDay)).padStart(2, '0');
      F.saveExpense({
        date: date(1), category: 'Arriendo', description: 'Arriendo del local', supplier_name: 'Inmobiliaria de Ejemplo',
        doc_type: 'factura', net: 350000, payment_method: 'transfer',
      }, admin);
      F.saveExpense({
        date: date(2), category: 'Servicios básicos', description: 'Cuenta de luz', supplier_name: 'Eléctrica de Ejemplo',
        doc_type: 'boleta', total: power, payment_method: 'transfer',
      }, admin);
      const po = S.createPO({
        supplier: 'Distribuidora de Insumos de Ejemplo',
        lines: [{ item_id: supply.id, qty: 10 }],
      });
      S.receivePO({ po_id: po.id, supplier_invoice: { folio: String(9000 + po.id), date: date(3), net: supply.cost * 10 } }, admin);
      F.saveExpense({
        date: date(4), category: 'Transporte y envíos', description: 'Traslado local',
        doc_type: 'sin_documento', total: 5000, payment_method: 'cash',
      }, admin);
      F.saveHonorario({
        date: date(5), provider_name: 'Prestador de Ejemplo', description: 'Apoyo técnico externo', gross: fees,
      }, admin);
      F.savePayroll({ period: month, employee_name: 'Trabajadora de Ejemplo', mode: 'simple', employer_cost: 1500000, impuesto_unico: 8500 }, admin);
      const fiscal = require('./fiscal-parameters');
      if (!fiscal.read(month)) fiscal.save(month, { source: 'Datos ficticios de demostración', uf_value: 40000, tope_imponible_uf: 90, tope_cesantia_uf: 135.2, sis: 1.62 }, admin);
      F.savePayroll({
        period: month, employee_name: 'Trabajador de Ejemplo', mode: 'avanzado', contract_type: 'indefinido',
        gross_salary: 990000, non_taxable: 45000,
      }, admin);
    }
  });
}

function seedDemo(admin, tech = null) {
  const items = [
    ['Pantalla iPhone 13 (OLED)', 'Pantallas', 'part', 42000, 89990, 2, 2],
    ['Batería iPhone 13', 'Baterías', 'part', 16000, 39990, 6, 3],
    ['Pantalla iPhone 14 Pro (OLED)', 'Pantallas', 'part', 98000, 199990, 3, 2],
    ['Pantalla Galaxy S23', 'Pantallas', 'part', 79000, 159990, 1, 2],
    ['Flex de carga iPhone 12', 'Cables flex', 'part', 9500, 19990, 8, 3],
    ['Cargador rápido USB‑C 20 W', 'Accesorios', 'product', 6400, 14990, 25, 5],
    ['Lámina de vidrio templado', 'Accesorios', 'product', 1500, 4990, 60, 20],
    ['Diagnóstico', 'Servicios', 'service', 0, 14990, 0, 0],
    ['Mano de obra de cambio de pantalla', 'Servicios', 'service', 0, 29990, 0, 0],
  ].map(([name, category, kind, cost, price, stock, min_stock]) =>
    S.saveItem({ name, category, kind, cost, price, stock, min_stock }, null, admin));

  [
    ['Apple', 'iPhone 13', 'Cambio de pantalla', 'OLED alternativo', 119990, items[0].id],
    ['Apple', 'iPhone 13', 'Cambio de batería', 'Alternativa compatible', 59990, items[1].id],
    ['Apple', 'iPhone 14 Pro', 'Cambio de pantalla', 'OLED alternativo', 229990, items[2].id],
    ['Apple', 'iPhone 12', 'Puerto de carga', 'Alternativa compatible', 49990, items[4].id],
    ['Samsung', 'Galaxy S23', 'Cambio de pantalla', 'OLED alternativo', 189990, items[3].id],
  ].forEach(([brand, model, repair, variant, price, item_id]) => S.savePrice({
    brand, model, repair, variant, price, item_id, minutes: 60, warranty_days: 90, device_type: 'Phone', published: true,
  }));
  S.importPhonePrices({ published: true });

  const c1 = S.saveCustomer({ first_name: 'María', last_name: 'López', phone: '+56 9 5550 0142', email: 'maria@example.com' });
  const c2 = S.saveCustomer({ first_name: 'Javier', last_name: 'Soto', phone: '+56 9 5550 0199' });
  const c3 = S.saveCustomer({ first_name: 'Camila', last_name: 'Rojas', phone: '+56 9 5550 0123', company: 'Clínica Dental Rojas' });

  const d = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const t1 = S.createTicket({ customer_id: c1.id, device_type: 'Celular', brand: 'Apple', model: 'iPhone 13', serial: '356789101112131', issue: 'Pantalla quebrada, el táctil funciona', repair_type: 'Cambio de pantalla', estimate: 119990, due_date: d(1), assigned_to: tech?.id || admin.id }, admin);
  S.addTicketItem({ ticket_id: t1.id, item_id: items[0].id }, admin);
  S.setTicketStatus({ ticket_id: t1.id, status: 'En reparación', notify_customer: false }, admin);
  const t2 = S.createTicket({ customer_id: c2.id, device_type: 'Celular', brand: 'Samsung', model: 'Galaxy S23', issue: 'La pantalla quedó negra después de una caída', repair_type: 'Cambio de pantalla', estimate: 189990, due_date: d(-1) }, admin);
  S.addNote({ ticket_id: t2.id, type: 'diagnostic', body: 'La pantalla está dañada y el marco está en buen estado. Pedimos el repuesto.' }, admin);
  S.setTicketStatus({ ticket_id: t2.id, status: 'Esperando repuestos', notify_customer: false }, admin);
  const t3 = S.createTicket({ customer_id: c3.id, device_type: 'Celular', brand: 'Apple', model: 'iPhone 12', issue: 'El equipo no carga', repair_type: 'Puerto de carga', estimate: 49990, due_date: d(0) }, admin);
  S.addTicketItem({ ticket_id: t3.id, item_id: items[4].id }, admin);
  S.addTicketItem({ ticket_id: t3.id, description: 'Mano de obra de cambio de puerto de carga', unit_price: 30000 }, admin);
  S.setTicketStatus({ ticket_id: t3.id, status: S.READY_STATUS, notify_customer: false }, admin);
  const inv = S.createInvoice({ ticket_id: t3.id }, admin);
  S.recordPayment({ invoice_id: inv.id, method: 'card' }, admin);
  S.setTicketStatus({ ticket_id: t3.id, status: 'Entregado', notify_customer: false }, admin);
  S.createInvoice({ customer_id: c1.id, lines: [{ item_id: items[5].id, qty: 1 }, { item_id: items[6].id, qty: 2 }], payments: [{ method: 'cash' }] }, admin);
  S.bookAppointment({ name: 'Diego Morales', phone: '+56 9 5550 0177', starts_at: `${d(0)}T15:00`, title: 'Presupuesto de pantalla para iPad' }, admin);
  seedFinance(admin, items[6]);
}

module.exports = { seedDemo };
