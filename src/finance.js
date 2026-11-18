const { all, get, run, tx } = require('./db');
const { addIva, splitGross } = require('./chile');
const { cleanRut, isValidRut } = require('./rut');
const { AppError, audit, getSettings, money, lim } = require('./services');

const EXPENSE_DOC_TYPES = ['factura', 'factura_exenta', 'boleta', 'sin_documento', 'otro'];
const trim = (value) => String(value ?? '').trim();

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateDateRange(from, to) {
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to))) throw new AppError('Ingresa fechas válidas');
  if (from && to && from > to) throw new AppError('La fecha de inicio debe ser anterior o igual a la fecha de término');
}

function financeRut(value, label) {
  const rut = trim(value);
  if (rut && !isValidRut(rut)) throw new AppError(`RUT ${label} inválido`);
  return cleanRut(rut);
}

function listExpenses({ from = '', to = '', category = '', q = '', limit, offset = 0 } = {}) {
  validateDateRange(from, to);
  const like = '%' + q.trim() + '%';
  const start = Math.max(0, Number.isSafeInteger(Number(offset)) ? Number(offset) : 0);
  return all(`SELECT * FROM expenses
    WHERE (? = '' OR date >= ?) AND (? = '' OR date <= ?) AND (? = '' OR category = ?)
      AND (description LIKE ? OR supplier_name LIKE ? OR supplier_rut LIKE ? OR folio LIKE ? OR category LIKE ?)
    ORDER BY date DESC, id DESC LIMIT ? OFFSET ?`,
  from, from, to, to, category, category, like, like, like, like, like, lim(limit, 200), start);
}

function getExpense(id) {
  const expense = Number.isSafeInteger(id) && get('SELECT * FROM expenses WHERE id = ?', id);
  if (!expense) throw new AppError('Gasto no encontrado', 404);
  return expense;
}

function amount(value, label, minimum = 1) {
  const number = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  const rounded = money(number);
  if (!Number.isFinite(number) || number < 0 || !Number.isSafeInteger(rounded) || rounded < minimum) {
    throw new AppError(minimum === 0 ? `Ingresa un ${label} válido de cero o más` : `Ingresa un ${label} válido mayor que cero`);
  }
  return rounded;
}

function flag(value, fallback) {
  if (value == null) return fallback;
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  throw new AppError('Selecciona sí o no para IVA crédito y gasto deducible');
}

function expenseAmounts(data, existing, type) {
  if (type !== 'factura') {
    const total = amount(data.total ?? (type === 'factura_exenta' ? data.net : undefined) ?? existing?.total, 'total');
    return { net: total, iva: 0, total };
  }
  const sameType = existing?.doc_type === type;
  const rate = Number(getSettings().tax_rate) || 0;
  let net = existing?.net;
  if (data.net != null) net = amount(data.net, 'neto');
  else if (data.total != null || !sameType) {
    net = amount(splitGross(amount(data.total ?? existing?.total, 'total'), rate).net, 'neto');
  }
  const iva = data.iva != null
    ? amount(data.iva, 'IVA', 0)
    : sameType && data.net == null && data.total == null ? existing.iva : addIva(net, rate).iva;
  return { net, iva, total: amount(net + iva, 'total') };
}

