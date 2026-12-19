// REST API used by the web app (cookie session) and by integrations (Authorization: Bearer orp_...).
// Framework-free: takes a standard Request, returns a standard Response — runs on Node.js and Cloudflare.
const S = require('./services');
const A = require('./auth');
const F = require('./finance');
const privacy = require('./privacy');
const fiscal = require('./fiscal-parameters');
const ledger = require('./fiscal-ledger');
const crypto = require('node:crypto');
const { tx } = require('./db');
const devicePasscodes = require('./device-passcodes');
const { allowed, bearerOf, restScopes } = require('./integration-access');
const { toolOutputs } = require('./mcp-output');
const { REGIME_DEFAULTS } = require('./chile');
const { seedDemo } = require('./seed');

const STAFF_COOKIE = 'orp_session';
const DEMO_COOKIE = 'fixsum_demo_session';
const rank = { tech: 1, manager: 2, admin: 3 };
const routes = [];
// access: 'public' | 'tech' | 'manager' | 'admin'
const add = (method, path, access, fn, project) => {
  const keys = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, access, fn, integration: restScopes(method, path), project });
};
const addTicket = (method, path, access, fn) => add(method, path, access, fn, toolOutputs.get_ticket);

const configuredSetupCode = () => (process.env.SETUP_CODE || '').trim();
// ---- public (no login)
add('GET', '/status', 'public', () => {
  const setup = A.needsSetup();
  return { setup_required: setup, setup_code_required: setup, setup_ready: setup && configuredSetupCode().length >= 24, store_name: S.getSettings().store_name };
});
add('POST', '/setup', 'public', (c) => {
  const u = tx(() => {
    if (!A.needsSetup()) throw new S.AppError('El taller ya está configurado', 403);
    const code = configuredSetupCode();
    if (code.length < 24) throw new S.AppError('Configura el código de instalación en el servidor antes de continuar', 503);
    const digest = (value) => crypto.createHash('sha256').update(value).digest();
    if (!crypto.timingSafeEqual(digest(String(c.body.setup_code || '')), digest(code))) {
      throw new S.AppError('Código de configuración incorrecto', 403);
    }
    const { store_name, sample_data, timezone, name, email, password } = c.body;
    const user = A.saveUser({ name, email, password, role: 'admin' });
    const patch = {};
    if (store_name) patch.store_name = String(store_name).slice(0, 100);
    if (timezone) patch.timezone = timezone;
    // The address the owner used to set up the shop becomes the public address for tracking links.
    if (c.origin && !/^https?:\/\/(localhost|127\.|\[::1\])/.test(c.origin)) patch.public_url = c.origin;
    S.updateSettings(patch);
    if (sample_data) seedDemo(user);
    return user;
  });
  c.login(u.id);
  return u;
});
add('POST', '/login', 'public', (c) => { const u = A.login(c.body.email, c.body.password, c.ip); c.login(u.id); return u; });
add('POST', '/logout', 'tech', (c) => { if (c.user.id) A.endSessions(c.user.id); c.logout(); return { ok: true }; });
add('GET', '/track/:code', 'public', (c) => S.publicTicket(c.params.code, { showFirstName: c.demo }));
add('GET', '/privacy-notice', 'public', () => ({ notice: S.getSettings().privacy_notice }));
add('GET', '/quotes/phones', 'public', () => S.publicPhonePrices());

// ---- signed in
add('GET', '/me', 'tech', (c) => ({ ...c.user, ...(c.user.id ? S.clockStatus(c.user) : {}) }));
add('POST', '/clock/:action', 'tech', (c) => S.clock(c.user, c.params.action));
add('GET', '/dashboard', 'tech', () => S.dashboard(), (data) => ({
  ...data,
  recent: toolOutputs.list_tickets(data.recent),
  low_stock: toolOutputs.search_inventory(data.low_stock),
  today_appointments: toolOutputs.list_appointments(data.today_appointments),
}));

