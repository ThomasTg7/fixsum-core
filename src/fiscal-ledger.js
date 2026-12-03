const { all, get, run, tx } = require('./db');
const { isValidRut, cleanRut } = require('./rut');
const { AppError, audit, cleanFolio, localDay, money } = require('./services');

const dateOK = (date) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const balanceKinds = ['iva_remanente', 'utm'];
const ledgerKinds = ['pago_proveedor', 'devolucion_venta', 'ppm_pagado', 'ajuste_base', 'pago_honorario', 'pago_sueldo', ...balanceKinds];

function movement(data, actor) {
  const { kind, date, amount, invoice_id = null, expense_id = null, honorario_id = null, payroll_id = null } = data;
  const paymentMethod = data.payment_method ?? null;
  const reference = String(data.reference ?? '').trim().slice(0, 180);
  const period = data.tax_period || (kind === 'ppm_pagado' ? String(date).slice(0, 7) : null);
  if (!ledgerKinds.includes(kind) || !dateOK(date) || !reference || !Number.isSafeInteger(amount) ||
      (period !== null && (kind !== 'ppm_pagado' || !require('./chile').isMonthPeriod(period) || period > date.slice(0, 7))) ||
      (kind === 'ajuste_base' ? amount === 0 : kind === 'iva_remanente' ? amount < 0 : !positive(amount))) {
    throw new AppError('Revisa el tipo, la fecha, el monto en pesos y el respaldo del movimiento');
  }
  const expensePayment = kind === 'pago_proveedor';
  const refund = kind === 'devolucion_venta';
  if (paymentMethod !== null && (!refund || !['cash', 'card', 'transfer', 'other'].includes(paymentMethod))) {
    throw new AppError('Selecciona un medio válido para la devolución');
  }
  // Each fee or salary payment points to its record, so two receipts cannot deduct the same outflow twice.
  const feePayment = kind === 'pago_honorario';
  const salaryPayment = kind === 'pago_sueldo';
  if (expensePayment !== positive(expense_id) || refund !== positive(invoice_id) ||
      feePayment !== positive(honorario_id) || salaryPayment !== positive(payroll_id) ||
      (!expensePayment && expense_id !== null) || (!refund && invoice_id !== null) ||
      (!feePayment && honorario_id !== null) || (!salaryPayment && payroll_id !== null)) throw new AppError('Selecciona el registro asociado al movimiento');
  return tx(() => {
    const key = balanceKinds.includes(kind) ? date.slice(0, 7) : reference;
    const previous = get('SELECT * FROM fiscal_movements WHERE kind = ? AND reference = ?', kind, key);
    if (previous) {
      if (previous.date === date && previous.amount === amount && previous.invoice_id === invoice_id && previous.expense_id === expense_id &&
          previous.honorario_id === honorario_id && previous.payroll_id === payroll_id &&
          previous.tax_period === period && previous.evidence === reference && previous.payment_method === paymentMethod) return previous;
      throw new AppError('Ese respaldo o período ya tiene un movimiento distinto', 409);
    }
    const paid = (column, id, type) => get(`SELECT COALESCE(SUM(amount), 0) AS amount FROM fiscal_movements WHERE ${column} = ? AND kind = ?`, id, type).amount;
    if (expensePayment) {
      const expense = get('SELECT total FROM expenses WHERE id = ?', expense_id);
      if (!expense || amount + paid('expense_id', expense_id, kind) > expense.total) throw new AppError('El pago supera el saldo del gasto');
    }
    if (feePayment) {
      const fee = get('SELECT net_paid FROM honorarios WHERE id = ?', honorario_id);
      if (!fee) throw new AppError('Honorario no encontrado', 404);
      if (amount + paid('honorario_id', honorario_id, kind) > fee.net_paid) throw new AppError('El pago supera el líquido por pagar del honorario');
    }
    if (salaryPayment) {
      const salary = get('SELECT employer_cost FROM payroll WHERE id = ?', payroll_id);
      if (!salary) throw new AppError('Registro de sueldo no encontrado', 404);
      if (amount + paid('payroll_id', payroll_id, kind) > salary.employer_cost) throw new AppError('El pago supera el costo empresa del sueldo');
    }
    if (refund) {
      const sale = get("SELECT id FROM invoices WHERE id = ? AND status = 'void'", invoice_id);
      const cash = get("SELECT COALESCE(SUM(amount),0) AS amount FROM payments WHERE invoice_id = ? AND deposit_id IS NULL AND method <> 'store_credit'", invoice_id).amount;
      if (!sale || amount + paid('invoice_id', invoice_id, kind) > cash) throw new AppError('La devolución supera el dinero cobrado por la venta anulada');
    }
    const id = Number(run(`INSERT INTO fiscal_movements (kind,date,amount,invoice_id,expense_id,reference,user_id,tax_period,evidence,payment_method,honorario_id,payroll_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, kind, date, amount, invoice_id, expense_id, key, actor.id, period, reference, paymentMethod, honorario_id, payroll_id).lastInsertRowid);
    audit(actor.name, 'fiscal.movement', { id, reference });
    return get('SELECT * FROM fiscal_movements WHERE id = ?', id);
  });
}

// Month arithmetic on AAAA-MM strings.
function addMonths(period, n) {
  const [y, m] = period.split('-').map(Number);
  const total = y * 12 + m - 1 + n;
  return `${String(Math.floor(total / 12)).padStart(4, '0')}-${String(total % 12 + 1).padStart(2, '0')}`;
}
const sameFolio = (a, b) => String(a ?? '').replace(/^0+/, '') === String(b ?? '').replace(/^0+/, '');
const SALE_TYPES = { boleta: ['boleta', 'boleta_exenta'], factura: ['factura', 'factura_exenta'] };

function document(data, actor) {
  const { direction, type, date, iva, reference_id = null, invoice_id = null, expense_id = null } = data;
  const issuer = cleanRut(data.issuer_rut);
  const folio = String(data.folio ?? '').trim();
  const originalTypes = ['boleta', 'factura', 'factura_exenta', 'boleta_exenta', 'factura_compra'];
  const adjustment = ['nota_credito', 'nota_debito'].includes(type);
  const purchaseInvoice = type === 'factura_compra';
  // A factura de compra is issued by the shop itself; the seller is the counterparty (DL 825 art. 3, Res. SII on cambio de sujeto).
  const counterparty = data.counterparty_rut == null || data.counterparty_rut === '' ? null : cleanRut(data.counterparty_rut);
  const creditPeriod = direction === 'compra' && data.credit_period ? String(data.credit_period) : null;
  const recoverable = data.iva_recoverable == null || data.iva_recoverable === '' ? null : data.iva_recoverable;
  if (!['venta', 'compra'].includes(direction) || ![...originalTypes, 'nota_credito', 'nota_debito'].includes(type) ||
      !isValidRut(issuer) || !/^[1-9]\d{0,14}$/.test(folio) || !dateOK(date) || !Number.isSafeInteger(iva) || iva < 0 ||
      (type.endsWith('_exenta') && iva !== 0) || (type === 'boleta' && direction === 'compra' && iva !== 0) ||
      (purchaseInvoice && (direction !== 'compra' || !isValidRut(counterparty))) || (!purchaseInvoice && counterparty !== null) ||
      (adjustment !== positive(reference_id)) || (!adjustment && reference_id !== null) ||
      (invoice_id !== null && (direction !== 'venta' || !positive(invoice_id))) ||
      (expense_id !== null && (direction !== 'compra' || !positive(expense_id)))) throw new AppError('Revisa los datos y la referencia del documento tributario');
  // The credit is used in the month the document was received or, if it arrived late, in one of the two following months (DL 825 art. 24).
  if (creditPeriod !== null && (!require('./chile').isMonthPeriod(creditPeriod) || creditPeriod < date.slice(0, 7) || creditPeriod > addMonths(date.slice(0, 7), 2))) {
    throw new AppError('El crédito se usa en el mes del documento o en uno de los dos meses siguientes');
  }
  if (recoverable !== null && (direction !== 'compra' || !Number.isSafeInteger(recoverable) || recoverable < 0 || recoverable > iva)) {
    throw new AppError('El IVA recuperable debe estar entre cero y el IVA del documento');
  }
  return tx(() => {
    if (adjustment) {
      const original = get('SELECT * FROM fiscal_documents WHERE id = ?', reference_id);
      if (!original || original.reference_id || original.direction !== direction || original.issuer_rut !== issuer || original.date > date ||
          (invoice_id && original.invoice_id !== invoice_id) || (expense_id && original.expense_id !== expense_id) ||
          (data.reconciled === true && !original.reconciled)) throw new AppError('Verifica el documento original del ajuste');
    }
    const sale = invoice_id && get('SELECT id, doc_type, folio FROM invoices WHERE id = ?', invoice_id);
    if (invoice_id && !sale) throw new AppError('Venta no encontrada', 404);
    const expense = expense_id && get('SELECT id, doc_type FROM expenses WHERE id = ?', expense_id);
    if (expense_id && !expense) throw new AppError('Gasto no encontrado', 404);
    if (expense?.doc_type === 'factura_compra_sin_iva' && iva !== 0) throw new AppError('Esa compra se registró sin IVA');
    if (sale && !adjustment) {
      if (!SALE_TYPES[sale.doc_type]?.includes(type)) throw new AppError('El tipo de documento no coincide con la venta', 409);
      if (sale.folio && !sameFolio(sale.folio, folio)) throw new AppError('El folio no coincide con el registrado en la venta', 409);
    }
    const previous = get('SELECT * FROM fiscal_documents WHERE issuer_rut = ? AND type = ? AND folio = ?', issuer, type, folio);
    const reconciled = data.reconciled === true ? 1 : 0;
    if (previous) {
      if (previous.direction !== direction || previous.date !== date || previous.iva !== iva || previous.reference_id !== reference_id ||
          previous.invoice_id !== invoice_id || previous.expense_id !== expense_id ||
          (creditPeriod !== null && previous.credit_period !== creditPeriod) || (recoverable !== null && previous.iva_recoverable !== recoverable) ||
          previous.counterparty_rut !== counterparty) throw new AppError('El folio ya está registrado para este emisor y tipo', 409);
      if (reconciled && !previous.reconciled) {
        run('UPDATE fiscal_documents SET reconciled=1 WHERE id=?', previous.id);
        audit(actor.name, 'fiscal.reconcile', { id: previous.id });
      }
      return { ...previous, reconciled: Math.max(previous.reconciled, reconciled) };
    }
    if (!adjustment && ((invoice_id && get('SELECT 1 FROM fiscal_documents WHERE invoice_id=? AND reference_id IS NULL', invoice_id)) ||
        (expense_id && get('SELECT 1 FROM fiscal_documents WHERE expense_id=? AND reference_id IS NULL', expense_id)))) throw new AppError('Ya existe un documento original para este registro', 409);
    const id = Number(run(`INSERT INTO fiscal_documents (direction,type,issuer_rut,folio,date,iva,reference_id,invoice_id,expense_id,reconciled,user_id,
      credit_period,iva_recoverable,counterparty_rut) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, direction, type, issuer, folio, date, iva, reference_id,
    invoice_id, expense_id, reconciled, actor.id, creditPeriod, recoverable, counterparty).lastInsertRowid);
    // The sale keeps the folio of its electronic document so both records stay in step.
    if (sale && !adjustment && !sale.folio) run('UPDATE invoices SET folio = ? WHERE id = ?', cleanFolio(folio, sale.doc_type, sale.id), sale.id);
    audit(actor.name, 'fiscal.document', { id });
    return get('SELECT * FROM fiscal_documents WHERE id = ?', id);
  });
}

