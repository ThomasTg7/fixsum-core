const { all, get, run, tx } = require('./db');
const { addIva, splitGross, payrollEmployerCost, isMonthPeriod, DISCLAIMER } = require('./chile');
const { cleanRut, isValidRut } = require('./rut');
const { AppError, audit, getSettings, money, lim, localDay, localToday, prorateSaleDiscount } = require('./services');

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

function validatePayrollPeriod(period) {
  if (!isMonthPeriod(period)) throw new AppError('Ingresa un mes válido (AAAA-MM)');
}

const readPayroll = (row) => ({ ...row, breakdown: JSON.parse(row.breakdown) });

function listPayroll({ period = '' } = {}) {
  if (period) validatePayrollPeriod(period);
  return all("SELECT * FROM payroll WHERE (? = '' OR period = ?) ORDER BY period DESC, id DESC", period, period).map(readPayroll);
}

function getPayroll(id) {
  const row = Number.isSafeInteger(id) && get('SELECT * FROM payroll WHERE id = ?', id);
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

function calculatePayroll(inputs) {
  const rates = getSettings().payroll_rates;
  const breakdown = payrollEmployerCost(inputs, rates);
  if (!Object.values(breakdown).every(Number.isSafeInteger)) throw new AppError('El cálculo excede los montos válidos');
  return { ...breakdown, rates };
}

function previewPayroll(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AppError('Ingresa los datos del sueldo');
  if (data.mode === 'simple') return { employer_cost: amount(data.employer_cost, 'costo empresa') };
  if (data.mode != null && data.mode !== 'avanzado') throw new AppError('Selecciona el modo simple o avanzado');
  return calculatePayroll(payrollInputs(data));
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
      const unchanged = existing?.mode === mode && Object.keys(inputs).every((key) => inputs[key] === existing[key]);
      breakdown = unchanged ? existing.breakdown : calculatePayroll(inputs);
      cost = breakdown.employer_cost;
    } else {
      cost = amount(data.employer_cost ?? (existing?.mode === 'simple' ? existing.employer_cost : undefined), 'costo empresa');
    }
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
    getPayroll(id);
    run('DELETE FROM payroll WHERE id = ?', id);
    audit(actor?.name, 'payroll.delete', { id });
    return { ok: true };
  });
}

function firstTaxPeriod(saleMonth) {
  const sale = get(`SELECT MIN(${saleMonth}) AS period FROM invoices i WHERE status <> 'void'`).period;
  const expense = get('SELECT substr(MIN(date), 1, 7) AS period FROM expenses').period;
  return [sale, expense].filter(Boolean).sort()[0];
}

function priorIvaCarry(start, until, saleMonth, initial) {
  if (start >= until) return start === until ? initial : 0;
  const history = all(`SELECT period, SUM(debit) AS debit, SUM(credit) AS credit FROM (
    SELECT ${saleMonth} AS period, i.tax AS debit, 0 AS credit FROM invoices i WHERE i.status <> 'void'
    UNION ALL
    SELECT substr(date, 1, 7) AS period, 0 AS debit, iva AS credit FROM expenses
      WHERE iva_credit = 1 AND date >= ? AND date < ?
  ) WHERE period >= ? AND period < ? GROUP BY period ORDER BY period`,
  start + '-01', until + '-01', start, until);
  // Months without either debit or credit carry over the balance unchanged.
  return history.reduce((carry, m) => Math.max(0, carry + money(m.credit) - money(m.debit)), initial);
}

function taxSales(months, saleMonth, first, last) {
  const sales = all(`SELECT ${saleMonth} AS period, i.doc_type, i.status, i.total, i.tax, i.discount,
      COALESCE(SUM(l.qty * l.unit_cost), 0) AS cost, COALESCE(SUM(l.qty * l.unit_price), 0) AS gross,
      COALESCE(SUM(CASE WHEN l.taxable THEN l.qty * l.unit_price ELSE 0 END), 0) AS taxable
    FROM invoices i LEFT JOIN invoice_lines l ON l.invoice_id = i.id AND i.status <> 'void'
    WHERE ${saleMonth} BETWEEN ? AND ? GROUP BY i.id`, first, last);
  for (const sale of sales) {
    const m = months.get(sale.period);
    if (sale.status === 'void') { m.anuladas++; continue; }
    const group = sale.doc_type === 'factura' ? m.ventas.facturas : m.ventas.boletas;
    group.count++;
    group.total += sale.total;
    group.net += sale.total - sale.tax;
    group.iva += sale.tax;
    const bases = prorateSaleDiscount(sale.gross, sale.taxable, sale.discount);
    m.ventas.exento += bases.total - bases.taxableGross;
    m.resultado.costo_ventas += sale.cost;
  }
}

