// End-to-end tests: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Runs against a fresh Node server by default, or against any running instance with TEST_URL
// (e.g. `npx wrangler dev --persist-to /tmp/x` then `TEST_URL=http://localhost:8787 npm test`).
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orp-test-'));
const app = process.env.TEST_URL ? null : require('../server');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

let base; let server; let cookie = '';
const call = async (method, url, body, headers = {}) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json() };
};

test.before(async () => {
  if (!app) { base = process.env.TEST_URL.replace(/\/$/, ''); return; }
  server = app.listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server?.close());

test('setup, tickets, inventory, invoices, MCP', async (t) => {
  let r = await call('GET', '/api/status');
  assert.equal(r.body.setup_required, true);
  r = await call('POST', '/api/setup', { name: 'Owner', email: 'o@x.com', password: 'password123', store_name: 'Test Shop' });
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
    assert.match(await tracking.text(), /<link rel="icon" href="data:image\/svg\+xml,/);
    await call('POST', `/api/tickets/${tk.id}/notes`, { type: 'internal', body: 'secret' });
    await call('POST', `/api/tickets/${tk.id}/notes`, { type: 'diagnostic', body: 'Screen replaced' });
    await call('PUT', `/api/tickets/${tk.id}`, { status: 'Listo para retiro' });
    const pub = (await call('GET', `/api/track/${tk.tracking_code}`, null, { cookie: '' })).body;
    assert.equal(pub.status, 'Listo para retiro');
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

  await t.test('purchase order receive adds stock', async () => {
    const po = (await call('POST', '/api/purchase-orders', { supplier: 'Repuestos Centro', lines: [{ item_id: part.id, qty: 5 }] })).body;
    const rec = (await call('POST', `/api/purchase-orders/${po.id}/receive`, {})).body;
    assert.equal(rec.status, 'received');
    assert.equal((await call('GET', `/api/items/${part.id}`)).body.stock, 7);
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

  await t.test('MCP: rejects without key, works with key', async () => {
    const bad = await fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(bad.status, 401);
    const key = (await call('POST', '/api/api-keys', { name: 'test' })).body.key;
    // API key also works on REST
    assert.equal((await call('GET', '/api/tickets', null, { cookie: '', authorization: `Bearer ${key}` })).status, 200);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${key}`)));
    const listed = (await client.listTools()).tools;
    const tools = listed.map((x) => x.name);
    const taxTool = listed.find((x) => x.name === 'tax_summary');
    assert.ok(taxTool);
    assert.deepEqual(taxTool.annotations, listed.find((x) => x.name === 'shop_report').annotations);
    const monthlyTax = await client.callTool({ name: 'tax_summary', arguments: { period: '2001-02' } });
    assert.equal(monthlyTax.structuredContent.period, '2001-02');
    assert.ok(Object.hasOwn(monthlyTax.structuredContent, 'remanente_anterior'));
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
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${key}`)));
    for (const [name, args] of [['get_ticket', { ticket: pc.number }], ['fetch', { id: `ticket:${pc.id}` }], ['list_tickets', {}]]) {
      const r = await client.callTool({ name, arguments: args });
      assert.ok(!JSON.stringify(r).includes('482916'), `${name} leaked the passcode`);
    }
    await client.close();
  });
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

  const key = (await call('POST', '/api/api-keys', { name: 'prueba de facturas' })).body.key;
  const client = new Client({ name: 'test', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${key}`)));
    const customer = await client.callTool({ name: 'create_customer', arguments: { first_name: 'MCP', rut: '12.345.678-5', giro: 'Reparación' } });
    assert.equal(customer.structuredContent?.rut, '12345678-5');
    const invoice = await client.callTool({ name: 'create_invoice', arguments: {
      customer_id: customer.structuredContent.id, doc_type: 'factura', folio: ' 0005 ', lines: simpleLines,
    } });
    assert.deepEqual([invoice.structuredContent?.doc_type, invoice.structuredContent?.folio], ['factura', '0005']);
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
  assert.deepEqual([rent.net, rent.iva, rent.total, rent.iva_credit], [500000, 95000, 595000, 1]);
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
  const created = await call('POST', '/api/purchase-orders', {
    supplier: 'Repuestos del Centro', lines: [{ item_id: item.id, qty: 4, unit_cost: 2500 }],
  });
  assert.equal(created.status, 200);
  const po = created.body;
  const supplier_invoice = { folio: '99', date: '2026-10-10', net: 100000, po_id: 99999, supplier_name: 'Ignorar' };
  const path = `/api/purchase-orders/${po.id}/receive`;
  const lines = [{ line_id: po.lines[0].id, qty: 2 }];
  const expenses = async () => (await call('GET', '/api/expenses?from=2026-10-10&to=2026-10-10')).body.filter((e) => e.po_id === po.id);
  const received = await call('POST', path, { po_id: 99999, lines, supplier_invoice });
  assert.equal(received.status, 200);
  assert.equal(received.body.status, 'partial');
  const records = await expenses();
  assert.equal(records.length, 1);
  const [expense] = records;
  assert.deepEqual([expense.doc_type, expense.folio, expense.is_inventory, expense.iva, expense.iva_credit], ['factura', '99', 1, 19000, 1]);
  assert.deepEqual([expense.category, expense.supplier_name], ['Repuestos e insumos (inventario)', po.supplier]);

  // A duplicate or an invalid invoice leaves the partial receipt unchanged.
  for (const invoice of [supplier_invoice, { ...supplier_invoice, folio: '100', net: -1 }]) {
    assert.equal((await call('POST', path, { lines, supplier_invoice: invoice })).status, 400);
    const unchanged = (await call('GET', `/api/purchase-orders/${po.id}`)).body;
    assert.deepEqual([unchanged.status, unchanged.lines[0].received_qty], ['partial', 2]);
    assert.equal((await call('GET', `/api/items/${item.id}`)).body.stock, 3);
    assert.deepEqual((await expenses()).map((e) => e.id), [expense.id]);
  }
  const edited = await call('PUT', `/api/expenses/${expense.id}`, { description: 'Nota', is_inventory: 0, po_id: null });
  assert.deepEqual([edited.body.po_id, edited.body.is_inventory], [po.id, 1]);
  const completed = await call('POST', path, {});
  assert.equal(completed.body.status, 'received');
  assert.deepEqual((await expenses()).map((e) => e.id), [expense.id]);
});

test('chile: honorarios', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const payload = { date: '2026-10-15', provider_name: 'Técnico externo', provider_rut: '11.111.111-1', gross: 100000 };
  const created = await call('POST', '/api/honorarios', payload);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const h = created.body;
  assert.deepEqual([h.retention_rate, h.retention, h.net_paid, h.provider_rut], [15.25, 15250, 84750, '11111111-1']);
  assert.equal((await call('PUT', '/api/settings', { honorarios_retention_rate: -1 })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { honorarios_retention_rate: 16 })).status, 200);
  try {
    const list = (await call('GET', '/api/honorarios?from=2026-10-15&to=2026-10-15')).body;
    assert.equal(list.find((x) => x.id === h.id).retention, 15250);
    assert.equal((await call('GET', '/api/honorarios?to=2026-10-14')).body.some((x) => x.id === h.id), false);
    const updated = await call('PUT', `/api/honorarios/${h.id}`, { description: 'Editado', gross: 200000, id: 9999 });
    assert.deepEqual([updated.body.id, updated.body.retention_rate, updated.body.retention], [h.id, 15.25, 30500]);
    const fresh = await call('POST', '/api/honorarios', payload);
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
    assert.equal((await call('POST', '/api/payroll/preview', data)).body.sis, 10000);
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

test('chile: f29 mensual', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const report = await call('GET', '/api/tax/month');
  assert.equal(report.status, 200, JSON.stringify(report.body));
  const before = report.body;
  const period = before.period;
  assert.match(period, /^\d{4}-(0[1-9]|1[0-2])$/);
  const month = () => call('GET', `/api/tax/month?period=${period}`).then((r) => r.body);
  const sale = await call('POST', '/api/invoices', { lines: [{ description: 'Pantalla', unit_price: 119000, unit_cost: 50000, taxable: 1 }] });
  assert.equal(sale.status, 200);
  assert.equal((await call('POST', '/api/expenses', { date: `${period}-01`, doc_type: 'factura', net: 10000 })).status, 200);
  let after = await month();
  assert.equal(after.iva_debito - before.iva_debito, 19000);
  assert.equal(after.iva_credito - before.iva_credito, 1900);
  assert.equal(after.ppm_base - before.ppm_base, 100000);
  assert.equal(after.ppm - before.ppm, 250);
  assert.equal(after.resultado.costo_ventas - before.resultado.costo_ventas, 50000);
  assert.equal(after.resultado.gastos - before.resultado.gastos, 10000);
  assert.equal((await call('POST', `/api/invoices/${sale.body.id}/void`, {})).status, 200);
  after = await month();
  assert.equal(after.iva_debito - before.iva_debito, 0);
  assert.equal(after.anuladas - before.anuladas, 1);
  assert.equal(after.ppm_base, before.ppm_base);
  assert.equal(after.resultado.costo_ventas, before.resultado.costo_ventas);

  const customer = await call('POST', '/api/customers', { first_name: 'Empresa F29', rut: '76.086.428-5', giro: 'Comercio' });
  const mixed = await call('POST', '/api/invoices', { customer_id: customer.body.id, doc_type: 'factura', discount: 1690, lines: [
    { description: 'Repuesto', unit_price: 11900, taxable: 1 }, { description: 'Servicio', unit_price: 5000, taxable: 0 },
  ] });
  assert.equal(mixed.status, 200);
  const withMixed = await month();
  assert.equal(withMixed.ventas.exento - after.ventas.exento, mixed.body.exempt);
  assert.equal(withMixed.ventas.facturas.iva - after.ventas.facturas.iva, 1710);
  assert.equal(withMixed.ventas.facturas.count - after.ventas.facturas.count, 1);
  assert.equal(withMixed.ventas.boletas.count, after.ventas.boletas.count);

  const october = (await call('GET', '/api/tax/month?period=2026-10')).body;
  assert.ok(october.retencion_honorarios >= 30500);
  assert.ok(october.impuesto_unico >= 2000);
  assert.ok(october.compras.iva >= 19000);
  assert.equal(october.total_f29, october.iva_a_pagar + october.ppm + october.retencion_honorarios + october.impuesto_unico);
  assert.equal((await call('POST', '/api/expenses', { date: '2001-01-10', doc_type: 'factura', net: 10000 })).status, 200);
  const feb = (await call('GET', '/api/tax/month?period=2001-02')).body;
  assert.deepEqual([feb.remanente_anterior, feb.iva_a_pagar, feb.remanente_siguiente], [1900, 0, 1900]);
  assert.equal((await call('GET', '/api/tax/month?period=2001-13')).status, 400);
  assert.equal((await call('PUT', '/api/settings', { tax_regime: 'invalid' })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { tax_start_period: '2001-13' })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { tax_start_period: '2001-03', iva_remanente_inicial: 500 })).status, 200);
  try {
    const apr = (await call('GET', '/api/tax/month?period=2001-04')).body;
    assert.equal(apr.remanente_anterior, 500);
  } finally {
    await call('PUT', '/api/settings', { tax_start_period: '', iva_remanente_inicial: 0 });
  }
});

test('chile: estimación anual de renta', async () => {
  assert.equal((await call('POST', '/api/login', { email: 'o@x.com', password: 'password123' })).status, 200);
  const rates = { tax_regime: '14D3', idpc_rate: 12.5, ppm_rate: 0.25 };
  assert.equal((await call('PUT', '/api/settings', rates)).status, 200);
  const taxSettings = await call('GET', '/api/settings');
  assert.deepEqual(taxSettings.body.tax_regime_defaults['14D8'], { ppm_rate: 0.2, idpc_rate: 0 });
  const report = await call('GET', '/api/tax/year?year=2001');
  assert.equal(report.status, 200, JSON.stringify(report.body));
  const old = report.body;
  assert.deepEqual([old.year, old.meses.length, old.ingresos_netos, old.gastos, old.renta_liquida_estimada, old.idpc],
    [2001, 12, 0, 10000, -10000, 0]);
  assert.equal(old.meses[11].period, '2001-12');
  assert.equal(old.meses[11].remanente_siguiente, 1900);
  const feb = await call('GET', '/api/tax/month?period=2001-02');
  assert.deepEqual(old.meses[1], feb.body);
  for (const year of ['2001.5', '10000', '1e3']) assert.equal((await call('GET', '/api/tax/year?year=' + year)).status, 400);

  const current = (await call('GET', '/api/tax/month')).body.period;
  const url = '/api/tax/year?year=' + current.slice(0, 4);
  const estimate = (await call('GET', url)).body;
  assert.equal(estimate.ppm_acumulado, estimate.meses.reduce((sum, m) => sum + m.ppm, 0));
  assert.equal(estimate.idpc, Math.round(Math.max(0, estimate.renta_liquida_estimada) * 0.125));
  assert.equal(estimate.saldo_estimado, estimate.idpc - estimate.ppm_acumulado);
  assert.equal((await call('PUT', '/api/settings', { tax_regime: '14D8' })).status, 200);
  try {
    const transparent = (await call('GET', url)).body;
    assert.equal(transparent.idpc, 0);
    assert.equal(transparent.saldo_estimado, -transparent.ppm_acumulado);
    assert.match(transparent.nota_regimen, /Global Complementario/);
  } finally {
    await call('PUT', '/api/settings', rates);
  }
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
      assert.equal(tax.iva_credito, expenses.reduce((sum, e) => sum + e.iva * e.iva_credit, 0));
      assert.equal(tax.retencion_honorarios, fees[0].retention);
      assert.equal(tax.impuesto_unico, payroll.reduce((sum, p) => sum + p.impuesto_unico, 0));
      assert.equal(tax.resultado.gastos, expenses.reduce((sum, e) => sum + (e.deductible && !e.is_inventory ? (e.iva_credit ? e.net : e.total) : 0), 0));
      date.setUTCMonth(date.getUTCMonth() - 1);
    }
  `], { cwd: path.resolve(__dirname, '..') });
});
