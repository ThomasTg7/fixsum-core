// Business logic shared by the web API and the MCP server.
const devicePasscodes = require('./device-passcodes');
const { allowed } = require('./integration-access');
// Every function takes plain objects and returns plain objects, so both front doors behave identically.
const crypto = require('node:crypto');
const { tx, all, get, run } = require('./db');
const notify = require('./notify');
const { formatClp, isMonthPeriod, splitGross, REGIME_DEFAULTS } = require('./chile');
const { cleanRut, isValidRut } = require('./rut');
const phoneModels = require('./phone-models');
const phonePrices = require('./phone-prices');

// Database constraint errors become clear messages instead of "Server error".
function friendlyError(e) {
  if (e instanceof AppError) return e;
  const m = String(e?.message || '');
  if (/UNIQUE constraint failed: items\.sku/i.test(m)) return new AppError('Ya existe un ítem con ese SKU');
  if (/UNIQUE constraint failed: items\.barcode/i.test(m)) return new AppError('Ya existe un ítem con ese código de barras');
  if (/UNIQUE constraint failed: users\.email/i.test(m)) return new AppError('Ya existe un usuario con ese correo');
  if (/UNIQUE constraint failed/i.test(m)) return new AppError('Ese registro ya existe');
  if (/FOREIGN KEY constraint failed/i.test(m)) return new AppError('El cliente, ítem o registro indicado no existe');
  if (/NOT NULL constraint failed|CHECK constraint failed|datatype mismatch/i.test(m)) return new AppError('Faltan datos obligatorios o hay datos inválidos');
  return null;
}
class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const notFound = (message) => new AppError(message, 404);
const money = (n) => Math.round(Number(n) || 0);
// Coerce untrusted input to a number (never store text in numeric columns).
const num = (v, def = 0) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
const int = (v, def = 0) => Math.trunc(num(v, def));
const lim = (v, def) => Math.min(Math.max(int(v, def), 1), 5000);
const posQty = (v) => { const n = num(v, 1); if (!(n > 0)) throw new AppError('La cantidad debe ser mayor que cero'); return n; };
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const dateOnly = (v) => (v ? String(v).slice(0, 10) : '');
// The shop's local time. Timestamps are stored in UTC; reports and "today" use the shop's time zone.
const tzFormatters = new Map();
function tzOffsetMinutes(tz, d = new Date()) {
  try {
    let f = tzFormatters.get(tz);
    if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); tzFormatters.set(tz, f); }
    const parts = Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
    const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    return Math.round((local - Math.floor(d.getTime() / 60000) * 60000) / 60000);
  } catch { return 0; }
}
// Offset changes (daylight saving) for the shop's zone, so a sale is counted on the local day it happened, in any season.
const tzRuleCache = new Map();
function tzRules(tz) {
  const year = new Date().getUTCFullYear();
  const key = `${tz}|${year}`;
  if (tzRuleCache.has(key)) return tzRuleCache.get(key);
  const DAY = 864e5, Q = 9e5;
  let t = Date.UTC(2015, 0, 1);
  const end = Date.UTC(year + 2, 0, 1);
  const rules = { first: tzOffsetMinutes(tz, new Date(t)), changes: [] }; // changes: [utcIso, offsetFromThen]
  let prev = rules.first;
  for (; t < end; t += DAY) {
    const o = tzOffsetMinutes(tz, new Date(t + DAY));
    if (o === prev) continue;
    let u = t; // find the exact quarter hour the change happened
    while (u < t + DAY && tzOffsetMinutes(tz, new Date(u)) === prev) u += Q;
    rules.changes.push([new Date(u).toISOString().slice(0, 19).replace('T', ' '), o]);
    prev = o;
  }
  tzRuleCache.set(key, rules);
  return rules;
}
// SQL expression for the shop-local calendar day of a UTC timestamp column (all values are generated here, safe to inline).
function localDay(col, timezone = getSettings().timezone) {
  const { first, changes } = tzRules(timezone);
  if (!changes.length) return `date(${col}, '${first} minutes')`;
  let expr = 'CASE';
  let cur = first;
  for (const [at, o] of changes) { expr += ` WHEN datetime(${col}) < '${at}' THEN '${cur} minutes'`; cur = o; }
  return `date(${col}, ${expr} ELSE '${cur} minutes' END)`;
}
const localToday = (timezone = getSettings().timezone) => new Date(Date.now() + tzOffsetMinutes(timezone) * 60000).toISOString().slice(0, 10);
const now = () => new Date().toISOString();

// ---------------------------------------------------------------- settings
const READY_STATUS = 'Listo para retiro';
const CANCELLED_STATUS = 'Cancelado';
const DEFAULT_SETTINGS = {
  store_name: 'Mi Servicio Técnico',
  store_legal_name: '',
  store_rut: '',
  store_giro: '',
  store_phone: '',
  store_email: '',
  store_address: '',
  store_hours: 'Lun–Sáb 10:00–19:00',
  currency: 'CLP',
  timezone: 'America/Santiago',
  tax_rate: 19,
  tax_regime: '14D3',
  ...REGIME_DEFAULTS['14D3'],
  iva_remanente_inicial: 0,
  tax_start_period: '',
  honorarios_retention_rate: 15.25,
  payroll_rates: {
    uf_value: 40845,
    tope_imponible_uf: 90,
    tope_cesantia_uf: 135.2,
    cesantia_indefinido: 2.4,
    cesantia_plazo_fijo: 3,
    aporte_empleador_pension: 3.5,
    sis: 0,
    mutual_basica: 0.93,
    mutual_adicional: 0,
  },
  ticket_prefix: 'OT-',
  invoice_prefix: 'V-',
  po_prefix: 'OC-',
  default_warranty_days: 90,
  diagnostic_fee: 15000,
  ticket_statuses: [
    'Nuevo', 'En diagnóstico', 'Esperando aprobación', 'Esperando repuestos',
    'En reparación', READY_STATUS, 'Entregado', CANCELLED_STATUS,
  ],
  closed_statuses: ['Entregado', CANCELLED_STATUS],
  notify_statuses: ['Esperando aprobación', 'Esperando repuestos', READY_STATUS],
  checklist: ['Enciende', 'Pantalla / táctil', 'Cámaras', 'Parlantes / micrófono', 'Puerto de carga', 'Botones', 'Face ID / Touch ID', 'Wi‑Fi / señal', 'Indicador de humedad'],
  terms: 'No nos hacemos responsables por la pérdida de información. Los equipos no retirados dentro de 60 días podrán ser reciclados. Las reparaciones tienen garantía en repuestos y mano de obra por el plazo indicado; los golpes o el daño por líquido anulan la garantía.',
  tracking_days: 90,
  privacy_notice: '',
  public_url: '',
  supplier_search_enabled: false,
  supplier_search_name: '',
  supplier_search_url: '',
  expense_categories: ['Arriendo', 'Servicios básicos', 'Internet y telefonía', 'Repuestos e insumos (inventario)',
    'Herramientas y equipos', 'Publicidad', 'Transporte y envíos', 'Contador y asesorías',
    'Comisiones bancarias y POS', 'Mantención del local', 'Software y suscripciones', 'Otros'],
  repair_types: ['Cambio de pantalla', 'Cambio de batería', 'Puerto de carga', 'Tapa trasera', 'Cámara', 'Daño por líquido', 'Diagnóstico', 'Recuperación de datos', 'Software', 'Otro'],
  ticket_custom_fields: [],      // extra fields on every ticket, e.g. ["VIN", "Mileage", "Color"]
  commission_basis: 'profit',    // 'profit' (revenue − parts cost) or 'revenue' (before tax)
  webhooks: [],                  // [{ url, events: ['*'] | ['ticket.created', ...] }]
};
const WEBHOOK_EVENTS = ['ticket.created', 'ticket.status_changed', 'ticket.deposit', 'invoice.created', 'invoice.paid', 'invoice.voided', 'customer.created', 'appointment.booked', 'stock.low'];

// Fire webhooks for an event. Never blocks or fails the action that caused it.
function emit(event, data) {
  const hooks = (getSettings().webhooks || []).filter((h) => h?.url && (event === 'test' || !h.events?.length || h.events.includes('*') || h.events.includes(event)));
  for (const h of hooks) notify.enqueueWebhook(h.url, { event, at: now(), data });
}

