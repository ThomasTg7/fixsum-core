// End-to-end tests: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runInNewContext } = require('node:vm');

// Runs against a fresh Node server by default, or against any running instance with TEST_URL
// (e.g. `npx wrangler dev --persist-to /tmp/x` then `TEST_URL=http://localhost:8787 npm test`).
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orp-test-'));
const setupCode = process.env.TEST_SETUP_CODE || 'fixsum-prueba-inicial-1234567890';
const testPasscodeKey = '17'.repeat(32);
if (!process.env.TEST_URL) {
  process.env.DB_FILE = path.join(process.env.DATA_DIR, 'fixsum.db');
  process.env.SETUP_CODE = setupCode;
  process.env.DEVICE_PASSCODE_KEYS = `test:${testPasscodeKey}`;
  for (const name of ['SESSION_SECRET', 'SMTP_HOST', 'RESEND_API_KEY', 'TWILIO_SID', 'NOTIFY_WEBHOOK_URL', 'WEBHOOK_SECRET', 'MCP_LEGACY_URL_UNTIL']) {
    delete process.env[name];
  }
}
const app = process.env.TEST_URL ? null : require('../server');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

let base; let server; let cookie = '';
// Use the real Node request handler without opening a socket on restricted development hosts.
const inProcess = app && process.env.TEST_IN_PROCESS === '1';
const fetch = inProcess ? async (url, init) => {
  const request = new Request(url, init);
  const address = new URL(request.url);
  const body = Buffer.from(await request.arrayBuffer());
  const req = {
    url: address.pathname + address.search,
    method: request.method,
    headers: { host: address.host, ...Object.fromEntries(request.headers) },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { if (body.length) yield body; },
  };
  return new Promise((resolve) => {
    let status; let headers;
    app.emit('request', req, {
      writeHead(code, values) { status = code; headers = values; },
      end(data) { resolve(new Response(data, { status, headers })); },
    });
  });
} : globalThis.fetch;
const mcpTransport = (key) => new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
  fetch,
  requestInit: { headers: { Authorization: `Bearer ${key}` } },
});
const call = async (method, url, body, headers = {}) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json() };
};