function list(period) {
  const from = period + '-01';
  const to = period + '-31';
  return {
    documents: all('SELECT * FROM fiscal_documents WHERE date BETWEEN ? AND ? ORDER BY date,id', from, to),
    movements: all('SELECT * FROM fiscal_movements WHERE date BETWEEN ? AND ? ORDER BY date,id', from, to),
  };
}
function ppmPaid(period) {
  return money(get("SELECT COALESCE(SUM(amount),0) AS total FROM fiscal_movements WHERE kind='ppm_pagado' AND COALESCE(tax_period,substr(date,1,7))=?", period).total);
}

function ppmPayments(year) {
  return all(`SELECT id, date, amount FROM fiscal_movements WHERE kind='ppm_pagado'
    AND COALESCE(tax_period,substr(date,1,7)) BETWEEN ? AND ? ORDER BY date,id`, year + '-01', year + '-12');
}

function closings(period) {
  return all('SELECT * FROM fiscal_closings WHERE period = ? ORDER BY id DESC', period).map((r) => ({ ...r, summary: JSON.parse(r.summary) }));
}
function close(period, data, actor) {
  const source = String(data.source ?? '').trim().slice(0, 600);
  if (!source) throw new AppError('Indica el respaldo de la revisión');
  return tx(() => {
    const m = require('./finance').taxMonth(period);
    const summary = { ingreso_comercial: m.resultado.ingresos_netos, utilidad_comercial: m.resultado.utilidad,
      cobros: m.caja.received, pagos: m.caja.paid, base_renta: m.renta.base, iva_debito: m.iva_debito, iva_credito: m.iva_credito,
      remanente_siguiente: m.remanente_siguiente, ppm: m.ppm, ppm_pagado: m.ppm_pagado, pendientes: m.pendientes };
    const json = JSON.stringify(summary);
    const previous = get('SELECT id, summary, source FROM fiscal_closings WHERE period=? ORDER BY id DESC LIMIT 1', period);
    if (previous?.summary === json && previous.source === source) return { id: previous.id, summary };
    const id = Number(run('INSERT INTO fiscal_closings (period,summary,source,user_id) VALUES (?,?,?,?)', period, json, source, actor.id).lastInsertRowid);
    audit(actor.name, 'fiscal.close', { period, id });
    return { id, summary };
  });
}
function cash(from, to, tz, { detail = false } = {}) {
  const day = (column) => localDay(column, tz);
  const summary = `SELECT method, SUM(MAX(amount, 0)) AS received, SUM(-MIN(amount, 0)) AS paid
    FROM movements GROUP BY method ORDER BY method`;
  const entries = 'SELECT kind, date, amount, ref, invoice_id FROM movements ORDER BY date, kind, ref';
  // Bound the indexed UTC timestamps first and use the shop day for the exact cut.
  const rows = all(`WITH bounds AS (
    SELECT ? AS first_day, ? AS last_day, date(?, '-1 day') AS utc_start, date(?, '+2 days') AS utc_end
  ), movements AS (
    SELECT 'cobro' AS kind, ${day('created_at')} AS date, amount, id AS ref, invoice_id, method
    FROM bounds CROSS JOIN payments
    WHERE deposit_id IS NULL AND method <> 'store_credit'
      AND created_at >= utc_start AND created_at < utc_end AND date BETWEEN first_day AND last_day
    UNION ALL SELECT 'abono', ${day('created_at')} AS date, amount, id, invoice_id, method FROM bounds CROSS JOIN ticket_deposits
    WHERE created_at >= utc_start AND created_at < utc_end AND date BETWEEN first_day AND last_day
    UNION ALL SELECT 'devolucion_abono', ${day('refunded_at')} AS date, -amount, id, invoice_id, method FROM bounds CROSS JOIN ticket_deposits
    WHERE refunded_at IS NOT NULL AND refunded_at >= utc_start AND refunded_at < utc_end
      AND date BETWEEN first_day AND last_day
    UNION ALL SELECT kind, date, -amount, id, invoice_id,
      CASE WHEN kind = 'devolucion_venta' THEN COALESCE(payment_method, 'unknown') END
    FROM bounds CROSS JOIN fiscal_movements INDEXED BY idx_fiscal_movements_date WHERE date BETWEEN first_day AND last_day
      AND kind IN ('pago_proveedor','devolucion_venta','pago_honorario','pago_sueldo','ppm_pagado')
  ) ${detail ? entries : summary}`, from, to, from, to);
  if (detail) {
    const received = money(rows.reduce((sum, row) => sum + Math.max(0, row.amount), 0));
    const paid = money(rows.reduce((sum, row) => sum - Math.min(0, row.amount), 0));
    return { received, paid, balance: received - paid, rows };
  }
  const received = money(rows.reduce((sum, row) => sum + row.received, 0));
  const paid = money(rows.reduce((sum, row) => sum + row.paid, 0));
  const byMethod = rows.filter((row) => row.method !== null).map(({ method, received, paid }) => ({
    method, amount: money(received), refunded: money(paid), net: money(received - paid),
  }));
  return { received, paid, balance: received - paid, byMethod };
}

