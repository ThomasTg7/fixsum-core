const { all, get, run, tx } = require('./db');
const { addIva, splitGross, payrollEmployerCost, isMonthPeriod, DISCLAIMER } = require('./chile');
const { cleanRut, isValidRut } = require('./rut');
const fiscal = require('./fiscal-parameters');
const ledger = require('./fiscal-ledger');
const { AppError, audit, getSettings, money, lim, localDay, localToday, prorateSaleDiscount } = require('./services');

const EXPENSE_DOC_TYPES = ['factura', 'factura_exenta', 'factura_compra_sin_iva', 'boleta', 'sin_documento', 'otro'];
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
    : data.net == null && data.total != null ? amount(data.total, 'total') - net
    : sameType && data.net == null ? existing.iva : addIva(net, rate).iva;
  return { net, iva, total: amount(net + iva, 'total') };
}

function saveExpense(data, actor, id = null, { poId = null, itemId = null, qty = null } = {}) {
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
      if (!folio && (type === 'factura' || (qty === null && existing?.inventory_qty == null))) throw new AppError('Ingresa el folio de la factura del proveedor');
      if (folio && get('SELECT 1 FROM expenses WHERE po_id = ? AND folio = ? AND id <> ?', purchaseOrder, folio, id ?? 0)) {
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
      iva_credit: type === 'factura' ? flag(data.iva_credit, sameType ? existing.iva_credit : Number(poId !== null)) : 0,
      deductible: type === 'sin_documento' ? 0 : flag(data.deductible, sameType ? existing.deductible : 1),
      payment_method: trim(data.payment_method ?? existing?.payment_method),
    };

    // The shop issues the factura de compra, so it must identify the seller (used phones bought from people, art. 88 bis practice).
    if (type === 'factura_compra_sin_iva' && !values.supplier_rut) throw new AppError('Ingresa el RUT del vendedor de la factura de compra');
    const cols = Object.keys(values);
    if (existing) {
      if (get('SELECT 1 FROM fiscal_movements WHERE expense_id = ?', id) && ['doc_type', 'net', 'iva', 'total', 'iva_credit', 'deductible'].some((key) => existing[key] !== values[key])) throw new AppError('El gasto tiene pagos registrados y requiere una corrección documentada');
      if (existing.inventory_qty !== null && ['doc_type', 'net', 'iva', 'total', 'iva_credit', 'deductible'].some((key) => existing[key] !== values[key])) {
        throw new AppError('La compra ya valorizó el stock. Solo puedes editar los datos del comprobante');
      }
      run(`UPDATE expenses SET ${cols.map((col) => col + ' = ?').join(', ')} WHERE id = ?`, ...Object.values(values), id);
    } else {
      const result = run(`INSERT INTO expenses (${cols.join(', ')}, user_id, po_id, is_inventory, inventory_item_id, inventory_qty) VALUES (${cols.map(() => '?').join(', ')}, ?, ?, ?, ?, ?)`,
        ...Object.values(values), actor?.id ?? null, purchaseOrder, Number(purchaseOrder !== null || itemId !== null), itemId, qty);
      id = Number(result.lastInsertRowid);
    }
    audit(actor?.name, existing ? 'expense.update' : 'expense.create', { id });
    return getExpense(id);
  });
}

function saveInventoryPurchase(data, actor, { poId = null, itemId = null, qty, description, supplier }) {
  const type = data.doc_type;
  if (!EXPENSE_DOC_TYPES.includes(type)) throw new AppError('Selecciona el respaldo de la compra');
  if (['factura', 'factura_exenta', 'factura_compra_sin_iva'].includes(type) && !trim(data.folio)) throw new AppError('Ingresa el folio del documento de compra');
  return saveExpense({ ...data, category: 'Repuestos e insumos (inventario)', description: trim(data.description) || description,
    supplier_name: trim(data.supplier_name) || supplier, iva_credit: data.iva_credit ?? false }, actor, null, { poId, itemId, qty });
}