test.before(async () => {
  if (!app) { base = process.env.TEST_URL.replace(/\/$/, ''); return; }
  if (inProcess) { base = 'http://127.0.0.1'; return; }
  server = app.listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server?.close());

test('setup, tickets, inventory, invoices, MCP', async (t) => {
  let r = await call('GET', '/api/status');
  assert.equal(r.body.setup_required, true);
  const owner = { name: 'Owner', email: 'o@x.com', password: 'password123', store_name: 'Test Shop', setup_code: setupCode };
  assert.equal(r.body.setup_code_required, true);
  if (app) {
    delete process.env.SETUP_CODE;
    try {
      assert.equal((await call('GET', '/api/status')).body.setup_ready, false);
      assert.equal((await call('POST', '/api/setup', owner)).status, 503);
    } finally {
      process.env.SETUP_CODE = setupCode;
    }
  }
  assert.equal((await call('POST', '/api/setup', { ...owner, setup_code: '' })).status, 403);
  assert.equal((await call('POST', '/api/setup', { ...owner, setup_code: 'código-incorrecto' })).status, 403);
  assert.equal((await call('POST', '/api/setup', { ...owner, timezone: 'Sin/Zona' })).status, 400);
  assert.equal((await call('GET', '/api/status')).body.setup_required, true);
  const attempts = await Promise.all([call('POST', '/api/setup', owner), call('POST', '/api/setup', owner)]);
  assert.deepEqual(attempts.map((attempt) => attempt.status).sort(), [200, 403]);
  r = attempts.find((attempt) => attempt.status === 200);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  cookie = ''; // sign in again to exercise the login path
  r = await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' });
  assert.equal(r.status, 200);
  assert.equal((await call('POST', '/api/setup', { name: 'X', email: 'x@x.com', password: 'password123' })).status, 403);
  assert.deepEqual(await call('GET', '/api/track/codigo-inexistente'), {
    status: 404, body: { error: 'Orden de trabajo no encontrada' },
  });

  const part = (await call('POST', '/api/items', { name: 'iPhone 13 Screen', cost: 50, price: 120, stock: 3, min_stock: 2 })).body;
  assert.equal(part.stock, 3);
  const cust = (await call('POST', '/api/customers', { first_name: 'Ana', phone: '713-555-0100' })).body;
  const tk = (await call('POST', '/api/tickets', { customer_id: cust.id, brand: 'Apple', model: 'iPhone 13', issue: 'cracked' })).body;
  assert.match(tk.number, /^OT-\d+/); // Chile: prefijo predeterminado de órdenes de trabajo

  await t.test('chile: estados en español', async () => {
    const st = (await call('GET', '/api/settings')).body;
    assert.ok(st.ticket_statuses.includes('Listo para retiro'));
    const created = await call('POST', '/api/tickets', { customer_id: cust.id, issue: 'Pantalla rota' });
    assert.equal(created.body.status, 'Nuevo');
    const { id, tracking_code } = created.body;
    assert.equal((await call('PUT', `/api/tickets/${id}`, { status: 'Listo para retiro' })).status, 200);
    const pub = (await call('GET', `/api/track/${tracking_code}`, null, { cookie: '' })).body;
    assert.equal(pub.status, 'Listo para retiro');
    assert.ok(!pub.statuses.includes('Cancelado'));
    assert.ok((await call('GET', '/api/dashboard')).body.ready_for_pickup >= 1);
    assert.equal((await call('PUT', `/api/tickets/${id}`, { status: 'Entregado' })).status, 200);
  });

  await t.test('attaching a part reserves stock and shows low stock', async () => {
    await call('POST', `/api/tickets/${tk.id}/items`, { item_id: part.id });
    await call('POST', `/api/tickets/${tk.id}/items`, { description: 'Labor', unit_price: 40 });
    const low = (await call('GET', '/api/items?low=1')).body;
    assert.equal(low.length, 1);
    assert.equal(low[0].stock, 2);
  });

  await t.test('status change + public tracking hides internal notes', async () => {
    const html = await fetch(base + '/');
    assert.equal(html.status, 200);
    assert.match(await html.text(), /<script src="\/finanzas\.js"><\/script>/);
    const finance = await fetch(base + '/finanzas.js');
    assert.equal(finance.status, 200);
    assert.match(finance.headers.get('content-security-policy'), /script-src 'self'/);
    const tracking = await fetch(base + `/track/${tk.tracking_code}`);
    assert.equal(tracking.status, 200);
    const trackingHtml = await tracking.text();
    assert.match(trackingHtml, /<link rel="icon" href="\/logo\.svg"/);
    assert.match(trackingHtml, /<script src="\/theme\.js"><\/script>/);
    await call('POST', `/api/tickets/${tk.id}/notes`, { type: 'internal', body: 'secret' });
    await call('POST', `/api/tickets/${tk.id}/notes`, { type: 'diagnostic', body: 'Screen replaced' });
    await call('PUT', `/api/tickets/${tk.id}`, { status: 'Listo para retiro' });
    const pub = (await call('GET', `/api/track/${tk.tracking_code}`, null, { cookie: '' })).body;
    assert.equal(pub.status, 'Listo para retiro');
    assert.ok(!Object.hasOwn(pub, 'customer_first_name'));
    assert.deepEqual(pub.updates.map((u) => u.body), ['Screen replaced']);
    assert.ok(!JSON.stringify(pub).includes('secret'));
  });

  await t.test('invoice from ticket does not double-deduct stock; payment marks paid', async () => {
    const inv = (await call('POST', `/api/tickets/${tk.id}/invoice`)).body;
    assert.equal(inv.subtotal, 160);
    assert.equal((await call('GET', `/api/items/${part.id}`)).body.stock, 2);
    const paid = (await call('POST', `/api/invoices/${inv.id}/payments`, { method: 'card', amount: inv.total })).body;
    assert.equal(paid.status, 'paid');
    assert.equal((await call('POST', `/api/tickets/${tk.id}/invoice`)).status, 400);
  });

  await t.test('retail sale deducts stock, void returns it', async () => {
    const inv = (await call('POST', '/api/invoices', { lines: [{ item_id: part.id, qty: 1 }] })).body;
    assert.equal((await call('GET', `/api/items/${part.id}`)).body.stock, 1);
    await call('POST', `/api/invoices/${inv.id}/void`);
    assert.equal((await call('GET', `/api/items/${part.id}`)).body.stock, 2);
  });

  await t.test('anulación: revierte las salidas originales de stock una sola vez', async () => {
    const product = (await call('POST', '/api/items', { name: 'Repuesto reclasificado', stock: 5, price: 11900 })).body;
    const service = (await call('POST', '/api/items', { name: 'Servicio reclasificado', kind: 'service', price: 5950 })).body;
    const sale = (await call('POST', '/api/invoices', { lines: [
      { item_id: product.id, qty: 1 }, { item_id: product.id, qty: 2 }, { item_id: service.id },
    ] })).body;
    const item = async (id) => (await call('GET', `/api/items/${id}`)).body;
    assert.equal((await item(product.id)).stock, 2);
    assert.equal((await call('PUT', `/api/items/${product.id}`, { kind: 'service' })).status, 200);
    assert.equal((await call('PUT', `/api/items/${service.id}`, { kind: 'product' })).status, 200);
    for (const response of await Promise.all([call('POST', `/api/invoices/${sale.id}/void`), call('POST', `/api/invoices/${sale.id}/void`)])) {
      assert.equal(response.status, 200);
    }
    const returned = await item(product.id);
    assert.equal(returned.stock, 5);
    const moves = returned.moves.filter((move) => move.invoice_id === sale.id);
    const exits = moves.filter((move) => move.reason === 'Sale');
    const reversals = moves.filter((move) => move.reason === 'Void');
    assert.equal(exits.length, 2);
    assert.equal(reversals.length, 2);
    for (const exit of exits) assert.equal(reversals.find((move) => move.reverses_move_id === exit.id).qty, -exit.qty);
    assert.equal((await item(service.id)).stock, 0);
  });

  await t.test('caja: conserva el cobro tras anular y registra el medio real de devolución', async () => {
    const { to: date } = (await call('GET', '/api/reports')).body;
    const later = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
    const report = async (from, to = from) => {
      const response = await call('GET', '/api/reports?' + new URLSearchParams({ from, to }));
      assert.equal(response.status, 200);
      return response.body;
    };
    const amount = (r, method) => r.payments_by_method.find((x) => x.method === method)?.amount ?? 0;
    const prior = await report(date);
    const order = (await call('POST', '/api/tickets', { customer_id: cust.id, estimate: 11900, deposit: { amount: 3000, method: 'cash' } })).body;
    const sale = (await call('POST', `/api/tickets/${order.id}/invoice`, { payments: [{ method: 'card' }] })).body;
    const beforeVoid = await report(date);
    assert.equal(amount(beforeVoid, 'cash') - amount(prior, 'cash'), 3000);
    assert.equal(amount(beforeVoid, 'card') - amount(prior, 'card'), 8900);
    assert.equal((await call('POST', `/api/invoices/${sale.id}/void`)).status, 200);
    const afterVoid = await report(date);
    assert.deepEqual(afterVoid.cash, beforeVoid.cash);
    assert.deepEqual(afterVoid.payments_by_method, beforeVoid.payments_by_method);

    const refund = { kind: 'devolucion_venta', date: later, invoice_id: sale.id, amount: 5000,
      reference: 'Devolución de ensayo por transferencia', payment_method: 'transfer' };
    assert.equal((await call('POST', '/api/tax/movements', { ...refund, payment_method: 'store_credit' })).status, 400);
    const recorded = await call('POST', '/api/tax/movements', refund);
    assert.equal(recorded.status, 200);
    assert.equal(recorded.body.payment_method, 'transfer');
    assert.equal((await call('POST', '/api/tax/movements', refund)).body.id, recorded.body.id);
    assert.equal((await call('POST', '/api/tax/movements', { ...refund, payment_method: 'cash' })).status, 409);
    const oldClient = await call('POST', '/api/tax/movements', { ...refund, amount: 3900, reference: 'Devolución sin medio', payment_method: null });
    assert.equal(oldClient.status, 200);
    assert.deepEqual((await report(date)).payments_by_method, beforeVoid.payments_by_method);
    const refunded = await report(later);
    assert.deepEqual(refunded.cash, { received: 0, paid: 8900, balance: -8900 });
    assert.deepEqual(refunded.payments_by_method, [
      { method: 'transfer', amount: 0, refunded: 5000, net: -5000 },
      { method: 'unknown', amount: 0, refunded: 3900, net: -3900 },
    ]);
  });

  await t.test('POS: retrying a sale records one invoice, payment and stock deduction', async () => {
    const { body: item } = await call('POST', '/api/items', { name: 'Repuesto para reintentos', price: 11900, stock: 5 });
    const sale = {
      operation_id: 'pos-retry-test-0001',
      lines: [{ item_id: item.id, qty: 1 }],
      payments: [{ method: 'card', reference: 'Ensayo' }],
    };
    const countInvoices = async () => (await call('GET', '/api/invoices')).body.length;
    const before = await countInvoices();

    const original = await fetch(base + '/api/invoices', {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(sale),
    });
    assert.equal(original.status, 200);
    await original.body.cancel(); // The terminal never receives the invoice ID.

    const [retry, simultaneous] = await Promise.all([
      call('POST', '/api/invoices', sale),
      call('POST', '/api/invoices', { ...sale, lines: [{ qty: 1, item_id: item.id }] }),
    ]);
    assert.equal(retry.status, 200);
    assert.equal(simultaneous.status, 200);
    assert.equal(retry.body.id, simultaneous.body.id);
    assert.equal(await countInvoices(), before + 1);
    assert.equal(retry.body.payments.length, 1);
    assert.equal(retry.body.paid, 11900);
    assert.equal((await call('GET', `/api/items/${item.id}`)).body.stock, 4);

    const changed = await call('POST', '/api/invoices', { ...sale, payments: [] });
    assert.equal(changed.status, 409);
    assert.equal(await countInvoices(), before + 1);

    const secondSale = { ...sale, operation_id: 'pos-retry-test-0002' };
    const rejected = await call('POST', '/api/invoices', { ...secondSale, payments: [{ amount: 99999 }] });
    assert.equal(rejected.status, 400);
    assert.equal((await call('GET', `/api/items/${item.id}`)).body.stock, 4);
    const [second, secondRetry] = await Promise.all([
      call('POST', '/api/invoices', secondSale),
      call('POST', '/api/invoices', secondSale),
    ]);
    assert.equal(second.status, 200);
    assert.equal(secondRetry.status, 200);
    assert.equal(secondRetry.body.id, second.body.id);
    assert.notEqual(second.body.id, retry.body.id);
    assert.equal(await countInvoices(), before + 2);
    assert.equal((await call('GET', `/api/items/${item.id}`)).body.stock, 3);
  });

  await t.test('purchase order receive adds stock', async () => {
    const po = (await call('POST', '/api/purchase-orders', { supplier: 'Repuestos Centro', lines: [{ item_id: part.id, qty: 5 }] })).body;
    const rec = (await call('POST', `/api/purchase-orders/${po.id}/receive`, {})).body;
    assert.equal(rec.status, 'received');
    assert.equal((await call('GET', `/api/items/${part.id}`)).body.stock, 7);
  });

  await t.test('abonos: reintentar un abono confirmado registra un solo movimiento', async () => {
    const order = (await call('POST', '/api/tickets', { customer_id: cust.id, estimate: 25000 })).body;
    const url = `/api/tickets/${order.id}/deposits`;
    const deposit = { amount: 5000, method: 'transfer', operation_id: 'deposit-retry-test-0001' };
    const original = await fetch(base + url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(deposit),
    });
    assert.equal(original.status, 200);
    await original.body.cancel();
    const [retry, concurrent] = await Promise.all([call('POST', url, deposit), call('POST', url, deposit)]);
    for (const result of [retry, concurrent]) {
      assert.equal(result.status, 200);
      assert.equal(result.body.id, order.id);
      assert.equal(result.body.deposit_total, 5000);
      assert.equal(result.body.deposits.length, 1);
    }
    assert.equal((await call('POST', url, { ...deposit, amount: 6000 })).status, 409);
    const invoice = (await call('POST', `/api/tickets/${order.id}/invoice`)).body;
    assert.equal(invoice.paid, 5000);
    const afterInvoicing = await call('POST', url, deposit);
    assert.equal(afterInvoicing.status, 200);
    assert.equal(afterInvoicing.body.invoice_id, invoice.id);
    assert.equal(afterInvoicing.body.deposits.length, 1);
    assert.equal((await call('POST', `/api/invoices/${invoice.id}/payments`, deposit)).status, 409);
  });

  await t.test('pagos: REST y MCP deduplican un pago parcial y permiten corregir un intento rechazado', async () => {
    const key = (await call('POST', '/api/api-keys', { name: 'Reintentos de caja', profile: 'operate' })).body.key;
    const headers = { cookie: '', authorization: `Bearer ${key}` };
    const client = new Client({ name: 'retry-test', version: '1' });
    await client.connect(mcpTransport(key));
    try {
      const order = (await call('POST', '/api/tickets', { customer_id: cust.id, estimate: 25000 })).body;
      const deposit = { ticket_id: order.id, amount: 5000, operation_id: 'mcp-deposit-retry-0001' };
      const firstDeposit = await client.callTool({ name: 'record_deposit', arguments: deposit });
      const retryDeposit = await call('POST', `/api/tickets/${order.id}/deposits`, { ...deposit, ticket_id: order.id + 1 }, headers);
      assert.equal(firstDeposit.structuredContent.deposit_total, 5000);
      assert.equal(retryDeposit.status, 200);
      assert.equal(retryDeposit.body.deposits.length, 1);

      const invoice = (await call('POST', `/api/tickets/${order.id}/invoice`)).body;
      const url = `/api/invoices/${invoice.id}/payments`;
      const payment = { amount: 7000, method: 'card', operation_id: 'payment-retry-test-0001' };
      assert.equal((await call('POST', url, { ...payment, operation_id: 'short' }, headers)).status, 400);
      assert.equal((await call('POST', url, { ...payment, amount: 99999 }, headers)).status, 400);
      const original = await fetch(base + url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', authorization: headers.authorization }, body: JSON.stringify(payment),
      });
      assert.equal(original.status, 200);
      await original.body.cancel();
      const retry = await client.callTool({ name: 'record_payment', arguments: { ...payment, invoice_id: invoice.id } });
      assert.equal(retry.isError, undefined);
      assert.deepEqual([retry.structuredContent.paid, retry.structuredContent.balance, retry.structuredContent.payments.length], [12000, 13000, 2]);
      assert.equal((await call('POST', url, { ...payment, reference: 'Otro' }, headers)).status, 409);

      const finalPayment = { operation_id: 'payment-retry-test-0002' };
      const [first, second] = await Promise.all([call('POST', url, finalPayment, headers), call('POST', url, finalPayment, headers)]);
      for (const result of [first, second]) {
        assert.equal(result.status, 200);
        assert.deepEqual([result.body.paid, result.body.balance, result.body.payments.length], [25000, 0, 3]);
      }
    } finally {
      await client.close();
    }
  });

  await t.test('deposits apply to the invoice; repair-type profit, job time and commission show in reports', async () => {
    await call('PUT', '/api/settings', { ticket_custom_fields: ['VIN'], commission_basis: 'profit' });
    const me = (await call('GET', '/api/me')).body;
    await call('PUT', `/api/users/${me.id}`, { commission_rate: 10 });
    const tk2 = (await call('POST', '/api/tickets', { customer_id: cust.id, brand: 'Apple', model: 'iPhone 13', issue: 'battery', repair_type: 'Battery replacement', custom: { VIN: 'ABC123' }, assigned_to: me.id, deposit: { amount: 20, method: 'cash' } })).body;
    assert.equal(tk2.deposit_total, 20);
    assert.equal(tk2.custom.VIN, 'ABC123');
    await call('POST', `/api/tickets/${tk2.id}/items`, { item_id: part.id });           // part cost 50
    await call('POST', `/api/tickets/${tk2.id}/items`, { description: 'Labor', unit_price: 30 });
    await call('POST', `/api/tickets/${tk2.id}/timer/start`);
    assert.ok((await call('GET', '/api/me')).body.running_timer);
    await call('POST', `/api/tickets/${tk2.id}/timer/stop`);
    await call('POST', `/api/tickets/${tk2.id}/time`, { minutes: 90 });
    const inv = (await call('POST', `/api/tickets/${tk2.id}/invoice`)).body;
    assert.equal(inv.paid, 20);
    assert.equal(inv.status, 'partial');
    assert.equal((await call('POST', `/api/tickets/${tk2.id}/deposits`, { amount: 5 })).status, 400); // invoiced → no more deposits
    // voiding returns the deposit to the ticket; re-invoicing applies it again
    await call('POST', `/api/invoices/${inv.id}/void`);
    assert.equal((await call('GET', `/api/tickets/${tk2.id}`)).body.deposit_total, 20);
    const inv2 = (await call('POST', `/api/tickets/${tk2.id}/invoice`)).body;
    assert.equal(inv2.paid, 20);
    await call('PUT', `/api/tickets/${tk2.id}`, { status: 'Entregado' });
    const rep = (await call('GET', '/api/reports')).body;
    const bt = rep.by_repair_type.find((x) => x.repair_type === 'Battery replacement');
    assert.equal(bt.jobs, 1); assert.equal(bt.revenue, 126); assert.equal(bt.cost, 50); assert.equal(bt.profit, 76); // Chile: ingresos y utilidad descuentan $24 de IVA incluido
    const tech = rep.by_technician.find((x) => x.id === me.id);
    assert.ok(tech.hours >= 1.5);
    assert.equal(tech.commission, 8); // Chile: 10% de $76 de utilidad, redondeado a pesos enteros
  });

  await t.test('webhooks validate URLs', async () => {
    assert.equal((await call('PUT', '/api/settings', { webhooks: [{ url: 'http://insecure.example' }] })).status, 400);
    const ok = await call('PUT', '/api/settings', { webhooks: [{ url: 'https://example.com/hook', events: ['ticket.created', 'bogus'] }] });
    assert.deepEqual(ok.body.webhooks, [{ url: 'https://example.com/hook', events: ['ticket.created'] }]);
    await call('PUT', '/api/settings', { webhooks: [] });
  });

  await t.test('regressions from the pre-release review', async () => {
    // payments: no negatives, no overpaying, store credit can't be overspent and is refunded on void
    const c2 = (await call('POST', '/api/customers', { first_name: 'Credit' })).body;
    await call('POST', `/api/customers/${c2.id}/store-credit`, { amount: 100 });
    const sale = (await call('POST', '/api/invoices', { customer_id: c2.id, lines: [{ description: 'Case', unit_price: 10, taxable: 0 }] })).body;
    assert.equal((await call('POST', `/api/invoices/${sale.id}/payments`, { method: 'store_credit', amount: -500 })).status, 400);
    assert.equal((await call('POST', `/api/invoices/${sale.id}/payments`, { method: 'store_credit', amount: 100 })).status, 400);
    await call('POST', `/api/invoices/${sale.id}/payments`, { method: 'store_credit', amount: 10 });
    assert.equal((await call('GET', `/api/customers/${c2.id}`)).body.store_credit, 90);
    await call('POST', `/api/invoices/${sale.id}/void`);
    assert.equal((await call('GET', `/api/customers/${c2.id}`)).body.store_credit, 100);
    // negative quantities and discounts are rejected / ignored
    assert.equal((await call('POST', '/api/invoices', { lines: [{ item_id: part.id, qty: -100 }] })).status, 400);
    const neg = (await call('POST', '/api/invoices', { lines: [{ description: 'X', unit_price: 100, taxable: 0 }], discount: -50 })).body;
    assert.equal(neg.total, 100);
    // extra retail line on a ticket invoice: stock comes back on void
    const tk3 = (await call('POST', '/api/tickets', { customer_id: cust.id, issue: 'x' })).body;
    const before = (await call('GET', `/api/items/${part.id}`)).body.stock;
    const ti = (await call('POST', `/api/tickets/${tk3.id}/invoice`, { lines: [{ item_id: part.id, qty: 2 }] })).body;
    assert.equal((await call('GET', `/api/items/${part.id}`)).body.stock, before - 2);
    // invoiced tickets are locked
    assert.equal((await call('POST', `/api/tickets/${tk3.id}/items`, { item_id: part.id })).status, 400);
    await call('POST', `/api/invoices/${ti.id}/void`);
    assert.equal((await call('GET', `/api/items/${part.id}`)).body.stock, before);
    // numeric fields can't carry HTML
    const tk4 = (await call('POST', '/api/tickets', { customer_id: cust.id, issue: 'x', warranty_days: '<img src=x onerror=alert(1)>' })).body;
    assert.equal(typeof tk4.warranty_days, 'number');
    // settings validation
    assert.equal((await call('PUT', '/api/settings', { ticket_statuses: [] })).status, 400);
    // blank stock count does not zero the stock
    const st = (await call('GET', `/api/items/${part.id}`)).body.stock;
    await call('POST', '/api/stock-count', { counts: [{ item_id: part.id, counted: '' }] });
    assert.equal((await call('GET', `/api/items/${part.id}`)).body.stock, st);
    // cross-site cookie write is blocked
    assert.equal((await call('POST', '/api/customers', { first_name: 'Evil' }, { origin: 'https://evil.example' })).status, 403);
    // forged forwarded host does not change the public URL
    await call('GET', '/health', null, { 'x-forwarded-host': 'evil.example' });
    assert.ok(!String((await call('GET', '/api/settings')).body.public_url).includes('evil'));
    // a bad % escape is a 400, not a crash
    assert.equal((await call('GET', '/api/tickets/%E0')).status, 400);
  });

  await t.test('proveedor de búsqueda configurable', async () => {
    const st = (await call('GET', '/api/settings')).body;
    assert.equal(st.supplier_search_enabled, false);
    assert.equal(st.supplier_search_name, '');
    assert.equal(st.supplier_search_url, '');
    assert.equal(st.p4c_enabled, undefined);
    const supplier = 'Parts4Cells'; // Supplier names stored by existing shops must survive.
    const low = (await call('POST', '/api/items', {
      name: 'Pantalla & táctil', supplier, supplier_sku: 'LCD + Ñ/#', stock: 0, min_stock: 2,
    })).body;
    const fallback = (await call('POST', '/api/items', {
      name: 'Batería & adhesivo', sku: 'LOCAL-123', stock: 0, min_stock: 2,
    })).body;
    const lines = [{ item_id: low.id, qty: 1 }];
    const existingPO = (await call('POST', '/api/purchase-orders', { supplier, lines })).body;
    const reorder = async () => (await call('GET', '/api/parts-order-list')).body;
    const assertNoLinks = async () => {
      const rows = await reorder();
      assert.ok(rows.some((r) => r.item_id === low.id));
      assert.ok(rows.every((r) => !('supplier_url' in r) && !('parts4cells_url' in r)));
      assert.equal((await call('GET', `/api/items/${low.id}`)).body.supplier_url, undefined);
    };
    await assertNoLinks();
    for (const url of ['http://x.cl/?q={query}', 'https://x.cl/buscar', 'https://?q={query}']) {
      assert.equal((await call('PUT', '/api/settings', { supplier_search_url: url })).status, 400);
    }
    assert.equal((await call('PUT', '/api/settings', { supplier_search_enabled: true })).status, 200);
    await assertNoLinks();
    const saved = await call('PUT', '/api/settings', {
      supplier_search_name: 'Repuestos Chile', supplier_search_url: 'https://x.cl/?q={query}',
    });
    assert.equal(saved.status, 200);
    const rows = await reorder();
    assert.ok(rows.some((r) => r.item_id === low.id));
    assert.ok(rows.some((r) => r.item_id === fallback.id));
    for (const row of rows) {
      // The full URL contains only the configured template and the encoded SKU or item name.
      assert.equal(row.supplier_url, 'https://x.cl/?q=' + encodeURIComponent(row.supplier_sku || row.name));
    }
    const item = (await call('GET', `/api/items/${low.id}`)).body;
    assert.equal(item.supplier, supplier);
    assert.equal(item.supplier_url, rows.find((r) => r.item_id === low.id).supplier_url);
    assert.equal((await call('GET', `/api/purchase-orders/${existingPO.id}`)).body.supplier, supplier);
    assert.equal((await call('POST', '/api/purchase-orders', { lines })).body.supplier, 'Repuestos Chile');
    assert.equal((await call('PUT', '/api/settings', { supplier_search_enabled: false })).status, 200);
    await assertNoLinks();
  });

  await t.test('sign out ends the session', async () => {
    const saved = cookie;
    await call('POST', '/api/logout');
    cookie = saved;
    assert.equal((await call('GET', '/api/me')).status, 401);
    cookie = '';
    await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' });
    assert.equal((await call('GET', '/api/me')).status, 200);
  });

  await t.test('clientes: REST y MCP muestran cada historial solo con su permiso de lectura', async () => {
    const customer = (await call('POST', '/api/customers', { first_name: 'Permisos de historial' })).body;
    const order = (await call('POST', '/api/tickets', { customer_id: customer.id, estimate: 11900 })).body;
    const invoice = (await call('POST', `/api/tickets/${order.id}/invoice`)).body;
    const path = `/api/customers/${customer.id}`;
    const session = (await call('GET', path)).body;
    assert.deepEqual([session.tickets[0].id, session.invoices[0].id], [order.id, invoice.id]);
    for (const areas of [[], ['tickets:read'], ['sales:read']]) {
      const key = (await call('POST', '/api/api-keys', { name: 'Historial del cliente', scopes: ['customers:read', 'customers:write', ...areas] })).body.key;
      const headers = { cookie: '', authorization: `Bearer ${key}` };
      const checkHistory = (record) => {
        assert.equal(record.tickets?.[0]?.id, areas.includes('tickets:read') ? order.id : undefined);
        assert.equal(record.invoices?.[0]?.id, areas.includes('sales:read') ? invoice.id : undefined);
        if (!areas.includes('tickets:read')) assert.equal(Object.hasOwn(record, 'tickets'), false);
        if (!areas.includes('sales:read')) assert.equal(Object.hasOwn(record, 'invoices'), false);
      };
      for (const result of [
        await call('GET', path, null, headers),
        await call('PUT', path, { last_name: 'Prueba' }, headers),
        await call('POST', path + '/store-credit', { amount: 100, reason: 'Prueba' }, headers),
      ]) {
        assert.equal(result.status, 200);
        checkHistory(result.body);
      }
      const client = new Client({ name: 'customer-history-test', version: '1' });
      await client.connect(mcpTransport(key));
      try {
        const detail = await client.callTool({ name: 'get_customer', arguments: { customer_id: customer.id } });
        checkHistory(detail.structuredContent);
        const record = await client.callTool({ name: 'fetch', arguments: { id: `customer:${customer.id}` } });
        checkHistory(JSON.parse(record.structuredContent.text));
      } finally {
        await client.close();
      }
    }
  });

  await t.test('MCP: rejects without key, works with key', async () => {
    const bad = await fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(bad.status, 401);
    const key = (await call('POST', '/api/api-keys', { name: 'test', profile: 'operate' })).body.key;
    // API key also works on REST
    assert.equal((await call('GET', '/api/tickets', null, { cookie: '', authorization: `Bearer ${key}` })).status, 200);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(mcpTransport(key));
    const listed = (await client.listTools()).tools;
    const tools = listed.map((x) => x.name);
    const taxTool = listed.find((x) => x.name === 'tax_summary');
    assert.ok(taxTool);
    assert.deepEqual(taxTool.annotations, listed.find((x) => x.name === 'shop_report').annotations);
    const monthlyTax = await client.callTool({ name: 'tax_summary', arguments: { period: '2001-02' } });
    assert.equal(monthlyTax.structuredContent.period, '2001-02');
    assert.ok(Object.hasOwn(monthlyTax.structuredContent, 'remanente_anterior'));
    assert.equal(monthlyTax.structuredContent.iva_sin_credito, 0);
    const annualTax = await client.callTool({ name: 'tax_summary', arguments: { year: 2001 } });
    assert.equal(annualTax.structuredContent.meses.length, 12);
    assert.equal(listed.find((x) => x.name === 'get_ticket').title, 'Consultar orden de trabajo');
    assert.match(client.getInstructions(), /Moneda: CLP en pesos enteros\. Los precios de venta incluyen IVA \(19%\)\./);
    for (const n of ['search', 'fetch', 'create_ticket', 'quote_repair', 'parts_reorder_list', 'book_appointment', 'record_deposit', 'log_repair_time']) assert.ok(tools.includes(n), n);
    assert.equal(listed.find((x) => x.name === 'parts_reorder_list').title, 'Lista de reposición');
    const reorder = await client.callTool({ name: 'parts_reorder_list', arguments: {} });
    assert.deepEqual(JSON.parse(reorder.content[0].text), (await call('GET', '/api/parts-order-list')).body);
    await call('PUT', '/api/settings', { supplier_search_enabled: true });
    const enabledList = await client.callTool({ name: 'parts_reorder_list', arguments: {} });
    const enabledRows = (await call('GET', '/api/parts-order-list')).body;
    assert.ok(enabledRows.length && enabledRows.every((r) => r.supplier_url));
    assert.deepEqual(JSON.parse(enabledList.content[0].text), enabledRows);
    await call('PUT', '/api/settings', { supplier_search_enabled: false, supplier_search_name: '', supplier_search_url: '' });
    const res = await client.callTool({ name: 'list_tickets', arguments: { open_only: false } });
    assert.ok(res.content[0].text.includes(tk.number));
    const made = await client.callTool({ name: 'create_ticket', arguments: { new_customer: { first_name: 'Bo', phone: '1' }, issue: 'battery', brand: 'Samsung' } });
    assert.ok(!made.isError, made.content[0].text);
    const err = await client.callTool({ name: 'update_ticket_status', arguments: { ticket_id: tk.id, status: 'Nope' } });
    assert.match(err.content[0].text, /^Estado desconocido\./);
    assert.ok(err.isError);
    await client.close();
  });

  await t.test('claves de equipo y permisos de integración', { timeout: 10000 }, async (t) => {
    const ownerCookie = cookie;
    const makeUser = async (role, name) => {
      const user = (await call('POST', '/api/users', { name, role, email: `${name}@example.invalid`, password: 'contraseña-de-prueba' })).body;
      assert.ok(user.id);
      await call('POST', '/api/login', { email: user.email, password: 'contraseña-de-prueba' });
      const headers = { cookie };
      cookie = ownerCookie;
      return { ...user, headers };
    };
    const assigned = await makeUser('tech', 'Asignada');
    const other = await makeUser('tech', 'SinAsignar');
    const manager = await makeUser('manager', 'Encargada');
    const markers = {
      passcode: '001295-private-fixture', contact: 'CONTACTO-PRUEBA@example.invalid',
      note: 'NOTA-INTERNA-PRUEBA', signature: 'data:image/png;base64,UE5HLUZJQ1RJQ0lP',
    };
    const customer = (await call('POST', '/api/customers', { first_name: 'Cliente ficticio', email: markers.contact })).body;
    let creation;
    const makeTicket = () => call('POST', '/api/tickets', { customer_id: customer.id, assigned_to: assigned.id, passcode: markers.passcode });
    if (app) {
      const delivered = Promise.withResolvers();
      const fixtureUrl = 'https://webhook.example.invalid/fixture';
      const fixtureTransport = t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, fixtureUrl);
        delivered.resolve(JSON.parse(options.body));
        return new Response(null, { status: 204 });
      });
      await call('PUT', '/api/settings', { webhooks: [{ url: fixtureUrl, events: ['ticket.created'] }] });
      try {
        creation = await makeTicket();
        // Signing may defer the simulated delivery until after the OT response.
        const sent = await delivered.promise;
        assert.equal(sent.event, 'ticket.created');
        assert.equal(JSON.stringify(sent).includes(markers.passcode), false);
      } finally {
        await call('PUT', '/api/settings', { webhooks: [] });
        fixtureTransport.mock.restore();
      }
    } else {
      creation = await makeTicket();
    }
    assert.equal(creation.status, 200, JSON.stringify(creation.body));
    const { id, tracking_code: tracking } = creation.body;
    const detail = await call('GET', `/api/tickets/${id}`);
    for (const result of [creation, detail]) {
      assert.equal(Object.hasOwn(result.body, 'passcode'), false);
      assert.equal(JSON.stringify(result.body).includes(markers.passcode), false);
    }
    await call('POST', `/api/tickets/${id}/notes`, { body: markers.note });
    const edit = await call('PUT', `/api/tickets/${id}`, { issue: 'Pantalla', signature: markers.signature, accepted_terms: (await call('GET', '/api/settings')).body.terms, passcode: '' });
    assert.equal(edit.status, 200);
    assert.equal(JSON.stringify(edit.body).includes(markers.passcode), false);
    assert.equal(JSON.stringify(await call('GET', `/api/track/${tracking}`, null, { cookie: '' })).includes(markers.passcode), false);
    const frontend = await (await fetch(base + '/app.js')).text();
    const formats = frontend.slice(frontend.indexOf('function ticketLabel('), frontend.indexOf('function docHead('));
    const printFunction = frontend.slice(frontend.indexOf('function printHTML('), frontend.indexOf('// ------------------------------------------------------------------ boot'));
    let printArea;
    const documents = [];
    runInNewContext(formats + printFunction + '\nprintHTML(ticketLabel(ticket), "label"); printHTML(ticketReceipt(ticket, trackUrl));', {
      ticket: { ...edit.body, passcode: markers.passcode }, trackUrl: '/track/' + tracking,
      esc: String, d: String, dt: String, money: String, docHead: String, S: { terms: 'Condiciones ficticias' },
      document: { getElementById: () => printArea, createElement: () => ({}), body: { appendChild: (el) => { printArea = el; } } },
      window: { print: () => documents.push({ html: printArea.innerHTML, mode: printArea.className }) }, setTimeout: (action) => action(),
    });
    assert.deepEqual(documents.map((d) => d.mode), ['label', '']);
    for (const { html } of documents) {
      assert.match(html, /Pantalla/);
      assert.equal(html.includes(markers.passcode), false);
    }
    const read = (await call('POST', '/api/api-keys', { name: 'Consulta' })).body;
    const operate = (await call('POST', '/api/api-keys', { name: 'Operativa', profile: 'operate' })).body;
    const scoped = (await call('POST', '/api/api-keys', { name: 'Solo OT', scopes: ['tickets:read'] })).body;
    const ticketWriter = (await call('POST', '/api/api-keys', { name: 'Solo escritura OT', scopes: ['tickets:write'] })).body;
    const salesWriter = (await call('POST', '/api/api-keys', { name: 'Solo escritura ventas', scopes: ['sales:write'] })).body;
    const bearer = (k) => ({ authorization: 'Bearer ' + k.key, cookie: '' });
    const reveal = (headers) => call('POST', `/api/device-passcodes/${id}/reveal`, null, headers);
    assert.equal((await reveal({ cookie: '' })).status, 401);
    assert.equal((await reveal(other.headers)).status, 403);
    assert.equal((await call('PUT', `/api/tickets/${id}`, { assigned_to: other.id }, other.headers)).status, 403);
    assert.deepEqual((await reveal(assigned.headers)).body, { passcode: markers.passcode });
    assert.deepEqual((await reveal(manager.headers)).body, { passcode: markers.passcode });
    assert.deepEqual((await reveal()).body, { passcode: markers.passcode });
    assert.equal((await reveal(bearer(read))).status, 403);
    assert.equal((await reveal(bearer(operate))).status, 403);
    const integrated = await call('GET', `/api/tickets/${id}`, null, bearer(read));
    assert.equal(integrated.status, 200);
    for (const marker of [...Object.values(markers), tracking]) {
      assert.equal(JSON.stringify(integrated.body).includes(marker), false);
    }
    assert.equal((await call('PUT', `/api/tickets/${id}`, { issue: 'Nuevo' }, bearer(read))).status, 403);
    assert.equal((await call('PUT', `/api/tickets/${id}`, { issue: 'Prueba' }, bearer(operate))).status, 200);
    assert.equal((await call('PUT', `/api/tickets/${id}`, { passcode: 'rechazar' }, bearer(operate))).status, 403);
    assert.equal((await call('GET', `/api/customers/${customer.id}`, null, bearer(scoped))).status, 403);
    assert.equal((await call('GET', `/api/tickets/${id}`, null, bearer(ticketWriter))).status, 403);
    assert.equal((await call('POST', '/api/tickets', { customer: { first_name: 'Sin permiso' } }, bearer(ticketWriter))).status, 403);
    assert.equal((await call('POST', '/api/invoices', { ticket_id: id }, bearer(salesWriter))).status, 403);
    assert.equal((await call('GET', '/api/device-passcodes/access', null, manager.headers)).status, 403);
    const log = (await call('GET', '/api/device-passcodes/access')).body.filter((event) => event.ticket_id === id);
    assert.deepEqual(log.map((event) => event.user_id), [1, manager.id, assigned.id]);
    assert.ok(log.every((event) => event.created_at));
    assert.equal(JSON.stringify(log).includes(markers.passcode), false);

    for (const key of [read, operate, scoped]) {
      const client = new Client({ name: 'permisos', version: '1' });
      await client.connect(mcpTransport(key.key));
      assert.equal((await client.listTools()).tools.some((tool) => tool.name === 'create_ticket'), key === operate);
      if (key === scoped) {
        const denied = await client.callTool({ name: 'fetch', arguments: { id: 'customer:' + customer.id } });
        assert.equal(denied.isError, true);
      }
      for (const query of [{ name: 'get_ticket', arguments: { ticket: id } }, { name: 'fetch', arguments: { id: 'ticket:' + id } }]) {
        const answer = await client.callTool(query);
        assert.ok(!answer.isError);
        for (const marker of [...Object.values(markers), tracking]) {
          assert.equal(JSON.stringify(answer.content).includes(marker), false);
          assert.equal(JSON.stringify(answer.structuredContent).includes(marker), false);
        }
        if (query.name === 'fetch') assert.equal(JSON.parse(answer.structuredContent.text).number, creation.body.number);
      }
      await client.close();
    }
    const rpc = { method: 'POST', headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) };
    const writeRpc = { ...rpc, headers: { ...rpc.headers, ...bearer(read) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_ticket', arguments: { customer_id: customer.id, issue: 'Sin permiso' } } }) };
    const refused = await (await fetch(base + '/mcp', writeRpc)).json();
    assert.ok(refused.result?.isError || refused.error);
    assert.equal((await fetch(base + '/mcp/' + read.key, rpc)).status, 401);
    await call('DELETE', '/api/api-keys/' + (await call('GET', '/api/api-keys')).body.find((k) => k.name === read.name).id);
    assert.equal((await call('GET', `/api/tickets/${id}`, null, bearer(read))).status, 401);
    assert.equal((await fetch(base + '/mcp', { ...rpc, headers: { ...rpc.headers, ...bearer(read) } })).status, 401);
    assert.equal((await call('PUT', `/api/tickets/${id}`, { status: 'Entregado' })).status, 200);
    assert.equal((await call('PUT', `/api/tickets/${id}`, { status: 'Nuevo' })).status, 200);
    assert.equal((await reveal()).status, 404);
  });

  await t.test('launch review fixes', async () => {
    const mkCust = async (n) => (await call('POST', '/api/customers', { first_name: n })).body;
    // 1. open tickets are found even when many closed tickets have older due dates
    const old = await mkCust('Old');
    for (let i = 0; i < 6; i++) {
      const x = (await call('POST', '/api/tickets', { customer_id: old.id, issue: 'old', due_date: '2020-01-0' + (i + 1) })).body;
      await call('PUT', `/api/tickets/${x.id}`, { status: 'Entregado' });
    }
    const fresh = (await call('POST', '/api/tickets', { customer_id: old.id, issue: 'new', due_date: '2099-01-01' })).body;
    const openList = (await call('GET', '/api/tickets?open=1&limit=3')).body;
    assert.ok(openList.some((x) => x.id === fresh.id), 'open ticket missing from limited open list');
    assert.equal((await call('GET', '/api/customers?limit=abc')).status, 200);

    // 2 + 3. excess deposit credit goes to the ticket's own customer, and can't be handed out twice by a void
    const alice = await mkCust('Alice'); const bob = await mkCust('Bob');
    const tk3 = (await call('POST', '/api/tickets', { customer_id: alice.id, issue: 'x', deposit: { amount: 100, method: 'cash' } })).body;
    await call('POST', `/api/tickets/${tk3.id}/items`, { description: 'Labor', unit_price: 60, taxable: false });
    const inv3 = (await call('POST', `/api/tickets/${tk3.id}/invoice`, { customer_id: bob.id })).body;
    assert.equal(inv3.customer_id, alice.id);
    assert.equal((await call('GET', `/api/customers/${bob.id}`)).body.store_credit, 0);
    const credit = Math.round((100 - inv3.total) * 100) / 100;
    assert.ok(credit > 0);
    assert.equal((await call('GET', `/api/customers/${alice.id}`)).body.store_credit, credit);
    const spend = (await call('POST', '/api/invoices', { customer_id: alice.id, lines: [{ description: 'Case', unit_price: credit, taxable: false }], payments: [{ method: 'store_credit' }] })).body;
    assert.equal(spend.status, 'paid');
    const v = await call('POST', `/api/invoices/${inv3.id}/void`);
    assert.equal(v.status, 400, 'void must be blocked while the credit it created is spent');
    assert.equal((await call('GET', `/api/customers/${alice.id}`)).body.store_credit, 0);

    // 4. clients can't mark their own lines as ticket parts (skipping stock) or sell negative quantities
    const item = (await call('POST', '/api/items', { name: 'Charger', kind: 'product', price: 25, cost: 6, stock: 10 })).body;
    await call('POST', '/api/invoices', { lines: [{ item_id: item.id, qty: 3, from_ticket: true }] });
    assert.equal((await call('GET', `/api/items/${item.id}`)).body.stock, 7);
    assert.equal((await call('POST', '/api/invoices', { lines: [{ item_id: item.id, qty: -5, from_ticket: true }] })).status, 400);

    // 8. bad input gets a clear 400, not a server error
    assert.equal((await call('POST', '/api/appointments', { customer_id: 999999, starts_at: '2030-01-01T10:00' })).status, 400);
    assert.equal((await call('POST', '/api/stock-count', {})).status, 400);
    await call('POST', '/api/items', { name: 'A', sku: 'DUPE-1' });
    assert.equal((await call('POST', '/api/items', { name: 'B', sku: 'DUPE-1' })).status, 400);
    const imp = await call('POST', '/api/items/import', { items: [{ name: 'C', sku: 'NEW-1' }, { name: 'D', sku: 'DUPE-1' }] });
    assert.equal(imp.status, 400);
    assert.ok(!(await call('GET', '/api/items?q=NEW-1')).body.some((x) => x.sku === 'NEW-1'), 'import must be all-or-nothing');

    // 5. device passcodes never reach the AI assistant
    const pc = (await call('POST', '/api/tickets', { customer_id: alice.id, issue: 'screen', passcode: '482916' })).body;
    const key = (await call('POST', '/api/api-keys', { name: 'pc' })).body.key;
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(mcpTransport(key));
    for (const [name, args] of [['get_ticket', { ticket: pc.number }], ['fetch', { id: `ticket:${pc.id}` }], ['list_tickets', {}]]) {
      const r = await client.callTool({ name, arguments: args });
      assert.ok(!JSON.stringify(r).includes('482916'), `${name} leaked the passcode`);
    }
    await client.close();
  });
});