function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of all('SELECT key, value FROM settings')) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, r.key)) continue;
    try { s[r.key] = JSON.parse(r.value); } catch { s[r.key] = r.value; }
  }
  return s;
}
function updateSettings(patch) {
  if ('tracking_days' in patch && (!Number.isInteger(patch.tracking_days) || patch.tracking_days < 1 || patch.tracking_days > 365)) throw new AppError('Ingresa una vigencia de 1 a 365 días');
  if ('privacy_notice' in patch) patch.privacy_notice = String(patch.privacy_notice ?? '').trim().slice(0, 20000);
  if ('tax_regime' in patch && (typeof patch.tax_regime !== 'string' || !Object.hasOwn(REGIME_DEFAULTS, patch.tax_regime))) {
    throw new AppError('Selecciona un régimen tributario válido');
  }
  if ('tax_start_period' in patch && patch.tax_start_period !== '' && !isMonthPeriod(patch.tax_start_period)) {
    throw new AppError('El período tributario inicial debe tener el formato AAAA-MM');
  }
  for (const key of ['ppm_rate', 'idpc_rate', 'iva_remanente_inicial']) {
    if (key in patch && (!Number.isFinite(patch[key]) || patch[key] < 0 || (key !== 'iva_remanente_inicial' && patch[key] > 100))) {
      throw new AppError('Las tasas tributarias y el remanente inicial deben ser números de cero o más');
    }
  }
  if ('iva_remanente_inicial' in patch) patch.iva_remanente_inicial = money(patch.iva_remanente_inicial);
  if ('honorarios_retention_rate' in patch &&
      (!Number.isFinite(patch.honorarios_retention_rate) || patch.honorarios_retention_rate < 0 || patch.honorarios_retention_rate > 100)) {
    throw new AppError('La tasa de retención de honorarios debe ser un número de cero o más');
  }
  if ('payroll_rates' in patch) {
    const rates = patch.payroll_rates;
    if (!rates || typeof rates !== 'object' || Array.isArray(rates) ||
        Object.entries(rates).some(([key, value]) => !Object.hasOwn(DEFAULT_SETTINGS.payroll_rates, key) || !Number.isFinite(value) || value < 0)) {
      throw new AppError('Ingresa valores numéricos de cero o más para las tasas de sueldos');
    }
  }
  if ('store_rut' in patch) patch.store_rut = optionalRut(patch.store_rut);
  for (const key of ['store_legal_name', 'store_giro']) {
    if (key in patch) patch[key] = String(patch[key] ?? '').trim();
  }
  if ('supplier_search_enabled' in patch && typeof patch.supplier_search_enabled !== 'boolean') {
    throw new AppError('La búsqueda de repuestos debe estar activada o desactivada');
  }
  if ('supplier_search_name' in patch) patch.supplier_search_name = String(patch.supplier_search_name ?? '').trim();
  if ('supplier_search_url' in patch) patch.supplier_search_url = validateSupplierSearchUrl(patch.supplier_search_url);
  if ('webhooks' in patch) {
    if (!Array.isArray(patch.webhooks)) throw new AppError('webhooks debe ser una lista');
    patch.webhooks = patch.webhooks.filter((h) => h && h.url).map((h) => {
      if (!/^https:\/\//i.test(h.url)) throw new AppError(`La URL del webhook debe comenzar con https:// (${h.url})`);
      const events = (h.events || ['*']).filter((e) => e === '*' || WEBHOOK_EVENTS.includes(e));
      return { url: String(h.url).trim(), events: events.length ? events : ['*'] };
    });
  }
  if ('commission_basis' in patch && !['profit', 'revenue'].includes(patch.commission_basis)) throw new AppError('commission_basis debe ser profit o revenue');
  const LISTS = ['ticket_statuses', 'closed_statuses', 'notify_statuses', 'checklist', 'repair_types', 'ticket_custom_fields', 'expense_categories'];
  for (const k of LISTS) {
    if (!(k in patch)) continue;
    if (!Array.isArray(patch[k])) throw new AppError(`${k} debe ser una lista`);
    patch[k] = [...new Set(patch[k].map((x) => String(x).trim()).filter(Boolean))];
  }
  const cur = getSettings();
  if ('payroll_rates' in patch) patch.payroll_rates = { ...cur.payroll_rates, ...patch.payroll_rates };
  const statuses = patch.ticket_statuses || cur.ticket_statuses;
  if (!statuses.length) throw new AppError('Agrega al menos un estado de orden de trabajo');
  for (const k of ['closed_statuses', 'notify_statuses']) {
    const bad = (patch[k] || cur[k]).filter((x) => !statuses.includes(x));
    if (bad.length && k in patch) throw new AppError(`${k} contiene estos estados desconocidos (${bad.join(', ')})`);
    if (bad.length) patch[k] = cur[k].filter((x) => statuses.includes(x));
  }
  for (const k of ['tax_rate', 'default_warranty_days', 'diagnostic_fee']) if (k in patch) { patch[k] = num(patch[k]); if (patch[k] < 0) throw new AppError(`${k} debe ser cero o mayor`); }
  if ('timezone' in patch) { try { new Intl.DateTimeFormat('en-US', { timeZone: patch.timezone }); } catch { throw new AppError('Zona horaria desconocida'); } }
  if ('currency' in patch) { patch.currency = String(patch.currency).trim().toUpperCase(); if (!/^[A-Z]{3}$/.test(patch.currency)) throw new AppError('La moneda debe ser un código de tres letras, como CLP'); }
  if ('public_url' in patch && patch.public_url && !/^https?:\/\/[^\s"'<>]+$/i.test(patch.public_url)) throw new AppError('La URL pública debe comenzar con http:// o https://');
  tx(() => {
    for (const [k, v] of Object.entries(patch)) {
      if (!Object.hasOwn(DEFAULT_SETTINGS, k)) continue;
      run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, JSON.stringify(v));
    }
  });
  return getSettings();
}

function nextNumber(table, prefix) {
  const r = get(`SELECT COUNT(*) AS c FROM ${table}`);
  let n = r.c + 1001;
  while (get(`SELECT 1 FROM ${table} WHERE number = ?`, prefix + n)) n++;
  return prefix + n;
}

function audit(actor, action, detail = '') {
  run('INSERT INTO audit_log (actor, action, detail) VALUES (?, ?, ?)', actor || 'system', action, typeof detail === 'string' ? detail : JSON.stringify(detail));
}

// ---------------------------------------------------------------- customers
function optionalRut(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (!isValidRut(text)) throw new AppError('RUT inválido');
  return cleanRut(text);
}
function searchCustomers({ q = '', limit = 50 } = {}) {
  const like = `%${q.trim()}%`;
  const digits = q.replace(/\D/g, '');
  const compactRut = q.replace(/[.\s-]/g, '').toUpperCase();
  const rut = /^\d+[\dK]?$/.test(compactRut) ? compactRut : '';
  return all(
    `SELECT c.*, (SELECT COUNT(*) FROM tickets t WHERE t.customer_id = c.id) AS ticket_count
     FROM customers c
     WHERE ? = '' OR (c.first_name || ' ' || c.last_name) LIKE ? OR c.email LIKE ? OR c.company LIKE ?
        OR (? <> '' AND replace(replace(replace(replace(c.phone,'-',''),' ',''),'(',''),')','') LIKE ?)
        OR (? <> '' AND replace(c.rut, '-', '') LIKE ?)
     ORDER BY c.id DESC LIMIT ?`,
    q.trim(), like, like, like, digits, `%${digits}%`, rut, `${rut}%`, lim(limit, 50),
  );
}
function getCustomer(id, actor) {
  const c = get('SELECT * FROM customers WHERE id = ?', id);
  if (!c) throw notFound('Cliente no encontrado');
  if (!actor?.api_key_id || allowed(actor, 'tickets:read')) {
    c.tickets = all('SELECT id, number, status, brand, model, issue, created_at FROM tickets WHERE customer_id = ? ORDER BY id DESC', id);
  }
  if (!actor?.api_key_id || allowed(actor, 'sales:read')) {
    c.invoices = all('SELECT id, number, status, total, paid, created_at FROM invoices WHERE customer_id = ? ORDER BY id DESC', id);
  }
  return c;
}
function saveCustomer(data, id = null, actor) {
  const f = ['first_name', 'last_name', 'phone', 'email', 'company', 'address', 'notes', 'rut', 'giro'];
  data = { ...data };
  if ('rut' in data) data.rut = optionalRut(data.rut);
  if ('giro' in data) data.giro = String(data.giro ?? '').trim();
  if (!id && !data.first_name) throw new AppError('Ingresa el nombre del cliente');
  if (id) {
    if (!get('SELECT 1 FROM customers WHERE id = ?', id)) throw notFound('Cliente no encontrado');
    const sets = f.filter((k) => k in data);
    if (sets.length) run(`UPDATE customers SET ${sets.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...sets.map((k) => String(data[k] ?? '')), id);
    return getCustomer(id, actor);
  }
  const r = run(`INSERT INTO customers (${f.join(',')}) VALUES (${f.map(() => '?').join(',')})`, ...f.map((k) => String(data[k] ?? '')));
  const c = getCustomer(Number(r.lastInsertRowid), actor);
  emit('customer.created', { id: c.id });
  return c;
}

// ---------------------------------------------------------------- inventory
const LOW_STOCK = "kind <> 'service' AND stock <= min_stock";
function countLowStock() {
  return get(`SELECT COUNT(*) AS count FROM items WHERE active = 1 AND ${LOW_STOCK}`).count;
}
function searchItems({ q = '', kind = '', low = false, limit = 200 } = {}) {
  const like = `%${q.trim()}%`;
  return all(
    `SELECT * FROM items WHERE active = 1
       AND (? = '' OR name LIKE ? OR sku LIKE ? OR barcode = ? OR category LIKE ? OR supplier_sku LIKE ?)
       AND (? = '' OR kind = ?)
       AND (? = 0 OR (${LOW_STOCK}))
     ORDER BY name LIMIT ?`,
    q.trim(), like, like, q.trim(), like, like, kind, kind, low ? 1 : 0, lim(limit, 200),
  );
}
function getItem(id, { supplierSearch = false } = {}) {
  const i = get('SELECT * FROM items WHERE id = ?', id);
  if (!i) throw notFound('Ítem no encontrado');
  i.moves = all('SELECT * FROM stock_moves WHERE item_id = ? ORDER BY id DESC LIMIT 50', id);
  i.serials = all("SELECT * FROM serials WHERE item_id = ? ORDER BY id DESC LIMIT 200", id);
  if (supplierSearch && i.kind !== 'service') Object.assign(i, supplierSearchLink(getSettings(), i));
  return i;
}
function saveItem(data, id = null, actor) {
  const f = ['sku', 'name', 'category', 'kind', 'cost', 'price', 'min_stock', 'supplier', 'supplier_sku', 'barcode', 'taxable'];
  const val = (k) => (['cost', 'price', 'min_stock'].includes(k) ? Number(data[k]) || 0 : k === 'taxable' ? (data[k] === false || data[k] === 0 ? 0 : 1) : k === 'sku' ? (data[k] ? String(data[k]) : null) : String(data[k] ?? ''));
  return tx(() => {
    if (id) {
      if (!get('SELECT 1 FROM items WHERE id = ?', id)) throw notFound('Ítem no encontrado');
      const sets = f.filter((k) => k in data);
      if (sets.length) run(`UPDATE items SET ${sets.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...sets.map(val), id);
      return getItem(id);
    }
    if (!data.name) throw new AppError('Ingresa name');
    if (!data.kind) data.kind = 'part';
    if (!data.sku) data.sku = 'SKU' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase();
    const r = run(`INSERT INTO items (${f.join(',')}) VALUES (${f.map(() => '?').join(',')})`, ...f.map(val));
    const newId = Number(r.lastInsertRowid);
    if (Number(data.stock)) adjustStock({ item_id: newId, qty: Number(data.stock), reason: 'Opening stock' }, actor);
    return getItem(newId);
  });
}
function saveStockItem(data, actor, ticketId = null) {
  const { item, purchase } = data || {};
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new AppError('Ingresa los datos del ítem');
  return tx(() => {
    const created = saveItem(purchase ? { ...item, stock: 0 } : item, null, actor);
    const ready = purchase ? recordItemPurchase(created.id, purchase, actor) : created;
    if (ticketId === null) return ready;
    const qty = posQty(item.use_qty ?? 1);
    if (ready.kind !== 'service' && qty > ready.stock) throw new AppError('Ingresa stock suficiente para el repuesto que usarás en la orden');
    return addTicketItem({ ticket_id: ticketId, item_id: ready.id, qty }, actor);
  });
}

function addPurchasedStock(itemId, qty, cost, deductible, ref, actor) {
  const item = get('SELECT stock, cost, non_deductible_cost FROM items WHERE id = ?', itemId);
  const previous = Math.max(0, item.stock);
  const units = previous + qty;
  const average = (previous * item.cost + cost) / units;
  const nonDeductible = (previous * item.non_deductible_cost + (deductible ? 0 : cost)) / units;
  if (!Number.isFinite(average) || !Number.isFinite(nonDeductible)) throw new AppError('El costo unitario supera el rango permitido');
  run('UPDATE items SET cost = ?, non_deductible_cost = ? WHERE id = ?', average, Math.min(average, nonDeductible), itemId);
  adjustStock({ item_id: itemId, qty, reason: 'Purchase received', ref }, actor);
}

function recordItemPurchase(id, input, actor) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError('Ingresa los datos de la compra');
  return tx(() => {
    const item = getItem(id);
    if (item.kind === 'service' || !item.active) throw new AppError('Solo se puede comprar stock para ítems activos de inventario');
    const qty = posQty(input.qty);
    const expense = require('./finance').saveInventoryPurchase(input, actor, { itemId: id, qty, description: item.name, supplier: item.supplier });
    addPurchasedStock(id, qty, expense.iva_credit ? expense.net : expense.total, expense.deductible, 'Gasto ' + expense.id, actor);
    return getItem(id);
  });
}
function deleteItem(id) {
  run('UPDATE items SET active = 0 WHERE id = ?', id);
  return { ok: true };
}
function adjustStock({ item_id, qty, reason = 'Adjustment', ref = '' }, actor, { invoiceId = null, reversesMoveId = null } = {}) {
  qty = num(qty, NaN);
  if (!Number.isFinite(qty) || qty === 0) throw new AppError('La cantidad debe ser un número distinto de cero');
  return tx(() => {
    const item = get('SELECT * FROM items WHERE id = ?', item_id);
    if (!item) throw notFound('Ítem no encontrado');
    if (item.kind === 'service' && reversesMoveId === null) return item;
    run('UPDATE items SET stock = stock + ? WHERE id = ?', qty, item_id);
    run('INSERT INTO stock_moves (item_id, qty, reason, ref, user_id, invoice_id, reverses_move_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      item_id, qty, reason, ref, actor?.id || null, invoiceId, reversesMoveId);
    const after = get('SELECT * FROM items WHERE id = ?', item_id);
    if (qty < 0 && item.stock > item.min_stock && after.stock <= after.min_stock) emit('stock.low', { id: after.id, name: after.name, sku: after.sku, supplier_sku: after.supplier_sku, stock: after.stock, min_stock: after.min_stock });
    return after;
  });
}
// CSV import: all rows or none, with the failing row named.
function importItems(items, actor) {
  if (!Array.isArray(items)) throw new AppError('items debe ser una lista');
  return tx(() => items.map((it, i) => {
    try { return saveItem(it, null, actor); } catch (e) { const f = friendlyError(e); if (!f) throw e; throw new AppError(`Hay un problema en la fila ${i + 1}. ${f.message}. Se canceló la importación.`); }
  }));
}
function stockCount({ counts } = {}, actor) {
  if (!Array.isArray(counts)) throw new AppError('counts debe ser una lista de objetos { item_id, counted }');
  // counts: [{item_id, counted}] — sets stock to the physical count and logs the difference
  return tx(() => counts.filter((c) => c.counted !== '' && c.counted !== null && Number.isFinite(Number(c.counted))).map(({ item_id, counted }) => {
    const item = get('SELECT stock FROM items WHERE id = ?', item_id);
    if (!item) throw notFound('Ítem no encontrado');
    const diff = Number(counted) - item.stock;
    return diff ? adjustStock({ item_id, qty: diff, reason: 'Stock count' }, actor) : get('SELECT * FROM items WHERE id = ?', item_id);
  }));
}
function addSerials({ item_id, serials }, actor) {
  return tx(() => {
    for (const s of serials.filter(Boolean)) run('INSERT INTO serials (item_id, serial) VALUES (?, ?)', item_id, s.trim());
    return getItem(item_id);
  });
}

// ---------------------------------------------------------------- price list (repair quotes)
function listPrices({ q = '' } = {}) {
  const like = `%${q}%`;
  return all(
    `SELECT p.*, i.name AS part_name, i.stock AS part_stock FROM price_list p LEFT JOIN items i ON i.id = p.item_id
     WHERE ? = '' OR (p.brand || ' ' || p.model || ' ' || p.repair || ' ' || p.variant) LIKE ?
     ORDER BY p.brand, p.model, p.repair, p.price, p.id`,
    q, like,
  );
}
const standardModels = Object.entries(phoneModels).flatMap(([brand, names]) =>
  names.map((name) => ({ brand, name, device_type: 'Phone' })));
const modelOrder = new Intl.Collator('es-CL', { numeric: true });
const STANDARD_ISSUES = ['Pantalla rota', 'No enciende', 'No carga', 'Batería dura poco', 'Daño por líquido', 'Equipo lento', 'No da imagen'];
const uniqueChoices = (values) => [...new Map(values.filter(Boolean).map((value) => [value.toLocaleLowerCase('es-CL'), value])).values()]
  .sort((a, b) => a.localeCompare(b, 'es-CL'));

function ticketOptions() {
  const custom = all('SELECT kind, brand, name FROM ticket_choices');
  const pricing = all('SELECT DISTINCT brand, model, repair, device_type FROM price_list');
  const localModels = [
    ...pricing.map((r) => ({ brand: r.brand, name: r.model, ...(r.device_type ? { device_type: r.device_type } : {}) })),
    ...custom.filter((r) => r.kind === 'model').map(({ brand, name }) => ({ brand, name })),
  ];
  // Keep the catalog spelling and type when a price or a saved option uses the same model.
  const models = new Map();
  for (const model of [...localModels, ...standardModels]) {
    if (!model.brand || !model.name) continue;
    const key = JSON.stringify([model.brand.trim().toLocaleLowerCase('es-CL'), model.name.trim().toLocaleLowerCase('es-CL')]);
    models.set(key, model);
  }
  const fromCatalog = (kind) => custom.filter((r) => r.kind === kind).map((r) => r.name);
  return {
    brands: uniqueChoices([...pricing.map((r) => r.brand), ...fromCatalog('brand'), ...localModels.map((m) => m.brand), ...Object.keys(phoneModels)]),
    models: [...models.values()].sort((a, b) => modelOrder.compare(a.brand, b.brand) || modelOrder.compare(a.name, b.name)),
    issues: uniqueChoices([...STANDARD_ISSUES, ...fromCatalog('issue')]),
    repairs: uniqueChoices([...getSettings().repair_types.filter((r) => r !== 'Otro'), ...pricing.map((r) => r.repair), ...fromCatalog('repair')]),
  };
}

function addTicketOption(input) {
  let { kind, name, brand } = input || {};
  if (!['brand', 'model', 'repair', 'issue'].includes(kind)) throw new AppError('Selecciona una categoría del catálogo');
  name = String(name ?? '').trim();
  brand = kind === 'model' ? String(brand ?? '').trim() : '';
  if (!name || name.length > 100 || name.startsWith('@') || /[\r\n]/.test(name)) throw new AppError('Ingresa un nombre válido de hasta 100 caracteres');
  if (kind === 'model' && (!brand || brand.length > 100)) throw new AppError('Selecciona la marca del modelo');
  run('INSERT INTO ticket_choices (kind, brand, name) VALUES (?, ?, ?) ON CONFLICT(kind, brand, name) DO NOTHING', kind, brand, name);
  return ticketOptions();
}
function savePrice(data, id = null) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AppError('Ingresa los datos del precio');
  return tx(() => {
    const current = id === null ? {} : get('SELECT * FROM price_list WHERE id = ?', id);
    if (!current) throw notFound('Precio no encontrado');
    const price = { ...current, ...data };
    const fields = ['brand', 'model', 'repair', 'variant', 'device_type', 'price', 'item_id', 'minutes', 'warranty_days', 'published'];
    // An empty brand means "any brand" and an empty model "any model" (e.g. a liquid-damage cleaning).
    for (const field of ['brand', 'model', 'repair', 'variant']) {
      price[field] = typeof price[field] === 'string' ? price[field].trim() : '';
      if ((field === 'repair' && !price[field]) || price[field].length > 100 || /[\r\n]/.test(price[field])) {
        throw new AppError('Revisa la marca, el modelo, la reparación y el tipo de repuesto');
      }
    }
    if (!price.brand && price.model) throw new AppError('Para cualquier marca, elige también cualquier modelo');
    price.device_type ??= '';
    if (!['', 'Phone'].includes(price.device_type)) throw new AppError('Selecciona un tipo de equipo válido');
    for (const [field, label] of [['price', 'El precio'], ['minutes', 'El tiempo'], ['warranty_days', 'La garantía']]) {
      const value = Number(price[field] ?? 0);
      if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) throw new AppError(`${label} debe ser un número válido mayor o igual a cero`);
      price[field] = money(value);
    }
    price.item_id = price.item_id ? Number(price.item_id) : null;
    if (price.item_id !== null && (!Number.isSafeInteger(price.item_id) || price.item_id <= 0)) throw new AppError('Selecciona un repuesto válido');
    if (![undefined, false, true, 0, 1].includes(price.published)) throw new AppError('Selecciona una opción de publicación válida');
    price.published = price.published ? 1 : 0;
    if (price.published && (price.device_type !== 'Phone' || !price.variant || price.price <= 0)) {
      throw new AppError('Para publicar, selecciona Celular e ingresa el tipo de repuesto y un precio mayor a cero');
    }
    const values = fields.map((field) => price[field]);
    if (id === null) {
      const result = run(`INSERT INTO price_list (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`, ...values);
      id = Number(result.lastInsertRowid);
    } else {
      run(`UPDATE price_list SET ${fields.map((field) => `${field} = ?`).join(', ')} WHERE id = ?`, ...values, id);
    }
    return get('SELECT * FROM price_list WHERE id = ?', id);
  });
}
function deletePrice(id) { return tx(() => { run('DELETE FROM price_list WHERE id = ?', id); return { ok: true }; }); }