function saveExpense(data, actor, id = null, { poId = null } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AppError('Ingresa los datos del gasto');
  return tx(() => {
    const existing = id === null ? null : getExpense(id);
    const type = data.doc_type ?? existing?.doc_type ?? 'factura';
    if (!EXPENSE_DOC_TYPES.includes(type)) throw new AppError('Tipo de documento de gasto inválido');
    const date = trim(data.date ?? existing?.date);
    if (!isCalendarDate(date)) throw new AppError('Ingresa una fecha válida (AAAA-MM-DD)');
    const folio = trim(data.folio ?? existing?.folio);
    const purchaseOrder = existing?.po_id ?? poId;
    if (purchaseOrder !== null) {
      if (!folio) throw new AppError('Ingresa el folio de la factura del proveedor');
      if (get('SELECT 1 FROM expenses WHERE po_id = ? AND folio = ? AND id <> ?', purchaseOrder, folio, id ?? 0)) {
        throw new AppError('Ese folio ya está registrado en esta orden de compra');
      }
    }

    const sameType = existing?.doc_type === type;
    const values = {
      date,
      category: trim(data.category ?? existing?.category) || 'Otros',
      description: trim(data.description ?? existing?.description),
      supplier_name: trim(data.supplier_name ?? existing?.supplier_name),
      supplier_rut: financeRut(data.supplier_rut ?? existing?.supplier_rut, 'del proveedor'),
      doc_type: type,
      folio,
      ...expenseAmounts(data, existing, type),
      iva_credit: type === 'factura' ? flag(data.iva_credit, sameType ? existing.iva_credit : 1) : 0,
      deductible: flag(data.deductible, sameType ? existing.deductible : Number(type !== 'sin_documento')),
      payment_method: trim(data.payment_method ?? existing?.payment_method),
    };

    const cols = Object.keys(values);
    if (existing) {
      run(`UPDATE expenses SET ${cols.map((col) => col + ' = ?').join(', ')} WHERE id = ?`, ...Object.values(values), id);
    } else {
      const result = run(`INSERT INTO expenses (${cols.join(', ')}, user_id, po_id, is_inventory) VALUES (${cols.map(() => '?').join(', ')}, ?, ?, ?)`,
        ...Object.values(values), actor?.id ?? null, purchaseOrder, Number(purchaseOrder !== null));
      id = Number(result.lastInsertRowid);
    }
    audit(actor?.name, existing ? 'expense.update' : 'expense.create', { id });
    return getExpense(id);
  });
}

function deleteExpense(id, actor) {
  return tx(() => {
    getExpense(id);
    run('DELETE FROM expenses WHERE id = ?', id);
    audit(actor?.name, 'expense.delete', { id });
    return { ok: true };
  });
}

function listHonorarios({ from = '', to = '' } = {}) {
  validateDateRange(from, to);
  return all(`SELECT * FROM honorarios WHERE (? = '' OR date >= ?) AND (? = '' OR date <= ?)
    ORDER BY date DESC, id DESC`, from, from, to, to);
}

function getHonorario(id) {
  const row = Number.isSafeInteger(id) && get('SELECT * FROM honorarios WHERE id = ?', id);
  if (!row) throw new AppError('Honorario no encontrado', 404);
  return row;
}

function saveHonorario(data, actor, id = null) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AppError('Ingresa los datos del honorario');
  return tx(() => {
    const existing = id === null ? null : getHonorario(id);
    const date = trim(data.date ?? existing?.date);
    if (!isCalendarDate(date)) throw new AppError('Ingresa una fecha válida (AAAA-MM-DD)');
    const name = trim(data.provider_name ?? existing?.provider_name);
    if (!name) throw new AppError('Ingresa el nombre del prestador');
    const rut = financeRut(data.provider_rut ?? existing?.provider_rut, 'del prestador');
    const gross = amount(data.gross ?? existing?.gross, 'monto bruto');
    const rate = data.retention_rate ?? existing?.retention_rate ?? getSettings().honorarios_retention_rate;
    if (!Number.isFinite(rate) || rate < 0) throw new AppError('La tasa de retención debe ser un número de cero o más');
    const retention = amount(gross * rate / 100, 'monto de retención', 0);
    const values = [date, name, rut, trim(data.folio ?? existing?.folio), trim(data.description ?? existing?.description),
      gross, rate, retention, gross - retention];
    if (existing) {
      run(`UPDATE honorarios SET date = ?, provider_name = ?, provider_rut = ?, folio = ?, description = ?,
        gross = ?, retention_rate = ?, retention = ?, net_paid = ? WHERE id = ?`, ...values, id);
    } else {
      const result = run(`INSERT INTO honorarios (date, provider_name, provider_rut, folio, description,
        gross, retention_rate, retention, net_paid, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...values, actor?.id ?? null);
      id = Number(result.lastInsertRowid);
    }
    audit(actor?.name, existing ? 'honorario.update' : 'honorario.create', { id });
    return getHonorario(id);
  });
}

function deleteHonorario(id, actor) {
  return tx(() => {
    getHonorario(id);
    run('DELETE FROM honorarios WHERE id = ?', id);
    audit(actor?.name, 'honorario.delete', { id });
    return { ok: true };
  });
}

module.exports = {
  EXPENSE_DOC_TYPES, listExpenses, getExpense, saveExpense, deleteExpense,
  listHonorarios, saveHonorario, deleteHonorario,
};