test('agenda: las fechas son válidas y un teléfono compartido exige elegir al cliente', async () => {
  const first = (await call('POST', '/api/customers', { first_name: 'Ana Agenda', phone: '+56 9 4444 3344' })).body;
  const chosen = (await call('POST', '/api/customers', { first_name: 'Rosa Agenda', phone: '944443344' })).body;
  const unique = (await call('POST', '/api/customers', { first_name: 'Cliente único', phone: '(9) 4444-3355' })).body;
  const date = '2028-02-29';
  const appointment = { starts_at: date + 'T10:30:00', title: 'Revisión de equipo' };
  const list = '/api/appointments?from=' + date + '&to=' + date;
  assert.deepEqual((await call('GET', list)).body, []);
  for (const starts_at of ['2027-02-29T10:30', '2028-13-40T29:99', date + 'T24:00', date + 'T10:30Z']) {
    assert.equal((await call('POST', '/api/appointments', { ...appointment, starts_at })).status, 400);
  }
  const shared = await call('POST', '/api/appointments', { ...appointment, name: chosen.first_name, phone: first.phone });
  assert.equal(shared.status, 409);
  assert.match(shared.body.error, /comparten este teléfono/);
  assert.deepEqual((await call('GET', list)).body, []);
  const reserved = await call('POST', '/api/appointments', { ...appointment, phone: first.phone, customer_id: chosen.id });
  assert.equal(reserved.status, 200);
  assert.deepEqual([reserved.body.customer_id, reserved.body.starts_at], [chosen.id, date + 'T10:30']);
  const automatic = await call('POST', '/api/appointments', { ...appointment, phone: '+56 9 4444 3355' });
  assert.equal(automatic.status, 200);
  assert.equal(automatic.body.customer_id, unique.id);
  const unlinked = await call('POST', '/api/appointments', { ...appointment, phone: '+56 9 4444 3366' });
  assert.equal(unlinked.status, 200);
  assert.equal(unlinked.body.customer_id, null);
  // Only the MCP server may mark a booking as made by AI.
  const forged = await call('POST', '/api/appointments', { ...appointment, source: 'ai' });
  assert.equal(forged.status, 200);
  assert.equal(forged.body.source, 'staff');
  assert.equal((await call('PUT', '/api/appointments/' + forged.body.id, { status: 'cancelled' })).status, 200);

  const path = '/api/appointments/' + reserved.body.id;
  assert.equal((await call('PUT', path, { starts_at: date + 'T10:67' })).status, 400);
  assert.equal((await call('GET', list)).body.find((row) => row.id === reserved.body.id).starts_at, date + 'T10:30');
  const moved = await call('PUT', path, { starts_at: date + 'T11:45:10' });
  assert.equal(moved.status, 200);
  assert.deepEqual([moved.body.starts_at, moved.body.customer_id], [date + 'T11:45', chosen.id]);

  const { timezone } = (await call('GET', '/api/settings')).body;
  try {
    assert.equal((await call('PUT', '/api/settings', { timezone: 'America/New_York' })).status, 200);
    for (const [method, url] of [['POST', '/api/appointments'], ['PUT', path]]) {
      assert.equal((await call(method, url, { ...appointment, starts_at: '2024-03-10T02:30' })).status, 400);
    }
  } finally {
    await call('PUT', '/api/settings', { timezone });
  }
  const key = (await call('POST', '/api/api-keys', { name: 'Agenda', scopes: ['appointments:write'] })).body.key;
  const client = new Client({ name: 'appointment-test', version: '1' });
  await client.connect(mcpTransport(key));
  try {
    const conflict = await client.callTool({ name: 'book_appointment', arguments: { ...appointment, phone: first.phone } });
    assert.equal(conflict.isError, true);
    assert.match(conflict.content[0].text, /comparten este teléfono/);
    const accepted = await client.callTool({ name: 'book_appointment', arguments: { ...appointment, phone: first.phone, customer_id: chosen.id } });
    assert.equal(accepted.structuredContent.customer_id, chosen.id);
    assert.equal((await call('GET', list)).body.find((row) => row.id === accepted.structuredContent.id).source, 'ai');
  } finally {
    await client.close();
  }
});

test('chile: recursos de apariencia clara y oscura', async () => {
  const html = await fetch(base + '/');
  const markup = await html.text();
  assert.match(markup, /<script src="\/theme\.js"><\/script>/);
  assert.match(markup, /<link rel="icon" href="\/logo\.svg"/);
  assert.match(markup, /<link rel="stylesheet" href="\/brand\.css"/);
  const theme = await fetch(base + '/theme.js');
  assert.equal(theme.status, 200);
  assert.match(theme.headers.get('content-security-policy'), /script-src 'self'/);
  const source = await theme.text();
  const applied = {};
  const picker = { matches: () => true, value: 'system' };
  const events = {};
  const system = { matches: true, addEventListener: (event, handler) => { events[event] = handler; } };
  let saved = null;
  runInNewContext(source, {
    matchMedia: () => system,
    localStorage: { getItem: () => saved, setItem: (_, value) => { saved = value; } },
    window: { addEventListener: (event, handler) => { events[event] = handler; } },
    document: {
      documentElement: { dataset: applied },
      querySelectorAll: () => [picker],
      addEventListener: (event, handler) => { events.pick = handler; },
    },
  });
  assert.deepEqual([applied.theme, picker.value], ['light', 'light']);
  picker.value = 'dark';
  events.pick({ target: picker });
  assert.deepEqual([applied.theme, saved], ['dark', 'dark']);
  system.matches = false;
  events.change();
  assert.equal(applied.theme, 'dark');
  saved = 'system';
  events.storage({ key: 'orp-theme' });
  assert.deepEqual([applied.theme, picker.value], ['light', 'system']);
  system.matches = true;
  events.change();
  assert.equal(applied.theme, 'dark');
  saved = null;
  events.storage({ key: 'orp-theme' });
  assert.deepEqual([applied.theme, picker.value], ['light', 'light']);
  const [logo, brand] = await Promise.all([fetch(base + '/logo.svg'), fetch(base + '/brand.css')]);
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get('content-type'), /^image\/svg\+xml/);
  assert.match(await logo.text(), /<rect[^>]+fill="#5234bb"/i);
  assert.equal(brand.status, 200);
  assert.match(await brand.text(), /--lavender: #dcd1ff;/);
});

test('chile: el navegador recibe la carga inicial y el diálogo nativo', async () => {
  const response = await fetch(base + '/');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /role="status"[^>]*>[\s\S]*?Abriendo Fixsum/);
  assert.match(html, /<dialog id="modal"/);
  const css = await fetch(base + '/app.css');
  assert.equal(css.status, 200);
  assert.match(await css.text(), /prefers-reduced-motion: reduce/);
});

test('fixsum: la jornada persiste y distingue entrada de salida', async () => {
  await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' });
  const start = (await call('POST', '/api/clock/in')).body;
  assert.equal(start.clocked_in, true);
  assert.ok(start.clock_in);
  assert.equal(start.clock_out, null);
  assert.equal((await call('POST', '/api/clock/in')).body.clock_in, start.clock_in);
  assert.equal((await call('POST', '/api/clock/typo')).status, 400);
  assert.equal((await call('GET', '/api/me')).body.clocked_in, true);
  const end = (await call('POST', '/api/clock/out')).body;
  assert.equal(end.clocked_in, false);
  assert.ok(end.clock_out >= start.clock_in);
  assert.equal((await call('GET', '/api/me')).body.clock_out, end.clock_out);
});

test('fixsum: opciones reutilizables para marca, equipo, problema y servicio', async () => {
  const endpoint = '/api/ticket-options';
  const original = (await call('GET', endpoint)).body;
  assert.ok(original.brands.includes('Apple'));
  assert.ok(original.issues.includes('No carga'));
  assert.equal((await call('POST', endpoint, { kind: 'model', name: 'Modelo Z' })).status, 400);
  assert.equal((await call('POST', endpoint, { kind: 'brand', name: ' Marca Z ' })).status, 200);
  assert.equal((await call('POST', endpoint, { kind: 'brand', name: 'MARCA Z' })).status, 200);
  assert.equal((await call('POST', endpoint, { kind: 'model', brand: 'Marca Z', name: 'Modelo Z' })).status, 200);
  assert.equal((await call('POST', endpoint, { kind: 'issue', name: 'Pantalla se apaga al cerrar' })).status, 200);
  assert.equal((await call('POST', endpoint, { kind: 'repair', name: 'Cambio de bisagra' })).status, 200);
  const options = (await call('GET', endpoint)).body;
  assert.equal(options.brands.filter((b) => b.toLowerCase() === 'marca z').length, 1);
  assert.ok(options.models.some((m) => m.brand === 'Marca Z' && m.name === 'Modelo Z'));
  assert.ok(options.issues.includes('Pantalla se apaga al cerrar'));
  assert.ok(options.repairs.includes('Cambio de bisagra'));
});

test('fixsum: modelos de celular integrados y opciones propias del taller', async () => {
  const endpoint = '/api/ticket-options';
  const { body: catalog } = await call('GET', endpoint);
  const builtIn = catalog.models.filter((m) => m.device_type === 'Phone');
  const examples = {
    Apple: 'iPhone 13 mini', Asus: 'ROG Phone 8 Pro', Dell: 'Venue Pro', HP: 'Elite x3',
    Huawei: 'P30 Lite', Lenovo: 'Legion Phone Duel 2', LG: 'K52', Motorola: 'Moto G54 5G',
    Samsung: 'Galaxy A15 5G', Sony: 'Xperia 10 VI', Xiaomi: 'Redmi Note 13 Pro+ 5G',
  };
  assert.ok(builtIn.length >= 400);
  for (const [brand, name] of Object.entries(examples)) {
    assert.ok(catalog.brands.includes(brand), brand);
    assert.ok(builtIn.some((m) => m.brand === brand && m.name === name), `${brand} ${name}`);
  }
  const { status } = await call('POST', '/api/prices', {
    brand: 'Apple', model: 'MacBook Air M1', repair: 'Cambio de teclado', price: 59900,
  });
  assert.equal(status, 200);
  await call('POST', endpoint, { kind: 'model', brand: 'samsung', name: 'galaxy a15 5g' });
  const { body: extended } = await call('GET', endpoint);
  assert.deepEqual(extended.models.filter((m) => m.name.toLowerCase() === 'galaxy a15 5g'), [
    { brand: 'Samsung', name: 'Galaxy A15 5G', device_type: 'Phone' },
  ]);
  assert.deepEqual(extended.models.find((m) => m.name === 'MacBook Air M1'), { brand: 'Apple', name: 'MacBook Air M1' });
  assert.ok(extended.models.some((m) => m.brand === 'Marca Z' && m.name === 'Modelo Z'));
});