function importPhonePrices({ published = false } = {}) {
  return tx(() => {
    let added = 0;
    for (const entry of phonePrices) {
      const inserted = get(`INSERT INTO price_list (brand, model, repair, variant, price, minutes, warranty_days, device_type, published)
        VALUES (?, ?, ?, ?, ?, ?, 0, 'Phone', ?) ON CONFLICT DO NOTHING RETURNING id`,
        entry.brand, entry.model, entry.repair, entry.variant, money(entry.price), entry.minutes, published ? 1 : 0);
      if (inserted) added++;
    }
    return { added, skipped: phonePrices.length - added };
  });
}

function publicPhonePrices() {
  const { store_name, store_phone, store_address } = getSettings();
  const rows = all(`SELECT brand, model, repair, variant, price, minutes, warranty_days FROM price_list
      WHERE published = 1 AND device_type = 'Phone' ORDER BY brand, model, repair, price, variant`);
  return { store: { name: store_name, phone: store_phone, address: store_address }, prices: expandAnyDevice(rows) };
}
// The public quoter asks for brand and model first, so a price for any brand or any model is listed
// under each known phone. A price for that exact model and repair wins over the general one.
function expandAnyDevice(rows) {
  const fold = (v) => String(v).trim().toLocaleLowerCase('es-CL');
  const specific = rows.filter((p) => p.brand && p.model);
  const general = rows.filter((p) => !p.brand || !p.model);
  if (!general.length) return rows;
  const devices = new Map();
  for (const d of [...specific.map((p) => ({ brand: p.brand, model: p.model })), ...standardModels.map((m) => ({ brand: m.brand, model: m.name }))]) {
    const key = fold(d.brand) + '\n' + fold(d.model);
    if (!devices.has(key)) devices.set(key, d);
  }
  const priced = new Set(specific.map((p) => [p.brand, p.model, p.repair].map(fold).join('\n')));
  const added = general.flatMap((g) => [...devices.values()]
    .filter((d) => (!g.brand || fold(d.brand) === fold(g.brand)) && !priced.has([d.brand, d.model, g.repair].map(fold).join('\n')))
    .map((d) => ({ ...g, brand: d.brand, model: d.model })));
  const order = new Intl.Collator('es-CL', { numeric: true });
  return [...specific, ...added].sort((a, b) => order.compare(a.brand, b.brand) || order.compare(a.model, b.model)
    || order.compare(a.repair, b.repair) || a.price - b.price || order.compare(a.variant, b.variant));
}
const deviceName = (p) => p.brand ? `${p.brand} ${p.model || '(cualquier modelo)'}` : 'Cualquier marca y modelo';

function quoteRepair({ device = '', repair = '' }) {
  const fold = (s) => s.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const words = fold(`${device} ${repair}`).split(/\s+/).filter((w) => w.length > 1);
  const exactModel = (p) => [p.model, `${p.brand} ${p.model}`].some((name) => fold(name) === fold(device));
  const deviceWords = fold(device).split(/\s+/).filter((w) => w.length > 1);
  const repairWords = fold(repair).split(/\s+/).filter((w) => w.length > 1);
  const rows = listPrices().filter((p) => {
    const hay = fold(`${p.brand} ${p.model} ${p.repair} ${p.variant}`);
    if (p.brand && p.model) return words.every((w) => hay.includes(w));
    // A price for any model of a brand fits when the device names that brand; any brand fits every device.
    const deviceFits = !p.brand || !deviceWords.length || deviceWords.some((w) => fold(p.brand).includes(w));
    return deviceFits && repairWords.every((w) => hay.includes(w));
  }).sort((a, b) => Number(exactModel(b)) - Number(exactModel(a)) || Number(!!b.model) - Number(!!a.model));
  const s = getSettings();
  return {
    matches: rows.slice(0, 10).map((p) => ({
      device: deviceName(p), repair: p.repair, price: p.price, currency: s.currency,
      ...(p.variant ? { variant: p.variant } : {}),
      est_minutes: p.minutes, warranty_days: p.warranty_days,
      part_in_stock: p.item_id ? (p.part_stock || 0) > 0 : null,
    })),
    note: rows.length ? undefined : `El diagnóstico cuesta ${formatClp(s.diagnostic_fee)}. Para cotizar, trae el equipo al taller.`,
  };
}