function deleteExpense(id, actor) {
  return tx(() => {
    if (getExpense(id).inventory_qty !== null) throw new AppError('Esta compra está asociada a stock recibido');
    if (get('SELECT 1 FROM fiscal_movements WHERE expense_id = ?', id) || get('SELECT 1 FROM fiscal_documents WHERE expense_id = ?', id)) throw new AppError('El gasto tiene respaldo tributario o pagos asociados');
    run('DELETE FROM expenses WHERE id = ?', id);
    audit(actor?.name, 'expense.delete', { id });
    return { ok: true };
  });
}

function listHonorarios({ from = '', to = '' } = {}) {
  validateDateRange(from, to);
  return all(`SELECT h.*, COALESCE((SELECT SUM(amount) FROM fiscal_movements m WHERE m.honorario_id = h.id AND m.kind = 'pago_honorario'), 0) AS paid
    FROM honorarios h WHERE (? = '' OR date >= ?) AND (? = '' OR date <= ?)
    ORDER BY date DESC, id DESC`, from, from, to, to);
}

function getHonorario(id) {
  const row = Number.isSafeInteger(id) && get(`SELECT h.*, COALESCE((SELECT SUM(amount) FROM fiscal_movements m
    WHERE m.honorario_id = h.id AND m.kind = 'pago_honorario'), 0) AS paid FROM honorarios h WHERE h.id = ?`, id);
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
    const mode = data.retention_mode ?? existing?.retention_mode ?? 'receptor';
    if (!['receptor', 'emisor'].includes(mode)) throw new AppError('Indica quién debe enterar la retención');
    const legalRate = fiscal.honorarioRate(date);
    const sameDate = existing?.date === date && existing?.retention_mode === mode;
    const rate = fiscal.rate(data.retention_rate ?? (sameDate ? existing.retention_rate : legalRate), 'la tasa de honorarios');
    const reason = trim(data.retention_reason ?? (sameDate ? existing.retention_reason : ''));
    if (rate !== legalRate && !(sameDate && rate === existing.retention_rate) && !reason) throw new AppError('Indica el respaldo de la tasa excepcional');
    const withholding = amount(gross * rate / 100, 'monto de retención', 0);
    const retention = mode === 'receptor' ? withholding : 0;
    if (existing?.paid && gross - retention < existing.paid) throw new AppError('El honorario tiene pagos registrados por más que el nuevo líquido');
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
    run('UPDATE honorarios SET retention_mode = ?, retention_reason = ?, provider_ppm = ? WHERE id = ?', mode, reason, mode === 'emisor' ? withholding : 0, id);
    audit(actor?.name, existing ? 'honorario.update' : 'honorario.create', { id });
    return getHonorario(id);
  });
}

function deleteHonorario(id, actor) {
  return tx(() => {
    if (getHonorario(id).paid) throw new AppError('El honorario tiene pagos registrados');
    run('DELETE FROM honorarios WHERE id = ?', id);
    audit(actor?.name, 'honorario.delete', { id });
    return { ok: true };
  });
}

function validatePayrollPeriod(period) {
  if (!isMonthPeriod(period)) throw new AppError('Ingresa un mes válido (AAAA-MM)');
}

const readPayroll = (row) => ({ ...row, breakdown: JSON.parse(row.breakdown) });
const PAYROLL_PAID = `COALESCE((SELECT SUM(amount) FROM fiscal_movements m WHERE m.payroll_id = p.id AND m.kind = 'pago_sueldo'), 0) AS paid`;

function listPayroll({ period = '' } = {}) {
  if (period) validatePayrollPeriod(period);
  return all(`SELECT p.*, ${PAYROLL_PAID} FROM payroll p WHERE (? = '' OR period = ?) ORDER BY period DESC, id DESC`, period, period).map(readPayroll);
}

function getPayroll(id) {
  const row = Number.isSafeInteger(id) && get(`SELECT p.*, ${PAYROLL_PAID} FROM payroll p WHERE p.id = ?`, id);
  if (!row) throw new AppError('Registro de sueldo no encontrado', 404);
  return readPayroll(row);
}

function payrollInputs(data, existing) {
  const contract_type = data.contract_type ?? existing?.contract_type;
  if (!['indefinido', 'plazo_fijo'].includes(contract_type)) throw new AppError('Selecciona un tipo de contrato válido');
  return {
    contract_type,
    gross_salary: amount(data.gross_salary ?? existing?.gross_salary, 'sueldo imponible'),
    non_taxable: amount(data.non_taxable ?? existing?.non_taxable ?? 0, 'monto no imponible', 0),
  };
}