test('fixsum: variantes de precios y cotizador público de celulares', async () => {
  const guest = { cookie: '' };
  const endpoint = '/api/quotes/phones';
  const page = await fetch(base + '/cotizar');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(await page.text(), /<script src="\/quote\.js" defer><\/script>/);
  assert.equal((await call('GET', '/api/prices', null, guest)).status, 401);
  assert.equal((await call('POST', '/api/prices/phone-examples', {}, guest)).status, 401);
  assert.deepEqual((await call('GET', endpoint, null, guest)).body.prices, []);

  const item = await call('POST', '/api/items', { name: 'Pantalla interna para cotizador', cost: 29000, price: 39990, stock: 4 });
  const screen = { brand: 'Apple', model: 'iPhone 13', repair: 'Cambio de pantalla', device_type: 'Phone', minutes: 90, warranty_days: 90 };
  const oled = await call('POST', '/api/prices', { ...screen, variant: 'OLED alternativo', price: 99990.4, published: true, item_id: item.body.id });
  assert.equal(oled.status, 200);
  assert.equal(oled.body.price, 99990);
  const incell = await call('POST', '/api/prices', { ...screen, variant: 'Incell alternativo', price: 69990 });
  assert.equal(incell.status, 200);
  assert.equal((await call('POST', '/api/prices', { ...screen, variant: 'oled alternativo', price: 50000 })).status, 400);
  assert.equal((await call('POST', '/api/prices', { ...screen, price: 150000, published: true })).status, 400);
  assert.equal((await call('POST', '/api/prices', { ...screen, model: 'MacBook Air M1', device_type: '', variant: 'Original', price: 150000, published: true })).status, 400);
  assert.equal((await call('PUT', '/api/prices/' + oled.body.id, { price: 0 })).status, 400);

  const publicResult = await call('GET', endpoint + '?published=0', null, guest);
  assert.deepEqual(publicResult.body.prices, [{
    ...Object.fromEntries(Object.entries(screen).filter(([key]) => key !== 'device_type')),
    variant: 'OLED alternativo', price: 99990,
  }]);
  assert.deepEqual(Object.keys(publicResult.body.store).sort(), ['address', 'name', 'phone']);
  const internal = await call('GET', '/api/quote?device=iPhone%2013&repair=pantalla%20Incell');
  assert.equal(internal.body.matches[0].variant, 'Incell alternativo');
  assert.equal((await call('PUT', '/api/prices/' + oled.body.id, { published: false })).status, 200);
  assert.deepEqual((await call('GET', endpoint, null, guest)).body.prices, []);

  const imported = await call('POST', '/api/prices/phone-examples', { published: true });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.ok(imported.body.added >= 180);
  assert.equal(imported.body.skipped, 2);
  assert.deepEqual((await call('POST', '/api/prices/phone-examples')).body, { added: 0, skipped: imported.body.added + 2 });
  const allPrices = (await call('GET', '/api/prices')).body;
  assert.equal(allPrices.find((p) => p.id === oled.body.id).item_id, item.body.id);
  const original = allPrices.find((p) => p.model === 'iPhone 13' && p.repair === screen.repair && p.variant === 'Original');
  assert.equal(original.published, 0);
  assert.equal((await call('PUT', '/api/prices/' + original.id, { price: 159990, published: true })).status, 200);
  assert.equal((await call('GET', endpoint, null, guest)).body.prices[0].price, 159990);
  assert.equal((await call('DELETE', '/api/prices/' + original.id)).status, 200);
  assert.deepEqual((await call('GET', endpoint, null, guest)).body.prices, []);
});

test('fixsum: compras de stock con crédito y sin respaldo se reflejan por separado', async () => {
  await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' });
  const initial = (await call('GET', '/api/tax/month')).body;
  const date = initial.period + '-01';
  const item = (await call('POST', '/api/items', { name: 'Pantalla recuperada para prueba', cost: 0, price: 11900 })).body;
  const endpoint = `/api/items/${item.id}/purchase`;
  const informal = await call('POST', endpoint, { qty: 2, date, doc_type: 'sin_documento', total: 10000, iva_credit: true, deductible: true });
  assert.equal(informal.status, 200, JSON.stringify(informal.body));
  assert.deepEqual([informal.body.stock, informal.body.cost, informal.body.non_deductible_cost], [2, 5000, 5000]);
  assert.equal((await call('POST', endpoint, { qty: 2, date, doc_type: 'factura', net: 20000, iva_credit: true })).status, 400);
  assert.equal((await call('GET', `/api/items/${item.id}`)).body.stock, 2);
  const formal = await call('POST', endpoint, { qty: 2, date, doc_type: 'factura', net: 20000, iva_credit: true, folio: '778' });
  assert.deepEqual([formal.body.stock, formal.body.cost, formal.body.non_deductible_cost], [4, 7500, 2500]);
  const expense = (await call('GET', `/api/expenses?from=${date}&to=${date}`)).body.find((e) => e.inventory_item_id === item.id && e.doc_type === 'sin_documento');
  assert.deepEqual([expense.iva, expense.iva_credit, expense.deductible, expense.inventory_qty], [0, 0, 0, 2]);
  assert.equal((await call('PUT', `/api/expenses/${expense.id}`, { total: 1 })).status, 400);
  assert.equal((await call('DELETE', `/api/expenses/${expense.id}`)).status, 400);
  const invoice = await call('POST', '/api/invoices', { lines: [{ item_id: item.id }] });
  assert.equal(invoice.status, 200);
  assert.deepEqual([invoice.body.lines[0].unit_cost, invoice.body.lines[0].non_deductible_cost, invoice.body.tax], [7500, 2500, 1900]);
  const summary = (await call('GET', '/api/tax/month?period=' + initial.period)).body;
  assert.equal(summary.compras.undocumented - initial.compras.undocumented, 10000);
  assert.equal(summary.compras.with_credit - initial.compras.with_credit, 23800);
  assert.equal(summary.iva_credito - initial.iva_credito, 0);
  assert.equal(summary.compras_sin_conciliar - initial.compras_sin_conciliar, 1);
  assert.equal(summary.resultado.gastos - initial.resultado.gastos, 0);
  assert.equal(summary.resultado.costo_no_deducible - initial.resultado.costo_no_deducible, 2500);
  assert.equal(summary.resultado.costo_ventas - initial.resultado.costo_ventas, 5000);
});

test('fixsum: crear repuesto en una orden guarda stock y gasto de forma atómica', async () => {
  const customer = (await call('POST', '/api/customers', { first_name: 'Prueba stock' })).body;
  const ticket = (await call('POST', '/api/tickets', { customer_id: customer.id, issue: 'Pantalla rota' })).body;
  const endpoint = `/api/tickets/${ticket.id}/new-item`;
  const item = { name: 'Repuesto OT atómico', sku: 'FIXSUM-PART-TEST', kind: 'part', price: 19900, use_qty: 2 };
  const purchase = { doc_type: 'sin_documento', date: '2026-10-22', qty: 1, total: 10000 };
  assert.equal((await call('POST', endpoint, { item, purchase })).status, 400);
  assert.deepEqual((await call('GET', '/api/items?q=FIXSUM-PART-TEST')).body, []);
  const accepted = await call('POST', endpoint, { item, purchase: { ...purchase, qty: 3, total: 30000 } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const [line] = accepted.body.items;
  assert.deepEqual([line.qty, line.non_deductible_cost], [2, 10000]);
  assert.equal((await call('GET', `/api/items/${line.item_id}`)).body.stock, 1);
  const rows = (await call('GET', '/api/expenses?from=2026-10-22&to=2026-10-22')).body.filter((row) => row.inventory_item_id === line.item_id);
  assert.equal(rows.length, 1);
  const po = (await call('POST', '/api/purchase-orders', { lines: [{ item_id: line.item_id, qty: 2, unit_cost: 5000 }] })).body;
  const receive = `/api/purchase-orders/${po.id}/receive`;
  const poLine = po.lines[0].id;
  assert.equal((await call('POST', receive, { lines: [{ line_id: poLine, qty: 1 }, { line_id: poLine, qty: 2 }] })).status, 400);
  assert.equal((await call('GET', `/api/items/${line.item_id}`)).body.stock, 1);
  const received = await call('POST', receive, { supplier_purchase: { ...purchase, qty: 100, total: 15000 } });
  assert.equal(received.body.status, 'received');
  assert.equal((await call('GET', `/api/items/${line.item_id}`)).body.stock, 3);
});

test('fixsum: una venta de orden aplica el abono y cobra solo el saldo confirmado', async () => {
  const customer = (await call('POST', '/api/customers', { first_name: 'Prueba abono' })).body;
  const order = (await call('POST', '/api/tickets', { customer_id: customer.id, estimate: 25000, deposit: { amount: 5000 } })).body;
  const basePath = `/api/tickets/${order.id}`;
  assert.equal((await call('POST', basePath + '/deposits', { amount: 1000, method: 'unknown' })).status, 400);
  const preview = (await call('GET', basePath + '/invoice-preview')).body;
  assert.deepEqual(preview, { total: 25000, deposit_total: 5000, balance: 20000, excess: 0, line_count: 1 });
  assert.equal((await call('POST', basePath + '/invoice', { expected_balance: 21000 })).status, 409);
  const partial = await call('POST', basePath + '/invoice', { expected_balance: preview.balance, payments: [{ amount: 7000, method: 'transfer' }] });
  assert.equal(partial.status, 200);
  assert.deepEqual([partial.body.deposit_total, partial.body.paid, partial.body.balance, partial.body.status], [5000, 12000, 13000, 'partial']);
  const final = await call('POST', `/api/invoices/${partial.body.id}/payments`, { amount: 13000, method: 'cash' });
  assert.deepEqual([final.body.deposit_total, final.body.paid, final.body.balance, final.body.status], [5000, 25000, 0, 'paid']);
});

test('chile: helpers de IVA', () => {
  const { splitGross, addIva, netPrice } = require('../src/chile');
  assert.deepEqual(splitGross(11900, 19), { net: 10000, iva: 1900 });
  assert.deepEqual(splitGross(10000, 19), { net: 8403, iva: 1597 });
  assert.deepEqual(splitGross(0, 19), { net: 0, iva: 0 });
  assert.deepEqual(addIva(10000, 19), { net: 10000, iva: 1900, total: 11900 });
  assert.equal(netPrice(11900, 1, 19), 10000);
  assert.equal(netPrice(5000, 0, 19), 5000);
});

test('chile: iva incluido', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  let inv = (await call('POST', '/api/invoices', { lines: [{ description: 'Pantalla', unit_price: 11900, taxable: 1 }] })).body;
  assert.equal(inv.total, 11900); assert.equal(inv.tax, 1900);
  inv = (await call('POST', '/api/invoices', { lines: [{ description: 'Batería', unit_price: 10000, taxable: 1 }] })).body;
  assert.equal(inv.total, 10000); assert.equal(inv.tax, 1597);
  // iva incluido con exento y descuento (Foco de revisión 1)
  inv = (await call('POST', '/api/invoices', { discount: 1690, lines: [
    { description: 'Afecto', unit_price: 11900, taxable: 1 }, { description: 'Exento', unit_price: 5000, taxable: 0 }] })).body;
  assert.equal(inv.subtotal, 16900); assert.equal(inv.total, 15210); assert.equal(inv.tax, 1710);
});

test('chile: reportes en neto', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const before = (await call('GET', '/api/reports')).body;
  const item = (await call('POST', '/api/items', { name: 'Repuesto test', cost: 5000, price: 11900, stock: 5 })).body;
  assert.equal((await call('POST', '/api/invoices', { lines: [{ item_id: item.id }] })).status, 200);
  const after = (await call('GET', '/api/reports')).body;
  assert.equal(after.sales.net_revenue - before.sales.net_revenue, 10000);
  assert.equal(after.sales.gross_profit - before.sales.gross_profit, 5000);
});

test('inventario: el conteo de stock bajo supera el límite de la lista y excluye servicios e inactivos', async () => {
  const prior = (await call('GET', '/api/reports')).body.low_stock;
  const recorded = [];
  try {
    for (let index = 0; index < 24; index++) {
      const result = await call('POST', '/api/items', { name: `Repuesto bajo mínimo ${index}`, stock: 0, min_stock: 2 });
      assert.equal(result.status, 200);
      recorded.push(result.body.id);
    }
    const service = await call('POST', '/api/items', { name: 'Servicio excluido del stock', kind: 'service', min_stock: 2 });
    assert.equal(service.status, 200);
    recorded.push(service.body.id);
    const inactive = recorded.shift();
    assert.equal((await call('DELETE', `/api/items/${inactive}`)).status, 200);
    assert.equal((await call('GET', '/api/reports')).body.low_stock, prior + 23);
  } finally {
    for (const itemId of recorded) await call('DELETE', `/api/items/${itemId}`);
  }
});

test('saldo a favor: el ajuste se revierte si falla la auditoría', () => {
  require('node:child_process').execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const db = require('./src/db');
    const driver = require('./src/drivers/node').nodeDriver(':memory:');
    db.setDriver(driver);
    db.migrate();
    const S = require('./src/services');
    const customer = S.saveCustomer({ first_name: 'Cliente de prueba' });
    const actor = { name: 'Encargado de prueba' };
    const input = { customer_id: customer.id, amount: 1500, reason: 'Ajuste de prueba' };
    driver.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'fallo de prueba'); END");
    assert.throws(() => S.addStoreCredit(input, actor), /fallo de prueba/);
    assert.equal(S.getCustomer(customer.id).store_credit, 0);
    driver.exec('DROP TRIGGER reject_audit');
    assert.equal(S.addStoreCredit(input, actor).store_credit, 1500);
    const detail = JSON.parse(db.get("SELECT detail FROM audit_log WHERE action = 'store_credit'").detail);
    assert.deepEqual([detail.balance_before, detail.balance_after], [0, 1500]);
    driver.close();
  `], { stdio: 'inherit' });
});

test('chile: migración de estados de OT existentes', () => {
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    const { nodeDriver } = require('./src/drivers/node');
    const { setDriver, migrate, run, all } = require('./src/db');
    setDriver(nodeDriver(path.join(process.env.DATA_DIR, 'estados.db')));
    migrate();
    // Simula una instalación con las cuatro migraciones anteriores aplicadas.
    run('DELETE FROM _migrations WHERE id = 5');
    run("INSERT INTO customers (id, first_name) VALUES (1, 'Ana')");
    run("INSERT INTO tickets (number, customer_id, status, tracking_code, closed_at) VALUES (?, 1, ?, ?, ?)", 'OT-1', 'Ready for pickup', 'a', null);
    run("INSERT INTO tickets (number, customer_id, status, tracking_code, closed_at) VALUES (?, 1, ?, ?, ?)", 'OT-2', 'Completed', 'b', '2026-11-01');
    run("INSERT INTO tickets (number, customer_id, status, tracking_code) VALUES (?, 1, ?, ?)", 'OT-3', 'En revisión externa', 'c');
    run('INSERT INTO settings VALUES (?, ?)', 'ticket_statuses', JSON.stringify(['New', 'En revisión externa', 'Ready for pickup', 'Listo para retiro', 'Completed']));
    run('INSERT INTO settings VALUES (?, ?)', 'closed_statuses', JSON.stringify(['Completed']));
    run('INSERT INTO settings VALUES (?, ?)', 'notify_statuses', JSON.stringify(['Ready for pickup']));
    migrate();
    const settings = require('./src/services').getSettings();
    assert.deepEqual(settings.ticket_statuses, ['Nuevo', 'En revisión externa', 'Listo para retiro', 'Entregado']);
    assert.deepEqual(settings.closed_statuses, ['Entregado']);
    assert.deepEqual(settings.notify_statuses, ['Listo para retiro']);
    const tickets = all('SELECT status, closed_at FROM tickets ORDER BY id');
    assert.deepEqual(tickets.map(t => [t.status, t.closed_at]), [
      ['Listo para retiro', null], ['Entregado', '2026-11-01'], ['En revisión externa', null],
    ]);
  `], { cwd: path.resolve(__dirname, '..') });
});