// ---------------------------------------------------------------- tickets
function parseTicket(t) {
  if (!t) return t;
  for (const k of ['pre_checklist', 'post_checklist', 'custom']) { try { t[k] = JSON.parse(t[k] || '{}'); } catch { t[k] = {}; } }
  return t;
}
function listTickets({ q = '', status = '', open = false, assigned_to = null, customer_id = null, limit = 200 } = {}) {
  const s = getSettings();
  const like = `%${q.trim()}%`;
  const closed = s.closed_statuses;
  const rows = all(
    `SELECT t.id, t.number, t.status, t.priority, t.due_date, t.device_type, t.brand, t.model, t.serial, t.issue,
            t.estimate, t.created_at, t.updated_at, t.tracking_code, t.invoice_id, t.customer_id,
            c.first_name || ' ' || c.last_name AS customer_name, c.phone AS customer_phone,
            u.name AS assigned_name, t.assigned_to
     FROM tickets t JOIN customers c ON c.id = t.customer_id LEFT JOIN users u ON u.id = t.assigned_to
     WHERE (? = '' OR t.number LIKE ? OR t.serial LIKE ? OR t.brand || ' ' || t.model LIKE ?
            OR c.first_name || ' ' || c.last_name LIKE ? OR c.phone LIKE ? OR t.issue LIKE ?)
       AND (? = '' OR t.status = ?)
       AND (? IS NULL OR t.assigned_to = ?)
       AND (? IS NULL OR t.customer_id = ?)
       AND (? = 0 OR t.status NOT IN (SELECT value FROM json_each(?)))
     ORDER BY CASE WHEN t.due_date IS NULL OR t.due_date = '' THEN 1 ELSE 0 END, t.due_date, t.id DESC
     LIMIT ?`,
    q.trim(), like, like, like, like, like, like, status, status,
    assigned_to, assigned_to, customer_id, customer_id, open ? 1 : 0, JSON.stringify(closed),
    lim(limit, 200),
  );
  const today = localToday();
  return rows
    .map((t) => ({ ...t, overdue: !!t.due_date && t.due_date < today && !closed.includes(t.status) }));
}
function getTicket(idOrNumber) {
  const t = parseTicket(get(
    `SELECT t.id, t.number, t.customer_id, t.status, t.priority, t.assigned_to, t.due_date, t.device_type,
            t.brand, t.model, t.serial, t.issue, t.pre_checklist, t.post_checklist, t.estimate, t.warranty_days,
            t.signature, t.terms_accepted_at, t.tracking_code, t.tracking_expires_at, t.tracking_revoked_at,
            (SELECT terms FROM ticket_acceptances WHERE ticket_id = t.id ORDER BY id DESC LIMIT 1) AS accepted_terms,
            t.invoice_id, t.created_by, t.created_at,
            t.updated_at, t.closed_at, t.repair_type, t.custom,
            c.first_name || ' ' || c.last_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email,
            u.name AS assigned_name
     FROM tickets t JOIN customers c ON c.id = t.customer_id LEFT JOIN users u ON u.id = t.assigned_to
     WHERE t.id = ? OR t.number = ?`, Number(idOrNumber) || -1, String(idOrNumber)));
  if (!t) throw notFound('Orden de trabajo no encontrada');
  t.notes = all('SELECT n.*, u.name AS user_name FROM ticket_notes n LEFT JOIN users u ON u.id = n.user_id WHERE ticket_id = ? ORDER BY n.id DESC', t.id);
  t.items = all('SELECT * FROM ticket_items WHERE ticket_id = ? ORDER BY id', t.id);
  t.items_total = money(t.items.reduce((a, i) => a + i.qty * i.unit_price, 0));
  t.deposits = all('SELECT d.*, u.name AS user_name FROM ticket_deposits d LEFT JOIN users u ON u.id = d.user_id WHERE ticket_id = ? AND refunded_at IS NULL ORDER BY d.id', t.id);
  t.deposit_total = money(t.deposits.filter((d) => !d.invoice_id).reduce((a, d) => a + d.amount, 0));
  t.time = all('SELECT tt.*, u.name AS user_name FROM ticket_time tt JOIN users u ON u.id = tt.user_id WHERE ticket_id = ? ORDER BY tt.id DESC', t.id);
  t.minutes_total = Math.round(t.time.reduce((a, x) => a + (x.stopped_at ? x.minutes : (Date.now() - Date.parse(x.started_at)) / 60000), 0));
  return t;
}
function createTicket(data, actor) {
  const s = getSettings();
  return tx(() => {
    let customerId = data.customer_id;
    if (!customerId && data.customer) {
      if (actor?.api_key_id && !allowed(actor, 'customers:write')) throw new AppError('La llave no tiene permiso para crear clientes', 403);
      customerId = saveCustomer(data.customer).id;
    }
    if (!customerId || !get('SELECT 1 FROM customers WHERE id = ?', customerId)) throw new AppError('Ingresa un customer_id válido o agrega un cliente');
    if (data.status && !s.ticket_statuses.includes(data.status)) throw new AppError(`Estado desconocido. Elige entre ${s.ticket_statuses.join(', ')}`);
    checkTicketFields(data);
    const number = nextNumber('tickets', s.ticket_prefix);
    const tracking = crypto.randomBytes(16).toString('hex');
    const r = run(
      `INSERT INTO tickets (number, customer_id, status, priority, assigned_to, due_date, device_type, brand, model, serial,
                            issue, pre_checklist, estimate, warranty_days, tracking_code, created_by, repair_type, custom)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      number, customerId, data.status || s.ticket_statuses[0], data.priority || 'normal', data.assigned_to || null,
      data.due_date || null, String(data.device_type || ''), String(data.brand || ''), String(data.model || ''), String(data.serial || ''),
      String(data.issue || ''), JSON.stringify(data.pre_checklist || {}), money(data.estimate),
      int(data.warranty_days ?? s.default_warranty_days, s.default_warranty_days), tracking, actor?.id || null, String(data.repair_type || ''), JSON.stringify(cleanCustom(data.custom)),
    );
    const id = Number(r.lastInsertRowid);
    run('UPDATE tickets SET tracking_expires_at = ? WHERE id = ?', trackingExpiry(s), id);
    if (data.passcode != null && data.passcode !== '') {
      devicePasscodes.save(devicePasscodes.ticketAccess(id), actor, s, data.passcode, { reception: true });
    }
    addNote({ ticket_id: id, type: 'system', body: `Orden de trabajo creada por ${actor?.name || 'el sistema'}` }, actor);
    for (const it of data.items || []) addTicketItem({ ...it, ticket_id: id }, actor);
    if (Number(data.deposit?.amount) > 0) {
      const { amount, method, reference } = data.deposit;
      addDeposit({ ticket_id: id, amount, method, reference }, actor);
    }
    audit(actor?.name, 'ticket.create', number);
    const full = getTicket(id);
    emit('ticket.created', { id: full.id, number: full.number, status: full.status });
    return full;
  });
}
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
function cleanCustom(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return {};
  return Object.fromEntries(Object.entries(c).slice(0, 30).map(([k, v]) => [String(k).slice(0, 60), String(v ?? '').slice(0, 500)]));
}
// Validates and normalises editable ticket fields in place.
function checkTicketFields(data) {
  if ('priority' in data && data.priority && !PRIORITIES.includes(data.priority)) throw new AppError(`Elige un valor de priority entre ${PRIORITIES.join(', ')}`);
  if ('assigned_to' in data) {
    data.assigned_to = data.assigned_to ? int(data.assigned_to) : null;
    if (data.assigned_to && !get('SELECT 1 FROM users WHERE id = ?', data.assigned_to)) throw new AppError('Técnico no encontrado');
  }
  if ('due_date' in data) { data.due_date = data.due_date ? dateOnly(data.due_date) : null; if (data.due_date && !isDate(data.due_date)) throw new AppError('Usa el formato YYYY-MM-DD en due_date'); }
  if ('estimate' in data) data.estimate = money(data.estimate);
  if ('warranty_days' in data) data.warranty_days = Math.max(0, int(data.warranty_days));
  if ('custom' in data) data.custom = cleanCustom(data.custom);
  for (const k of ['device_type', 'brand', 'model', 'serial', 'issue', 'repair_type']) if (k in data && data[k] != null) data[k] = String(data[k]);
  if ('signature' in data && data.signature && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data.signature)) throw new AppError('La imagen de la firma debe estar en formato PNG');
}
// Names used in the order history when someone edits an order after intake.
const EDIT_LABELS = {
  device_type: 'tipo de equipo', brand: 'marca', model: 'modelo', serial: 'IMEI o serie', issue: 'problema',
  estimate: 'presupuesto', warranty_days: 'garantía', pre_checklist: 'chequeo de recepción', repair_type: 'servicio',
  custom: 'datos adicionales', priority: 'prioridad', due_date: 'fecha de entrega',
};
function updateTicket(id, data, actor) {
  const t = getTicket(id);
  const s = getSettings();
  const f = ['customer_id', 'priority', 'assigned_to', 'due_date', 'device_type', 'brand', 'model', 'serial', 'issue', 'estimate', 'warranty_days', 'pre_checklist', 'post_checklist', 'repair_type', 'custom'];
  checkTicketFields(data);
  if ('assigned_to' in data && data.assigned_to !== t.assigned_to && (!actor?.id || actor.role === 'tech')) {
    throw new AppError('Pide a un encargado que cambie el técnico asignado', 403);
  }
  let customer = null;
  if ('customer_id' in data) {
    data.customer_id = int(data.customer_id);
    if (data.customer_id === t.customer_id) delete data.customer_id;
    else {
      customer = get("SELECT TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) AS name FROM customers WHERE id = ?", data.customer_id);
      if (!customer) throw notFound('Cliente no encontrado');
      // The sale, its deposits and any store credit already belong to the original customer.
      if (t.invoice_id) throw new AppError('Anula la venta asociada a la OT antes de cambiar el cliente');
    }
  }
  const same = (k) => JSON.stringify(k.endsWith('checklist') || k === 'custom' ? data[k] || {} : data[k] ?? null) === JSON.stringify(t[k] ?? (k === 'custom' ? {} : null));
  const edited = Object.keys(EDIT_LABELS).filter((k) => k in data && !same(k)).map((k) => EDIT_LABELS[k]);
  return tx(() => {
    // Blank values from older edit forms must leave the stored code alone.
    if (data.passcode != null && data.passcode !== '') devicePasscodes.save(t, actor, s, data.passcode);
    const sets = f.filter((k) => k in data);
    if (sets.length) {
      run(`UPDATE tickets SET ${sets.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        ...sets.map((k) => (k.endsWith('checklist') || k === 'custom' ? JSON.stringify(data[k] || {}) : data[k] ?? null)), now(), t.id);
    }
    if (customer) {
      addNote({ ticket_id: t.id, type: 'system', body: `Cliente cambiado de ${String(t.customer_name ?? '').trim() || 'cliente anterior'} a ${customer.name}` }, actor);
      audit(actor?.name, 'ticket.customer', { ticket: t.number, from: t.customer_id, to: data.customer_id });
    }
    if (edited.length) addNote({ ticket_id: t.id, type: 'system', body: `Orden editada: ${edited.join(', ')}` }, actor);
    if (data.signature) {
      if (!actor?.id || actor.api_key_id) throw new AppError('La firma requiere una sesión del taller', 403);
      if (data.accepted_terms !== s.terms) throw new AppError('Las condiciones cambiaron. Revísalas y vuelve a capturar la firma', 409);
      const accepted = now();
      run('INSERT INTO ticket_acceptances (ticket_id, user_id, terms, signature, accepted_at) VALUES (?,?,?,?,?)', t.id, actor.id, s.terms, data.signature, accepted);
      run('UPDATE tickets SET signature = ?, terms_accepted_at = ? WHERE id = ?', data.signature, accepted, t.id);
    }
    if ('assigned_to' in data && data.assigned_to !== t.assigned_to) {
      const u = data.assigned_to ? get('SELECT name FROM users WHERE id = ?', data.assigned_to) : null;
      addNote({ ticket_id: t.id, type: 'system', body: u ? `Asignada a ${u.name}` : 'Sin técnico asignado' }, actor);
    }
    if (data.status && data.status !== t.status) setTicketStatus({ ticket_id: t.id, status: data.status }, actor);
    return getTicket(t.id);
  });
}
function setTicketStatus({ ticket_id, status, notify_customer = true }, actor) {
  const s = getSettings();
  if (!s.ticket_statuses.includes(status)) throw new AppError(`Estado desconocido. Elige entre ${s.ticket_statuses.join(', ')}`);
  return tx(() => applyTicketStatus(ticket_id, status, notify_customer, actor, s));
}
function applyTicketStatus(ticket_id, status, notify_customer, actor, s) {
  const t = getTicket(ticket_id);
  if (t.status === status) return t;
  const closed = s.closed_statuses.includes(status);
  if (devicePasscodes.isClosed(t, s) || devicePasscodes.isClosed({ status }, s)) devicePasscodes.clear(t.id);
  run('UPDATE tickets SET status = ?, updated_at = ?, closed_at = ? WHERE id = ?', status, now(), closed ? now() : null, t.id);
  addNote({ ticket_id: t.id, type: 'system', body: `La OT pasó de «${t.status}» a «${status}»` }, actor);
  // Closing a ticket stops any running job timers.
  if (closed) for (const x of all('SELECT id FROM ticket_time WHERE ticket_id = ? AND stopped_at IS NULL', t.id)) stopTimerRow(x.id);
  emit('ticket.status_changed', { number: t.number, id: t.id, from: t.status, to: status });
  if (notify_customer && s.notify_statuses.includes(status)) notify.enqueueStatus({ ...t, status });
  return getTicket(t.id);
}
function addNote({ ticket_id, type = 'internal', body }, actor) {
  if (!body) throw new AppError('Ingresa el texto en body');
  if (!['internal', 'diagnostic', 'system'].includes(type)) throw new AppError('type debe ser internal o diagnostic');
  run('INSERT INTO ticket_notes (ticket_id, user_id, type, body) VALUES (?, ?, ?, ?)', ticket_id, actor?.id || null, type, body);
  run('UPDATE tickets SET updated_at = ? WHERE id = ?', now(), ticket_id);
  return { ok: true };
}
function addTicketItem({ ticket_id, item_id = null, description, qty = 1, unit_price, kind }, actor) {
  return tx(() => {
    const t = get('SELECT id, number, invoice_id FROM tickets WHERE id = ?', ticket_id);
    if (!t) throw notFound('Orden de trabajo no encontrada');
    if (t.invoice_id) throw new AppError('Anula la venta asociada a la OT antes de cambiar repuestos o mano de obra');
    qty = posQty(qty);
    let item = null;
    if (item_id) { item = get('SELECT * FROM items WHERE id = ?', item_id); if (!item) throw notFound('Ítem no encontrado'); }
    // Same limits as updateTicketItem, so a line can always be edited after it is added.
    const price = money(unit_price ?? item?.price ?? 0);
    if (!Number.isSafeInteger(price) || price < 0) throw new AppError('Ingresa un precio válido');
    const text = (String(description ?? '').trim() || item?.name || 'Mano de obra').slice(0, 200);
    run('INSERT INTO ticket_items (ticket_id, item_id, description, qty, unit_price, unit_cost, kind, taxable, non_deductible_cost) VALUES (?,?,?,?,?,?,?,?,?)',
      ticket_id, item_id, text, qty,
      price, item?.cost ?? 0, kind || (item ? (item.kind === 'service' ? 'labor' : 'part') : 'labor'), item ? item.taxable : 1, item?.non_deductible_cost ?? 0);
    // Parts are reserved from stock the moment they are attached to a repair.
    if (item && item.kind !== 'service') adjustStock({ item_id, qty: -qty, reason: 'Used in repair', ref: t.number }, actor);
    return getTicket(ticket_id);
  });
}
function removeTicketItem({ ticket_id, line_id }, actor) {
  return tx(() => {
    const line = get('SELECT * FROM ticket_items WHERE id = ? AND ticket_id = ?', line_id, ticket_id);
    if (!line) throw notFound('Línea no encontrada');
    const t = get('SELECT number, invoice_id FROM tickets WHERE id = ?', ticket_id);
    if (t.invoice_id) throw new AppError('Anula la venta asociada a la OT antes de cambiar repuestos o mano de obra');
    if (line.item_id && get("SELECT 1 FROM items WHERE id = ? AND kind <> 'service'", line.item_id)) adjustStock({ item_id: line.item_id, qty: line.qty, reason: 'Removed from repair', ref: t.number }, actor);
    run('DELETE FROM ticket_items WHERE id = ?', line_id);
    return getTicket(ticket_id);
  });
}
function updateTicketItem({ ticket_id, line_id, qty, unit_price, description }, actor) {
  return tx(() => {
    const line = get('SELECT * FROM ticket_items WHERE id = ? AND ticket_id = ?', line_id, ticket_id);
    if (!line) throw notFound('Línea no encontrada');
    const t = get('SELECT number, invoice_id FROM tickets WHERE id = ?', ticket_id);
    if (t.invoice_id) throw new AppError('Anula la venta asociada a la OT antes de cambiar repuestos o mano de obra');
    const nextQty = qty === undefined ? line.qty : posQty(qty);
    const nextPrice = unit_price === undefined ? line.unit_price : money(unit_price);
    if (!Number.isSafeInteger(nextPrice) || nextPrice < 0) throw new AppError('Ingresa un precio válido');
    const text = description === undefined ? line.description : String(description).trim().slice(0, 200);
    if (!text) throw new AppError('Ingresa una descripción');
    // Stock follows the reserved quantity: more units take stock, fewer units give it back.
    if (nextQty !== line.qty && line.item_id && get("SELECT 1 FROM items WHERE id = ? AND kind <> 'service'", line.item_id)) {
      adjustStock({ item_id: line.item_id, qty: line.qty - nextQty, reason: nextQty > line.qty ? 'Used in repair' : 'Removed from repair', ref: t.number }, actor);
    }
    run('UPDATE ticket_items SET qty = ?, unit_price = ?, description = ? WHERE id = ?', nextQty, nextPrice, text, line.id);
    run('UPDATE tickets SET updated_at = ? WHERE id = ?', now(), ticket_id);
    return getTicket(ticket_id);
  });
}
// ---------------------------------------------------------------- deposits (money taken before the invoice exists)
function addDeposit({ ticket_id, amount, method = 'cash', reference = '', operation_id }, actor) {
  const operation = operationIdentity(operation_id, actor, { ticket_id, amount, method, reference });
  return receiptTransaction(operation, 'ticket', () => {
    const t = get('SELECT id, number, invoice_id FROM tickets WHERE id = ?', ticket_id);
    if (!t) throw notFound('Orden de trabajo no encontrada');
    if (t.invoice_id) throw new AppError('Esta OT ya tiene una venta. Registra el pago en la venta');
    const amt = money(amount);
    if (!Number.isSafeInteger(amt) || amt <= 0) throw new AppError('Ingresa un abono válido mayor que cero');
    if (method === 'store_credit') throw new AppError('Usa el saldo a favor al pagar la venta');
    if (!['cash', 'card', 'transfer', 'other'].includes(method)) throw new AppError('Selecciona un medio de pago válido');
    run('INSERT INTO ticket_deposits (ticket_id, method, amount, reference, user_id) VALUES (?,?,?,?,?)', t.id, method, amt, String(reference || ''), actor?.id || null);
    addNote({ ticket_id: t.id, type: 'system', body: `Abono de ${formatClp(amt)} recibido` }, actor);
    emit('ticket.deposit', { id: t.id, ticket: t.number, amount: amt, method });
    return getTicket(t.id);
  });
}
function removeDeposit({ ticket_id, deposit_id }, actor) {
  return tx(() => {
    const d = get('SELECT * FROM ticket_deposits WHERE id = ? AND ticket_id = ? AND refunded_at IS NULL', deposit_id, ticket_id);
    if (!d) throw notFound('Abono no encontrado');
    if (d.invoice_id) throw new AppError('El abono ya se aplicó a una venta');
    run('UPDATE ticket_deposits SET refunded_at = ? WHERE id = ?', now(), d.id);
    addNote({ ticket_id, type: 'system', body: `Abono de ${formatClp(d.amount)} retirado` }, actor);
    return getTicket(ticket_id);
  });
}