const adminSettings = (settings) => ({ ...settings, can_capture_passcode: devicePasscodes.enabled(), tax_regime_defaults: REGIME_DEFAULTS });
add('GET', '/settings', 'tech', (c) => {
  const settings = { ...S.getSettings(), can_capture_passcode: devicePasscodes.enabled() };
  if (c.user.role === 'admin') return adminSettings(settings);
  delete settings.webhooks;
  return settings;
});
add('PUT', '/settings', 'admin', (c) => adminSettings(S.updateSettings(c.body)));
add('GET', '/fiscal-parameters/:period', 'admin', (c) => ({ parameters: fiscal.read(c.params.period) }));
add('PUT', '/fiscal-parameters/:period', 'admin', (c) => fiscal.save(c.params.period, c.body, c.user));
add('GET', '/honorarios/rate', 'manager', (c) => ({ rate: fiscal.honorarioRate(String(c.query.date || '')) }));
add('POST', '/webhooks/test', 'admin', (c) => { S.emit('test', { message: 'Evento de prueba de Fixsum', store: S.getSettings().store_name }); return { ok: true }; });
add('GET', '/notifications', 'admin', () => require('./notify').list(null));

add('GET', '/users', 'tech', () => A.listUsers());
add('POST', '/users', 'admin', (c) => A.saveUser(c.body));
add('PUT', '/users/:id', 'admin', (c) => { const u = A.saveUser(c.body, c.id); if (c.user.id === c.id) c.login(c.id); return u; });
add('GET', '/api-keys', 'admin', () => A.listApiKeys());
add('POST', '/api-keys', 'admin', (c) => A.createApiKey(c.body.name, c.body.profile, c.body.scopes));
add('DELETE', '/api-keys/:id', 'admin', (c) => A.deleteApiKey(c.id));
add('GET', '/device-passcodes/maintenance', 'admin', (c) => devicePasscodes.maintenance(S.getSettings(), c.user));
add('POST', '/device-passcodes/maintenance', 'admin', (c) => devicePasscodes.maintenance(S.getSettings(), c.user, c.body));
add('GET', '/device-passcodes/access', 'admin', () => devicePasscodes.accessLog());

add('GET', '/customers', 'tech', (c) => S.searchCustomers(c.query));
add('POST', '/customers', 'tech', (c) => S.saveCustomer(c.body, null, c.user));
add('GET', '/customers/:id', 'tech', (c) => S.getCustomer(c.id, c.user));
add('GET', '/customers/:id/privacy', 'admin', (c) => privacy.list(c.id));
add('POST', '/customers/:id/privacy', 'admin', (c) => privacy.create(c.id, c.body, c.user));
add('PUT', '/privacy-requests/:id', 'admin', (c) => privacy.review(c.id, c.body, c.user));
add('GET', '/privacy-requests/:id/anonymize', 'admin', (c) => privacy.preview(c.id));
add('POST', '/privacy-requests/:id/anonymize', 'admin', (c) => privacy.anonymize(c.id, c.body, c.user));
add('PUT', '/customers/:id', 'tech', (c) => S.saveCustomer(c.body, c.id, c.user));
add('POST', '/customers/:id/store-credit', 'manager', (c) => S.addStoreCredit({ ...c.body, customer_id: c.id }, c.user));