test('seguridad: restaura una copia antigua antes de migrar y rotar claves', () => {
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const crypto = require('node:crypto');
    const path = require('node:path');
    const { nodeDriver } = require('./src/drivers/node');
    const { setDriver, migrate, run, get, all } = require('./src/db');
    const { handle } = require('./src/app');
    const auth = require('./src/auth');
    const original = nodeDriver(':memory:');
    setDriver(original);
    const execute = original.exec;
    original.exec = (sql) => {
      if (sql.trim().startsWith('ALTER TABLE api_keys ADD COLUMN profile')) throw new Error('límite de migración ficticio');
      return execute(sql);
    };
    assert.throws(migrate, /límite de migración ficticio/);
    original.exec = execute;
    const owner = auth.saveUser({ name: 'Dueña', email: 'duena@example.invalid', password: 'contraseña-ficticia', role: 'admin' });
    const oldApiKey = 'orp_marcador-ficticio-de-integracion';
    run('INSERT INTO api_keys (name, prefix, key_hash) VALUES (?, ?, ?)', 'Antigua', 'orp_mar', crypto.createHash('sha256').update(oldApiKey).digest('hex'));
    run("INSERT INTO customers (id, first_name) VALUES (1, 'Ana')");
    const oldCode = 'MARCADOR-ANTIGUO-FICTICIO';
    run("INSERT INTO tickets (id, number, customer_id, status, tracking_code, passcode) VALUES (1, 'OT-1', 1, 'Nuevo', 'a', ?), (2, 'OT-2', 1, 'Cancelado', 'b', ?)", oldCode, oldCode);
    const backup = path.join(process.env.DATA_DIR, 'copia-restaurada.db');
    run('VACUUM INTO ?', backup);
    const restored = nodeDriver(backup);
    setDriver(restored);
    assert.equal(get('PRAGMA integrity_check').integrity_check, 'ok');
    assert.equal(get('SELECT passcode FROM tickets WHERE id = 1').passcode, oldCode);
    migrate();
    assert.equal(auth.checkApiKey(oldApiKey).scopes.every((scope) => scope.endsWith(':read')), true);

    const request = async (method, url, body, headers = {}) => {
      const tick = auth.makeSession(owner.id);
      const response = await handle(new Request('http://localhost' + url, {
        method, headers: { cookie: 'orp_session=' + tick, ...headers }, body: body && JSON.stringify(body),
      }));
      return { status: response.status, body: await response.json(), headers: response.headers };
    };
    const maintenance = '/api/device-passcodes/maintenance';
    const reveal = '/api/device-passcodes/1/reveal';
    const k1 = 'first:' + '17'.repeat(32);
    const k2 = 'second:' + '27'.repeat(32);
    process.env.DEVICE_PASSCODE_KEYS = k1;
    (async () => {
      const before = await request('GET', '/api/tickets/1');
      assert.equal(JSON.stringify(before).includes(oldCode), false);
      const legacyTrack = await request('GET', '/api/track/a');
      assert.equal(legacyTrack.status, 200);
      assert.ok(Date.parse(legacyTrack.body.expires_at) > Date.now());
      run("UPDATE tickets SET tracking_expires_at='2000-01-01T00:00:00Z' WHERE id=1");
      assert.equal((await request('GET', '/api/track/a')).status, 410);
      assert.equal((await request('POST', reveal)).status, 404);
      const { legacy_active, closed_to_clear, snapshot } = (await request('GET', maintenance)).body;
      assert.deepEqual([legacy_active, closed_to_clear], [1, 1]);
      assert.equal((await request('POST', maintenance, { snapshot })).status, 409);
      assert.equal(get('SELECT passcode FROM tickets WHERE id = 1').passcode, oldCode);
      assert.equal((await request('POST', maintenance, { snapshot, restoration_verified: true })).status, 200);
      assert.deepEqual(all('SELECT passcode FROM tickets ORDER BY id').map((row) => row.passcode), ['', '']);
      const encrypted = get('SELECT * FROM ticket_passcodes');
      assert.equal(encrypted.key_id, 'first');
      assert.equal(JSON.stringify(encrypted).includes(oldCode), false);
      assert.equal((await request('POST', reveal)).body.passcode, oldCode);

      process.env.DEVICE_PASSCODE_KEYS = k2;
      const pending = (await request('GET', maintenance)).body;
      assert.equal(pending.encrypted_to_rotate, 1);
      assert.equal((await request('POST', maintenance, { snapshot: pending.snapshot, restoration_verified: true })).status, 503);
      assert.equal(get('SELECT key_id FROM ticket_passcodes').key_id, 'first');
      process.env.DEVICE_PASSCODE_KEYS = k2 + ',' + k1;
      assert.equal((await request('POST', maintenance, { snapshot: pending.snapshot, restoration_verified: true })).status, 200);
      assert.equal(get('SELECT key_id FROM ticket_passcodes').key_id, 'second');
      process.env.DEVICE_PASSCODE_KEYS = k2;
      assert.equal((await request('POST', reveal)).body.passcode, oldCode);
      assert.equal(original.get('SELECT passcode FROM tickets WHERE id = 1', []).passcode, oldCode);

      const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
      const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
      assert.equal((await request('POST', '/mcp/' + oldApiKey, rpc, headers)).status, 401);
      process.env.MCP_LEGACY_URL_UNTIL = new Date(Date.now() + 86400000).toISOString();
      const compatible = await request('POST', '/mcp/' + oldApiKey, rpc, headers);
      assert.equal(compatible.status, 200);
      assert.ok(compatible.headers.get('sunset'));
      assert.ok(compatible.body.result.tools.length);
      assert.ok(compatible.body.result.tools.every((tool) => tool.annotations.readOnlyHint));
      process.env.MCP_LEGACY_URL_UNTIL = new Date(Date.now() - 86400000).toISOString();
      assert.equal((await request('POST', '/mcp/' + oldApiKey, rpc, headers)).status, 401);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `], { cwd: path.resolve(__dirname, '..') });
});

test('chile: rut', async () => {
  const { cleanRut, isValidRut, formatRut } = require('../src/rut');
  assert.equal(cleanRut('11.111.111-1'), '11111111-1');
  assert.equal(cleanRut(' 1.000.005-k '), '1000005-K');
  assert.equal(cleanRut('111111111'), '11111111-1');
  for (const rut of ['11.111.111-1', '76.086.428-5', '12.345.678-5', '1.000.005-K']) {
    assert.equal(isValidRut(rut), true, rut);
  }
  for (const rut of ['11.111.111-2', 'abc', '1111111111-1', '11111k11-1']) {
    assert.equal(isValidRut(rut), false, rut);
  }
  assert.equal(formatRut('123456785'), '12.345.678-5');

  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const invalid = await call('POST', '/api/customers', { first_name: 'Malo', rut: '11.111.111-2' });
  assert.deepEqual(invalid, { status: 400, body: { error: 'RUT inválido' } });
  const saved = await call('POST', '/api/customers', { first_name: 'Empresa', rut: '76.086.428-5', giro: ' Comercio ' });
  assert.equal(saved.status, 200);
  const c = saved.body;
  assert.deepEqual([c.rut, c.giro], ['76086428-5', 'Comercio']);
  for (const q of ['76086428', '76.086.428-5', '760864285']) {
    assert.ok((await call('GET', '/api/customers?q=' + encodeURIComponent(q))).body.some((x) => x.id === c.id));
  }
  assert.equal((await call('PUT', `/api/customers/${c.id}`, { phone: '555' })).body.rut, c.rut);
  assert.equal((await call('PUT', `/api/customers/${c.id}`, { rut: '' })).body.rut, '');
  assert.equal((await call('PUT', '/api/settings', { store_rut: '11.111.111-2' })).status, 400);
  const store = await call('PUT', '/api/settings', { store_rut: ' 1.000.005-k ', store_giro: ' Reparación ', store_legal_name: ' Taller SpA ' });
  assert.equal(store.status, 200);
  assert.deepEqual([store.body.store_rut, store.body.store_giro, store.body.store_legal_name], ['1000005-K', 'Reparación', 'Taller SpA']);
});

test('chile: boleta y factura', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const sin = (await call('POST', '/api/customers', { first_name: 'SinRut' })).body;
  const simpleLines = [{ description: 'Pantalla', unit_price: 11900 }];
  const invalid = await call('POST', '/api/invoices', { doc_type: 'factura', customer_id: sin.id, lines: simpleLines });
  assert.deepEqual(invalid, { status: 400, body: { error: 'Para emitir factura el cliente necesita RUT y giro' } });
  assert.equal((await call('POST', '/api/invoices', { doc_type: 'nota', lines: simpleLines })).status, 400);
  const emp = (await call('POST', '/api/customers', {
    first_name: 'Empresa', company: 'Empresa SpA', rut: '76.086.428-5', giro: 'Comercio', address: 'Calle 123',
  })).body;
  const created = await call('POST', '/api/invoices', {
    doc_type: 'factura', customer_id: emp.id, discount: 1690, lines: [
      ...simpleLines, { description: 'Exento', unit_price: 5000, taxable: 0 },
    ],
  });
  assert.equal(created.status, 200);
  const f = created.body;
  assert.deepEqual([f.doc_type, f.net, f.exempt, f.tax, f.total], ['factura', 13500, 4500, 1710, 15210]);
  assert.equal((await call('PUT', '/api/settings', { tax_rate: 10 })).status, 200);
  const reprint = (await call('GET', `/api/invoices/${f.id}`)).body;
  assert.deepEqual([reprint.tax_rate, reprint.tax], [19, 1710]);
  assert.equal((await call('PUT', '/api/settings', { tax_rate: 19 })).status, 200);
  assert.deepEqual([f.customer_company, f.customer_rut, f.customer_giro, f.customer_address], ['Empresa SpA', emp.rut, emp.giro, emp.address]);
  const b = (await call('POST', '/api/invoices', { lines: [{ description: 'Y', unit_price: 5990 }] })).body;
  assert.deepEqual([b.doc_type, b.folio], ['boleta', '']);
  assert.equal((await call('POST', `/api/invoices/${f.id}/folio`, { folio: ' 1234 ', invoice_id: b.id })).body.folio, '1234');
  assert.equal((await call('GET', `/api/invoices/${b.id}`)).body.folio, '');
  const listed = (await call('GET', '/api/invoices')).body.find((i) => i.id === f.id);
  assert.deepEqual([listed.doc_type, listed.folio], ['factura', '1234']);
  const ownerCookie = cookie;
  const technician = { name: 'Técnico folio', email: 'tecnico-folio@example.test', password: 'password123', role: 'tech' };
  assert.equal((await call('POST', '/api/users', technician)).status, 200);
  assert.equal((await call('POST', '/api/login', technician)).status, 200);
  assert.equal((await call('POST', `/api/invoices/${f.id}/folio`, { folio: '9999' })).status, 403);
  cookie = ownerCookie;
  assert.equal((await call('POST', '/api/invoices/99999/folio', { folio: '1234' })).status, 404);

  const ticket = (await call('POST', '/api/tickets', { customer_id: sin.id, issue: 'Pantalla rota', estimate: 11900 })).body;
  const fromTicket = await call('POST', `/api/tickets/${ticket.id}/invoice`, { doc_type: 'factura', customer_id: emp.id });
  assert.equal(fromTicket.status, 400);
  assert.equal((await call('GET', `/api/tickets/${ticket.id}`)).body.invoice_id, null);
  const businessTicket = (await call('POST', '/api/tickets', { customer_id: emp.id, issue: 'Pantalla rota', estimate: 11900 })).body;
  const businessSale = await call('POST', `/api/tickets/${businessTicket.id}/invoice`, { doc_type: 'factura' });
  assert.equal(businessSale.status, 200);
  assert.deepEqual([businessSale.body.doc_type, businessSale.body.customer_id], ['factura', emp.id]);

  const key = (await call('POST', '/api/api-keys', { name: 'prueba de facturas', profile: 'operate' })).body.key;
  const client = new Client({ name: 'test', version: '1' });
  try {
    await client.connect(mcpTransport(key));
    const customer = await client.callTool({ name: 'create_customer', arguments: { first_name: 'MCP', rut: '12.345.678-5', giro: 'Reparación' } });
    assert.equal(customer.structuredContent?.rut, '12345678-5');
    const args = {
      customer_id: customer.structuredContent.id, doc_type: 'factura', folio: ' 0005 ', lines: simpleLines,
      operation_id: 'mcp-invoice-test-0001',
    };
    const invoice = await client.callTool({ name: 'create_invoice', arguments: args });
    assert.deepEqual([invoice.structuredContent?.doc_type, invoice.structuredContent?.folio], ['factura', '0005']);
    const replay = await client.callTool({ name: 'create_invoice', arguments: args });
    assert.equal(replay.structuredContent?.id, invoice.structuredContent.id);
  } finally {
    await client.close();
  }
});

test('chile: gastos', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const create = async (data) => {
    const r = await call('POST', '/api/expenses', data);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const rent = await create({ date: '2026-10-05', category: 'Arriendo', doc_type: 'factura', net: 500000 });
  assert.deepEqual([rent.net, rent.iva, rent.total, rent.iva_credit], [500000, 95000, 595000, 0]);
  const invoice = await create({ date: '2026-10-06', doc_type: 'factura', total: 11900, supplier_name: 'Proveedor', supplier_rut: '76.086.428-5' });
  assert.deepEqual([invoice.net, invoice.iva, invoice.supplier_rut], [10000, 1900, '76086428-5']);
  const receipt = await create({ date: '2026-10-07', doc_type: 'boleta', total: 8990, iva_credit: 1 });
  assert.deepEqual([receipt.net, receipt.iva, receipt.iva_credit, receipt.deductible], [8990, 0, 0, 1]);
  const undocumented = await create({ date: '2026-10-08', doc_type: 'sin_documento', total: 3000 });
  assert.equal(undocumented.deductible, 0);
  const exempt = await create({ date: '2026-10-09', doc_type: 'factura_exenta', net: 4000, iva: 760, iva_credit: 1, po_id: 1, is_inventory: 1 });
  assert.deepEqual([exempt.net, exempt.iva, exempt.total, exempt.iva_credit, exempt.po_id, exempt.is_inventory], [4000, 0, 4000, 0, null, 0]);
  for (const data of [{ date: '' }, { date: '2026-02-30' }, { supplier_rut: '1-1' }, { total: 0 }, { total: 'NaN' }]) {
    assert.equal((await call('POST', '/api/expenses', { date: '2026-10-09', doc_type: 'boleta', total: 1000, ...data })).status, 400);
  }
  const listed = await call('GET', '/api/expenses?from=2026-10-05&to=2026-10-06&category=Arriendo&q=Arriendo&limit=1');
  assert.deepEqual(listed.body.map((e) => e.id), [rent.id]);
  const secondPage = await call('GET', '/api/expenses?from=2026-10-05&to=2026-10-06&limit=1&offset=1');
  assert.deepEqual(secondPage.body.map((e) => e.id), [rent.id]);
  const edit = await call('PUT', `/api/expenses/${invoice.id}`, { id: rent.id, iva: 1000, iva_credit: 0, folio: '0010' });
  assert.equal(edit.status, 200);
  assert.deepEqual([edit.body.id, edit.body.net, edit.body.iva, edit.body.total, edit.body.iva_credit], [invoice.id, 10000, 1000, 11000, 0]);
  assert.equal((await call('PUT', `/api/expenses/${invoice.id}`, { description: 'Editado' })).body.iva, 1000);
  assert.equal((await call('GET', `/api/expenses/${rent.id}`)).body.total, 595000);
  assert.deepEqual((await call('DELETE', `/api/expenses/${receipt.id}`)).body, { ok: true });
  assert.equal((await call('GET', `/api/expenses/${receipt.id}`)).status, 404);
  assert.ok((await call('GET', '/api/expenses?from=2026-10-01&to=2026-10-31')).body.length >= 4);
  const ownerCookie = cookie;
  assert.equal((await call('POST', '/api/login', { email: 'tecnico-folio@example.test', password: 'password123' })).status, 200);
  assert.equal((await call('GET', '/api/expenses')).status, 403);
  assert.equal((await call('POST', '/api/expenses', {})).status, 403);
  cookie = ownerCookie;
});

test('chile: factura del proveedor al recepcionar una OC', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const item = (await call('POST', '/api/items', { name: 'Repuesto de OC', stock: 1, cost: 2000 })).body;
  const otherItem = (await call('POST', '/api/items', { name: 'Segundo repuesto de OC' })).body;
  const created = await call('POST', '/api/purchase-orders', {
    supplier: 'Repuestos del Centro', lines: [
      { item_id: item.id, qty: 4, unit_cost: 2500 },
      { item_id: otherItem.id, qty: 2, unit_cost: 7500 },
    ],
  });
  assert.equal(created.status, 200);
  const po = created.body;
  const supplier_invoice = { folio: '99', date: '2026-10-10', net: 100000, po_id: 99999, supplier_name: 'Ignorar' };
  const path = `/api/purchase-orders/${po.id}/receive`;
  const lines = po.lines.map((line) => ({ line_id: line.id, qty: line.item_id === item.id ? 2 : 1 }));
  const expenses = async () => (await call('GET', '/api/expenses?from=2026-10-10&to=2026-10-10')).body.filter((e) => e.po_id === po.id);
  const received = await call('POST', path, { po_id: 99999, lines, supplier_invoice });
  assert.equal(received.status, 200);
  assert.equal(received.body.status, 'partial');
  const records = await expenses();
  assert.equal(records.length, 1);
  const [expense] = records;
  assert.deepEqual([expense.doc_type, expense.folio, expense.is_inventory, expense.iva, expense.iva_credit], ['factura', '99', 1, 19000, 1]);
  assert.deepEqual([expense.category, expense.supplier_name], ['Repuestos e insumos (inventario)', po.supplier]);
  assert.equal(expense.inventory_qty, 3);
  const stock = async (id) => {
    const { body } = await call('GET', `/api/items/${id}`);
    return [body.stock, body.cost];
  };
  assert.deepEqual(await stock(item.id), [3, 14000]);
  assert.deepEqual(await stock(otherItem.id), [1, 60000]);

  // A duplicate or an invalid invoice leaves the partial receipt unchanged.
  for (const invoice of [supplier_invoice, { ...supplier_invoice, folio: '100', net: -1 }]) {
    assert.equal((await call('POST', path, { lines, supplier_invoice: invoice })).status, 400);
    const unchanged = (await call('GET', `/api/purchase-orders/${po.id}`)).body;
    assert.equal(unchanged.status, 'partial');
    for (const line of unchanged.lines) assert.equal(line.received_qty, line.item_id === item.id ? 2 : 1);
    assert.deepEqual(await stock(item.id), [3, 14000]);
    assert.deepEqual(await stock(otherItem.id), [1, 60000]);
    assert.deepEqual((await expenses()).map((e) => e.id), [expense.id]);
  }
  const edited = await call('PUT', `/api/expenses/${expense.id}`, { description: 'Nota', is_inventory: 0, po_id: null });
  assert.deepEqual([edited.body.po_id, edited.body.is_inventory], [po.id, 1]);
  assert.equal((await call('PUT', `/api/expenses/${expense.id}`, { net: 90000 })).status, 400);
  assert.equal((await call('DELETE', `/api/expenses/${expense.id}`)).status, 400);
  const completed = await call('POST', path, {});
  assert.equal(completed.body.status, 'received');
  assert.deepEqual((await expenses()).map((e) => e.id), [expense.id]);
  assert.deepEqual(await stock(item.id), [5, 9400]);
  assert.deepEqual(await stock(otherItem.id), [2, 33750]);
});

test('chile: honorarios', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const payload = { date: '2026-10-15', provider_name: 'Técnico externo', provider_rut: '11.111.111-1', gross: 100000 };
  const created = await call('POST', '/api/honorarios', payload);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const h = created.body;
  assert.deepEqual([h.retention_rate, h.retention, h.net_paid, h.provider_rut], [15.25, 15250, 84750, '11111111-1']);
  for (const [date, retention] of [['2025-01-01', 14500], ['2027-01-01', 16000], ['2028-01-01', 17000]]) {
    assert.equal((await call('POST', '/api/honorarios', { ...payload, date })).body.retention, retention);
  }
  const provider = (await call('POST', '/api/honorarios', { ...payload, date: '2027-02-01', retention_mode: 'emisor' })).body;
  assert.deepEqual([provider.retention, provider.provider_ppm, provider.net_paid], [0, 16000, 100000]);
  assert.equal((await call('PUT', `/api/honorarios/${provider.id}`, { date: '2028-02-01' })).body.provider_ppm, 17000);
  assert.equal((await call('POST', '/api/honorarios', { ...payload, retention_rate: 12 })).status, 400);
  assert.equal((await call('POST', '/api/honorarios', { ...payload, retention_rate: 12, retention_reason: 'Respaldo ficticio' })).body.retention, 12000);
  assert.equal((await call('PUT', '/api/settings', { honorarios_retention_rate: -1 })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { honorarios_retention_rate: 16 })).status, 200);
  try {
    const list = (await call('GET', '/api/honorarios?from=2026-10-15&to=2026-10-15')).body;
    assert.equal(list.find((x) => x.id === h.id).retention, 15250);
    assert.equal((await call('GET', '/api/honorarios?to=2026-10-14')).body.some((x) => x.id === h.id), false);
    const updated = await call('PUT', `/api/honorarios/${h.id}`, { description: 'Editado', gross: 200000, id: 9999 });
    assert.deepEqual([updated.body.id, updated.body.retention_rate, updated.body.retention], [h.id, 15.25, 30500]);
    const fresh = await call('POST', '/api/honorarios', { ...payload, date: '2027-01-15' });
    assert.deepEqual([fresh.body.retention_rate, fresh.body.retention], [16, 16000]);
    assert.equal((await call('POST', '/api/honorarios', { ...payload, provider_rut: '1-1' })).status, 400);
    assert.equal((await call('POST', '/api/honorarios', { ...payload, gross: 0 })).status, 400);
    assert.deepEqual((await call('DELETE', `/api/honorarios/${fresh.body.id}`)).body, { ok: true });
    assert.equal((await call('DELETE', `/api/honorarios/${fresh.body.id}`)).status, 404);
  } finally {
    await call('PUT', '/api/settings', { honorarios_retention_rate: 15.25 });
  }
});

test('chile: sueldos', async () => {
  const { payrollEmployerCost } = require('../src/chile');
  const rates = { uf_value: 40000, tope_imponible_uf: 90, tope_cesantia_uf: 135.2, cesantia_indefinido: 2.4,
    cesantia_plazo_fijo: 3, sis: 0, aporte_empleador_pension: 3.5, mutual_basica: 0.93, mutual_adicional: 0 };
  let p = payrollEmployerCost({ gross_salary: 1000000, non_taxable: 50000, contract_type: 'indefinido' }, rates);
  assert.deepEqual([p.cesantia_empleador, p.aporte_empleador, p.mutual, p.employer_cost], [24000, 35000, 9300, 1118300]);
  p = payrollEmployerCost({ gross_salary: 5000000, contract_type: 'indefinido' }, rates);
  assert.deepEqual([p.base_afp, p.cesantia_empleador, p.aporte_empleador, p.mutual, p.employer_cost], [3600000, 120000, 126000, 33480, 5279480]);
  p = payrollEmployerCost({ gross_salary: 1000000, contract_type: 'plazo_fijo' }, rates);
  assert.equal(p.cesantia_empleador, 30000);

  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const start = { period: '2026-10', employee_name: 'Ana', mode: 'simple' };
  const simple = await call('POST', '/api/payroll', { ...start, employer_cost: 900000, impuesto_unico: 3000 });
  assert.equal(simple.status, 200);
  assert.deepEqual([simple.body.employer_cost, simple.body.impuesto_unico, simple.body.breakdown], [900000, 3000, {}]);
  assert.equal((await call('POST', '/api/payroll', start)).status, 400);
  assert.equal((await call('POST', '/api/payroll', { ...start, period: '2026-13', employer_cost: 1 })).status, 400);

  const data = { ...start, mode: 'avanzado', gross_salary: 1000000, non_taxable: 50000,
    employee_rut: '12.345.678-5', contract_type: 'indefinido', impuesto_unico: 2000 };
  assert.equal((await call('POST', '/api/payroll/preview', data)).status, 400);
  const parameters = { source: 'Prueba ficticia', uf_value: 40000, tope_imponible_uf: 90, tope_cesantia_uf: 135.2 };
  for (const period of [data.period, '2026-07', '2026-08']) assert.equal((await call('PUT', '/api/fiscal-parameters/' + period, parameters)).status, 200);
  const [july, august] = await Promise.all(['2026-07', '2026-08'].map((period) => call('POST', '/api/payroll/preview', { ...data, period })));
  assert.deepEqual([july.body.aporte_empleador, july.body.sis, august.body.aporte_empleador, august.body.sis], [10000, 16200, 35000, 0]);
  const preview = await call('POST', '/api/payroll/preview', data);
  assert.equal(preview.status, 200);
  const advanced = await call('POST', '/api/payroll', { ...data, employer_cost: 1, breakdown: { injected: true } });
  assert.equal(advanced.status, 200);
  const saved = advanced.body;
  assert.deepEqual(saved.breakdown, preview.body);
  assert.deepEqual([saved.employer_cost, saved.impuesto_unico, saved.employee_rut], [1118300, 2000, '12345678-5']);
  assert.equal(saved.breakdown.rates.sis, 0);
  assert.equal((await call('POST', '/api/payroll', { ...data, contract_type: 'externo' })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { payroll_rates: { sis: -1 } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { payroll_rates: { sis: '1' } })).status, 400);
  const changed = await call('PUT', '/api/settings', { payroll_rates: { sis: 1 } });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.payroll_rates.uf_value, 40845);
  try {
    const list = await call('GET', '/api/payroll?period=2026-10');
    assert.deepEqual(list.body.find((row) => row.id === saved.id).breakdown, saved.breakdown);
    assert.deepEqual((await call('GET', '/api/payroll?period=2026-11')).body, []);
    const edit = await call('PUT', `/api/payroll/${saved.id}`, { notes: 'Editado', id: simple.body.id });
    assert.equal(edit.body.id, saved.id);
    assert.deepEqual(edit.body.breakdown, saved.breakdown);
    assert.equal((await call('POST', '/api/payroll/preview', data)).body.sis, 0);
  } finally {
    await call('PUT', '/api/settings', { payroll_rates: { sis: 0 } });
  }
  const key = (await call('POST', '/api/api-keys', { name: 'Permisos sueldos' })).body.key;
  const manager = { cookie: '', authorization: `Bearer ${key}` };
  assert.equal((await call('GET', '/api/honorarios', null, manager)).status, 200);
  assert.equal((await call('GET', '/api/payroll', null, manager)).status, 403);
  assert.equal((await call('POST', '/api/payroll/preview', data, manager)).status, 403);
  assert.deepEqual((await call('DELETE', `/api/payroll/${simple.body.id}`)).body, { ok: true });
  assert.equal((await call('DELETE', `/api/payroll/${simple.body.id}`)).status, 404);
});

test('impuestos: la pantalla separa los PPM registrados de los pendientes y muestra el IDPC según el régimen', async () => {
  const response = await fetch(base + '/finanzas.js');
  assert.equal(response.status, 200);
  const source = await response.text();
  const month = { period: '2026-11', ppm: null, ppm_pagado: 0, renta: {}, pendientes: [] };
  const render = async (regime, annual = {}) => {
    const view = {};
    await runInNewContext(source + '\npageImpuestos(view);', {
      view, URLSearchParams, location: { hash: '#/impuestos' },
      GET: (url) => url.startsWith('/tax/month') ? month : {
        year: 2026, regime, meses: [month], idpc: null, ppm_pagado: 0, ppm_acumulado: null, ...annual,
      },
      esc: (value) => String(value ?? ''), pageTop: (title) => title, inp: () => '',
      money: (amount) => new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' }).format(amount),
      $: () => ({}), act: (callback) => callback,
    });
    return view.innerHTML;
  };
  const pending = await render(null);
  assert.match(pending, /Impuesto de Primera Categoría \(IDPC\) estimado<\/th><td class="right">Pendiente/);
  assert.match(pending, /Pagos Provisionales Mensuales \(PPM\) estimados del año<\/th><td class="right">Pendiente/);
  assert.match(pending, /Pagos Provisionales Mensuales \(PPM\) pagados y registrados<\/th><td class="right">\$0/);
  assert.doesNotMatch(pending, /Caja registrada|Resultado comercial|Total F29/);
  assert.doesNotMatch(await render('14D8'), /Impuesto de Primera Categoría \(IDPC\) estimado/);
  assert.match(await render('14D3', { idpc: 19000, ppm_pagado: 5000 }), /pagados y registrados<\/th><td class="right">\$5\.000/);
});

test('chile: caja, documentos externos, remanente e imputación de PPM', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const parameters = { regime: '14D3', ppm_bracket: 'hasta_50000', reduced_idpc: true, source: 'Antecedentes ficticios' };
  assert.equal((await call('PUT', '/api/fiscal-parameters/2026', parameters)).status, 200);
  const month = async (period) => (await call('GET', '/api/tax/month?period=' + period)).body;
  const year = async (value) => (await call('GET', '/api/tax/year?year=' + value)).body;
  const before = await year(2026);
  assert.equal((await call('PUT', '/api/fiscal-parameters/2027', { ...parameters, regime: '14D8' })).status, 200);
  assert.deepEqual(await year(2026), before);
  assert.equal((await year(2027)).meses[0].ppm_rate, 0.2);
  assert.equal((await year(2026)).meses[11].ppm_rate, 0.125);
  assert.equal((await year(2026)).meses[11].total_f29, null);
  assert.equal((await call('GET', '/api/tax/month?period=2001-13')).status, 400);
  for (const value of ['2001.5', '10000', '1e3']) assert.equal((await call('GET', '/api/tax/year?year=' + value)).status, 400);

  const current = (await call('GET', '/api/tax/month')).body.period;
  const sale = await call('POST', '/api/invoices', { lines: [{ description: 'Pantalla de prueba', unit_price: 119000, taxable: 1 }] });
  assert.equal(sale.status, 200);
  const original = await month(current);
  assert.ok(original.ventas_sin_conciliar > 0);
  const document = { direction: 'venta', type: 'boleta', date: '2026-12-15', issuer_rut: '76.086.428-5', folio: '82002601', iva: 19000, invoice_id: sale.body.id };
  const postDocument = (payload) => call('POST', '/api/tax/documents', payload);
  const registered = await postDocument(document);
  assert.equal(registered.status, 200, JSON.stringify(registered.body));
  assert.equal((await month('2026-12')).iva_debito, 0);
  assert.equal((await postDocument({ ...document, iva: 1 })).status, 409);
  assert.equal((await postDocument({ ...document, reconciled: true })).body.id, registered.body.id);
  const postMovement = (payload) => call('POST', '/api/tax/movements', payload);
  const expense = (await call('POST', '/api/expenses', { date: '2026-12-13', doc_type: 'factura', net: 300000, iva_credit: true, folio: '82002609' })).body;
  assert.equal((await postDocument({ direction: 'compra', type: 'factura', date: expense.date, issuer_rut: '12.345.678-5',
    folio: '82002609', iva: 57000, expense_id: expense.id, reconciled: true })).status, 200);
  const noCredit = await call('POST', '/api/expenses', { date: expense.date, doc_type: 'factura',
    net: 100000, iva_credit: false, folio: '82002610' });
  assert.equal(noCredit.status, 200);
  const excludedDocument = await postDocument({ direction: 'compra', type: 'factura', date: expense.date, issuer_rut: '12.345.678-5',
    folio: '82002610', iva: 19000, expense_id: noCredit.body.id, reconciled: true });
  assert.equal(excludedDocument.status, 200);
  assert.equal((await month('2026-12')).iva_credito, 57000);
  assert.equal((await month('2026-12')).iva_sin_credito, 19000);
  const creditNote = await postDocument({ direction: 'compra', type: 'nota_credito', date: '2026-12-16',
    issuer_rut: '12.345.678-5', folio: '82002611', iva: 3800, reference_id: excludedDocument.body.id, reconciled: true });
  assert.equal(creditNote.status, 200);
  const payment = { kind: 'pago_proveedor', date: '2026-12-20', expense_id: expense.id, amount: 119000, reference: 'transferencia-ficticia-2026-12' };
  const paid = await postMovement(payment);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal((await postMovement(payment)).body.id, paid.body.id);
  assert.equal((await postMovement({ ...payment, reference: 'otro', amount: 238001 })).status, 400);
  const december = await month('2026-12');
  assert.deepEqual([december.iva_debito, december.iva_credito, december.iva_sin_credito, december.remanente_siguiente, december.renta.pagados, december.ppm_pagado], [19000, 57000, 15200, 38000, 100000, 0]);
  assert.equal((await month('2027-01')).remanente_anterior, null);
  for (const [date, amount] of [['2027-01-01', 70000], ['2027-02-01', 71000]]) {
    assert.equal((await postMovement({ kind: 'utm', date, amount, reference: 'Valores ficticios' })).status, 200);
  }
  assert.deepEqual([(await month('2027-01')).remanente_anterior, (await month('2027-01')).reajuste_remanente], [38543, 543]);
  assert.equal((await postMovement({ kind: 'ppm_pagado', date: '2026-12-20', amount: 75, reference: 'F29 ficticio' })).status, 200);
  const annual = await year(2026);
  assert.equal(annual.ppm_pagado, 75);
  assert.equal(annual.saldo_estimado, annual.idpc - 75);
  assert.equal((await call('POST', '/api/invoices/' + sale.body.id + '/void', {})).status, 200);
  assert.equal((await month('2026-12')).iva_debito, 19000);
});

test('chile: los cobros y reversas de enero conservan la venta original de diciembre', () => {
  require('node:child_process').execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const db = require('./src/db');
    db.setDriver(require('./src/drivers/node').nodeDriver(':memory:'));
    db.migrate();
    const S = require('./src/services');
    const F = require('./src/finance');
    const L = require('./src/fiscal-ledger');
    const P = require('./src/fiscal-parameters');
    const actor = require('./src/auth').saveUser({ name:'Contadora',email:'ejemplo@example.invalid',password:'ficticia-012345',role:'admin' });
    for (const year of ['2026','2027']) P.save(year, { regime:'14D3', ppm_bracket:'inicio', reduced_idpc:true, source:'Ficticio' }, actor);
    const item = S.saveItem({ name:'Repuesto', price:119000 }, null, actor);
    S.recordItemPurchase(item.id, { qty:2, net:80000, date:'2026-12-10', doc_type:'factura', folio:'11', iva_credit:true }, actor);
    const expense = F.listExpenses().find((r) => r.inventory_item_id === item.id);
    L.movement({ kind:'pago_proveedor', date:'2026-12-12', amount:47600, expense_id:expense.id, reference:'pago parcial compra' }, actor);
    S.recordItemPurchase(item.id, { qty:1, net:40000, date:'2027-01-10', doc_type:'factura', folio:'12', iva_credit:true }, actor);
    const sale = S.createInvoice({ lines:[{ item_id:item.id }] }, actor);
    // Model a sale made before stock movements carried invoice IDs.
    db.run('UPDATE invoices SET created_at=?, stock_moves_linked=0 WHERE id=?','2026-12-28T16:00:00Z',sale.id);
    db.run("UPDATE stock_moves SET created_at=?, invoice_id=NULL WHERE invoice_id=? AND reason='Sale'",'2026-12-28T16:00:00Z',sale.id);
    const original = L.document({direction:'venta',type:'boleta',date:'2026-12-28',issuer_rut:'76.086.428-5',folio:'15',iva:19000,reconciled:true,invoice_id:sale.id},actor);
    for (const day of ['2027-01-05','2027-01-06']) {
      const current = S.recordPayment({ invoice_id:sale.id, amount:59500 }, actor);
      db.run('UPDATE payments SET created_at=? WHERE id=?',day+'T16:00:00Z',current.payments.at(-1).id);
    }
    const december=F.taxMonth('2026-12');
    const january=F.taxMonth('2027-01');
    assert.deepEqual([december.resultado.ingresos_netos,december.iva_debito,december.caja.received,december.renta.pagados], [100000,19000,0,40000]);
    assert.deepEqual([january.caja.received,january.renta.percibidos,january.renta.pagados,january.ppm,january.ppm_pagado], [119000,100000,0,125,0]);
    L.movement({kind:'ppm_pagado',date:'2027-01-12',tax_period:'2026-12',amount:15,reference:'F29 ficticio'},actor);
    assert.equal(F.taxMonth('2026-12').ppm_pagado,15);
    assert.equal(F.taxMonth('2027-01').caja.paid,15);
    const closing = L.close('2026-12',{source:'Revisión de prueba'},actor);
    assert.equal(L.close('2026-12',{source:'Revisión de prueba'},actor).id,closing.id);
    S.saveItem({ kind:'service' }, item.id, actor);
    S.voidInvoice(sale.id,actor);
    S.voidInvoice(sale.id,actor);
    db.run('UPDATE invoices SET voided_at=? WHERE id=?','2027-01-20T16:00:00Z',sale.id);
    assert.equal(S.getItem(item.id).stock,3);
    assert.equal(F.taxMonth('2026-12').resultado.ingresos_netos,100000);
    assert.equal(S.report({from:'2026-12-01',to:'2026-12-31'}).sales.net_revenue,100000);
    assert.equal(F.taxMonth('2027-01').resultado.ingresos_netos,-100000);
    assert.equal(F.taxMonth('2027-01').iva_debito,0);
    L.document({direction:'venta',type:'nota_credito',date:'2027-01-20',issuer_rut:'76.086.428-5',folio:'16',iva:19000,reconciled:true,reference_id:original.id},actor);
    L.movement({kind:'devolucion_venta',date:'2027-01-20',amount:119000,reference:'devolución ficticia',invoice_id:sale.id},actor);
    assert.deepEqual([F.taxMonth('2027-01').caja.paid,F.taxMonth('2027-01').renta.percibidos,F.taxMonth('2027-01').iva_debito], [119015,0,-19000]);
    assert.deepEqual([L.closings('2026-12')[0].summary.iva_debito,L.closings('2026-12')[0].summary.ingreso_comercial], [19000,100000]);
  `], { stdio: 'inherit' });
});