function receivedNet(from, to, tz) {
  const day = (name) => localDay(name, tz);
  // Allocate the net base cumulatively so partial payments add up to the original document at the peso.
  const sales = all(`WITH receipts AS (
    SELECT p.id, p.invoice_id, p.amount, CASE WHEN p.deposit_id IS NULL THEN ${day('p.created_at')}
      ELSE MAX(${day('p.created_at')}, ${day('i.created_at')}) END AS date, i.total, i.tax,
      ${day('p.allocation_released_at')} AS released
    FROM payments p JOIN invoices i ON i.id = p.invoice_id
    WHERE i.total > 0 AND (i.status <> 'void' OR i.voided_at IS NOT NULL)
  ), allocation AS (
    SELECT *, SUM(amount) OVER (PARTITION BY invoice_id ORDER BY date,id) AS accumulated FROM receipts
  ), slices AS (
    SELECT invoice_id, id, date, released, ROUND(MIN(total, accumulated)*(total-tax)/total) -
      ROUND(MIN(total, accumulated-amount)*(total-tax)/total) AS amount FROM allocation
  ) SELECT * FROM (
    SELECT invoice_id,id,date,amount FROM slices
    UNION ALL SELECT invoice_id,id,released,-amount FROM slices WHERE released IS NOT NULL
  ) WHERE date BETWEEN ? AND ? ORDER BY date,id`, from, to);
  const refunds = all(`WITH refunds AS (
    SELECT m.id, m.date, m.amount, m.invoice_id, i.total, i.tax,
      SUM(m.amount) OVER (PARTITION BY m.invoice_id ORDER BY m.date,m.id) AS accumulated
    FROM fiscal_movements m JOIN invoices i ON i.id=m.invoice_id WHERE m.kind='devolucion_venta' AND i.total > 0
  ) SELECT id, date, invoice_id, ROUND((accumulated-amount)*(total-tax)/total)-ROUND(accumulated*(total-tax)/total) AS amount
    FROM refunds WHERE date BETWEEN ? AND ?`, from, to);
  return { amount: money([...sales, ...refunds].reduce((sum, row) => sum + row.amount, 0)), sales, refunds };
}