add('GET', '/tickets', 'tech', (c) => S.listTickets({ ...c.query, open: c.query.open === '1', assigned_to: c.query.assigned_to ? Number(c.query.assigned_to) : null, customer_id: c.query.customer_id ? Number(c.query.customer_id) : null }), toolOutputs.list_tickets);
add('GET', '/ticket-options', 'tech', () => S.ticketOptions());
add('POST', '/ticket-options', 'tech', (c) => S.addTicketOption(c.body));
addTicket('POST', '/tickets', 'tech', (c) => S.createTicket(c.body, c.user));
addTicket('GET', '/tickets/:id', 'tech', (c) => {
  const ticket = S.getTicket(c.params.id);
  return c.user.api_key_id ? ticket : { ...ticket, ...devicePasscodes.info(ticket, c.user, S.getSettings()) };
});
addTicket('PUT', '/tickets/:id', 'tech', (c) => S.updateTicket(c.id, c.body, c.user));
add('POST', '/tickets/:id/tracking', 'manager', (c) => S.changeTracking(c.id, c.body.action, c.user));
add('GET', '/tickets/:id/notifications', 'tech', (c) => require('./notify').list(c.id));
add('POST', '/notifications/:id/retry', 'manager', (c) => require('./notify').retry(c.params.id));
add('POST', '/device-passcodes/:id/reveal', 'tech', (c) => devicePasscodes.reveal(devicePasscodes.ticketAccess(c.id), c.user, S.getSettings()));
add('PUT', '/device-passcodes/:id', 'tech', (c) => {
  tx(() => devicePasscodes.save(devicePasscodes.ticketAccess(c.id), c.user, S.getSettings(), c.body.passcode));
  return { ok: true };
});
addTicket('POST', '/tickets/:id/notes', 'tech', (c) => {
  if (!['internal', 'diagnostic'].includes(c.body.type || 'internal')) throw new S.AppError('Elige una nota interna o un diagnóstico visible para el cliente');
  S.addNote({ ticket_id: c.id, type: c.body.type || 'internal', body: String(c.body.body || '') }, c.user);
  return S.getTicket(c.id);
});
addTicket('POST', '/tickets/:id/items', 'tech', (c) => S.addTicketItem({ ...c.body, ticket_id: c.id }, c.user));
addTicket('POST', '/tickets/:id/new-item', 'manager', (c) => S.saveStockItem(c.body, c.user, c.id));
addTicket('PUT', '/tickets/:id/items/:line', 'tech', (c) => S.updateTicketItem({ ...c.body, ticket_id: c.id, line_id: Number(c.params.line) }, c.user));
addTicket('DELETE', '/tickets/:id/items/:line', 'tech', (c) => S.removeTicketItem({ ticket_id: c.id, line_id: Number(c.params.line) }, c.user));
add('POST', '/tickets/:id/invoice', 'tech', (c) => S.createInvoice({ ...c.body, ticket_id: c.id }, c.user), toolOutputs.get_invoice);
add('GET', '/tickets/:id/invoice-preview', 'tech', (c) => S.ticketInvoicePreview(c.id));
addTicket('POST', '/tickets/:id/deposits', 'tech', (c) => S.addDeposit({ ...c.body, ticket_id: c.id }, c.user));
addTicket('DELETE', '/tickets/:id/deposits/:dep', 'manager', (c) => S.removeDeposit({ ticket_id: c.id, deposit_id: Number(c.params.dep) }, c.user));
add('POST', '/tickets/:id/timer/:action', 'tech', (c) => S.ticketTimer({ ticket_id: c.id, action: c.params.action }, c.user));
addTicket('POST', '/tickets/:id/time', 'tech', (c) => S.addManualTime({ ...c.body, ticket_id: c.id }, c.user));

add('GET', '/items', 'tech', (c) => S.searchItems({ ...c.query, low: c.query.low === '1' }));
add('POST', '/items', 'manager', (c) => S.saveItem(c.body, null, c.user));
add('POST', '/items/with-stock', 'manager', (c) => S.saveStockItem(c.body, c.user));
add('POST', '/items/:id/purchase', 'manager', (c) => S.recordItemPurchase(c.id, c.body, c.user));
add('POST', '/items/import', 'manager', (c) => S.importItems(c.body.items, c.user));
add('GET', '/items/:id', 'tech', (c) => S.getItem(c.id, { supplierSearch: true }));
add('PUT', '/items/:id', 'manager', (c) => S.saveItem(c.body, c.id, c.user));
add('DELETE', '/items/:id', 'manager', (c) => S.deleteItem(c.id));
add('POST', '/items/:id/adjust', 'manager', (c) => S.adjustStock({ ...c.body, item_id: c.id }, c.user));
add('POST', '/items/:id/serials', 'manager', (c) => S.addSerials({ item_id: c.id, serials: c.body.serials || [] }, c.user));
add('POST', '/stock-count', 'manager', (c) => S.stockCount(c.body, c.user));