test('privacidad: firmas, enlaces y solicitudes distinguen a clientes con el mismo teléfono', async () => {
  await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' });
  const settings = (await call('GET', '/api/settings')).body;
  const first = (await call('POST', '/api/customers', { first_name: 'Cliente para conservar', phone: '555010363', rut: '12.345.678-5', giro: 'Comercio' })).body;
  const second = (await call('POST', '/api/customers', { first_name: 'Cliente para anonimizar', phone: first.phone })).body;
  try {
    await call('PUT', '/api/settings', { terms: 'Condiciones A ficticias', tracking_days: 30, privacy_notice: '<b>Aviso ficticio</b>' });
    const signed = (await call('POST', '/api/tickets', { customer_id: first.id, issue: 'FALLA-PRIVADA-FICTICIA' })).body;
    const ticketPath = `/api/tickets/${signed.id}`;
    const track = '/api/track/' + signed.tracking_code;
    const sign = { signature: 'data:image/png;base64,ZmFrZQ==', accepted_terms: 'Condiciones A ficticias' };
    assert.match(signed.tracking_code, /^[a-f0-9]{32}$/);
    assert.equal((await call('PUT', ticketPath, sign)).status, 200);
    await call('PUT', '/api/settings', { terms: 'Condiciones B ficticias' });
    assert.equal((await call('PUT', ticketPath, sign)).status, 409);
    const detail = (await call('GET', ticketPath)).body;
    assert.equal(detail.accepted_terms, sign.accepted_terms);
    const js = await (await fetch(base + '/app.js')).text();
    const print = js.slice(js.indexOf('function ticketReceipt('), js.indexOf('function docHead('));
    const receipt = runInNewContext(print + '\nticketReceipt(ticket, trackUrl)', { ticket: detail, trackUrl: track,
      esc: String, d: String, dt: String, money: String, docHead: String, S: { terms: 'Condiciones B ficticias' } });
    assert.match(receipt, /Condiciones A ficticias/);
    assert.doesNotMatch(receipt, /Condiciones B ficticias/);
    assert.doesNotMatch(JSON.stringify((await call('GET', track, null, { cookie: '' })).body), /FALLA-PRIVADA|signature|customer/);
    assert.equal((await call('PUT', ticketPath, { status: 'Cancelado' })).status, 200);
    assert.equal((await call('GET', track, null, { cookie: '' })).body.status, 'Cancelado');
    const renewed = (await call('POST', ticketPath + '/tracking', { action: 'renew' })).body;
    assert.equal((await call('GET', track, null, { cookie: '' })).status, 404);
    assert.equal((await call('POST', ticketPath + '/tracking', { action: 'revoke' })).status, 200);
    assert.equal((await call('GET', '/api/track/' + renewed.tracking_code, null, { cookie: '' })).status, 410);
    const notice = await fetch(base + '/privacidad');
    assert.match(await notice.text(), /&lt;b&gt;Aviso ficticio/);
    const create = async (id) => (await call('POST', `/api/customers/${id}/privacy`, { kind: 'supresion' })).body;
    const [hold, request] = await Promise.all([create(first.id), create(second.id)]);
    const root = `/api/privacy-requests/${request.id}`;
    assert.equal((await call('PUT', root, { action: 'acknowledge' })).status, 200);
    assert.equal((await call('PUT', root, { action: 'verify' })).status, 200);
    assert.equal((await call('PUT', root, { action: 'extend', communicated: true })).status, 200);
    assert.equal((await call('PUT', root, { action: 'extend', communicated: true })).status, 400);
    const sale = (await call('POST', '/api/invoices', { customer_id: second.id, lines: [{ description: 'Servicio ficticio', unit_price: 11900 }] })).body;
    assert.equal((await call('GET', root + '/anonymize')).body.invoices_preserved, 1);
    assert.equal((await call('POST', root + '/anonymize', { customer_id: first.id, backup_verified: true })).status, 409);
    assert.equal((await call('POST', root + '/anonymize', { customer_id: second.id, backup_verified: true })).status, 200);
    assert.equal((await call('GET', `/api/customers/${first.id}`)).body.phone, first.phone);
    assert.equal((await call('GET', `/api/customers/${second.id}`)).body.phone, '');
    assert.equal((await call('GET', `/api/invoices/${sale.id}`)).body.total, 11900);
    assert.equal((await call('GET', `/api/privacy-requests/${hold.id}/anonymize`)).body.can_anonymize, false);
    assert.equal((await call('PUT', root, { action: 'resolve', resolution: 'Supresión de contacto y perfil', delivery: 'Canal verificado' })).status, 200);
  } finally {
    await call('PUT', '/api/settings', { terms: settings.terms, tracking_days: settings.tracking_days, privacy_notice: settings.privacy_notice });
  }
});