function taxOutgoings(months, first, last) {
  const from = first + '-01';
  const to = last + '-31';
  const expenses = all(`SELECT substr(date, 1, 7) AS period, COUNT(CASE WHEN iva_credit = 1 THEN 1 END) AS count,
      SUM(CASE WHEN iva_credit = 1 THEN net ELSE 0 END) AS net,
      SUM(CASE WHEN iva_credit = 1 THEN iva ELSE 0 END) AS iva,
      SUM(CASE WHEN deductible = 1 AND is_inventory = 0 THEN CASE WHEN iva_credit = 1 THEN net ELSE total END ELSE 0 END) AS gastos
    FROM expenses WHERE date BETWEEN ? AND ? GROUP BY period`, from, to);
  for (const e of expenses) {
    const m = months.get(e.period);
    m.compras = { count: e.count, net: money(e.net), iva: money(e.iva) };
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

function finishTaxMonth(m, carry, ppmRate) {
  const { ventas, resultado } = m;
  const sales = [ventas.boletas, ventas.facturas];
  const debit = money(sales.reduce((sum, sale) => sum + sale.iva, 0));
  const income = money(sales.reduce((sum, sale) => sum + sale.net, 0));
  for (const sale of sales) {
    sale.total = money(sale.total);
    sale.net = money(sale.net);
    sale.iva = money(sale.iva);
  }
  const credit = m.compras.iva;
  const balance = debit - credit - carry;
  const ivaDue = Math.max(0, balance);
  const ppm = money(income * ppmRate / 100);
  resultado.ingresos_netos = income;
  resultado.costo_ventas = money(resultado.costo_ventas);
  resultado.utilidad = income - resultado.costo_ventas - resultado.gastos - resultado.sueldos - resultado.honorarios;
  return {
    ...m, iva_debito: debit, iva_credito: credit, remanente_anterior: carry,
    iva_a_pagar: ivaDue, remanente_siguiente: Math.max(0, -balance),
    ppm_base: income, ppm_rate: ppmRate, ppm,
    total_f29: ivaDue + ppm + m.retencion_honorarios + m.impuesto_unico, disclaimer: DISCLAIMER,
  };
}

function taxMonths(periods, settings) {
  const first = periods[0];
  const last = periods.at(-1);
  const saleMonth = `substr(${localDay('i.created_at', settings.timezone)}, 1, 7)`;
  const months = new Map(periods.map((period) => [period, {
    period, ventas: { boletas: { count: 0, total: 0, net: 0, iva: 0 }, facturas: { count: 0, total: 0, net: 0, iva: 0 }, exento: 0 },
    anuladas: 0, compras: { count: 0, net: 0, iva: 0 }, retencion_honorarios: 0, impuesto_unico: 0,
    resultado: { ingresos_netos: 0, costo_ventas: 0, gastos: 0, sueldos: 0, honorarios: 0, utilidad: 0 },
  }]));
  taxSales(months, saleMonth, first, last);
  taxOutgoings(months, first, last);

  const start = settings.tax_start_period || firstTaxPeriod(saleMonth) || first;
  const initial = money(settings.iva_remanente_inicial);
  let carry = priorIvaCarry(start, first, saleMonth, initial);
  return [...months.values()].map((m) => {
    if (m.period === start) carry = initial;
    const result = finishTaxMonth(m, carry, settings.ppm_rate);
    if (m.period >= start) carry = result.remanente_siguiente;
    return result;
  });
}

function taxMonth(period) {
  const settings = getSettings();
  period ??= localToday(settings.timezone).slice(0, 7);
  if (!isMonthPeriod(period)) throw new AppError('Ingresa un período tributario válido (AAAA-MM)');
  return taxMonths([period], settings)[0];
}

const REGIME_NOTES = {
  '14D3': 'Tasa Pro Pyme 12,5% transitoria (2025–2027), sujeta a requisitos. Confírmala para el año que declaras.',
  '14D8': 'En Pro Pyme Transparente la renta se atribuye a los dueños y tributa en su Global Complementario o Impuesto Adicional. Los PPM se imputan en la declaración de los dueños.',
  '14A': 'Régimen General, tasa 27%.',
};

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
  const totals = { ingresos_netos: 0, costo_ventas: 0, gastos: 0, sueldos: 0, honorarios: 0 };
  let ppm = 0;
  let rent = 0;
  for (const m of meses) {
    for (const field of Object.keys(totals)) totals[field] += m.resultado[field];
    ppm += m.ppm;
    rent += m.resultado.utilidad;
  }
  const regime = settings.tax_regime;
  const idpcRate = regime === '14D8' ? 0 : settings.idpc_rate;
  const idpc = money(Math.max(0, rent) * idpcRate / 100);
  return {
    year, regime, meses, ...totals, renta_liquida_estimada: rent,
    idpc_rate: idpcRate, idpc, ppm_acumulado: ppm, saldo_estimado: idpc - ppm,
    nota_regimen: REGIME_NOTES[regime], disclaimer: DISCLAIMER,
  };
}

module.exports = {
  EXPENSE_DOC_TYPES, listExpenses, getExpense, saveExpense, deleteExpense,
  listHonorarios, saveHonorario, deleteHonorario,
  listPayroll, savePayroll, deletePayroll, previewPayroll,
  taxMonth, taxYear,
};