add('GET', '/prices', 'tech', (c) => S.listPrices(c.query));
add('POST', '/prices', 'manager', (c) => S.savePrice(c.body));
add('POST', '/prices/phone-examples', 'manager', () => S.importPhonePrices());
add('PUT', '/prices/:id', 'manager', (c) => S.savePrice(c.body, c.id));
add('DELETE', '/prices/:id', 'manager', (c) => S.deletePrice(c.id));
add('GET', '/quote', 'tech', (c) => S.quoteRepair(c.query));

add('GET', '/invoices', 'tech', (c) => S.listInvoices(c.query));
add('POST', '/invoices', 'tech', (c) => S.createInvoice(c.body, c.user));
add('GET', '/invoices/:id', 'tech', (c) => S.getInvoice(c.params.id));
add('POST', '/invoices/:id/payments', 'tech', (c) => S.recordPayment({ ...c.body, invoice_id: c.id }, c.user));
add('POST', '/invoices/:id/folio', 'tech', (c) => S.setInvoiceFolio(c.id, c.body.folio, c.user));
add('POST', '/invoices/:id/void', 'manager', (c) => S.voidInvoice(c.id, c.user));

add('GET', '/purchase-orders', 'manager', () => S.listPOs());
add('POST', '/purchase-orders', 'manager', (c) => S.createPO(c.body));
add('GET', '/purchase-orders/:id', 'manager', (c) => S.getPO(c.id));
add('POST', '/purchase-orders/:id/status', 'manager', (c) => S.setPOStatus(c.id, c.body.status));
add('POST', '/purchase-orders/:id/receive', 'manager', (c) => S.receivePO({ ...c.body, po_id: c.id }, c.user));
add('GET', '/parts-order-list', 'tech', () => S.partsOrderList());

add('GET', '/appointments', 'tech', (c) => S.listAppointments(c.query));
// The source is set by the server; only MCP bookings are marked as made by AI.
add('POST', '/appointments', 'tech', (c) => S.bookAppointment({ ...c.body, source: 'staff' }, c.user));
add('PUT', '/appointments/:id', 'tech', (c) => S.updateAppointment(c.id, c.body));

add('GET', '/reports', 'manager', (c) => S.report(c.query));
add('GET', '/expenses', 'manager', (c) => F.listExpenses(c.query));
add('GET', '/expenses/:id', 'manager', (c) => F.getExpense(c.id));
add('POST', '/expenses', 'manager', (c) => F.saveExpense(c.body, c.user));
add('PUT', '/expenses/:id', 'manager', (c) => F.saveExpense(c.body, c.user, c.id));
add('DELETE', '/expenses/:id', 'manager', (c) => F.deleteExpense(c.id, c.user));
add('GET', '/honorarios', 'manager', (c) => F.listHonorarios(c.query));
add('POST', '/honorarios', 'manager', (c) => F.saveHonorario(c.body, c.user));
add('PUT', '/honorarios/:id', 'manager', (c) => F.saveHonorario(c.body, c.user, c.id));
add('DELETE', '/honorarios/:id', 'manager', (c) => F.deleteHonorario(c.id, c.user));
add('GET', '/payroll', 'admin', (c) => F.listPayroll(c.query));
add('POST', '/payroll', 'admin', (c) => F.savePayroll(c.body, c.user));
add('PUT', '/payroll/:id', 'admin', (c) => F.savePayroll(c.body, c.user, c.id));
add('DELETE', '/payroll/:id', 'admin', (c) => F.deletePayroll(c.id, c.user));
add('POST', '/payroll/preview', 'admin', (c) => F.previewPayroll(c.body));
add('GET', '/tax/month', 'manager', (c) => F.taxMonth(c.query.period), toolOutputs.tax_summary);
add('GET', '/tax/year', 'manager', (c) => F.taxYear(c.query.year), toolOutputs.tax_summary);
add('GET', '/tax/ledger/:period', 'manager', (c) => {
  if (!require('./chile').isMonthPeriod(c.params.period)) throw new S.AppError('Ingresa un período válido');
  return { ...ledger.list(c.params.period), closings: ledger.closings(c.params.period) };
});
add('POST', '/tax/ledger/:period', 'manager', (c) => ledger.close(c.params.period, c.body, c.user));
add('POST', '/tax/movements', 'manager', (c) => ledger.movement(c.body, c.user));
add('POST', '/tax/documents', 'manager', (c) => ledger.document(c.body, c.user));