test('operación: rollback de avisos, canales independientes, reintento y restauración WAL', () => {
  require('node:child_process').execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    const db = require('./src/db');
    const { nodeDriver } = require('./src/drivers/node');
    const original = path.join(process.env.DATA_DIR, 'outbox.db');
    db.setDriver(nodeDriver(original));
    db.migrate();
    const S = require('./src/services');
    const A = require('./src/auth');
    let N = require('./src/notify');
    const actor = A.saveUser({ name:'Dueña', email:'due@example.invalid', password:'ficticia-012345', role:'admin' });
    const item = S.saveItem({ name:'Repuesto de prueba', stock:2, price:11900 }, null, actor);
    const customer = S.saveCustomer({ first_name:'Cliente ficticio', email:'cliente@example.invalid', phone:'55501134' });
    const ticket = S.createTicket({ customer_id:customer.id, items:[{ item_id:item.id }], deposit:{ amount:1900 } }, actor);
    const sale = S.createInvoice({ ticket_id:ticket.id, payments:[{ amount:10000 }] }, actor);
    process.env.RESEND_API_KEY = 'ficticio';
    process.env.TWILIO_SID = 'ficticio';
    process.env.TWILIO_TOKEN = 'ficticio';
    process.env.TWILIO_FROM = 'ficticio';
    process.env.NOTIFY_WEBHOOK_URL = 'https://avisos.example.invalid/privado';
    const sent = [];
    let retry = false;
    globalThis.fetch = async (url, init) => {
      sent.push({ url, key: init.headers['Idempotency-Key'], body: String(init.body) });
      return new Response(null, { status: url.includes('twilio.com') || retry ? 204 : 500 });
    };
    const change = () => S.setTicketStatus({ ticket_id:ticket.id, status:'Listo para retiro' }, actor);
    assert.throws(() => db.tx(() => { change(); throw Error('rollback'); }), /rollback/);
    assert.equal(N.list(ticket.id).length, 0);
    assert.equal(sent.length, 0);
    change();
    const backup = path.join(process.env.DATA_DIR, 'outbox-restored.db');
    db.run('VACUUM INTO ?', backup);
    db.setDriver(nodeDriver(backup));
    assert.equal(db.get('PRAGMA integrity_check').integrity_check, 'ok');
    assert.equal(S.getTicket(ticket.id).status, 'Listo para retiro');
    assert.equal(S.getInvoice(sale.id).paid,11900);
    assert.equal(S.getItem(item.id).stock,1);
    delete require.cache[require.resolve('./src/notify')];
    N = require('./src/notify');
    (async () => {
      await N.drain();
      const results = Object.fromEntries(N.list(ticket.id).map((row) => [row.channel,row]));
      assert.deepEqual([results.email.state, results.sms.state, results.webhook.state], ['failed','accepted','failed']);
      assert.equal(results.webhook.error, 'Respuesta HTTP 500');
      assert.doesNotMatch(JSON.stringify(results), /example.invalid/);
      N.retry(results.webhook.id);
      retry = true;
      await N.drain();
      const latest = N.list(ticket.id).find((row) => row.channel === 'webhook');
      assert.deepEqual([latest.state,latest.attempts], ['accepted',2]);
      const webhooks = sent.filter((row) => row.url.includes('avisos.example.invalid'));
      assert.equal(webhooks[0].key,webhooks[1].key);
      assert.doesNotMatch(webhooks[0].body, /cliente@example.invalid|55501134/);
    })().catch((e) => { console.error(e); process.exitCode=1; });
  `], { stdio: 'inherit' });
});

test('privacidad: reaplica una supresión registrada después de volver a un respaldo anterior', () => {
  require('node:child_process').execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const db = require('./src/db');
    const { nodeDriver } = require('./src/drivers/node');
    const original = nodeDriver(':memory:');
    db.setDriver(original);
    db.migrate();
    const actor = require('./src/auth').saveUser({ name:'Dueña',email:'duena@example.invalid',password:'ficticia-012345',role:'admin' });
    const S = require('./src/services');
    const P = require('./src/privacy');
    const customer = S.saveCustomer({ first_name:'Marcador para supresión',phone:'5550102' });
    const neighbour = S.saveCustomer({ first_name:'Otro cliente',phone:customer.phone });
    const sale = S.createInvoice({ customer_id:customer.id,lines:[{ description:'Servicio ficticio',unit_price:11900 }] },actor);
    const request = P.create(customer.id,{kind:'supresion'},actor);
    P.review(request.id,{action:'verify'},actor);
    const backup = require('node:path').join(process.env.DATA_DIR,'privacy-restored.db');
    db.run('VACUUM INTO ?', backup);
    const execute = () => P.anonymize(request.id,{ customer_id:customer.id,backup_verified:true },actor);
    execute();
    assert.equal(S.getCustomer(customer.id).phone,'');
    db.setDriver(nodeDriver(backup));
    assert.equal(S.getCustomer(customer.id).phone,customer.phone);
    assert.equal(P.preview(request.id).can_anonymize,true);
    execute();
    assert.equal(S.getCustomer(customer.id).phone,'');
    assert.equal(S.getCustomer(neighbour.id).phone,customer.phone);
    assert.equal(S.getInvoice(sale.id).total,11900);
  `], { stdio: 'inherit' });
});

test('seguimiento: la caída temporal ofrece reintento y el enlace revocado tiene su propio estado', async () => {
  const js = await (await fetch(base + '/track.js')).text();
  const controls = { appearance: {}, tracking: { setAttribute() {}, removeAttribute() {} }, 'tracking-retry': {} };
  let next = () => Promise.reject(Error('Red ficticia interrumpida'));
  const evaluate = runInNewContext(js.replace(/\nloadTracking\(\);\s*$/, '\nloadTracking;'), {
    document: { getElementById: (id) => controls[id], activeElement: null },
    AbortSignal, URL, URLSearchParams, location: { pathname: '/track/ficticio', origin: base, search: '' }, themeControl: () => '', fetch: () => next(),
  });
  await evaluate();
  assert.match(controls.tracking.innerHTML, /temporalmente indisponible/);
  assert.equal(typeof controls['tracking-retry'].onclick, 'function');
  next = () => Promise.resolve(new Response(null, { status: 410 }));
  await controls['tracking-retry'].onclick();
  assert.match(controls.tracking.innerHTML, /Enlace sin vigencia/);
  assert.doesNotMatch(controls.tracking.innerHTML, /Reintentar/);
});

test('planes: la portada pública y el formulario están disponibles junto al acceso del taller', async () => {
  const landing = await fetch(base + '/planes');
  assert.equal(landing.status, 200);
  const html = await landing.text();
  for (const plan of ['esencial', 'profesional', 'equipo']) {
    assert.ok(html.includes('/contacto?plan=' + plan));
  }
  assert.match(html, /class="phone-model"/);
  assert.doesNotMatch(html, /fixsum-local\.webp/);
  for (const asset of ['fixsum-panel.webp', 'fixsum-seguimiento.webp']) {
    assert.match((await fetch(base + '/' + asset)).headers.get('content-type'), /^image\/webp/);
  }
  const response = await fetch(base + '/contacto?plan=profesional');
  assert.equal(response.status, 200);
  const form = await response.text();
  assert.match(form, /id="contact-form"/);
  const config = await fetch(base + '/planes/config');
  assert.equal(config.status, 200);
  assert.equal(config.headers.get('cache-control'), 'no-store');
  assert.equal((await config.json()).demo, false);
  const prices = { esencial: 14990, profesional: 29990, equipo: 49990 };
  for (const [plan, price] of Object.entries(prices)) {
    assert.ok(html.includes('$' + price.toLocaleString('es-CL')));
    assert.ok(form.includes(`value="${plan}" data-price="${price}"`));
  }
});

