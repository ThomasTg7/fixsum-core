// Database layer. The app talks to SQLite through a tiny "driver" so the same code runs:
//   • on Node.js (self-hosting / Docker)  → src/drivers/node.js  (node:sqlite)
//   • on Cloudflare (one-click deploy)    → src/worker.js        (Durable Object SQLite)
// A driver provides: all(sql, params), get(sql, params), run(sql, params) → {lastInsertRowid, changes},
// exec(sql) for multi-statement scripts, and transaction(fn).
let driver = null;
function setDriver(d) { driver = d; }
function need() { if (!driver) throw new Error('Database driver not set'); return driver; }

// SQLite can't bind undefined or booleans; normalise once here for every driver.
const norm = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
const all = (sql, ...p) => need().all(sql, norm(p));
const get = (sql, ...p) => need().get(sql, norm(p));
const run = (sql, ...p) => need().run(sql, norm(p));
const tx = (fn) => need().transaction(fn);

// The historical English defaults are the only labels this migration translates.
const CHILE_STATUS_TRANSLATIONS = `
  VALUES ('New', 'Nuevo'), ('Diagnosing', 'En diagnóstico'),
         ('Waiting for approval', 'Esperando aprobación'), ('Waiting for parts', 'Esperando repuestos'),
         ('In repair', 'En reparación'), ('Ready for pickup', 'Listo para retiro'),
         ('Completed', 'Entregado'), ('Cancelled', 'Cancelado')
`;
// Each migration runs once, in order. Add new ones at the end; never edit old ones.
const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'tech', active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE api_keys (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP, last_used_at TEXT);
  CREATE TABLE customers (
    id INTEGER PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT DEFAULT '', phone TEXT DEFAULT '',
    email TEXT DEFAULT '', company TEXT DEFAULT '', address TEXT DEFAULT '', notes TEXT DEFAULT '',
    store_credit REAL NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE items (
    id INTEGER PRIMARY KEY, sku TEXT UNIQUE, name TEXT NOT NULL, category TEXT DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'part', cost REAL NOT NULL DEFAULT 0, price REAL NOT NULL DEFAULT 0,
    stock REAL NOT NULL DEFAULT 0, min_stock REAL NOT NULL DEFAULT 0, supplier TEXT DEFAULT '',
    supplier_sku TEXT DEFAULT '', barcode TEXT DEFAULT '', taxable INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE serials (
    id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id), serial TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'in_stock', ref TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE stock_moves (
    id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id), qty REAL NOT NULL,
    reason TEXT NOT NULL, ref TEXT DEFAULT '', user_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE price_list (
    id INTEGER PRIMARY KEY, brand TEXT NOT NULL, model TEXT NOT NULL, repair TEXT NOT NULL,
    price REAL NOT NULL DEFAULT 0, item_id INTEGER REFERENCES items(id), minutes INTEGER DEFAULT 60,
    warranty_days INTEGER DEFAULT 90);
  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, customer_id INTEGER NOT NULL REFERENCES customers(id),
    status TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'normal', assigned_to INTEGER REFERENCES users(id),
    due_date TEXT, device_type TEXT DEFAULT '', brand TEXT DEFAULT '', model TEXT DEFAULT '',
    serial TEXT DEFAULT '', passcode TEXT DEFAULT '', issue TEXT DEFAULT '',
    pre_checklist TEXT DEFAULT '{}', post_checklist TEXT DEFAULT '{}', estimate REAL DEFAULT 0,
    warranty_days INTEGER DEFAULT 90, signature TEXT DEFAULT '', terms_accepted_at TEXT,
    tracking_code TEXT UNIQUE NOT NULL, invoice_id INTEGER, created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, closed_at TEXT);
  CREATE TABLE ticket_notes (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id), user_id INTEGER,
    type TEXT NOT NULL DEFAULT 'internal', body TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE ticket_items (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id), item_id INTEGER REFERENCES items(id),
    description TEXT NOT NULL, qty REAL NOT NULL DEFAULT 1, unit_price REAL NOT NULL DEFAULT 0,
    unit_cost REAL NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'part', taxable INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE invoices (
    id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, customer_id INTEGER REFERENCES customers(id),
    ticket_id INTEGER REFERENCES tickets(id), status TEXT NOT NULL DEFAULT 'unpaid',
    subtotal REAL NOT NULL DEFAULT 0, discount REAL NOT NULL DEFAULT 0, tax REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0, paid REAL NOT NULL DEFAULT 0, notes TEXT DEFAULT '',
    created_by INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE invoice_lines (
    id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id), item_id INTEGER,
    description TEXT NOT NULL, qty REAL NOT NULL, unit_price REAL NOT NULL, unit_cost REAL NOT NULL DEFAULT 0,
    taxable INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE payments (
    id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id), method TEXT NOT NULL,
    amount REAL NOT NULL, reference TEXT DEFAULT '', user_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE purchase_orders (
    id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, supplier TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft', notes TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    received_at TEXT);
  CREATE TABLE po_lines (
    id INTEGER PRIMARY KEY, po_id INTEGER NOT NULL REFERENCES purchase_orders(id), item_id INTEGER NOT NULL REFERENCES items(id),
    qty REAL NOT NULL, received_qty REAL NOT NULL DEFAULT 0, unit_cost REAL NOT NULL DEFAULT 0);
  CREATE TABLE appointments (
    id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), name TEXT DEFAULT '', phone TEXT DEFAULT '',
    starts_at TEXT NOT NULL, minutes INTEGER NOT NULL DEFAULT 30, title TEXT NOT NULL DEFAULT '',
    notes TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'booked', source TEXT DEFAULT 'staff',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE time_clock (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), clock_in TEXT NOT NULL, clock_out TEXT);
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY, actor TEXT, action TEXT NOT NULL, detail TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE INDEX idx_tickets_status ON tickets(status);
  CREATE INDEX idx_tickets_customer ON tickets(customer_id);
  CREATE INDEX idx_invoices_created ON invoices(created_at);
  CREATE INDEX idx_customers_phone ON customers(phone);
  `,
  `
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  `
  ALTER TABLE tickets ADD COLUMN repair_type TEXT NOT NULL DEFAULT '';
  ALTER TABLE tickets ADD COLUMN custom TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE users ADD COLUMN commission_rate REAL NOT NULL DEFAULT 0;
  CREATE TABLE ticket_deposits (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id), method TEXT NOT NULL, amount REAL NOT NULL,
    reference TEXT DEFAULT '', user_id INTEGER, invoice_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE ticket_time (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id), user_id INTEGER NOT NULL REFERENCES users(id),
    started_at TEXT NOT NULL, stopped_at TEXT, minutes REAL NOT NULL DEFAULT 0);
  CREATE INDEX idx_ticket_time_user ON ticket_time(user_id, stopped_at);
  CREATE INDEX idx_deposits_ticket ON ticket_deposits(ticket_id);
  `,
  `
  ALTER TABLE invoice_lines ADD COLUMN from_ticket INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE payments ADD COLUMN deposit_id INTEGER;
  ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0;
  UPDATE invoice_lines SET from_ticket = 1 WHERE invoice_id IN (SELECT id FROM invoices WHERE ticket_id IS NOT NULL) AND description LIKE '%(' || (SELECT number FROM tickets WHERE tickets.id = (SELECT ticket_id FROM invoices WHERE invoices.id = invoice_lines.invoice_id)) || ')';
  UPDATE payments SET deposit_id = (SELECT d.id FROM ticket_deposits d WHERE d.invoice_id = payments.invoice_id AND d.amount = payments.amount AND d.method = payments.method LIMIT 1) WHERE reference LIKE 'Deposit%';
  `,
  `
  WITH translations(old_status, new_status) AS (${CHILE_STATUS_TRANSLATIONS})
  UPDATE tickets
  SET status = (SELECT new_status FROM translations WHERE old_status = tickets.status)
  WHERE status IN (SELECT old_status FROM translations);

  WITH translations(old_status, new_status) AS (${CHILE_STATUS_TRANSLATIONS})
  UPDATE settings SET value = (
    SELECT json_group_array(status) FROM (
      SELECT COALESCE(new_status, j.value) AS status
      FROM json_each(settings.value) j
      LEFT JOIN translations ON old_status = j.value
      GROUP BY status
      ORDER BY MIN(j.key)
    )
  )
  WHERE key IN ('ticket_statuses', 'closed_statuses', 'notify_statuses')
    AND CASE WHEN json_valid(value) THEN
      json_type(value) = 'array'
      AND EXISTS (SELECT 1 FROM json_each(settings.value) j JOIN translations ON old_status = j.value)
    ELSE 0 END;
  `,
  `
  ALTER TABLE customers ADD COLUMN rut TEXT NOT NULL DEFAULT '';
  ALTER TABLE customers ADD COLUMN giro TEXT NOT NULL DEFAULT '';
  ALTER TABLE invoices ADD COLUMN doc_type TEXT NOT NULL DEFAULT 'boleta';
  ALTER TABLE invoices ADD COLUMN folio TEXT NOT NULL DEFAULT '';
  CREATE INDEX idx_customers_rut ON customers(rut);
  `,
  `
  ALTER TABLE invoices ADD COLUMN tax_rate REAL;
  `,
  `
  CREATE TABLE expenses (
    id INTEGER PRIMARY KEY, date TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Otros', description TEXT NOT NULL DEFAULT '',
    supplier_name TEXT NOT NULL DEFAULT '', supplier_rut TEXT NOT NULL DEFAULT '', doc_type TEXT NOT NULL DEFAULT 'factura',
    folio TEXT NOT NULL DEFAULT '', net REAL NOT NULL DEFAULT 0, iva REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
    iva_credit INTEGER NOT NULL DEFAULT 0, deductible INTEGER NOT NULL DEFAULT 1, is_inventory INTEGER NOT NULL DEFAULT 0,
    po_id INTEGER REFERENCES purchase_orders(id), payment_method TEXT NOT NULL DEFAULT '', user_id INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE INDEX idx_expenses_date ON expenses(date);
  `,
  `
  CREATE TABLE honorarios (
    id INTEGER PRIMARY KEY, date TEXT NOT NULL, provider_name TEXT NOT NULL, provider_rut TEXT NOT NULL DEFAULT '',
    folio TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', gross REAL NOT NULL, retention_rate REAL NOT NULL,
    retention REAL NOT NULL, net_paid REAL NOT NULL, user_id INTEGER REFERENCES users(id), created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE INDEX idx_honorarios_date ON honorarios(date);
  CREATE TABLE payroll (
    id INTEGER PRIMARY KEY, period TEXT NOT NULL, employee_name TEXT NOT NULL, employee_rut TEXT NOT NULL DEFAULT '',
    contract_type TEXT NOT NULL DEFAULT 'indefinido', mode TEXT NOT NULL DEFAULT 'simple', gross_salary REAL NOT NULL DEFAULT 0,
    non_taxable REAL NOT NULL DEFAULT 0, employer_cost REAL NOT NULL, impuesto_unico REAL NOT NULL DEFAULT 0,
    breakdown TEXT NOT NULL DEFAULT '{}', notes TEXT NOT NULL DEFAULT '', created_by INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE INDEX idx_payroll_period ON payroll(period);
  `,
  `
  CREATE TABLE ticket_choices (
    kind TEXT NOT NULL, brand TEXT NOT NULL DEFAULT '' COLLATE NOCASE, name TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (kind, brand, name));
  ALTER TABLE expenses ADD COLUMN inventory_item_id INTEGER REFERENCES items(id);
  ALTER TABLE expenses ADD COLUMN inventory_qty REAL;
  ALTER TABLE items ADD COLUMN non_deductible_cost REAL NOT NULL DEFAULT 0;
  ALTER TABLE ticket_items ADD COLUMN non_deductible_cost REAL NOT NULL DEFAULT 0;
  ALTER TABLE invoice_lines ADD COLUMN non_deductible_cost REAL NOT NULL DEFAULT 0;
  CREATE INDEX idx_expenses_inventory_item ON expenses(inventory_item_id, date);
  `,
  `
  ALTER TABLE price_list ADD COLUMN variant TEXT NOT NULL DEFAULT '';
  ALTER TABLE price_list ADD COLUMN device_type TEXT NOT NULL DEFAULT '';
  ALTER TABLE price_list ADD COLUMN published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1));
  CREATE UNIQUE INDEX idx_price_list_variant ON price_list (
    brand COLLATE NOCASE, model COLLATE NOCASE, repair COLLATE NOCASE, variant COLLATE NOCASE
  ) WHERE variant <> '';
  CREATE INDEX idx_price_list_public ON price_list (brand, model, repair, price)
    WHERE published = 1 AND device_type = 'Phone';
  `,
  `
  ALTER TABLE api_keys ADD COLUMN profile TEXT NOT NULL DEFAULT 'legacy';
  ALTER TABLE api_keys ADD COLUMN scopes TEXT;
  CREATE TABLE ticket_passcodes (
    ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
    key_id TEXT NOT NULL, iv TEXT NOT NULL, ciphertext TEXT NOT NULL, tag TEXT NOT NULL
  );
  CREATE TABLE ticket_passcode_access (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id),
    user_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  `,
  `
  ALTER TABLE tickets ADD COLUMN tracking_expires_at TEXT;
  ALTER TABLE tickets ADD COLUMN tracking_revoked_at TEXT;
  UPDATE tickets SET tracking_expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+90 days');
  CREATE TABLE ticket_acceptances (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id),
    user_id INTEGER NOT NULL REFERENCES users(id), terms TEXT NOT NULL,
    signature TEXT NOT NULL, accepted_at TEXT NOT NULL
  );
  CREATE INDEX idx_ticket_acceptances ON ticket_acceptances(ticket_id, id DESC);
  CREATE TABLE privacy_requests (
    id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
    kind TEXT NOT NULL, received_on TEXT NOT NULL, due_on TEXT NOT NULL,
    acknowledged_on TEXT, verified_on TEXT, extended_on TEXT,
    resolved_on TEXT, resolution TEXT, delivery TEXT, retention_reason TEXT,
    review_on TEXT, anonymized_at TEXT, created_by INTEGER NOT NULL REFERENCES users(id)
  );
  `,
  `
  CREATE TABLE fiscal_parameters (
    period TEXT PRIMARY KEY, payload TEXT NOT NULL, source TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id), updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  ALTER TABLE honorarios ADD COLUMN retention_mode TEXT NOT NULL DEFAULT 'receptor';
  ALTER TABLE honorarios ADD COLUMN retention_reason TEXT NOT NULL DEFAULT '';
  ALTER TABLE honorarios ADD COLUMN provider_ppm REAL NOT NULL DEFAULT 0;
  `,
  `
  ALTER TABLE invoices ADD COLUMN voided_at TEXT;
  ALTER TABLE ticket_deposits ADD COLUMN refunded_at TEXT;
  CREATE TABLE fiscal_movements (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, date TEXT NOT NULL, amount INTEGER NOT NULL,
    invoice_id INTEGER REFERENCES invoices(id), expense_id INTEGER REFERENCES expenses(id),
    reference TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(kind, reference)
  );
  CREATE INDEX idx_fiscal_movements_date ON fiscal_movements(date, kind);
  CREATE TABLE fiscal_documents (
    id INTEGER PRIMARY KEY, direction TEXT NOT NULL, type TEXT NOT NULL, issuer_rut TEXT NOT NULL,
    folio TEXT NOT NULL, date TEXT NOT NULL, iva INTEGER NOT NULL, reference_id INTEGER REFERENCES fiscal_documents(id),
    invoice_id INTEGER REFERENCES invoices(id), expense_id INTEGER REFERENCES expenses(id),
    reconciled INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), UNIQUE(issuer_rut, type, folio)
  );
  CREATE INDEX idx_fiscal_documents_date ON fiscal_documents(date);
  `,
  `
  CREATE TABLE notification_outbox (
    id TEXT PRIMARY KEY, ticket_id INTEGER REFERENCES tickets(id), channel TEXT NOT NULL, event TEXT NOT NULL,
    payload TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_notification_due ON notification_outbox(state,retry_at);
  `,
  `
  ALTER TABLE fiscal_movements ADD COLUMN tax_period TEXT;
  ALTER TABLE fiscal_movements ADD COLUMN evidence TEXT NOT NULL DEFAULT '';
  CREATE TABLE fiscal_closings (
    id INTEGER PRIMARY KEY, period TEXT NOT NULL, summary TEXT NOT NULL, source TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id), closed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX idx_fiscal_closings_period ON fiscal_closings(period,id DESC);
  `,
  `
  ALTER TABLE payments ADD COLUMN allocation_released_at TEXT;
  `,
  `
  CREATE TABLE invoice_operations (
    actor TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id),
    PRIMARY KEY (actor, operation_id)
  );
  `,
  `
  CREATE TABLE receipt_operations (
    actor TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    ticket_id INTEGER REFERENCES tickets(id),
    invoice_id INTEGER REFERENCES invoices(id),
    CHECK ((ticket_id IS NULL) <> (invoice_id IS NULL)),
    PRIMARY KEY (actor, operation_id)
  );
  `,
  `
  ALTER TABLE invoices ADD COLUMN stock_moves_linked INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE stock_moves ADD COLUMN invoice_id INTEGER REFERENCES invoices(id);
  ALTER TABLE stock_moves ADD COLUMN reverses_move_id INTEGER REFERENCES stock_moves(id);
  CREATE INDEX idx_stock_moves_sale ON stock_moves(invoice_id) WHERE invoice_id IS NOT NULL;
  CREATE UNIQUE INDEX idx_stock_moves_reversal ON stock_moves(reverses_move_id) WHERE reverses_move_id IS NOT NULL;
  CREATE INDEX idx_stock_moves_legacy_sale ON stock_moves(ref) WHERE reason = 'Sale' AND qty < 0 AND invoice_id IS NULL;
  ALTER TABLE fiscal_movements ADD COLUMN payment_method TEXT
    CHECK (payment_method IS NULL OR (kind = 'devolucion_venta' AND payment_method IN ('cash','card','transfer','other')));
  CREATE INDEX idx_payments_cash_date ON payments(created_at) WHERE deposit_id IS NULL AND method <> 'store_credit';
  CREATE INDEX idx_deposits_cash_date ON ticket_deposits(created_at);
  CREATE INDEX idx_deposits_refund_date ON ticket_deposits(refunded_at) WHERE refunded_at IS NOT NULL;
  `,
  `
  ALTER TABLE fiscal_documents ADD COLUMN credit_period TEXT;
  ALTER TABLE fiscal_documents ADD COLUMN iva_recoverable INTEGER;
  ALTER TABLE fiscal_documents ADD COLUMN counterparty_rut TEXT;
  ALTER TABLE invoices ADD COLUMN issued_snapshot TEXT;
  CREATE INDEX idx_invoices_folio ON invoices(doc_type, folio) WHERE folio <> '';
  `,
  `
  ALTER TABLE fiscal_movements ADD COLUMN honorario_id INTEGER REFERENCES honorarios(id);
  ALTER TABLE fiscal_movements ADD COLUMN payroll_id INTEGER REFERENCES payroll(id);
  CREATE INDEX idx_fiscal_movements_honorario ON fiscal_movements(honorario_id) WHERE honorario_id IS NOT NULL;
  CREATE INDEX idx_fiscal_movements_payroll ON fiscal_movements(payroll_id) WHERE payroll_id IS NOT NULL;
  `,
];

function migrate() {
  const d = need();
  d.exec('CREATE TABLE IF NOT EXISTS _migrations (id INTEGER PRIMARY KEY)');
  const done = new Set(all('SELECT id FROM _migrations').map((r) => r.id));
  MIGRATIONS.forEach((sql, i) => {
    if (done.has(i + 1)) return;
    tx(() => {
      d.exec(sql);
      run('INSERT INTO _migrations (id) VALUES (?)', i + 1);
    });
  });
}

// Small key/value store for internal values that must never be exposed through settings.
function kvGet(key) { return get('SELECT value FROM kv WHERE key = ?', key)?.value; }
function kvSet(key, value) { run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value); }

module.exports = { setDriver, migrate, tx, all, get, run, kvGet, kvSet };