function calculatePayroll(inputs, period) {
  validatePayrollPeriod(period);
  const rates = fiscal.payrollParameters(period);
  const breakdown = payrollEmployerCost(inputs, rates);
  if (!Object.values(breakdown).every(Number.isSafeInteger)) throw new AppError('El cálculo excede los montos válidos');
  return { ...breakdown, rates };
}

function previewPayroll(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AppError('Ingresa los datos del sueldo');
  if (data.mode === 'simple') return { employer_cost: amount(data.employer_cost, 'costo empresa') };
  if (data.mode != null && data.mode !== 'avanzado') throw new AppError('Selecciona el modo simple o avanzado');
  return calculatePayroll(payrollInputs(data), data.period);
}

function savePayroll(data, actor, id = null) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AppError('Ingresa los datos del sueldo');
  return tx(() => {
    const existing = id === null ? null : getPayroll(id);
    const period = trim(data.period ?? existing?.period);
    validatePayrollPeriod(period);
    const name = trim(data.employee_name ?? existing?.employee_name);
    if (!name) throw new AppError('Ingresa el nombre del trabajador');
    const rut = financeRut(data.employee_rut ?? existing?.employee_rut, 'del trabajador');
    const mode = data.mode ?? existing?.mode ?? 'simple';
    if (mode !== 'simple' && mode !== 'avanzado') throw new AppError('Selecciona el modo simple o avanzado');
    const impuestoUnico = amount(data.impuesto_unico ?? existing?.impuesto_unico ?? 0, 'monto de impuesto único', 0);

    let inputs = { gross_salary: 0, non_taxable: 0, contract_type: 'indefinido' };
    let breakdown = {};
    let cost;
    if (mode === 'avanzado') {
      inputs = payrollInputs(data, existing);
      const unchanged = existing?.mode === mode && existing.period === period && Object.keys(inputs).every((key) => inputs[key] === existing[key]);
      breakdown = unchanged ? existing.breakdown : calculatePayroll(inputs, period);
      cost = breakdown.employer_cost;
    } else {
      cost = amount(data.employer_cost ?? (existing?.mode === 'simple' ? existing.employer_cost : undefined), 'costo empresa');
    }
    if (existing?.paid && cost < existing.paid) throw new AppError('El sueldo tiene pagos registrados por más que el nuevo costo empresa');
    const values = [period, name, rut, inputs.contract_type, mode, inputs.gross_salary, inputs.non_taxable, cost,
      impuestoUnico, JSON.stringify(breakdown), trim(data.notes ?? existing?.notes)];
    if (existing) {
      run(`UPDATE payroll SET period = ?, employee_name = ?, employee_rut = ?, contract_type = ?, mode = ?,
        gross_salary = ?, non_taxable = ?, employer_cost = ?, impuesto_unico = ?, breakdown = ?, notes = ? WHERE id = ?`, ...values, id);
    } else {
      const result = run(`INSERT INTO payroll (period, employee_name, employee_rut, contract_type, mode, gross_salary,
        non_taxable, employer_cost, impuesto_unico, breakdown, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ...values, actor?.id ?? null);
      id = Number(result.lastInsertRowid);
    }
    audit(actor?.name, existing ? 'payroll.update' : 'payroll.create', { id });
    return getPayroll(id);
  });
}

function deletePayroll(id, actor) {
  return tx(() => {
    if (getPayroll(id).paid) throw new AppError('El sueldo tiene pagos registrados');
    run('DELETE FROM payroll WHERE id = ?', id);
    audit(actor?.name, 'payroll.delete', { id });
    return { ok: true };
  });
}

function taxSales(months, saleMonth, first, last, timezone) {
  const voidMonth = `substr(${localDay('i.voided_at', timezone)}, 1, 7)`;
  const sales = all(`SELECT ${saleMonth} AS period, ${voidMonth} AS void_period, i.doc_type, i.status, i.total, i.tax, i.discount,
      COALESCE(SUM(l.qty * l.unit_cost), 0) AS cost, COALESCE(SUM(l.qty * l.non_deductible_cost), 0) AS non_deductible,
      COALESCE(SUM(l.qty * l.unit_price), 0) AS gross,
      COALESCE(SUM(CASE WHEN l.taxable THEN l.qty * l.unit_price ELSE 0 END), 0) AS taxable
    FROM invoices i LEFT JOIN invoice_lines l ON l.invoice_id = i.id
    WHERE ${saleMonth} BETWEEN ? AND ? OR ${voidMonth} BETWEEN ? AND ? GROUP BY i.id`, first, last, first, last);
  for (const sale of sales) {
    const original = months.get(sale.period);
    const reversal = months.get(sale.void_period);
    if (reversal || (original && sale.status === 'void' && !sale.void_period)) (reversal || original).anuladas++;
    if (sale.status === 'void' && !sale.void_period) continue;
    const bases = prorateSaleDiscount(sale.gross, sale.taxable, sale.discount);
    for (const [m, sign] of [[original, 1], [reversal, -1]]) {
      if (!m) continue;
      const group = sale.doc_type === 'factura' ? m.ventas.facturas : m.ventas.boletas;
      group.count += sign;
      group.total += sign * sale.total;
      group.net += sign * (sale.total - sale.tax);
      group.iva += sign * sale.tax;
      m.ventas.exento += sign * (bases.total - bases.taxableGross);
      m.resultado.costo_ventas += sign * (sale.cost - sale.non_deductible);
      m.resultado.costo_no_deducible += sign * sale.non_deductible;
    }
  }
}

const PURCHASE_TOTALS = `SUM(CASE WHEN iva_credit = 1 THEN total ELSE 0 END) AS with_credit,
  SUM(CASE WHEN iva_credit = 0 AND doc_type <> 'sin_documento' THEN total ELSE 0 END) AS without_credit,
  SUM(CASE WHEN doc_type = 'sin_documento' THEN total ELSE 0 END) AS undocumented,
  SUM(CASE WHEN iva_credit = 1 THEN iva ELSE 0 END) AS iva`;
const purchaseTotals = (row) => ({ with_credit: money(row.with_credit), without_credit: money(row.without_credit), undocumented: money(row.undocumented), iva: money(row.iva) });
const purchaseSummary = (from, to) => purchaseTotals(get(`SELECT ${PURCHASE_TOTALS} FROM expenses WHERE date BETWEEN ? AND ?`, from, to));

function taxOutgoings(months, first, last) {
  const from = first + '-01';
  const to = last + '-31';
  const expenses = all(`SELECT substr(date, 1, 7) AS period, COUNT(CASE WHEN iva_credit = 1 THEN 1 END) AS count,
      SUM(CASE WHEN iva_credit = 1 THEN net ELSE 0 END) AS net,
      ${PURCHASE_TOTALS},
      SUM(CASE WHEN deductible = 1 AND doc_type <> 'sin_documento' AND is_inventory = 0 THEN CASE WHEN iva_credit = 1 THEN net ELSE total END ELSE 0 END) AS gastos
    FROM expenses WHERE date BETWEEN ? AND ? GROUP BY period`, from, to);
  for (const e of expenses) {
    const m = months.get(e.period);
    m.compras = { count: e.count, net: money(e.net), ...purchaseTotals(e) };
    m.resultado.gastos = money(e.gastos);
  }
  const fees = all(`SELECT substr(date, 1, 7) AS period, SUM(gross) AS gross, SUM(retention) AS retention
    FROM honorarios WHERE date BETWEEN ? AND ? GROUP BY period`, from, to);
  for (const fee of fees) {
    const m = months.get(fee.period);
    m.retencion_honorarios = money(fee.retention);
    m.resultado.honorarios = money(fee.gross);
  }
  const payroll = all(`SELECT period, SUM(employer_cost) AS cost, SUM(impuesto_unico) AS tax
    FROM payroll WHERE period BETWEEN ? AND ? GROUP BY period`, first, last);
  for (const p of payroll) {
    const m = months.get(p.period);
    m.impuesto_unico = money(p.tax);
    m.resultado.sueldos = money(p.cost);
  }
}

function finishTaxMonth(m, vat, settings) {
  const { ventas, resultado } = m;
  const sales = [ventas.boletas, ventas.facturas];
  const income = money(sales.reduce((sum, sale) => sum + sale.net, 0));
  for (const sale of sales) {
    sale.total = money(sale.total);
    sale.net = money(sale.net);
    sale.iva = money(sale.iva);
  }
  resultado.ingresos_netos = income;
  resultado.costo_ventas = money(resultado.costo_ventas);
  resultado.costo_no_deducible = money(resultado.costo_no_deducible);
  resultado.utilidad = income - resultado.costo_ventas - resultado.costo_no_deducible - resultado.gastos - resultado.sueldos - resultado.honorarios;
  const period = m.period;
  const from = period + '-01';
  const to = period + '-31';
  const config = fiscal.incomeParameters(period);
  const received = ledger.receivedNet(from, to, settings.timezone);
  const suppliers = ledger.paidDeductible(from, to);
  const cash = ledger.cash(from, to, settings.timezone, { detail: true });
  const movements = ledger.list(period).movements;
  const total = (kind) => money(movements.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.amount, 0));
  const out = suppliers.amount + ledger.paidFees(from, to).amount + total('pago_sueldo');
  const adjustment = total('ajuste_base');
  const proPyme = ['14D3', '14D8'].includes(config.regime);
  const ppmBase = proPyme ? Math.max(0, received.amount) : null;
  const ppm = ppmBase == null || config.ppm_rate == null ? null : money(ppmBase * config.ppm_rate / 100);
  const saleMonth = `substr(${localDay('i.created_at', settings.timezone)}, 1, 7)`;
  const missingSales = get(`SELECT COUNT(*) AS count FROM invoices i WHERE ${saleMonth} = ?
    AND (i.status <> 'void' OR i.voided_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM fiscal_documents d WHERE d.invoice_id=i.id AND d.reconciled=1 AND d.reference_id IS NULL)`, period).count;
  const missingPurchases = get(`SELECT COUNT(*) AS count FROM expenses e WHERE substr(date,1,7)=? AND iva_credit=1
    AND NOT EXISTS (SELECT 1 FROM fiscal_documents d WHERE d.expense_id=e.id AND d.reconciled=1 AND d.reference_id IS NULL)`, period).count;
  const pending = ['Conciliar con el SII y validar anticipos, compensaciones y excepciones con el contador.'];
  if (!config.regime) pending.push('Confirmar el régimen del año.');
  if (config.ppm_rate == null) pending.push('Confirmar el tramo o la tasa de PPM.');
  if (config.idpc_rate == null) pending.push('Confirmar la tasa de IDPC.');
  if (config.regime === '14A') pending.push('Conciliar la base de renta del régimen general.');
  if (vat.remanente_anterior == null) pending.push('Registrar UTM o remanente reajustado confirmado.');
  if (missingSales || missingPurchases || vat.documentos_por_conciliar) pending.push('Completar documentos tributarios y conciliación RCV.');
  return {
    ...m, ...vat, caja: cash, renta: { percibidos: received.amount, pagados: out, ajuste: adjustment,
      base: proPyme ? received.amount - out + adjustment : null, cobros: received.sales, devoluciones: received.refunds, pagos_proveedores: suppliers.rows },
    pendientes: pending, ventas_sin_conciliar: missingSales, compras_sin_conciliar: missingPurchases,
    ppm_base: ppmBase, ppm_rate: config.ppm_rate, ppm,
    ppm_pagado: ledger.ppmPaid(period), total_f29: null, disclaimer: DISCLAIMER,
  };
}

function following(period) {
  const [year, month] = period.split('-').map(Number);
  return month === 12 ? String(year + 1).padStart(4, '0') + '-01' : period.slice(0, 5) + String(month + 1).padStart(2, '0');
}

function ivaByPeriod(periods, settings) {
  const last = periods.at(-1);
  const firstDocument = get('SELECT substr(MIN(date),1,7) AS period FROM fiscal_documents').period;
  const first = [periods[0], settings.tax_start_period, firstDocument].filter(Boolean).sort()[0];
  // An adjustment can omit its expense ID and still inherits it from the original purchase.
  // Purchase IVA counts in the month the credit is used, and only for the recoverable part (common use, non-recoverable IVA).
  // The IVA of a factura de compra is withheld by the shop and paid apart from the credit.
  const rows = all(`WITH documents AS (
    SELECT IIF(d.direction='compra', COALESCE(d.credit_period, original.credit_period, substr(d.date,1,7)), substr(d.date,1,7)) AS period,
      d.direction, d.reconciled, IIF(d.type='nota_credito',-1,1) AS sign, d.iva,
      COALESCE(d.iva_recoverable, IIF(COALESCE(e.iva_credit,1)=1, d.iva, 0)) AS recoverable,
      IIF(COALESCE(original.type,d.type)='factura_compra', 1, 0) AS withheld
    FROM fiscal_documents d
    LEFT JOIN fiscal_documents original ON original.id=d.reference_id
    LEFT JOIN expenses e ON e.id=COALESCE(d.expense_id,original.expense_id)
    WHERE d.date <= ?
  )
    SELECT period,
      SUM(CASE WHEN direction='venta' AND reconciled=1 THEN sign*iva ELSE 0 END) AS debit,
      SUM(CASE WHEN direction='compra' AND reconciled=1 THEN sign*recoverable ELSE 0 END) AS credit,
      SUM(CASE WHEN direction='compra' AND reconciled=1 THEN sign*(iva-recoverable) ELSE 0 END) AS excluded_credit,
      SUM(CASE WHEN direction='compra' AND reconciled=1 AND withheld=1 THEN sign*iva ELSE 0 END) AS withheld,
      SUM(1-reconciled) AS pending
    FROM documents GROUP BY period`, last + '-31');
  const docs = new Map(rows.map((row) => [row.period, row]));
  const adjustments = new Map(all("SELECT kind,reference,amount FROM fiscal_movements WHERE kind IN ('utm','iva_remanente')")
    .map((row) => [row.kind + row.reference, row.amount]));
  const values = new Map();
  let carry = 0;
  for (let period = first; period <= last; period = following(period)) {
    if (period === settings.tax_start_period || (!settings.tax_start_period && period === first)) carry = money(settings.iva_remanente_inicial);
    const { debit = 0, credit = 0, excluded_credit = 0, withheld = 0, pending = 0 } = docs.get(period) || {};
    const confirmed = adjustments.get('iva_remanente' + period);
    const previousUtm = adjustments.get('utm' + period);
    const nextUtm = adjustments.get('utm' + following(period));
    const nominal = carry;
    if (confirmed != null) carry = confirmed;
    else if (carry && previousUtm && nextUtm) carry = money(carry * nextUtm / previousUtm);
    else if (carry) carry = null;
    const balance = carry == null ? null : debit - credit - carry;
    if (period >= periods[0]) values.set(period, { iva_debito: debit, iva_credito: credit, iva_sin_credito: excluded_credit, iva_retenido: withheld,
      remanente_nominal: nominal, remanente_anterior: carry, reajuste_remanente: carry == null || nominal == null ? null : carry - nominal,
      iva_a_pagar: balance == null ? null : Math.max(0, balance),
      remanente_siguiente: balance == null ? null : Math.max(0, -balance), documentos_por_conciliar: pending });
    carry = balance == null ? null : Math.max(0, -balance);
    if (period === last) break;
  }
  return values;
}

function taxMonths(periods, settings) {
  const first = periods[0];
  const last = periods.at(-1);
  const saleMonth = `substr(${localDay('i.created_at', settings.timezone)}, 1, 7)`;
  const months = new Map(periods.map((period) => [period, {
    period, ventas: { boletas: { count: 0, total: 0, net: 0, iva: 0 }, facturas: { count: 0, total: 0, net: 0, iva: 0 }, exento: 0 },
    anuladas: 0, compras: { count: 0, net: 0, ...purchaseTotals({}) }, retencion_honorarios: 0, impuesto_unico: 0,
    resultado: { ingresos_netos: 0, costo_ventas: 0, costo_no_deducible: 0, gastos: 0, sueldos: 0, honorarios: 0, utilidad: 0 },
  }]));
  taxSales(months, saleMonth, first, last, settings.timezone);
  taxOutgoings(months, first, last);

  const iva = ivaByPeriod(periods, settings);
  return [...months.values()].map((m) => finishTaxMonth(m, iva.get(m.period), settings));
}

function taxMonth(period) {
  const settings = getSettings();
  period ??= localToday(settings.timezone).slice(0, 7);
  if (!isMonthPeriod(period)) throw new AppError('Ingresa un período tributario válido (AAAA-MM)');
  return taxMonths([period], settings)[0];
}

const percent = (value) => String(value).replace('.', ',') + '%';
const REGIME_NOTES = {
  '14D3': (year) => `Pro Pyme General: tasa legal de ${percent(fiscal.legalIdpcRate('14D3', year))} para el año comercial ${year} (Leyes 21.755 y 21.850).`,
  '14D8': () => 'En Pro Pyme Transparente la renta se atribuye a los dueños y tributa en su Global Complementario o Impuesto Adicional. Los PPM se imputan en la declaración de los dueños.',
  '14A': (year) => `Régimen General: tasa legal de ${percent(fiscal.legalIdpcRate('14A', year))} para el año comercial ${year} (Ley 21.850).`,
};

// PPM are credited against the annual tax updated by the factor SII publishes for the month each one was paid.
function updatedPpm(year) {
  const missing = new Set();
  let total = 0;
  for (const payment of ledger.ppmPayments(year)) {
    const factor = fiscal.ppmFactor(year, payment.date);
    if (factor == null) missing.add(payment.date.slice(0, 7));
    else total += money(payment.amount * factor);
  }
  return { amount: missing.size ? null : money(total), missing: [...missing].sort() };
}

function taxYear(value) {
  const settings = getSettings();
  value ??= localToday(settings.timezone).slice(0, 4);
  const year = Number(value);
  const prefix = String(year).padStart(4, '0');
  if (!Number.isInteger(year) || year < 1 || year > 9999 || (typeof value !== 'number' && value !== prefix)) {
    throw new AppError('Ingresa un año válido (AAAA)');
  }
  const periods = Array.from({ length: 12 }, (_, i) => `${prefix}-${String(i + 1).padStart(2, '0')}`);
  const meses = taxMonths(periods, settings);
  const totals = { ingresos_netos: 0, costo_ventas: 0, costo_no_deducible: 0, gastos: 0, sueldos: 0, honorarios: 0 };
  for (const m of meses) {
    for (const field of Object.keys(totals)) totals[field] += m.resultado[field];
  }
  const config = fiscal.incomeParameters(prefix + '-12');
  const regime = config.regime;
  const rent = meses.every((m) => m.renta.base !== null) ? meses.reduce((sum, m) => sum + m.renta.base, 0) : null;
  const idpc = regime === '14D8' ? 0 : rent == null || config.idpc_rate == null ? null : money(Math.max(0, rent) * config.idpc_rate / 100);
  const ppm = meses.reduce((sum, m) => sum + (m.ppm ?? 0), 0);
  const paid = meses.reduce((sum, m) => sum + m.ppm_pagado, 0);
  const updated = updatedPpm(prefix);
  const pending = [];
  if (updated.missing.length) pending.push(`Registra el factor de actualización de PPM de ${updated.missing.join(', ')} publicado por el SII.`);
  if (config.idpc_rate != null && config.idpc_rate !== fiscal.legalIdpcRate(regime, prefix)) pending.push('La tasa de IDPC registrada difiere de la tasa legal del año. Revisa el respaldo.');
  return {
    year, regime, meses, ...totals, renta_liquida_estimada: rent,
    idpc_rate: config.idpc_rate, idpc, ppm_acumulado: meses.some((m) => m.ppm == null) ? null : ppm, ppm_pagado: paid,
    ppm_actualizado: updated.amount,
    saldo_estimado: regime === '14D3' && idpc !== null && updated.amount !== null ? idpc - updated.amount : null,
    pendientes: pending,
    nota_regimen: REGIME_NOTES[regime]?.(prefix) || 'Confirma los antecedentes del año comercial.', disclaimer: DISCLAIMER,
  };
}

module.exports = {
  EXPENSE_DOC_TYPES, listExpenses, getExpense, saveExpense, deleteExpense, saveInventoryPurchase, purchaseSummary,
  listHonorarios, saveHonorario, deleteHonorario,
  listPayroll, savePayroll, deletePayroll, previewPayroll,
  taxMonth, taxYear,
};