// ------------------------------------------------------------------ dispatcher
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data ?? { ok: true }), { status, headers: { 'Content-Type': 'application/json', ...headers } });
// Browsers send Origin on every POST/PUT/DELETE; fall back to Sec-Fetch-Site for older ones.
function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (origin) { try { return new URL(origin).host === url.host; } catch { return false; } } // host only: works behind HTTPS proxies
  const site = request.headers.get('sec-fetch-site');
  return !site || site === 'same-origin' || site === 'none';
}
const cookieOf = (req, name) => (req.headers.get('cookie') || '').split(';').map((x) => x.trim()).find((x) => x.startsWith(name + '='))?.slice(name.length + 1);
function sessionCookie(id, url, demo = false) {
  const name = demo ? DEMO_COOKIE : STAFF_COOKIE;
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(A.makeSession(id))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${demo ? 30 * 60 : 14 * 86400}${secure}`;
}

async function handleApi(request, path, ip = '', { demo = false } = {}) {
  const url = new URL(request.url);
  const route = routes.find((r) => r.method === request.method && r.re.test(path));
  if (!route) { await request.arrayBuffer().catch(() => {}); return json({ error: 'Ruta no disponible' }, routes.some((r) => r.re.test(path)) ? 405 : 404); }

  const headers = {};
  const cookieName = demo ? DEMO_COOKIE : STAFF_COOKIE;
  let params;
  try { params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(path.match(route.re)[i + 1])])); } catch { return json({ error: 'Solicitud inválida' }, 400); }
  const c = {
    params,
    query: Object.fromEntries(url.searchParams),
    body: {},
    origin: url.origin,
    ip,
    demo,
    login: (id) => { headers['Set-Cookie'] = sessionCookie(id, url, demo); },
    logout: () => { headers['Set-Cookie'] = `${cookieName}=; Path=/; Max-Age=0`; },
  };
  c.id = Number(c.params.id);

  try {
    if (!['GET', 'HEAD'].includes(request.method)) {
      const text = await request.text();
      if (text.length > 5e6) throw new S.AppError('La solicitud supera el tamaño permitido', 413);
      if (text) { try { c.body = JSON.parse(text); } catch { throw new S.AppError('JSON inválido'); } }
    }
    if (route.access !== 'public') {
      const usesAuthorization = request.headers.has('authorization');
      let cookie = ''; try { cookie = decodeURIComponent(cookieOf(request, cookieName) || ''); } catch {}
      c.user = usesAuthorization ? A.checkApiKey(bearerOf(request)) : A.readSession(cookie);
      if (!c.user) return json({ error: 'Inicia sesión' }, 401);
      if (rank[c.user.role] < rank[route.access]) return json({ error: `Esta acción requiere el rol ${route.access}` }, 403);
      if (usesAuthorization && (!route.integration || !allowed(c.user, ...route.integration))) {
        return json({ error: 'La llave no tiene permiso para esta acción' }, 403);
      }
      // Cookie-authenticated writes must come from our own pages (CSRF protection).
      if (!usesAuthorization && request.method !== 'GET' && !sameOrigin(request, url)) return json({ error: 'La solicitud debe venir del mismo sitio' }, 403);
    } else if (request.method !== 'GET' && !sameOrigin(request, url)) return json({ error: 'La solicitud debe venir del mismo sitio' }, 403);
    const result = await route.fn(c);
    return json(c.user?.api_key_id && route.project ? route.project(result) : result, 200, headers);
  } catch (e) {
    const f = S.friendlyError(e);
    if (!f) { console.error(e); return json({ error: 'Error del servidor' }, 500); }
    return json({ error: f.message }, f.status || 400);
  }
}

module.exports = { handleApi, sameOrigin, cookieOf, sessionCookie };