// ---------------------------------------------------------------- job timer (time spent per ticket per technician)
function stopTimerRow(id) {
  const x = get('SELECT * FROM ticket_time WHERE id = ?', id);
  if (!x || x.stopped_at) return;
  const end = now();
  run('UPDATE ticket_time SET stopped_at = ?, minutes = ? WHERE id = ?', end, Math.max(0, (Date.parse(end) - Date.parse(x.started_at)) / 60000), id);
}
function ticketTimer({ ticket_id, action }, actor) {
  if (!actor?.id) throw new AppError('Inicia sesión para registrar tiempo');
  if (!get('SELECT 1 FROM tickets WHERE id = ?', ticket_id)) throw notFound('Orden de trabajo no encontrada');
  return tx(() => {
    const running = get('SELECT * FROM ticket_time WHERE user_id = ? AND stopped_at IS NULL', actor.id);
    if (action === 'start') {
      // One running timer per person: starting a new job pauses the previous one.
      if (running && running.ticket_id === Number(ticket_id)) return getTicket(ticket_id);
      if (running) stopTimerRow(running.id);
      run('INSERT INTO ticket_time (ticket_id, user_id, started_at) VALUES (?,?,?)', ticket_id, actor.id, now());
    } else if (running && running.ticket_id === Number(ticket_id)) stopTimerRow(running.id);
    return getTicket(ticket_id);
  });
}
function addManualTime({ ticket_id, minutes, user_id }, actor) {
  const m = Number(minutes);
  if (!(m > 0)) throw new AppError('minutes debe ser mayor que cero');
  const uid = int(user_id) || actor?.id;
  if (!uid) throw new AppError('Ingresa user_id');
  if (!get('SELECT 1 FROM tickets WHERE id = ?', ticket_id)) throw notFound('Orden de trabajo no encontrada');
  if (!get('SELECT 1 FROM users WHERE id = ?', uid)) throw new AppError('Técnico no encontrado');
  if (m > 24 * 60) throw new AppError('Divide el tiempo en registros de hasta 24 horas');
  const end = now();
  run('INSERT INTO ticket_time (ticket_id, user_id, started_at, stopped_at, minutes) VALUES (?,?,?,?,?)', ticket_id, uid, new Date(Date.parse(end) - m * 60000).toISOString(), end, m);
  return getTicket(ticket_id);
}
function runningTimer(user) {
  if (!user?.id) return null;
  return get('SELECT tt.ticket_id, tt.started_at, t.number FROM ticket_time tt JOIN tickets t ON t.id = tt.ticket_id WHERE tt.user_id = ? AND tt.stopped_at IS NULL', user.id) || null;
}

function trackingExpiry(s) {
  const days = Math.max(1, Math.min(365, int(s.tracking_days, 90)));
  return new Date(Date.now() + days * 86400000).toISOString();
}

function changeTracking(id, action, actor) {
  return tx(() => {
    const t = getTicket(id);
    if (action === 'revoke') run('UPDATE tickets SET tracking_revoked_at = ? WHERE id = ?', now(), t.id);
    else if (action === 'renew') run('UPDATE tickets SET tracking_code = ?, tracking_expires_at = ?, tracking_revoked_at = NULL WHERE id = ?', crypto.randomBytes(16).toString('hex'), trackingExpiry(getSettings()), t.id);
    else throw new AppError('Selecciona renovar o revocar el enlace');
    audit(actor?.name, 'tracking.' + action, { ticket_id: t.id });
    return getTicket(t.id);
  });
}

function publicTicket(code, { showFirstName = false } = {}) {
  const t = get(`SELECT id, customer_id, number, status, brand, model, device_type, estimate, due_date, invoice_id,
    tracking_expires_at, tracking_revoked_at FROM tickets WHERE tracking_code = ?`, String(code || ''));
  if (!t) throw notFound('Orden de trabajo no encontrada');
  if (t.tracking_revoked_at || !(Date.parse(t.tracking_expires_at) > Date.now())) {
    throw new AppError('El enlace de seguimiento ya no está vigente', 410);
  }
  const s = getSettings();
  // The customer sees what they paid and what is left. References and staff names stay inside the shop.
  const inv = t.invoice_id ? get("SELECT id, total FROM invoices WHERE id = ? AND status <> 'void'", t.invoice_id) : null;
  const payments = inv
    ? all('SELECT method, amount, created_at AS at, deposit_id FROM payments WHERE invoice_id = ? AND allocation_released_at IS NULL ORDER BY id', inv.id)
      .map((p) => ({ at: p.at, amount: money(p.amount), method: p.method, deposit: p.deposit_id != null }))
    : all('SELECT method, amount, created_at AS at FROM ticket_deposits WHERE ticket_id = ? AND refunded_at IS NULL AND invoice_id IS NULL ORDER BY id', t.id)
      .map((p) => ({ at: p.at, amount: money(p.amount), method: p.method, deposit: true }));
  const itemsTotal = money(get('SELECT COALESCE(SUM(qty * unit_price), 0) AS v FROM ticket_items WHERE ticket_id = ?', t.id).v);
  const total = inv ? money(inv.total) : itemsTotal || money(t.estimate);
  const paid = money(payments.reduce((sum, p) => sum + p.amount, 0));
  return {
    number: t.number, status: t.status, statuses: s.ticket_statuses.filter((x) => x !== CANCELLED_STATUS),
    ...(showFirstName ? { customer_first_name: get('SELECT first_name FROM customers WHERE id = ?', t.customer_id)?.first_name } : {}),
    device: [t.brand, t.model].filter(Boolean).join(' ') || t.device_type,
    estimate: t.estimate, total, paid, balance: Math.max(0, total - paid), payments,
    due_date: t.due_date, expires_at: t.tracking_expires_at,
    updates: all("SELECT body, created_at AS at FROM ticket_notes WHERE ticket_id = ? AND type = 'diagnostic' ORDER BY id DESC", t.id),
    store: { name: s.store_name, phone: s.store_phone, address: s.store_address, hours: s.store_hours },
  };
}

// ---------------------------------------------------------------- invoices / POS
function prorateSaleDiscount(gross, taxableBase, discount) {
  const subtotal = money(gross);
  const d = Math.min(Math.max(0, money(discount)), subtotal);
  const taxableGross = money(taxableBase - (subtotal ? d * taxableBase / subtotal : 0));
  return { subtotal, discount: d, taxableGross, total: subtotal - d };
}
function calcTotals(lines, discount, taxRate) {
  const gross = lines.reduce((a, l) => a + l.qty * l.unit_price, 0);
  const taxableBase = lines.reduce((a, l) => a + (l.taxable ? l.qty * l.unit_price : 0), 0);
  const { subtotal, discount: d, taxableGross, total } = prorateSaleDiscount(gross, taxableBase, discount);
  const { iva: tax } = splitGross(taxableGross, taxRate);
  return { subtotal, discount: d, tax, total, net: total - tax, exempt: total - taxableGross };
}
function invoiceTicketLines(t) {
  if (t.items.length) return t.items.map((item) => ({ ...item, from_ticket: true }));
  return t.estimate ? [{ description: `Reparación ${t.number}: ${t.brand} ${t.model} – ${t.issue}`, qty: 1,
    unit_price: t.estimate, taxable: 1, from_ticket: true }] : [];
}

function normalizeInvoiceLines(lines) {
  return lines.map((l) => {
    const item = l.item_id ? get('SELECT * FROM items WHERE id = ?', l.item_id) : null;
    if (l.item_id && !item) throw notFound('Ítem no encontrado');
    const cost = Math.max(0, num(l.unit_cost ?? item?.cost ?? 0));
    return {
      item_id: item?.id || null, description: String(l.description || item?.name || 'Ítem'),
      qty: l.from_ticket ? num(l.qty, 1) : posQty(l.qty ?? 1),
      unit_price: Math.max(0, money(l.unit_price ?? item?.price ?? 0)), unit_cost: cost,
      non_deductible_cost: Math.min(cost, (l.from_ticket ? l.non_deductible_cost : item?.non_deductible_cost) ?? 0),
      taxable: l.taxable ?? item?.taxable ?? 1 ? 1 : 0, from_ticket: !!l.from_ticket,
    };
  });
}

function ticketInvoicePreview(id) {
  const ticket = getTicket(id);
  if (ticket.invoice_id) throw new AppError('La orden ya tiene una venta');
  const lines = normalizeInvoiceLines(invoiceTicketLines(ticket));
  const totals = calcTotals(lines, 0, Number(getSettings().tax_rate) || 0);
  const deposits = ticket.deposits.filter((d) => d.invoice_id === null);
  const deposit_total = money(deposits.reduce((sum, d) => sum + d.amount, 0));
  return { total: totals.total, deposit_total, balance: Math.max(0, totals.total - deposit_total),
    excess: Math.max(0, deposit_total - totals.total), line_count: lines.length };
}