test('demo: portada de planes, vitrina y orden aislada por navegador', () => {
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    process.argv.push('--demo');
    const server = require('./server');
    function browser() {
      const cookies = new Map();
      return (path, method = 'GET', payload, headers = {}) => {
        const body = payload ? Buffer.from(JSON.stringify(payload)) : null;
        const req = {
          url: path, method, socket: { remoteAddress: '127.0.0.1' },
          headers: { host: 'localhost:3100', cookie: [...cookies.values()].join('; '), ...headers },
          async *[Symbol.asyncIterator]() { if (body) yield body; },
        };
        return new Promise((resolve) => {
          let status, metadata;
          server.emit('request', req, {
            writeHead(code, values) { status = code; metadata = values; },
            end(data) {
              for (const raw of metadata['set-cookie'] || []) {
                const value = raw.split(';')[0];
                cookies.set(value.split('=')[0], value);
              }
              resolve({ status, headers: metadata, data: data.toString() });
            },
          });
        });
      };
    }
    (async () => {
      const first = browser();
      const second = browser();
      const home = await first('/');
      assert.equal(home.status, 200);
      assert.match(home.data, /Cotizar mi reparación/);
      assert.match(home.data, /Quiénes somos/);
      assert.ok(home.data.includes('google.com/maps/dir/'));
      assert.equal(home.headers['x-robots-tag'], 'noindex');
      assert.ok(home.headers['content-security-policy'].includes('frame-src https://www.google.com'));
      const landing = await first('/planes');
      assert.equal(landing.status, 200);
      assert.match(landing.data, /Planes mensuales para tu taller/);
      assert.ok(landing.data.includes('/contacto?plan=profesional'));
      assert.equal(landing.headers['x-robots-tag'], 'noindex');
      assert.ok(!landing.headers['content-security-policy'].includes('frame-src'));
      process.env.FIXSUM_CONTACT_EMAIL = 'ventas@example.invalid';
      assert.deepEqual(JSON.parse((await first('/planes/config')).data), { demo: true, contact_email: 'ventas@example.invalid' });
      process.env.FIXSUM_CONTACT_EMAIL = 'correo inválido';
      assert.equal(JSON.parse((await first('/planes/config')).data).contact_email, '');
      const retail = await first('/servicio-tecnico');
      assert.match(retail.data, /Cotizar mi reparación/);
      assert.ok(retail.headers['content-security-policy'].includes('frame-src https://www.google.com'));
      const quote = new URL((await first('/cotizar')).headers.location);
      assert.equal(quote.pathname + quote.hash, '/#cotizar');
      for (const asset of ['fixsum-local.webp', 'fixsum-phone-screen.webp', 'fixsum-phone-body.webp']) {
        assert.equal((await first('/' + asset)).headers['content-type'], 'image/webp');
      }
      assert.equal((await first('/api/me')).status, 401);
      assert.equal((await first('/demo/entrar', 'POST', {}, { origin: 'https://otro.example' })).status, 403);
      const visit = await first('/demo/orden');
      assert.equal(visit.status, 303);
      const publicUrl = '/api' + visit.headers.location;
      assert.equal((await second(publicUrl)).status, 404);
      assert.equal((await first('/api/me')).status, 401);
      const sample = JSON.parse((await first(publicUrl)).data);
      assert.equal(sample.customer_first_name, 'María');
      assert.equal(sample.status, 'En reparación');
      assert.ok(sample.updates.length);
      assert.match((await first(visit.headers.location)).data, /track\.css/);
      const signIn = await first('/demo/entrar', 'POST');
      assert.equal(signIn.status, 303);
      assert.equal(signIn.headers['set-cookie'].length, 2);
      assert.equal(signIn.headers.location, '/taller');
      assert.equal(JSON.parse((await first('/api/me')).data).role, 'manager');
      assert.equal((await first('/api/settings', 'PUT', { store_name: 'Privado' })).status, 403);
      const tickets = JSON.parse((await first('/api/tickets')).data);
      const sameOrder = tickets.find((ticket) => ticket.number === sample.number);
      assert.equal((await first('/api/tickets/' + sameOrder.id, 'PUT', { status: 'Listo para retiro' })).status, 200);
      assert.equal(JSON.parse((await first(publicUrl)).data).status, 'Listo para retiro');
      const another = await second('/demo/orden');
      assert.equal(JSON.parse((await second('/api' + another.headers.location)).data).status, 'En reparación');
      assert.equal((await second(publicUrl)).status, 404);
      const details = JSON.parse((await first('/api/tickets/' + sameOrder.id)).data);
      const shared = publicUrl + '?demo=' + details.demo_tracking_grant;
      assert.equal(JSON.parse((await second(shared)).data).status, 'Listo para retiro');
      assert.equal((await second(publicUrl + '?demo=invalido')).status, 404);
      assert.equal((await second('/api/tickets/' + sameOrder.id + '?demo=' + details.demo_tracking_grant)).status, 401);
      const options = JSON.parse((await second('/api/quotes/phones')).data).prices;
      assert.ok(options.filter((p) => p.model === 'iPhone 13' && p.repair === 'Cambio de pantalla').length > 1);
      assert.equal((await first('/mcp')).status, 404);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `], { stdio: 'inherit' });
});

test('chile: datos de ejemplo de finanzas', () => {
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    const { nodeDriver } = require('./src/drivers/node');
    const { setDriver, migrate } = require('./src/db');
    setDriver(nodeDriver(path.join(process.env.DATA_DIR, 'demo-finanzas.db')));
    migrate();
    const S = require('./src/services');
    const A = require('./src/auth');
    const F = require('./src/finance');
    const admin = A.saveUser({ name: 'Demo', email: 'demo@example.test', password: 'password123', role: 'admin' });
    require('./src/seed').seedDemo(admin);
    const today = S.localToday();
    const date = new Date(today.slice(0, 7) + '-01T00:00:00Z');
    for (const monthsAgo of [0, 1]) {
      const period = date.toISOString().slice(0, 7);
      const range = { from: period + '-01', to: monthsAgo ? new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).toISOString().slice(0, 10) : today };
      const expenses = F.listExpenses(range);
      assert.equal(expenses.length, 4, period);
      assert.equal(expenses.filter((e) => e.doc_type === 'factura').length, 2);
      const stock = expenses.find((e) => e.is_inventory);
      assert.ok(stock.po_id && stock.iva_credit);
      assert.equal(expenses.find((e) => e.doc_type === 'sin_documento').deductible, 0);
      const fees = F.listHonorarios(range);
      assert.equal(fees.length, 1);
      const payroll = F.listPayroll({ period });
      assert.deepEqual(payroll.map((p) => p.mode).sort(), ['avanzado', 'simple']);
      assert.ok(payroll.find((p) => p.mode === 'avanzado').breakdown.rates);
      const tax = F.taxMonth(period);
      assert.equal(tax.iva_credito, 0);
        assert.ok(tax.compras_sin_conciliar > 0);
      assert.equal(tax.retencion_honorarios, fees[0].retention);
      assert.equal(tax.impuesto_unico, payroll.reduce((sum, p) => sum + p.impuesto_unico, 0));
      assert.equal(tax.resultado.gastos, expenses.reduce((sum, e) => sum + (e.deductible && !e.is_inventory ? (e.iva_credit ? e.net : e.total) : 0), 0));
      date.setUTCMonth(date.getUTCMonth() - 1);
    }
  `], { cwd: path.resolve(__dirname, '..') });
});
test('demo: una segunda instancia conserva el taller, el acceso y el seguimiento', () => {
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const { createDemoHandler } = require('./src/demo');
    const { createDemoStorage } = require('./src/demo-storage');
    const { handle } = require('./src/app');
    process.env.SESSION_SECRET = 'clave-de-prueba-compartida-entre-instancias';
    const files = new Map();
    let revision = 0;
    class BlobPreconditionFailedError extends Error {}
    const blobs = {
      BlobPreconditionFailedError,
      async list() {
        return { blobs: [...files.keys()].map(pathname => ({ pathname })), hasMore: false };
      },
      async get(path, options) {
        assert.equal(options.useCache, false);
        assert.equal(options.headers['Accept-Encoding'], 'identity');
        const file = files.get(path);
        return file && { blob: { etag: file.etag }, stream: new Response(file.body).body };
      },
      async put(path, body, options) {
        assert.equal(options.access, 'private');
        const file = files.get(path);
        if (file && options.ifMatch !== file.etag) {
          throw new BlobPreconditionFailedError('Revisión obsoleta');
        }
        files.set(path, { body, etag: String(++revision) });
      },
      async del(paths) {
        for (const path of paths) files.delete(path);
      },
    };
    const origin = 'https://demo.example.invalid';
    const asset = () => new Response('taller');
    const store = createDemoStorage(blobs);
    let handler = createDemoHandler(handle, store);
    let cookie = '';
    async function request(path, method = 'GET', body, sendCookie = true) {
      const response = await handler(new Request(origin + path, {
        method, headers: { Origin: origin, Cookie: sendCookie ? cookie : '' }, body: JSON.stringify(body),
      }), asset);
      const setCookie = response.headers.getSetCookie();
      if (setCookie.length === 2) cookie = setCookie.map(value => value.split(';')[0]).join('; ');
      return response;
    }
    (async () => {
      assert.equal((await request('/demo/entrar', 'POST')).status, 303);
      const first = (await request('/demo/orden')).headers.get('location');
      const tickets = await (await request('/api/tickets')).json();
      const sample = tickets.find(ticket => '/track/' + ticket.tracking_code === first);
      const ticketPath = '/api/tickets/' + sample.id;
      assert.equal((await request(ticketPath, 'PUT', { status: 'Listo para retiro' })).status, 200);
      const ticket = await (await request(ticketPath)).json();
      handler = createDemoHandler(handle, createDemoStorage(blobs));
      assert.equal((await request('/taller')).status, 200);
      assert.equal((await request('/api/me')).status, 200);
      const tracking = '/api' + first;
      assert.equal((await request(tracking, 'GET', undefined, false)).status, 404);
      const shared = await request(tracking + '?demo=' + ticket.demo_tracking_grant, 'GET', undefined, false);
      assert.equal((await shared.json()).status, 'Listo para retiro');
      assert.equal(revision, 2, 'Las lecturas no escriben el snapshot de la demo');
      const token = cookie.match(/fixsum_demo_visitor=([^;]+)/)[1];
      const firstRevision = await store.open(token);
      const staleRevision = await store.open(token);
      try {
        firstRevision.driver.run('UPDATE tickets SET status = ? WHERE id = ?', ['En diagnóstico', sample.id]);
        staleRevision.driver.run('UPDATE tickets SET status = ? WHERE id = ?', ['Entregado', sample.id]);
        await firstRevision.saveChanges();
        await assert.rejects(staleRevision.saveChanges(), { code: 'DEMO_WRITE_CONFLICT' });
        const saved = await request(tracking + '?demo=' + ticket.demo_tracking_grant, 'GET', undefined, false);
        assert.equal((await saved.json()).status, 'En diagnóstico');
      } finally {
        firstRevision.close();
        staleRevision.close();
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { stdio: 'inherit' });
});

test('impuestos: tasas legales por año, PPM actualizado, crédito de IVA, factura de compra y folio de la venta', () => {
  require('node:child_process').execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const db = require('./src/db');
    db.setDriver(require('./src/drivers/node').nodeDriver(':memory:'));
    db.migrate();
    const S = require('./src/services');
    const F = require('./src/finance');
    const L = require('./src/fiscal-ledger');
    const P = require('./src/fiscal-parameters');
    const actor = require('./src/auth').saveUser({ name:'Encargada', email:'tasas@example.invalid', password:'ficticia-012345', role:'admin' });
    const tech = { id: actor.id, name: 'Técnico', role: 'tech' };
    const rejects = (fn, status) => assert.throws(fn, (e) => e.status === status);

    // Leyes 21.755 y 21.850: la tasa no depende de una elección y cambia por año comercial.
    for (const year of ['2026','2027','2028','2029']) {
      P.save(year, { regime:'14D3', ppm_bracket:'hasta_50000', reduced_idpc:false, source:'Ficticio' }, actor);
    }
    assert.deepEqual(['2026','2027','2028','2029'].map((y) => P.incomeParameters(y + '-06').idpc_rate), [12.5, 12.5, 15, 23]);
    assert.deepEqual(['2026-12','2027-12','2028-01','2029-01'].map((p) => P.incomeParameters(p).ppm_rate), [0.125, 0.125, 0.25, 0.23]);
    assert.deepEqual([2026, 2027, 2028, 2029, 2035].map((y) => P.legalIdpcRate('14A', y)), [27, 25.5, 24, 23, 23]);
    assert.deepEqual(['2027-01','2029-01'].map((p) => P.legalPpmRate('14D3', 'sobre_50000', p)), [0.25, 0.5]);
    assert.match(F.taxYear('2028').nota_regimen, /15%/);

    // Cada PPM se actualiza con el factor del mes en que se pagó; diciembre y enero siguiente no se actualizan.
    L.movement({ kind:'ppm_pagado', date:'2026-03-20', tax_period:'2026-02', amount:100000, reference:'F29 febrero' }, actor);
    L.movement({ kind:'ppm_pagado', date:'2026-05-12', tax_period:'2026-04', amount:50000, reference:'F29 abril' }, actor);
    L.movement({ kind:'ppm_pagado', date:'2027-01-12', tax_period:'2026-12', amount:10000, reference:'F29 diciembre' }, actor);
    let annual = F.taxYear('2026');
    assert.equal(annual.ppm_pagado, 160000);
    assert.equal(annual.ppm_actualizado, null);
    assert.equal(annual.saldo_estimado, null);
    assert.match(annual.pendientes.join(' '), /2026-03, 2026-05/);
    P.save('2026', { regime:'14D3', ppm_bracket:'hasta_50000', source:'Tabla SII ficticia', ppm_factors:{ '03':1.025, '05':1.012 } }, actor);
    P.save('2026', { regime:'14D3', ppm_bracket:'hasta_50000', source:'Sin cambio de factores' }, actor);
    annual = F.taxYear('2026');
    assert.equal(annual.ppm_actualizado, 102500 + 50600 + 10000);
    assert.equal(annual.saldo_estimado, annual.idpc - annual.ppm_actualizado);
    assert.throws(() => P.save('2026', { regime:'14D3', source:'x', ppm_factors:{ '12':1.01 } }, actor));

    // El crédito se usa en el mes elegido (hasta dos meses después) y solo por la parte recuperable.
    const doc = (data) => L.document({ direction:'compra', type:'factura', issuer_rut:'12.345.678-5', reconciled:true, ...data }, actor);
    doc({ folio:'501', date:'2026-03-28', iva:19000, credit_period:'2026-04' });
    doc({ folio:'502', date:'2026-03-10', iva:19000, iva_recoverable:10000 });
    assert.throws(() => doc({ folio:'503', date:'2026-03-10', iva:19000, credit_period:'2026-06' }));
    assert.throws(() => doc({ folio:'504', date:'2026-03-10', iva:19000, iva_recoverable:19001 }));
    assert.deepEqual([F.taxMonth('2026-03').iva_credito, F.taxMonth('2026-03').iva_sin_credito, F.taxMonth('2026-04').iva_credito], [10000, 9000, 19000]);

    // La factura de compra la emite el taller: identifica al vendedor y su IVA queda retenido.
    assert.throws(() => doc({ type:'factura_compra', issuer_rut:'76.086.428-5', folio:'1', date:'2026-05-03', iva:19000 }));
    doc({ type:'factura_compra', issuer_rut:'76.086.428-5', counterparty_rut:'11.111.111-1', folio:'1', date:'2026-05-03', iva:19000 });
    assert.deepEqual([F.taxMonth('2026-05').iva_retenido, F.taxMonth('2026-05').iva_credito], [19000, 19000]);
    assert.throws(() => F.saveExpense({ date:'2026-05-03', doc_type:'factura_compra_sin_iva', total:80000, folio:'2' }, actor), /RUT del vendedor/);

    // El folio de la venta es numérico, único por tipo y coincide con el documento tributario.
    const lines = [{ description:'Cambio de batería', unit_price:29990 }];
    rejects(() => S.createInvoice({ lines, folio:'B-12' }, actor), 400);
    const first = S.createInvoice({ lines, folio:'123' }, actor);
    rejects(() => S.createInvoice({ lines, folio:'0123' }, actor), 409);
    const second = S.createInvoice({ lines }, tech);
    rejects(() => L.document({ direction:'venta', type:'factura', issuer_rut:'76.086.428-5', folio:'900', date:'2026-12-01', iva:4788, invoice_id:second.id }, actor), 409);
    rejects(() => L.document({ direction:'venta', type:'boleta', issuer_rut:'76.086.428-5', folio:'901', date:'2026-12-01', iva:4788, invoice_id:first.id }, actor), 409);
    L.document({ direction:'venta', type:'boleta', issuer_rut:'76.086.428-5', folio:'900', date:'2026-12-01', iva:4788, invoice_id:second.id }, actor);
    assert.equal(S.getInvoice(second.id).folio, '900');
    rejects(() => S.setInvoiceFolio(second.id, '901', actor), 409);
    const third = S.createInvoice({ lines }, tech);
    assert.equal(S.setInvoiceFolio(third.id, '950', tech).folio, '950');
    rejects(() => S.setInvoiceFolio(third.id, '951', tech), 403);
    assert.equal(S.setInvoiceFolio(third.id, '951', actor).folio, '951');

    // La reimpresión conserva los datos del cliente y del taller del día de la venta.
    S.updateSettings({ store_rut:'76.086.428-5', store_address:'Calle Original 1' });
    const customer = S.saveCustomer({ first_name:'Empresa', company:'Empresa SpA', rut:'22.222.222-2', giro:'Comercio', address:'Dirección A' }, null, actor);
    const sale = S.createInvoice({ doc_type:'factura', customer_id:customer.id, lines }, actor);
    S.saveCustomer({ rut:'9.876.543-3', address:'Dirección B' }, customer.id, actor);
    S.updateSettings({ store_address:'Calle Nueva 2' });
    const reprint = S.getInvoice(sale.id);
    assert.deepEqual([reprint.customer_rut, reprint.customer_address, reprint.issuer.store_address], ['22222222-2', 'Dirección A', 'Calle Original 1']);
    assert.equal(reprint.issued_snapshot, undefined);
  `], { stdio: 'inherit' });
});

test('impuestos: los pagos de honorarios y sueldos se vinculan a su registro y no superan su monto', () => {
  require('node:child_process').execFileSync(process.execPath, ['--no-warnings', '-e', `
    const assert = require('node:assert/strict');
    const db = require('./src/db');
    db.setDriver(require('./src/drivers/node').nodeDriver(':memory:'));
    db.migrate();
    const F = require('./src/finance');
    const L = require('./src/fiscal-ledger');
    const P = require('./src/fiscal-parameters');
    const actor = require('./src/auth').saveUser({ name:'Administradora', email:'pagos@example.invalid', password:'ficticia-012345', role:'admin' });
    P.save('2026', { regime:'14D3', ppm_bracket:'hasta_50000', source:'Ficticio' }, actor);
    const pay = (data) => L.movement({ date:'2026-07-10', ...data }, actor);

    // Boleta de $100.000 con retención del receptor de 15,25%: líquido $84.750.
    const fee = F.saveHonorario({ date:'2026-07-01', provider_name:'Técnica externa', gross:100000 }, actor);
    assert.equal(fee.net_paid, 84750);
    assert.throws(() => pay({ kind:'pago_honorario', amount:84750, reference:'sin vínculo' }), /registro asociado/);
    pay({ kind:'pago_honorario', amount:50000, honorario_id:fee.id, reference:'transferencia 1' });
    assert.throws(() => pay({ kind:'pago_honorario', amount:34751, honorario_id:fee.id, reference:'transferencia 2' }), /líquido/);
    pay({ kind:'pago_honorario', amount:34750, honorario_id:fee.id, reference:'transferencia 2' });
    // El egreso de la base suma el bruto completo: líquido pagado más la retención que se entera en el F29.
    assert.equal(F.taxMonth('2026-07').renta.pagados, 100000);
    assert.equal(F.listHonorarios().find((h) => h.id === fee.id).paid, 84750);
    assert.throws(() => F.saveHonorario({ gross:90000 }, actor, fee.id), /pagos registrados/);
    assert.throws(() => F.deleteHonorario(fee.id, actor), /pagos registrados/);

    const salary = F.savePayroll({ period:'2026-07', employee_name:'Ayudante', mode:'simple', employer_cost:700000 }, actor);
    assert.throws(() => pay({ kind:'pago_sueldo', amount:1000, reference:'sueldo sin vínculo' }), /registro asociado/);
    assert.throws(() => pay({ kind:'pago_sueldo', amount:1000, honorario_id:fee.id, payroll_id:salary.id, reference:'mezcla' }), /registro asociado/);
    pay({ kind:'pago_sueldo', amount:600000, payroll_id:salary.id, reference:'líquido julio' });
    assert.throws(() => pay({ kind:'pago_sueldo', amount:100001, payroll_id:salary.id, reference:'cotizaciones julio' }), /costo empresa/);
    pay({ kind:'pago_sueldo', amount:100000, payroll_id:salary.id, reference:'cotizaciones julio' });
    assert.equal(F.taxMonth('2026-07').renta.pagados, 800000);
    assert.equal(F.listPayroll({ period:'2026-07' })[0].paid, 700000);
    assert.throws(() => F.savePayroll({ employer_cost:650000 }, actor, salary.id), /pagos registrados/);
    assert.throws(() => F.deletePayroll(salary.id, actor), /pagos registrados/);
    assert.throws(() => pay({ kind:'pago_sueldo', amount:1, payroll_id:9999, reference:'inexistente' }), /no encontrado/);
  `], { stdio: 'inherit' });
});

test('seguimiento: el cliente ve sus abonos, lo pagado y el saldo sin datos internos', async () => {
  const customer = (await call('POST', '/api/customers', { first_name: 'Seguimiento abonos' })).body;
  const order = (await call('POST', '/api/tickets', { customer_id: customer.id, estimate: 30000, deposit: { amount: 10000, method: 'transfer', reference: 'REF-INTERNA-77' } })).body;
  const track = '/api/track/' + order.tracking_code;
  let pub = (await call('GET', track, null, { cookie: '' })).body;
  assert.deepEqual([pub.total, pub.paid, pub.balance], [30000, 10000, 20000]);
  assert.equal(pub.payments.length, 1);
  assert.deepEqual([pub.payments[0].amount, pub.payments[0].method, pub.payments[0].deposit], [10000, 'transfer', true]);
  assert.doesNotMatch(JSON.stringify(pub), /REF-INTERNA-77|user_name|Owner/);
  // After the sale the deposit shows as applied and new payments add up.
  const sale = await call('POST', `/api/tickets/${order.id}/invoice`, { expected_balance: 20000, payments: [{ amount: 5000, method: 'cash' }] });
  assert.equal(sale.status, 200, JSON.stringify(sale.body));
  const inv = sale.body;
  pub = (await call('GET', track, null, { cookie: '' })).body;
  assert.deepEqual([pub.total, pub.paid, pub.balance, pub.payments.length], [30000, 15000, 15000, 2]);
  assert.deepEqual(pub.payments.map((p) => p.deposit), [true, false]);
  assert.equal((await call('POST', `/api/invoices/${inv.id}/void`, { reason: 'Prueba' })).status, 200);
  pub = (await call('GET', track, null, { cookie: '' })).body;
  assert.deepEqual([pub.paid, pub.payments.length], [10000, 1]);
});

test('ot: se puede corregir todo lo recepcionado y queda en el historial', async () => {
  const first = (await call('POST', '/api/customers', { first_name: 'Cliente', last_name: 'Equivocado' })).body;
  const second = (await call('POST', '/api/customers', { first_name: 'Cliente', last_name: 'Correcto' })).body;
  const part = (await call('POST', '/api/items', { name: 'Batería editable', cost: 5000, price: 20000, stock: 5 })).body;
  const order = (await call('POST', '/api/tickets', { customer_id: first.id, device_type: 'Phone', brand: 'Apple', model: 'iPhone 11', issue: 'No carga', estimate: 15000, warranty_days: 30, pre_checklist: { Enciende: false } })).body;
  const path = '/api/tickets/' + order.id;
  const edit = await call('PUT', path, { customer_id: second.id, device_type: 'Tablet', brand: 'Samsung', model: 'Tab S9', serial: 'SER-1', issue: 'Batería hinchada', estimate: 45000, warranty_days: 90, pre_checklist: { Enciende: true } });
  assert.equal(edit.status, 200);
  assert.deepEqual([edit.body.customer_id, edit.body.device_type, edit.body.model, edit.body.estimate, edit.body.warranty_days, edit.body.pre_checklist.Enciende],
    [second.id, 'Tablet', 'Tab S9', 45000, 90, true]);
  const history = edit.body.notes.map((n) => n.body).join('\n');
  assert.match(history, /Cliente cambiado de Cliente Equivocado a Cliente Correcto/);
  assert.match(history, /Orden editada: .*marca.*presupuesto/);
  assert.equal((await call('PUT', path, { customer_id: 999999 })).status, 404);

  // Lines can be corrected; stock follows the quantity.
  const withPart = (await call('POST', path + '/items', { item_id: part.id, qty: 1 })).body;
  const line = withPart.items[0];
  const changed = await call('PUT', `${path}/items/${line.id}`, { qty: 3, unit_price: 18000, description: 'Batería original' });
  assert.equal(changed.status, 200);
  assert.deepEqual([changed.body.items[0].qty, changed.body.items[0].unit_price, changed.body.items[0].description, changed.body.items_total], [3, 18000, 'Batería original', 54000]);
  assert.equal((await call('GET', '/api/items/' + part.id)).body.stock, 2);
  await call('PUT', `${path}/items/${line.id}`, { qty: 2 });
  assert.equal((await call('GET', '/api/items/' + part.id)).body.stock, 3);
  assert.equal((await call('PUT', `${path}/items/${line.id}`, { qty: 0 })).status, 400);
  assert.equal((await call('PUT', `${path}/items/${line.id}`, { unit_price: -5 })).status, 400);

  // New lines follow the same rules as edited ones.
  assert.equal((await call('POST', path + '/items', { description: 'Mano de obra', unit_price: -5000 })).status, 400);
  assert.equal((await call('POST', path + '/items', { description: 'Mano de obra', unit_price: 1e20 })).status, 400);
  const padded = (await call('POST', path + '/items', { description: '  Limpieza  ', unit_price: 0 })).body;
  assert.equal(padded.items.at(-1).description, 'Limpieza');
  const blank = (await call('POST', path + '/items', { description: '   ', unit_price: 1000 })).body;
  assert.equal(blank.items.at(-1).description, 'Mano de obra');
  const long = (await call('POST', path + '/items', { description: 'x'.repeat(500), unit_price: 1000 })).body;
  assert.equal(long.items.at(-1).description.length, 200);
  for (const extra of long.items.slice(1)) await call('DELETE', `${path}/items/${extra.id}`);

  // Once sold, lines and customer stay with the sale.
  const inv = (await call('POST', path + '/invoice', { expected_balance: 36000 })).body;
  assert.ok(inv.id);
  assert.equal((await call('PUT', `${path}/items/${line.id}`, { qty: 1 })).status, 400);
  assert.equal((await call('PUT', path, { customer_id: first.id })).status, 400);
  assert.equal((await call('PUT', path, { customer_id: second.id, issue: 'Batería hinchada y no carga' })).status, 200);
});

test('precios: servicios para cualquier marca o cualquier modelo', async () => {
  const anyPhone = await call('POST', '/api/prices', { device_type: 'Phone', brand: '', model: '', repair: 'Baño químico', variant: 'Limpieza completa', price: 25000, published: true });
  assert.equal(anyPhone.status, 200);
  const anySamsung = await call('POST', '/api/prices', { device_type: 'Phone', brand: 'Samsung', model: '', repair: 'Cambio de pin de carga', variant: 'Genérico', price: 18000, published: true });
  assert.equal(anySamsung.status, 200);
  assert.equal((await call('POST', '/api/prices', { brand: '', model: 'Galaxy S23', repair: 'Baño químico', price: 1 })).status, 400);
  assert.equal((await call('POST', '/api/prices', { brand: 'Apple', model: 'iPhone 13', repair: '', price: 1 })).status, 400);

  const pub = (await call('GET', '/api/quotes/phones', null, { cookie: '' })).body.prices;
  assert.ok(pub.some((p) => p.brand === 'Apple' && p.model && p.repair === 'Baño químico'));
  assert.ok(pub.some((p) => p.brand === 'Samsung' && p.model && p.repair === 'Cambio de pin de carga'));
  assert.ok(!pub.some((p) => p.brand === 'Apple' && p.repair === 'Cambio de pin de carga'));
  assert.ok(pub.every((p) => p.brand && p.model));

  const quote = (await call('GET', '/api/quote?device=' + encodeURIComponent('Samsung A54') + '&repair=' + encodeURIComponent('baño químico'))).body;
  assert.ok(quote.matches.some((m) => m.device === 'Cualquier marca y modelo' && m.price === 25000));
  const pin = (await call('GET', '/api/quote?device=Samsung&repair=' + encodeURIComponent('pin de carga'))).body;
  assert.ok(pin.matches.some((m) => m.device === 'Samsung (cualquier modelo)'));
  const options = (await call('GET', '/api/ticket-options')).body;
  assert.ok(!options.brands.includes(''));
  assert.ok(!options.models.some((m) => !m.name || !m.brand));
});