// A fee payment pays the provider's net amount; the withheld part is paid through the F29, so the
// deductible outflow is the matching share of the gross fee. Older payments without a record count as entered.
function paidFees(from, to) {
  const rows = all(`WITH payments AS (
    SELECT m.id, m.date, m.amount, m.honorario_id, h.gross, h.net_paid,
      SUM(m.amount) OVER (PARTITION BY m.honorario_id ORDER BY m.date,m.id) AS accumulated
    FROM fiscal_movements m LEFT JOIN honorarios h ON h.id = m.honorario_id
    WHERE m.kind = 'pago_honorario'
  ) SELECT id, date, honorario_id, CASE WHEN honorario_id IS NULL OR net_paid <= 0 THEN amount ELSE
    ROUND(accumulated*gross/net_paid)-ROUND((accumulated-amount)*gross/net_paid) END AS amount
    FROM payments WHERE date BETWEEN ? AND ?`, from, to);
  return { rows, amount: money(rows.reduce((sum, row) => sum + row.amount, 0)) };
}

function paidDeductible(from, to) {
  const rows = all(`WITH payments AS (
    SELECT m.id, m.date, m.amount, m.expense_id, e.total, e.net, e.iva_credit,
      SUM(m.amount) OVER (PARTITION BY expense_id ORDER BY m.date,m.id) AS accumulated
    FROM fiscal_movements m JOIN expenses e ON e.id = m.expense_id
    WHERE m.kind = 'pago_proveedor' AND e.deductible = 1 AND e.doc_type <> 'sin_documento'
  ) SELECT id,date,expense_id, CASE WHEN iva_credit = 0 THEN amount ELSE
    ROUND(accumulated*net/total)-ROUND((accumulated-amount)*net/total) END AS amount
    FROM payments WHERE date BETWEEN ? AND ?`, from, to);
  return { rows, amount: money(rows.reduce((sum, row) => sum + row.amount, 0)) };
}

module.exports = { cash, close, closings, document, list, movement, paidDeductible, paidFees, ppmPaid, ppmPayments, receivedNet };