// SII folios are numbers. One folio belongs to one sale of each document type.
function cleanFolio(folio, docType, invoiceId = 0) {
  const value = String(folio ?? '').trim();
  if (!value) return '';
  if (!/^\d{1,15}$/.test(value)) throw new AppError('El folio SII debe tener solo números');
  const plain = value.replace(/^0+/, '');
  const taken = all("SELECT folio FROM invoices WHERE doc_type = ? AND folio <> '' AND id <> ?", docType, invoiceId)
    .some((row) => row.folio.replace(/^0+/, '') === plain);
  if (taken) throw new AppError('Ese folio ya está registrado en otra venta', 409);
  return value;
}
// What the printed receipt showed when the sale was made, so later edits to the customer or the shop do not rewrite it.
function issuedSnapshot(customerId, settings) {
  const c = customerId ? get('SELECT first_name, last_name, company, rut, giro, address FROM customers WHERE id = ?', customerId) : null;
  return JSON.stringify({
    customer: c && { name: `${c.first_name} ${c.last_name}`.trim(), company: c.company, rut: c.rut, giro: c.giro, address: c.address },
    issuer: Object.fromEntries(['store_name', 'store_legal_name', 'store_rut', 'store_giro', 'store_address', 'store_phone', 'store_email'].map((k) => [k, settings[k] ?? ''])),
  });
}
function operationIdentity(operationId, actor, request) {
  if (operationId === undefined) return null;
  if (typeof operationId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(operationId)) {
    throw new AppError('Identificador de operación inválido');
  }
  // SQLite can reuse the numeric ID of a revoked key.
  const owner = actor?.api_key_id ? `key:${actor.api_key_fingerprint}` : `user:${actor?.id}`;
  const canonical = JSON.stringify(request, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
  return { owner, id: operationId, hash: crypto.createHash('sha256').update(canonical).digest('hex') };
}
function receiptTransaction(operation, target, record) {
  return tx(() => {
    if (!operation) return record();
    const ticket = target === 'ticket';
    const previous = get('SELECT request_hash, ticket_id, invoice_id FROM receipt_operations WHERE actor = ? AND operation_id = ?', operation.owner, operation.id);
    if (previous) {
      const id = ticket ? previous.ticket_id : previous.invoice_id;
      if (id === null || previous.request_hash !== operation.hash) {
        throw new AppError('El identificador ya se usó para otro abono o pago', 409);
      }
      return ticket ? getTicket(id) : getInvoice(id);
    }
    const result = record();
    run('INSERT INTO receipt_operations (actor, operation_id, request_hash, ticket_id, invoice_id) VALUES (?,?,?,?,?)',
      operation.owner, operation.id, operation.hash, ticket ? result.id : null, ticket ? null : result.id);
    return result;
  });
}
function createInvoice({ customer_id = null, ticket_id = null, lines = [], discount = 0, notes = '', payments = [], doc_type = 'boleta', folio = '', expected_balance, operation_id }, actor) {
  if (doc_type !== 'boleta' && doc_type !== 'factura') throw new AppError('Tipo de documento debe ser boleta o factura');
  if (ticket_id && actor?.api_key_id && !allowed(actor, 'tickets:write')) {
    throw new AppError('La llave no tiene permiso para vincular la venta a una OT', 403);
  }
  const operation = operationIdentity(operation_id, actor, {
    customer_id, ticket_id, lines, discount, notes, payments, doc_type, folio, expected_balance,
  });
  const s = getSettings();
  const taxRate = Number(s.tax_rate) || 0;
  return tx(() => {
    if (operation) {
      const previous = get('SELECT request_hash, invoice_id FROM invoice_operations WHERE actor = ? AND operation_id = ?', operation.owner, operation.id);
      if (previous) {
        if (previous.request_hash !== operation.hash) throw new AppError('El identificador ya se usó en una venta con otros datos', 409);
        return getInvoice(previous.invoice_id);
      }
    }
    if (!Array.isArray(lines)) throw new AppError('Ingresa una lista de ítems');
    if (!Array.isArray(payments) || payments.some((p) => !p || typeof p !== 'object' || Array.isArray(p))) throw new AppError('Ingresa una lista de pagos válida');
    // Lines sent by a client are always retail lines: only the ticket's own parts may skip the stock deduction.
    const clientLines = lines.map((l) => ({ ...(l && typeof l === 'object' ? l : {}), from_ticket: false }));
    let finalLines = clientLines;
    if (ticket_id) {
      const t = getTicket(ticket_id);
      if (t.invoice_id) throw new AppError(`La orden de trabajo ya tiene una venta (${get('SELECT number FROM invoices WHERE id = ?', t.invoice_id)?.number})`);
      ticket_id = t.id;
      customer_id = t.customer_id; // a ticket is always invoiced to its own customer (deposits and credit follow it)
      finalLines = (!t.items.length && clientLines.length) ? clientLines : [...invoiceTicketLines(t), ...clientLines];
    } else if (customer_id != null && customer_id !== '') {
      if (!get('SELECT 1 FROM customers WHERE id = ?', int(customer_id, -1))) throw notFound('Cliente no encontrado');
      customer_id = int(customer_id);
    } else customer_id = null;
    if (doc_type === 'factura') {
      const customer = get('SELECT rut, giro FROM customers WHERE id = ?', customer_id);
      if (!customer || !isValidRut(customer.rut) || !customer.giro.trim()) {
        throw new AppError('Para emitir factura el cliente necesita RUT y giro');
      }
    }
    if (!finalLines.length) throw new AppError('Agrega al menos una línea a la venta');
    const norm = normalizeInvoiceLines(finalLines);
    const totals = calcTotals(norm, discount, taxRate);
    const deposits = ticket_id ? all('SELECT * FROM ticket_deposits WHERE ticket_id = ? AND invoice_id IS NULL AND refunded_at IS NULL', ticket_id) : [];
    if (expected_balance !== undefined && expected_balance !== Math.max(0, totals.total - money(deposits.reduce((sum, d) => sum + d.amount, 0)))) {
      throw new AppError('El saldo cambió. Vuelve a abrir el cobro y revisa los montos', 409);
    }
    const number = nextNumber('invoices', s.invoice_prefix);
    const r = run(`INSERT INTO invoices (number, customer_id, ticket_id, subtotal, discount, tax, total, notes, created_by, doc_type, folio, tax_rate, stock_moves_linked, issued_snapshot)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?)`,
      number, customer_id, ticket_id, totals.subtotal, totals.discount, totals.tax, totals.total, notes, actor?.id || null, doc_type, cleanFolio(folio, doc_type), taxRate,
      issuedSnapshot(customer_id, s));
    const id = Number(r.lastInsertRowid);
    for (const l of norm) {
      run('INSERT INTO invoice_lines (invoice_id, item_id, description, qty, unit_price, unit_cost, taxable, from_ticket, non_deductible_cost) VALUES (?,?,?,?,?,?,?,?,?)',
        id, l.item_id, l.description, l.qty, l.unit_price, l.unit_cost, l.taxable, l.from_ticket ? 1 : 0, l.non_deductible_cost);
      // Retail sales take stock now; ticket parts were already taken when attached to the repair.
      if (l.item_id && !l.from_ticket) adjustStock({ item_id: l.item_id, qty: -l.qty, reason: 'Sale', ref: number }, actor, { invoiceId: id });
    }
    if (ticket_id) {
      run('UPDATE tickets SET invoice_id = ? WHERE id = ?', id, ticket_id);
      addNote({ ticket_id, type: 'system', body: `Venta ${number} creada por ${formatClp(totals.total)}` }, actor);
    }
    if (ticket_id) {
      // Deposits taken at check-in become payments on the invoice.
      for (const d of deposits) {
        run('INSERT INTO payments (invoice_id, method, amount, reference, user_id, created_at, deposit_id) VALUES (?,?,?,?,?,?,?)', id, d.method, d.amount, `Abono${d.reference ? ' · ' + d.reference : ''}`, d.user_id, d.created_at, d.id);
        run('UPDATE ticket_deposits SET invoice_id = ? WHERE id = ?', id, d.id);
      }
      syncPaid(id);
      // A deposit bigger than the bill: the difference goes to the customer's store credit.
      const over = money(get('SELECT paid - total AS o FROM invoices WHERE id = ?', id).o);
      if (over > 0 && customer_id) {
        run('UPDATE customers SET store_credit = store_credit + ? WHERE id = ?', over, customer_id);
        addNote({ ticket_id, type: 'system', body: `Se agregaron ${formatClp(over)} del abono al saldo a favor del cliente` }, actor);
        audit(actor?.name, 'store_credit', { customer_id, amount: over, reason: `Excedente del abono de la venta ${number}` });
      }
    }
    for (const p of payments) {
      const bal = money(get('SELECT total - paid AS b FROM invoices WHERE id = ?', id).b);
      if (bal <= 0 && p.amount == null) continue; // already covered (e.g. by a deposit)
      const { amount, method, reference } = p;
      recordPayment({ invoice_id: id, amount, method, reference }, actor);
    }
    audit(actor?.name, 'invoice.create', number);
    const inv = getInvoice(id);
    emit('invoice.created', { id: inv.id, number: inv.number, total: inv.total, doc_type: inv.doc_type });
    if (operation) {
      run('INSERT INTO invoice_operations (actor, operation_id, request_hash, invoice_id) VALUES (?,?,?,?)',
        operation.owner, operation.id, operation.hash, id);
    }
    return inv;
  });
}
function getInvoice(idOrNumber) {
  const id = Number(idOrNumber) || -1;
  const inv = get(`SELECT i.*, c.first_name || ' ' || c.last_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email,
                          c.company AS customer_company, c.rut AS customer_rut, c.giro AS customer_giro,
                          c.address AS customer_address, t.number AS ticket_number, t.warranty_days
                   FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id LEFT JOIN tickets t ON t.id = i.ticket_id
                   WHERE i.id = ? OR i.number = ? ORDER BY (i.id = ?) DESC LIMIT 1`, id, String(idOrNumber), id);
  if (!inv) throw notFound('Venta no encontrada');
  const snapshot = inv.issued_snapshot ? JSON.parse(inv.issued_snapshot) : null;
  delete inv.issued_snapshot;
  if (snapshot?.customer) {
    const c = snapshot.customer;
    Object.assign(inv, { customer_name: c.name, customer_company: c.company, customer_rut: c.rut, customer_giro: c.giro, customer_address: c.address });
  }
  inv.issuer = snapshot?.issuer ?? null;
  inv.lines = all('SELECT * FROM invoice_lines WHERE invoice_id = ?', inv.id);
  inv.net = inv.total - inv.tax;
  inv.exempt = calcTotals(inv.lines, inv.discount, inv.tax_rate ?? 0).exempt;
  inv.payments = all('SELECT * FROM payments WHERE invoice_id = ? AND allocation_released_at IS NULL ORDER BY id', inv.id);
  inv.deposit_total = money(inv.payments.reduce((sum, p) => sum + (p.deposit_id != null ? p.amount : 0), 0));
  inv.balance = Math.max(0, money(inv.total - inv.paid));
  inv.overpaid = Math.max(0, money(inv.paid - inv.total));
  return inv;
}
// Anyone who can sell may record the folio once; changing a recorded folio needs a manager.
function setInvoiceFolio(id, folio, actor) {
  return tx(() => {
    const inv = get('SELECT id, doc_type, folio FROM invoices WHERE id = ?', id);
    if (!inv) throw notFound('Venta no encontrada');
    const value = cleanFolio(folio, inv.doc_type, inv.id);
    if (value === inv.folio) return getInvoice(id);
    if (inv.folio && !['manager', 'admin'].includes(actor?.role)) throw new AppError('Solo un encargado puede cambiar un folio registrado', 403);
    const linked = get('SELECT folio FROM fiscal_documents WHERE invoice_id = ? AND reference_id IS NULL', id);
    if (linked && linked.folio.replace(/^0+/, '') !== value.replace(/^0+/, '')) {
      throw new AppError('El folio no coincide con el documento tributario registrado para esta venta', 409);
    }
    run('UPDATE invoices SET folio = ? WHERE id = ?', value, id);
    audit(actor?.name, 'invoice.folio', { id, previous: inv.folio, folio: value });
    return getInvoice(id);
  });
}
function listInvoices({ q = '', status = '', from = '', to = '', limit = 200 } = {}) {
  const like = `%${q}%`;
  from = isDate(dateOnly(from)) ? dateOnly(from) : ''; to = isDate(dateOnly(to)) ? dateOnly(to) : '';
  return all(`SELECT i.id, i.number, i.status, i.total, i.paid, i.created_at, i.ticket_id, i.doc_type, i.folio,
                     c.first_name || ' ' || c.last_name AS customer_name
              FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
              WHERE (? = '' OR i.number LIKE ? OR c.first_name || ' ' || c.last_name LIKE ? OR i.folio LIKE ?)
                AND (? = '' OR i.status = ?) AND (? = '' OR ${localDay('i.created_at')} >= ?) AND (? = '' OR ${localDay('i.created_at')} <= ?)
              ORDER BY i.id DESC LIMIT ?`, q, like, like, like, status, status, from, from, to, to, lim(limit, 200));
}
function syncPaid(invoiceId) {
  const inv = get('SELECT total FROM invoices WHERE id = ?', invoiceId);
  const paid = money(get('SELECT COALESCE(SUM(amount),0) AS p FROM payments WHERE invoice_id = ? AND allocation_released_at IS NULL', invoiceId).p);
  run("UPDATE invoices SET paid = ?, status = CASE WHEN status = 'void' THEN 'void' WHEN ? >= total THEN 'paid' WHEN ? > 0 THEN 'partial' ELSE 'unpaid' END WHERE id = ?", paid, paid, paid, invoiceId);
  return inv;
}
function recordPayment({ invoice_id, method = 'cash', amount, reference = '', operation_id }, actor) {
  const operation = operationIdentity(operation_id, actor, { invoice_id, method, amount, reference });
  return receiptTransaction(operation, 'invoice', () => {
    const inv = getInvoice(invoice_id);
    if (inv.status === 'void') throw new AppError('La venta está anulada');
    if (!['cash', 'card', 'transfer', 'store_credit', 'other'].includes(method)) throw new AppError('method debe ser cash, card, transfer, store_credit u other');
    const amt = money(amount ?? inv.balance);
    if (!Number.isSafeInteger(amt) || amt <= 0) throw new AppError('Ingresa un pago válido mayor que cero');
    if (amt > inv.balance + 0.004) throw new AppError(`El monto supera el saldo pendiente de ${formatClp(inv.balance)}`);
    if (method === 'store_credit') {
      if (!inv.customer_id) throw new AppError('Asocia un cliente a la venta para usar su saldo a favor');
      const c = get('SELECT store_credit FROM customers WHERE id = ?', inv.customer_id);
      if (!c || c.store_credit < amt - 0.004) throw new AppError('El saldo a favor es insuficiente');
      run('UPDATE customers SET store_credit = store_credit - ? WHERE id = ?', amt, inv.customer_id);
    }
    run('INSERT INTO payments (invoice_id, method, amount, reference, user_id) VALUES (?,?,?,?,?)', inv.id, method, amt, String(reference || ''), actor?.id || null);
    syncPaid(inv.id);
    const after = getInvoice(inv.id);
    if (after.status === 'paid') emit('invoice.paid', { number: after.number, total: after.total });
    return after;
  });
}
function saleStockMoves(invoice) {
  if (invoice.stock_moves_linked) {
    return all("SELECT id, item_id, qty FROM stock_moves WHERE invoice_id = ? AND reason = 'Sale' AND qty < 0", invoice.id);
  }
  // Older sales identified the movements by invoice number. Match the recorded
  // departures against the original retail lines, including repeated items.
  return all(`WITH lines AS (
    SELECT item_id, qty, COUNT(*) AS count FROM invoice_lines WHERE invoice_id = ? AND from_ticket = 0 GROUP BY item_id, qty
  ), moves AS (
    SELECT m.id, m.item_id, m.qty, l.count,
      ROW_NUMBER() OVER (PARTITION BY m.item_id, m.qty ORDER BY m.id) AS occurrence
    FROM stock_moves m JOIN lines l ON l.item_id = m.item_id AND l.qty = -m.qty
    WHERE m.ref = ? AND m.reason = 'Sale' AND m.qty < 0 AND m.invoice_id IS NULL AND m.created_at >= ?
  ) SELECT id, item_id, qty FROM moves WHERE occurrence <= count`, invoice.id, invoice.number, invoice.created_at);
}
function voidInvoice(id, actor) {
  return tx(() => {
    const inv = getInvoice(id);
    if (inv.status === 'void') return inv;
    // If an excess deposit became store credit and the customer has already spent it, voiding would hand the credit out twice.
    if (inv.ticket_id && inv.customer_id && inv.payments.some((p) => p.deposit_id)) {
      const deposits = money(inv.payments.filter((p) => p.deposit_id).reduce((a, p) => a + p.amount, 0));
      const granted = money(deposits - inv.total);
      const bal = get('SELECT store_credit FROM customers WHERE id = ?', inv.customer_id)?.store_credit || 0;
      if (granted > 0 && bal < granted - 0.004) throw new AppError(`Se abonaron ${formatClp(granted)} al saldo a favor y el cliente ya usó ${formatClp(money(granted - bal))}. Para anular esta venta, anula primero la venta que usó el saldo o ajusta el saldo a favor del cliente.`);
    }
    for (const move of saleStockMoves(inv)) {
      adjustStock({ item_id: move.item_id, qty: -move.qty, reason: 'Void', ref: inv.number },
        actor, { invoiceId: inv.id, reversesMoveId: move.id });
    }
    // Store credit spent on this invoice goes back to the customer.
    const credit = money(inv.payments.filter((p) => p.method === 'store_credit').reduce((a, p) => a + p.amount, 0));
    if (credit > 0 && inv.customer_id) run('UPDATE customers SET store_credit = store_credit + ? WHERE id = ?', credit, inv.customer_id);
    const voidedAt = now();
    run("UPDATE invoices SET status = 'void', voided_at = ? WHERE id = ?", voidedAt, inv.id);
    run("UPDATE payments SET allocation_released_at = ? WHERE invoice_id = ? AND (deposit_id IS NOT NULL OR method = 'store_credit')", voidedAt, inv.id);
    if (inv.ticket_id) {
      run('UPDATE tickets SET invoice_id = NULL WHERE id = ?', inv.ticket_id);
      // Deposits go back onto the ticket so they apply to the replacement invoice.
      run('UPDATE ticket_deposits SET invoice_id = NULL WHERE invoice_id = ?', inv.id);
      // Excess deposit that became store credit is taken back, since the deposit returns to the ticket.
      const excess = money(get('SELECT COALESCE(SUM(amount),0) AS a FROM ticket_deposits WHERE ticket_id = ? AND invoice_id IS NULL AND refunded_at IS NULL', inv.ticket_id).a - inv.total);
      if (excess > 0 && inv.customer_id && inv.payments.some((p) => p.deposit_id)) run('UPDATE customers SET store_credit = MAX(0, store_credit - ?) WHERE id = ?', excess, inv.customer_id);
    }
    syncPaid(inv.id);
    const refundDue = money(inv.payments.filter((p) => !p.deposit_id && p.method !== 'store_credit').reduce((a, p) => a + p.amount, 0));
    if (refundDue > 0) audit(actor?.name, 'invoice.void.refund_due', { invoice: inv.number, amount: refundDue });
    if (inv.ticket_id) {
      const notes = [`Venta ${inv.number} anulada.`];
      if (credit) notes.push(`Se devolvieron ${formatClp(credit)} al saldo a favor.`);
      if (refundDue) notes.push(`Devuelve ${formatClp(refundDue)} al cliente o aplica ese monto a la nueva venta.`);
      addNote({ ticket_id: inv.ticket_id, type: 'system', body: notes.join(' ') }, actor);
    }
    emit('invoice.voided', { number: inv.number });
    audit(actor?.name, 'invoice.void', inv.number);
    return getInvoice(inv.id);
  });
}
function addStoreCredit({ customer_id, amount, reason = '' }, actor) {
  const amt = money(amount);
  if (!Number.isSafeInteger(amt) || !amt) throw new AppError('Ingresa un monto válido distinto de cero');
  return tx(() => {
    const c = get('SELECT store_credit FROM customers WHERE id = ?', customer_id);
    if (!c) throw notFound('Cliente no encontrado');
    const balance = c.store_credit + amt;
    if (balance < -0.004) throw new AppError('El saldo a favor debe ser cero o mayor');
    if (balance > Number.MAX_SAFE_INTEGER) throw new AppError('El saldo a favor supera el monto permitido');
    run('UPDATE customers SET store_credit = ? WHERE id = ?', balance, customer_id);
    audit(actor?.name, 'store_credit', { customer_id, amount: amt, balance_before: c.store_credit, balance_after: balance, reason });
    return getCustomer(customer_id, actor);
  });
}

// ---------------------------------------------------------------- purchase orders
function listPOs() {
  return all(`SELECT p.*, (SELECT SUM(qty * unit_cost) FROM po_lines WHERE po_id = p.id) AS total,
                     (SELECT COUNT(*) FROM po_lines WHERE po_id = p.id) AS line_count
              FROM purchase_orders p ORDER BY id DESC`);
}
function getPO(id) {
  const po = get('SELECT * FROM purchase_orders WHERE id = ?', id);
  if (!po) throw notFound('Orden de compra no encontrada');
  po.lines = all(`SELECT l.*, i.name, i.sku, i.supplier_sku, i.stock FROM po_lines l JOIN items i ON i.id = l.item_id WHERE po_id = ?`, id);
  po.total = money(po.lines.reduce((a, l) => a + l.qty * l.unit_cost, 0));
  return po;
}
function createPO({ supplier, notes = '', lines = [] }) {
  const s = getSettings();
  supplier = supplier ?? defaultSupplier(s);
  return tx(() => {
    const r = run('INSERT INTO purchase_orders (number, supplier, notes) VALUES (?, ?, ?)', nextNumber('purchase_orders', s.po_prefix), supplier, notes);
    const id = Number(r.lastInsertRowid);
    for (const l of lines) {
      const item = get('SELECT cost FROM items WHERE id = ?', l.item_id);
      if (!item) throw notFound('Ítem no encontrado');
      run('INSERT INTO po_lines (po_id, item_id, qty, unit_cost) VALUES (?,?,?,?)', id, l.item_id, posQty(l.qty ?? 1), Math.max(0, num(l.unit_cost ?? item.cost)));
    }
    return getPO(id);
  });
}
function setPOStatus(id, status) {
  if (!['draft', 'ordered', 'cancelled'].includes(status)) throw new AppError('Usa receivePO para recepcionar la orden de compra');
  const po = getPO(id);
  if (['received', 'partial'].includes(po.status)) throw new AppError('Ya hay una recepción registrada para esta orden de compra');
  run('UPDATE purchase_orders SET status = ? WHERE id = ?', status, id);
  return getPO(id);
}
function receivePO({ po_id, lines, supplier_invoice, supplier_purchase }, actor) {
  // lines: [{line_id, qty}] — omitted means "receive everything outstanding" (GRN)
  return tx(() => {
    const po = getPO(po_id);
    if (po.status === 'cancelled') throw new AppError('La orden de compra está cancelada');
    if (po.status === 'received') throw new AppError('La orden de compra ya se recibió completa');
    if (lines != null && !Array.isArray(lines)) throw new AppError('Ingresa una lista de ítems para recepcionar');
    const todo = lines?.length ? lines : po.lines.map((l) => ({ line_id: l.id, qty: l.qty - l.received_qty }));
    const received = new Map();
    for (const { line_id, qty: rawQty } of todo) {
      const l = po.lines.find((x) => x.id === Number(line_id));
      if (!l) throw new AppError(`La línea ${line_id} no pertenece a esta orden de compra`);
      const qty = num(rawQty);
      if (qty === 0) continue;
      if (qty < 0) throw new AppError('La cantidad recibida debe ser cero o mayor');
      const sum = (received.get(l.id)?.received || 0) + qty;
      if (sum - (l.qty - l.received_qty) > 1e-9 * Math.max(1, l.qty)) throw new AppError(`La cantidad de ${l.name} supera lo pendiente por recibir`);
      received.set(l.id, { ...l, received: sum });
    }
    if (supplier_purchase != null && supplier_invoice != null) throw new AppError('Registra un solo documento por recepción');
    const entries = [...received.values()];
    let purchase = supplier_purchase;
    if (supplier_invoice != null) {
      if (typeof supplier_invoice !== 'object' || Array.isArray(supplier_invoice)) throw new AppError('Ingresa los datos de la factura del proveedor');
      const { folio, date, net, iva } = supplier_invoice;
      // The legacy invoice format assumed that IVA was recoverable.
      purchase = { folio, date, net, iva, doc_type: 'factura', iva_credit: true };
    }
    let expense = null;
    if (purchase != null) {
      if (!entries.length) throw new AppError('Ingresa una cantidad para recepcionar junto con la compra');
      if (typeof purchase !== 'object' || Array.isArray(purchase)) throw new AppError('Ingresa los datos de la compra');
      expense = require('./finance').saveInventoryPurchase(purchase, actor, { poId: po.id,
        qty: entries.reduce((sum, l) => sum + l.received, 0), description: `Recepción ${po.number}`, supplier: po.supplier });
    }
    const value = entries.reduce((sum, l) => sum + l.received * l.unit_cost, 0);
    for (const l of entries) {
      run('UPDATE po_lines SET received_qty = MIN(qty, received_qty + ?) WHERE id = ?', l.received, l.id);
      if (expense) {
        const share = value ? l.received * l.unit_cost / value : l.received / expense.inventory_qty;
        addPurchasedStock(l.item_id, l.received, share * (expense.iva_credit ? expense.net : expense.total), expense.deductible, po.number, actor);
      } else {
        if (l.unit_cost) addPurchasedStock(l.item_id, l.received, l.received * l.unit_cost, true, po.number, actor);
        else adjustStock({ item_id: l.item_id, qty: l.received, reason: 'PO received', ref: po.number }, actor);
      }
    }
    const after = getPO(po_id);
    const full = after.lines.every((l) => l.received_qty >= l.qty);
    run('UPDATE purchase_orders SET status = ?, received_at = ? WHERE id = ?', full ? 'received' : 'partial', full ? now() : null, po_id);
    return getPO(po_id);
  });
}

// ---------------------------------------------------------------- supplier search and reorder
function validateSupplierSearchUrl(value) {
  const template = String(value ?? '').trim();
  if (!template) return '';
  const error = new AppError('La URL de búsqueda debe empezar con https:// e incluir {query}');
  const authority = /^https:\/\/([^/?#]+)/.exec(template)?.[1];
  // Keep the shop-configured destination fixed when substituting item data.
  if (!authority || authority.includes('{query}') || !template.includes('{query}') || /[\s\\]/.test(template)) throw error;
  let url;
  try { url = new URL(template.replaceAll('{query}', 'repuesto')); } catch { throw error; }
  if (url.username || url.password) throw error;
  return template;
}
const defaultSupplier = (settings = getSettings()) => (settings.supplier_search_enabled ? settings.supplier_search_name : '');
function supplierSearchLink(settings, item) {
  if (!settings.supplier_search_enabled || !settings.supplier_search_url) return {};
  const query = encodeURIComponent((item.supplier_sku || item.name).toWellFormed());
  return { supplier_url: settings.supplier_search_url.replaceAll('{query}', query) };
}
function partsOrderList() {
  const s = getSettings();
  const low = searchItems({ low: true, limit: 500 });
  return low.map((i) => {
    const qty = Math.max(1, Math.ceil((i.min_stock || 1) * 2 - i.stock));
    return {
      item_id: i.id, name: i.name, sku: i.sku, supplier_sku: i.supplier_sku, stock: i.stock, min_stock: i.min_stock,
      suggested_qty: qty, supplier: i.supplier || '', ...supplierSearchLink(s, i),
    };
  });
}

// ---------------------------------------------------------------- appointments
function listAppointments({ from = '', to = '' } = {}) {
  return all(`SELECT a.*, COALESCE(c.first_name || ' ' || c.last_name, a.name) AS customer_name, COALESCE(c.phone, a.phone) AS customer_phone
              FROM appointments a LEFT JOIN customers c ON c.id = a.customer_id
              WHERE (? = '' OR date(a.starts_at) >= ?) AND (? = '' OR date(a.starts_at) <= ?) AND a.status <> 'cancelled'
              ORDER BY a.starts_at`, dateOnly(from), dateOnly(from), dateOnly(to), dateOnly(to));
}
function appointmentTime(value) {
  const error = 'Ingresa una fecha y hora válidas del taller, por ejemplo 2026-11-05T14:30';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(value)) throw new AppError(error);
  const minute = value.slice(0, 16);
  const utc = Date.parse(minute + 'Z');
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 16) !== minute) throw new AppError(error);
  // Check the offsets on both sides of a clock change to reject skipped local times.
  const timezone = getSettings().timezone;
  const offset = (time) => tzOffsetMinutes(timezone, new Date(time));
  const dayMs = 864e5;
  if (![offset(utc - dayMs), offset(utc + dayMs)].some((minutes) => offset(utc - minutes * 60000) === minutes)) {
    throw new AppError('Esa hora no existe en la zona horaria del taller. Elige otra hora');
  }
  return minute;
}

function appointmentCustomer(customerId, phone) {
  if (customerId != null && customerId !== '') {
    if (typeof customerId !== 'string' && typeof customerId !== 'number') throw new AppError('Cliente no encontrado');
    const id = Number(customerId);
    if (!Number.isSafeInteger(id) || id < 1 || !get('SELECT id FROM customers WHERE id = ?', id)) throw new AppError('Cliente no encontrado');
    return id;
  }
  const number = String(phone || '').replace(/[+\s()-]/g, '');
  if (!/^\d+$/.test(number)) return null;
  const alternate = /^56\d{9}$/.test(number) ? number.slice(2) : /^\d{9}$/.test(number) ? '56' + number : number;
  const matches = all(`SELECT id FROM customers
    WHERE replace(replace(replace(replace(replace(phone, ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') IN (?, ?)
    LIMIT 2`, number, alternate);
  if (matches.length > 1) throw new AppError('Varios clientes comparten este teléfono. Selecciona el cliente de la cita', 409);
  return matches[0]?.id ?? null;
}

function bookAppointment({ customer_id = null, name = '', phone = '', starts_at, minutes = 30, title = '', notes = '', source = 'staff' }, actor) {
  starts_at = appointmentTime(starts_at);
  minutes = Math.max(5, int(minutes, 30));
  return tx(() => {
    customer_id = appointmentCustomer(customer_id, phone);
    const r = run('INSERT INTO appointments (customer_id, name, phone, starts_at, minutes, title, notes, source) VALUES (?,?,?,?,?,?,?,?)',
      customer_id, name, phone, starts_at, minutes, title, notes, source);
    const appt = get('SELECT * FROM appointments WHERE id = ?', Number(r.lastInsertRowid));
    audit(actor?.name, 'appointment.book', { id: appt.id, starts_at });
    emit('appointment.booked', { id: appt.id, starts_at: appt.starts_at, minutes: appt.minutes });
    return appt;
  });
}
function updateAppointment(id, data) {
  if ('status' in data && !['booked', 'done', 'cancelled', 'no_show'].includes(data.status)) throw new AppError('status debe ser booked, done, cancelled o no_show');
  if ('starts_at' in data) data.starts_at = appointmentTime(data.starts_at);
  if ('minutes' in data) data.minutes = Math.max(5, int(data.minutes, 30));
  if (!get('SELECT 1 FROM appointments WHERE id = ?', id)) throw notFound('Cita no encontrada');
  const f = ['starts_at', 'minutes', 'title', 'notes', 'status'].filter((k) => k in data);
  if (f.length) run(`UPDATE appointments SET ${f.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...f.map((k) => data[k]), id);
  return get('SELECT * FROM appointments WHERE id = ?', id);
}

// ---------------------------------------------------------------- time clock
function clock(user, action) {
  if (!user.id) throw new AppError('Usa tu sesión de personal para marcar la jornada', 403);
  if (!['in', 'out'].includes(action)) throw new AppError('Selecciona entrada o salida');
  return tx(() => {
    const open = get('SELECT id FROM time_clock WHERE user_id = ? AND clock_out IS NULL', user.id);
    if (action === 'in' && !open) run('INSERT INTO time_clock (user_id, clock_in) VALUES (?, ?)', user.id, now());
    if (action === 'out' && open) run('UPDATE time_clock SET clock_out = ? WHERE user_id = ? AND clock_out IS NULL', now(), user.id);
    return clockStatus(user);
  });
}
function clockStatus(user) {
  const row = get('SELECT clock_in, clock_out FROM time_clock WHERE user_id = ? ORDER BY clock_out IS NULL DESC, id DESC LIMIT 1', user.id);
  return { clocked_in: !!row && row.clock_out === null, clock_in: row?.clock_in ?? null,
    clock_out: row?.clock_out ?? null, running_timer: runningTimer(user) };
}

// ---------------------------------------------------------------- reports
// All dates are the shop's local calendar days (Settings → Store → Time zone).
function report({ from, to } = {}) {
  const s = getSettings();
  const today = localToday();
  let f = dateOnly(from); let t = dateOnly(to);
  if (!isDate(t)) t = today;
  if (!isDate(f)) f = new Date(Date.parse(t) - 29 * 864e5).toISOString().slice(0, 10);
  if (f > t) [f, t] = [t, f];
  const day = localDay;
  const events = `WITH events AS (
    SELECT id, status, ${day('created_at')} AS day, 1 AS sign, total, tax, paid FROM invoices WHERE status <> 'void' OR voided_at IS NOT NULL
    UNION ALL SELECT id, status, ${day('voided_at')}, -1, total, tax, paid FROM invoices WHERE voided_at IS NOT NULL
  )`;
  const sales = get(`${events} SELECT COALESCE(SUM(sign),0) AS invoices, COALESCE(SUM(total * sign),0) AS revenue,
    COALESCE(SUM(tax * sign),0) AS tax, COALESCE(SUM(CASE WHEN status <> 'void' THEN MAX(total - paid, 0) ELSE 0 END),0) AS outstanding
    FROM events WHERE day BETWEEN ? AND ?`, f, t);
  const cogs = get(`${events} SELECT COALESCE(SUM(l.qty * l.unit_cost * e.sign),0) AS cogs
    FROM events e JOIN invoice_lines l ON l.invoice_id=e.id WHERE e.day BETWEEN ? AND ?`, f, t).cogs;
  const cash = require('./fiscal-ledger').cash(f, t, s.timezone);
  return {
    from: f, to: t, currency: s.currency, timezone: s.timezone,
    sales: { ...sales, revenue: money(sales.revenue), net_revenue: money(sales.revenue - sales.tax), tax: money(sales.tax), outstanding: money(sales.outstanding), cogs: money(cogs), gross_profit: money(sales.revenue - sales.tax - cogs) },
    daily: all(`${events} SELECT day, ROUND(SUM(total * sign),2) AS revenue, SUM(sign) AS invoices
      FROM events WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day`, f, t),
    cash: { received: cash.received, paid: cash.paid, balance: cash.balance },
    payments_by_method: cash.byMethod,
    deposits_held: money(get('SELECT COALESCE(SUM(amount),0) AS v FROM ticket_deposits WHERE invoice_id IS NULL AND refunded_at IS NULL').v),
    purchases: require('./finance').purchaseSummary(f, t),
    tickets_created: get(`SELECT COUNT(*) AS n FROM tickets WHERE ${day('created_at')} BETWEEN ? AND ?`, f, t).n,
    tickets_closed: get(`SELECT COUNT(*) AS n FROM tickets WHERE closed_at IS NOT NULL AND ${day('closed_at')} BETWEEN ? AND ?`, f, t).n,
    tickets_by_status: all(`SELECT status, COUNT(*) AS n FROM tickets GROUP BY status`),
    top_repairs: all(`SELECT TRIM(brand || ' ' || model) AS device, COUNT(*) AS n FROM tickets WHERE ${day('created_at')} BETWEEN ? AND ? AND model <> '' GROUP BY device ORDER BY n DESC LIMIT 10`, f, t),
    top_items: all(`SELECT COALESCE(it.name, l.description) AS description, SUM(l.qty) AS qty, ROUND(SUM(l.qty*l.unit_price),2) AS revenue
                    FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id LEFT JOIN items it ON it.id = l.item_id
                    WHERE i.status <> 'void' AND ${day('i.created_at')} BETWEEN ? AND ?
                    GROUP BY COALESCE('item:' || l.item_id, 'text:' || l.description) ORDER BY revenue DESC LIMIT 10`, f, t),
    by_repair_type: byRepairType(f, t),
    by_technician: byTechnician(f, t, s),
    low_stock: countLowStock(),
    inventory_value: money(get("SELECT COALESCE(SUM(MAX(stock,0) * cost),0) AS v FROM items WHERE active = 1 AND kind <> 'service'").v),
  };
}

// Revenue/cost per invoiced repair. Revenue is before tax, after discount.
const repairRows = () => `SELECT t.id AS ticket_id, t.repair_type, t.assigned_to, i.subtotal - i.discount - i.tax AS revenue,
       (SELECT COALESCE(SUM(qty * unit_cost),0) FROM invoice_lines WHERE invoice_id = i.id) AS cost
  FROM invoices i JOIN tickets t ON t.id = i.ticket_id
  WHERE i.status <> 'void' AND ${localDay('i.created_at')} BETWEEN ? AND ?`;
function byRepairType(f, t) {
  return all(`SELECT COALESCE(NULLIF(repair_type,''),'Unspecified') AS repair_type, COUNT(*) AS jobs,
                     ROUND(SUM(revenue),2) AS revenue, ROUND(SUM(cost),2) AS cost, ROUND(SUM(revenue - cost),2) AS profit,
                     ROUND(SUM(revenue - cost) / COUNT(*), 2) AS profit_per_job,
                     CASE WHEN SUM(revenue) > 0 THEN ROUND(100.0 * SUM(revenue - cost) / SUM(revenue), 1) ELSE 0 END AS margin_pct
              FROM (${repairRows()}) GROUP BY 1 ORDER BY profit DESC`, f, t);
}
function byTechnician(f, t, s) {
  const basis = s.commission_basis === 'revenue' ? 'revenue' : 'profit';
  return all(`SELECT u.id, u.name AS tech, u.commission_rate,
        (SELECT COUNT(*) FROM tickets x WHERE x.assigned_to = u.id AND x.closed_at IS NOT NULL AND ${localDay('x.closed_at')} BETWEEN ? AND ?) AS closed,
        (SELECT ROUND(COALESCE(SUM(minutes),0)/60.0, 1) FROM ticket_time tt WHERE tt.user_id = u.id AND tt.stopped_at IS NOT NULL AND ${localDay('tt.started_at')} BETWEEN ? AND ?) AS hours,
        COALESCE(r.jobs,0) AS invoiced_jobs, ROUND(COALESCE(r.revenue,0),2) AS revenue, ROUND(COALESCE(r.profit,0),2) AS profit
      FROM users u LEFT JOIN (SELECT assigned_to, COUNT(*) AS jobs, SUM(revenue) AS revenue, SUM(revenue - cost) AS profit FROM (${repairRows()}) GROUP BY assigned_to) r ON r.assigned_to = u.id
      WHERE u.active = 1 ORDER BY revenue DESC, closed DESC`, f, t, f, t, f, t)
    .map((x) => ({ ...x, commission_basis: basis, commission: money((Math.max(0, x[basis]) * (x.commission_rate || 0)) / 100) }));
}

function dashboard() {
  const s = getSettings();
  const today = localToday();
  const open = listTickets({ open: true, limit: 1000 });
  return {
    today,
    open_tickets: open.length,
    overdue: open.filter((t) => t.overdue).length,
    ready_for_pickup: open.filter((t) => t.status === READY_STATUS).length,
    today_revenue: money(get(`SELECT COALESCE(SUM(total),0) AS v FROM invoices WHERE status <> 'void' AND ${localDay('created_at')} = ?`, today).v),
    today_appointments: listAppointments({ from: today, to: today }),
    low_stock: searchItems({ low: true, limit: 50 }),
    by_status: s.ticket_statuses.map((st) => ({ status: st, n: open.filter((t) => t.status === st).length })).filter((x) => x.n),
    recent: open.slice(0, 8),
  };
}

module.exports = {
  READY_STATUS, CANCELLED_STATUS,
  money, lim,
  localDay, prorateSaleDiscount,
  friendlyError, importItems,
  AppError, getSettings, updateSettings, DEFAULT_SETTINGS, audit,
  searchCustomers, getCustomer, saveCustomer, addStoreCredit,
  searchItems, countLowStock, getItem, saveItem, saveStockItem, recordItemPurchase, deleteItem, adjustStock, stockCount, addSerials,
  listPrices, savePrice, deletePrice, quoteRepair, importPhonePrices, publicPhonePrices, ticketOptions, addTicketOption,
  listTickets, getTicket, createTicket, updateTicket, setTicketStatus, addNote, addTicketItem, updateTicketItem, removeTicketItem, publicTicket, changeTracking,
  addDeposit, removeDeposit, ticketTimer, addManualTime, runningTimer, emit, WEBHOOK_EVENTS,
  createInvoice, ticketInvoicePreview, getInvoice, listInvoices, setInvoiceFolio, cleanFolio, recordPayment, voidInvoice,
  listPOs, getPO, createPO, setPOStatus, receivePO, partsOrderList,
  listAppointments, bookAppointment, updateAppointment, clock, clockStatus,
  report, dashboard, localToday, defaultSupplier,
};
