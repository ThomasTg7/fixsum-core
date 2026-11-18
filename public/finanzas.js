'use strict';

const EXPENSE_DOCUMENTS = {
  factura: 'Factura', factura_exenta: 'Factura exenta', boleta: 'Boleta', sin_documento: 'Sin documento', otro: 'Otro',
};

const gastosUrl = (tab, month) => '#/gastos?' + new URLSearchParams({ tab, month });
const financeField = (label, control) => `<label class="field">${esc(label)}${control}</label>`;
const financeInitialDate = (month) => today().startsWith(month) ? today() : month + '-01';

function financeMonthRange(month) {
  const end = new Date(month + '-01T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { from: month + '-01', to: end.toISOString().slice(0, 10) };
}

function financeMonthInput(month) {
  return `<div class="row"><label for="gastos-month">Mes</label><input id="gastos-month" type="month" value="${esc(month)}"></div>`;
}

function bindFinanceMonth(el, tab) {
  $('#gastos-month', el).onchange = (e) => { if (e.target.value) location.hash = gastosUrl(tab, e.target.value); };
}

async function monthExpenses(month) {
  const range = financeMonthRange(month);
  const limit = 5000;
  const rows = [];
  let page;
  do {
    const query = new URLSearchParams({ ...range, limit, offset: rows.length });
    page = await GET('/expenses?' + query);
    rows.push(...page);
  } while (page.length === limit);
  return rows;
}

async function pageGastos(el) {
  const hash = location.hash;
  const query = new URLSearchParams(hash.split('?')[1]);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(query.get('month')) ? query.get('month') : today().slice(0, 7);
  const tabs = { gastos: 'Gastos', honorarios: 'Honorarios', sueldos: 'Sueldos' };
  const tab = Object.hasOwn(tabs, query.get('tab')) ? query.get('tab') : 'gastos';
  if (!isRole('admin')) delete tabs.sueldos;
  const nav = `<nav class="tabs" aria-label="Finanzas">${Object.entries(tabs).map(([key, title]) => `
    <a href="${esc(gastosUrl(key, month))}" ${key === tab ? 'class="on" aria-current="page"' : ''}>${title}</a>`).join('')}</nav>`;
  if (tab === 'honorarios') return pageHonorarios(el, month, nav, hash);
  if (tab === 'sueldos') {
    if (isRole('admin')) return pagePayroll(el, month, nav, hash);
    el.innerHTML = pageTop('Sin acceso') + nav + '<div class="card empty">Esta pestaña requiere el rol Administrador.</div>';
    return;
  }

  const rows = await monthExpenses(month);
  if (location.hash !== hash) return;
  const totals = rows.reduce((sum, e) => {
    sum.net += e.net;
    sum.iva += e.iva;
    sum.total += e.total;
    if (e.iva_credit) sum.credit += e.iva;
    return sum;
  }, { net: 0, iva: 0, total: 0, credit: 0 });
  const buttons = '<button class="btn" id="export-gastos">Exportar CSV</button><button class="btn primary" id="new-gasto">+ Registrar gasto</button>';
  el.innerHTML = pageTop('Gastos', buttons) + nav + `<div class="card">
    ${financeMonthInput(month)}
    ${rows.length ? `<div class="table-wrap"><table style="margin-top:10px">
      <thead><tr><th>Fecha</th><th>Categoría</th><th>Proveedor</th><th>Documento</th><th class="right">Neto</th><th class="right">IVA</th><th class="right">Total</th><th>IVA crédito</th><th>Acciones</th></tr></thead>
      <tbody>${rows.map((e) => `<tr><td>${d(e.date)}</td><td>${esc(e.category)}${e.description ? `<div class="small muted">${esc(e.description)}</div>` : ''}</td>
        <td>${esc(e.supplier_name || '—')}${e.po_id ? `<div class="small"><a href="#/purchase-orders/${e.po_id}">Ver OC</a></div>` : ''}</td>
        <td>${esc(EXPENSE_DOCUMENTS[e.doc_type])}${e.folio ? ` · ${esc(e.folio)}` : ''}</td>
        <td class="right">${money(e.net)}</td><td class="right">${money(e.iva)}</td><td class="right">${money(e.total)}</td><td>${e.iva_credit ? 'Sí' : 'No'}</td>
        <td><div class="row"><button class="btn sm" data-edit-expense="${e.id}">Editar</button><button class="btn sm danger" data-delete-expense="${e.id}">Eliminar</button></div></td></tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="4" scope="row">Totales del mes</th><td class="right">${money(totals.net)}</td><td class="right">${money(totals.iva)}</td><td class="right">${money(totals.total)}</td><td>${money(totals.credit)}</td><td></td></tr></tfoot>
      </table></div>` : '<div class="empty">Aún no hay gastos este mes.</div>'}
    </div>`;
  const reload = () => pageGastos(el);
  bindFinanceMonth(el, 'gastos');
  $('#new-gasto', el).onclick = () => editExpense(null, month, reload);
  $('#export-gastos', el).onclick = () => exportExpenses(rows, month);
  $$('[data-edit-expense]', el).forEach((b) => {
    b.onclick = () => editExpense(rows.find((e) => e.id === Number(b.dataset.editExpense)), month, reload);
  });
  $$('[data-delete-expense]', el).forEach((b) => {
    b.onclick = act(async () => {
      if (!confirm('¿Eliminar este gasto?')) return;
      await DEL('/expenses/' + b.dataset.deleteExpense);
      toast('Gasto eliminado');
      await reload();
    });
  });
}

function editExpense(expense, month, reload) {
  const type = expense?.doc_type ?? 'factura';
  const labeled = financeField;
  const m = modal(`<h2>${expense ? 'Editar gasto' : 'Registrar gasto'}</h2><form id="expense-form">
    <div class="grid g2">
      ${labeled('Fecha', inp('date', expense?.date ?? financeInitialDate(month), 'type="date" required autofocus'))}
      ${labeled('Categoría', inp('category', expense?.category, 'list="expense-categories" placeholder="Otros"'))}
      ${labeled('Proveedor', inp('supplier_name', expense?.supplier_name))}
      ${labeled('RUT del proveedor', inp('supplier_rut', formatRut(expense?.supplier_rut), 'placeholder="12.345.678-5"'))}
      ${labeled('Tipo de documento', sel('doc_type', Object.entries(EXPENSE_DOCUMENTS), type))}
      ${labeled('Folio', inp('folio', expense?.folio, expense?.po_id ? 'required' : ''))}
    </div>
    <datalist id="expense-categories">${S.expense_categories.map((category) => `<option value="${esc(category)}">`).join('')}</datalist>
    ${labeled('Descripción', inp('description', expense?.description))}
    ${labeled('Medio de pago', sel('payment_method', [['', 'Sin registrar'], ...PAY_METHODS], expense?.payment_method))}
    <fieldset id="expense-invoice" hidden disabled><legend>Montos de la factura</legend>
      <div class="grid g2">
        ${labeled('Neto', inp('net', expense?.net, 'type="number" min="1" step="1" required'))}
        ${labeled('IVA manual (opcional)', inp('iva', '', 'type="number" min="0" step="1"'))}
      </div>
      <p class="small muted" id="expense-iva-preview" aria-live="polite"></p>
      <label class="check"><input type="checkbox" name="iva_credit" ${(expense?.iva_credit ?? 1) ? 'checked' : ''}> Usar IVA crédito</label>
    </fieldset>
    <fieldset id="expense-other" hidden disabled><legend>Monto del gasto</legend>
      ${labeled('Total', inp('total', expense?.total, 'type="number" min="1" step="1" required'))}
    </fieldset>
    <div class="row" style="margin:10px 0"><label class="check"><input type="checkbox" name="deductible" ${(expense?.deductible ?? 1) ? 'checked' : ''}> Gasto deducible</label></div>
    <div class="row"><button class="btn primary">Guardar</button><button type="button" class="btn" data-action="close-modal">Cancelar</button></div>
  </form>`);
  const f = $('#expense-form', m);
  const invoice = $('#expense-invoice', f);
  const other = $('#expense-other', f);
  const previewIva = () => {
    const net = Number(f.elements.net.value);
    const saved = expense?.doc_type === 'factura' && net === expense.net;
    const iva = f.elements.iva.value === '' ? (saved ? expense.iva : ivaFromNet(net)) : Number(f.elements.iva.value);
    $('#expense-iva-preview', f).textContent = 'IVA del gasto: ' + money(iva) + ' · Total: ' + money(net + iva);
  };
  const toggleAmounts = () => {
    const factura = f.elements.doc_type.value === 'factura';
    invoice.hidden = invoice.disabled = !factura;
    other.hidden = other.disabled = factura;
    if (factura) previewIva();
  };
  f.elements.doc_type.onchange = () => {
    const selected = f.elements.doc_type.value;
    f.elements.deductible.checked = expense?.doc_type === selected ? !!expense.deductible : selected !== 'sin_documento';
    f.elements.iva_credit.checked = expense?.doc_type === selected ? !!expense.iva_credit : selected === 'factura';
    toggleAmounts();
  };
  f.elements.net.oninput = f.elements.iva.oninput = previewIva;
  toggleAmounts();
  f.onsubmit = act(async () => {
    const data = form(f);
    if (data.doc_type === 'factura') {
      delete data.total;
      if (expense?.doc_type === 'factura' && data.net === expense.net) delete data.net;
    } else {
      delete data.net;
      delete data.iva;
      delete data.iva_credit;
    }
    if (expense) await PUT('/expenses/' + expense.id, data);
    else await POST('/expenses', data);
    closeModal();
    toast('Gasto guardado');
    await reload();
  });
}

function exportExpenses(rows, month) {
  const columns = ['fecha', 'categoría', 'descripción', 'proveedor', 'rut_proveedor', 'documento', 'folio', 'neto', 'iva', 'total', 'iva_crédito', 'deducible', 'oc'];
  const records = rows.map((e) => [e.date, e.category, e.description, e.supplier_name, formatRut(e.supplier_rut),
    EXPENSE_DOCUMENTS[e.doc_type], e.folio, e.net, e.iva, e.total, e.iva_credit ? 'Sí' : 'No', e.deductible ? 'Sí' : 'No', e.po_id]);
  downloadFinanceCsv(`gastos-${month}.csv`, [columns, ...records]);
}

function downloadFinanceCsv(filename, rows) {
  const escape = (value) => {
    let text = String(value ?? '');
    // Spreadsheet apps may execute formulas even in quoted CSV cells.
    if (typeof value === 'string' && /^[\s]*[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const csv = rows.map((r) => r.map(escape).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function pageHonorarios(el, month, nav, hash) {
  const rows = await GET('/honorarios?' + new URLSearchParams(financeMonthRange(month)));
  if (location.hash !== hash) return;
  const totals = rows.reduce((sum, row) => ({
    gross: sum.gross + row.gross, retention: sum.retention + row.retention, net: sum.net + row.net_paid,
  }), { gross: 0, retention: 0, net: 0 });
  const buttons = '<button class="btn" id="export-honorarios">Exportar CSV</button><button class="btn primary" id="new-honorario">+ Registrar honorario</button>';
  el.innerHTML = pageTop('Gastos', buttons) + nav + `<div class="card">${financeMonthInput(month)}
    ${rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Fecha</th><th>Prestador</th><th>Folio</th><th class="right">Bruto</th><th class="right">Retención</th><th class="right">Líquido</th><th>Acciones</th></tr></thead>
      <tbody>${rows.map((h) => `<tr><td>${d(h.date)}</td><td>${esc(h.provider_name)}${h.description ? `<div class="small muted">${esc(h.description)}</div>` : ''}</td>
        <td>${esc(h.folio || '—')}</td><td class="right">${money(h.gross)}</td><td class="right">${money(h.retention)} <span class="small muted">(${esc(h.retention_rate.toLocaleString('es-CL'))}%)</span></td>
        <td class="right">${money(h.net_paid)}</td><td><div class="row"><button class="btn sm" data-edit-honorario="${h.id}">Editar</button>
        <button class="btn sm danger" data-delete-honorario="${h.id}">Eliminar</button></div></td></tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="3" scope="row">Totales del mes</th><td class="right">${money(totals.gross)}</td><td class="right">${money(totals.retention)}</td><td class="right">${money(totals.net)}</td><td></td></tr></tfoot>
    </table></div>` : '<div class="empty">Aún no hay honorarios este mes.</div>'}
  </div>`;
  const reload = () => pageGastos(el);
  bindFinanceMonth(el, 'honorarios');
  $('#new-honorario', el).onclick = () => editHonorario(null, month, reload);
  $('#export-honorarios', el).onclick = () => downloadFinanceCsv(`honorarios-${month}.csv`, [
    ['fecha', 'prestador', 'rut', 'folio', 'descripción', 'bruto', 'tasa_retención', 'retención', 'líquido'],
    ...rows.map((h) => [h.date, h.provider_name, formatRut(h.provider_rut), h.folio, h.description, h.gross, h.retention_rate, h.retention, h.net_paid]),
  ]);
  $$('[data-edit-honorario]', el).forEach((b) => {
    b.onclick = () => editHonorario(rows.find((h) => h.id === Number(b.dataset.editHonorario)), month, reload);
  });
  $$('[data-delete-honorario]', el).forEach((b) => {
    b.onclick = act(async () => {
      if (!confirm('¿Eliminar este honorario?')) return;
      await DEL('/honorarios/' + b.dataset.deleteHonorario);
      toast('Honorario eliminado');
      await reload();
    });
  });
}

function editHonorario(h, month, reload) {
  const m = modal(`<h2>${h ? 'Editar honorario' : 'Registrar honorario'}</h2><form id="honorario-form">
    <div class="grid g2">
      ${financeField('Fecha', inp('date', h?.date ?? financeInitialDate(month), 'type="date" required'))}
      ${financeField('Nombre del prestador', inp('provider_name', h?.provider_name, 'required autofocus'))}
      ${financeField('RUT del prestador', inp('provider_rut', formatRut(h?.provider_rut), 'placeholder="12.345.678-5"'))}
      ${financeField('Folio', inp('folio', h?.folio))}
      ${financeField('Monto bruto', inp('gross', h?.gross, 'type="number" min="1" step="1" required'))}
      ${financeField('Retención (%)', inp('retention_rate', h?.retention_rate ?? S.honorarios_retention_rate, 'type="number" min="0" step="any" required'))}
    </div>
    ${financeField('Descripción', inp('description', h?.description))}
    <p id="honorario-preview" aria-live="polite"></p>
    <p class="small muted">Valores referenciales: confírmalos con tu contador</p>
    <div class="row"><button class="btn primary">Guardar</button><button class="btn" type="button" data-action="close-modal">Cancelar</button></div>
  </form>`);
  const f = $('#honorario-form', m);
  const preview = () => {
    const gross = Math.round(Number(f.elements.gross.value) || 0);
    const retention = Math.round(gross * Number(f.elements.retention_rate.value) / 100);
    $('#honorario-preview', f).textContent = `Retención: ${money(retention)} · Líquido: ${money(gross - retention)}`;
  };
  f.elements.gross.oninput = f.elements.retention_rate.oninput = preview;
  preview();
  f.onsubmit = act(async () => {
    if (h) await PUT('/honorarios/' + h.id, form(f));
    else await POST('/honorarios', form(f));
    closeModal();
    toast('Honorario guardado');
    await reload();
  });
}

const PAYROLL_MODES = { simple: 'Simple', avanzado: 'Avanzado' };
const PAYROLL_CONTRACTS = { indefinido: 'Indefinido', plazo_fijo: 'Plazo fijo' };
const PAYROLL_FIELDS = {
  uf_value: 'Valor de la UF (CLP)',
  tope_imponible_uf: 'Tope imponible AFP (UF)',
  tope_cesantia_uf: 'Tope de cesantía (UF)',
  cesantia_indefinido: 'Cesantía, contrato indefinido (%)',
  cesantia_plazo_fijo: 'Cesantía, contrato a plazo fijo (%)',
  aporte_empleador_pension: 'Aporte del empleador a pensión (%)',
  sis: 'Seguro de invalidez y sobrevivencia, SIS (%)',
  mutual_basica: 'Mutual, tasa básica (%)',
  mutual_adicional: 'Mutual, tasa adicional (%)',
};

async function pagePayroll(el, month, nav, hash) {
  const rows = await GET('/payroll?' + new URLSearchParams({ period: month }));
  if (location.hash !== hash) return;
  const totalCost = rows.reduce((sum, row) => sum + row.employer_cost, 0);
  const totalTax = rows.reduce((sum, row) => sum + row.impuesto_unico, 0);
  el.innerHTML = pageTop('Gastos', '<button class="btn primary" id="new-payroll">+ Registrar sueldo</button>') + nav + `<div class="card">
    ${financeMonthInput(month)}
    ${rows.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Trabajador</th><th>Modo</th><th class="right">Imponible</th><th class="right">Costo empresa</th><th class="right">Impuesto único</th><th>Acciones</th></tr></thead>
      <tbody>${rows.map((row) => `<tr><td>${esc(row.employee_name)}${row.employee_rut ? `<div class="small muted">${esc(formatRut(row.employee_rut))}</div>` : ''}</td>
        <td>${esc(PAYROLL_MODES[row.mode])}</td><td class="right">${row.mode === 'avanzado' ? money(row.gross_salary) : '—'}</td>
        <td class="right">${money(row.employer_cost)}</td><td class="right">${money(row.impuesto_unico)}</td>
        <td><div class="row"><button class="btn sm" data-edit-payroll="${row.id}">Editar</button>
        <button class="btn sm danger" data-delete-payroll="${row.id}">Eliminar</button></div></td></tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="3" scope="row">Totales del mes</th><td class="right">${money(totalCost)}</td><td class="right">${money(totalTax)}</td><td></td></tr></tfoot>
    </table></div>` : '<div class="empty">Aún no hay sueldos este mes.</div>'}
  </div>`;
  const reload = () => pageGastos(el);
  bindFinanceMonth(el, 'sueldos');
  $('#new-payroll', el).onclick = () => editPayroll(null, month, reload);
  $$('[data-edit-payroll]', el).forEach((b) => {
    b.onclick = () => editPayroll(rows.find((p) => p.id === Number(b.dataset.editPayroll)), month, reload);
  });
  $$('[data-delete-payroll]', el).forEach((b) => {
    b.onclick = act(async () => {
      if (!confirm('¿Eliminar este registro de sueldo?')) return;
      await DEL('/payroll/' + b.dataset.deletePayroll);
      toast('Registro eliminado');
      await reload();
    });
  });
}

function editPayroll(row, month, reload) {
  const m = modal(`<h2>${row ? 'Editar sueldo' : 'Registrar sueldo'}</h2><form id="payroll-form">
    <div class="grid g2">
      ${financeField('Mes', inp('period', row?.period ?? month, 'type="month" required'))}
      ${financeField('Modo', sel('mode', Object.entries(PAYROLL_MODES), row?.mode ?? 'simple'))}
      ${financeField('Nombre del trabajador', inp('employee_name', row?.employee_name, 'required autofocus'))}
      ${financeField('RUT del trabajador', inp('employee_rut', formatRut(row?.employee_rut), 'placeholder="12.345.678-5"'))}
    </div>
    <fieldset id="payroll-simple" hidden disabled><legend>Modo simple</legend>
      ${financeField('Costo empresa', inp('employer_cost', row?.mode === 'simple' ? row.employer_cost : '', 'type="number" min="1" step="1" required'))}
    </fieldset>
    <fieldset id="payroll-advanced" hidden disabled><legend>Aportes del empleador</legend>
      <div class="grid g2">
        ${financeField('Tipo de contrato', sel('contract_type', Object.entries(PAYROLL_CONTRACTS), row?.contract_type ?? 'indefinido'))}
        ${financeField('Sueldo imponible', inp('gross_salary', row?.gross_salary || '', 'type="number" min="1" step="1" required'))}
        ${financeField('Monto no imponible', inp('non_taxable', row?.non_taxable ?? 0, 'type="number" min="0" step="1"'))}
      </div>
      <div id="payroll-preview" aria-live="polite"></div>
      <p class="small muted">Valores referenciales: confírmalos con tu contador</p>
      <p class="small muted">El modo avanzado no genera liquidaciones ni calcula los descuentos de AFP o salud del trabajador.</p>
    </fieldset>
    ${financeField('Impuesto único retenido', inp('impuesto_unico', row?.impuesto_unico ?? 0, 'type="number" min="0" step="1"'))}
    ${financeField('Notas', inp('notes', row?.notes))}
    <div class="row"><button class="btn primary">Guardar</button><button class="btn" type="button" data-action="close-modal">Cancelar</button></div>
  </form>`);
  const f = $('#payroll-form', m);
  const simple = $('#payroll-simple', f);
  const advanced = $('#payroll-advanced', f);
  const output = $('#payroll-preview', f);
  let previewVersion = 0;
  let timer;
  const draw = (p) => {
    output.innerHTML = `<table><tbody>
      <tr><th scope="row">Base AFP</th><td class="right">${money(p.base_afp)}</td></tr>
      <tr><th scope="row">Base de cesantía</th><td class="right">${money(p.base_cesantia)}</td></tr>
      <tr><th scope="row">Cesantía del empleador</th><td class="right">${money(p.cesantia_empleador)}</td></tr>
      <tr><th scope="row">SIS</th><td class="right">${money(p.sis)}</td></tr>
      <tr><th scope="row">Aporte a pensión</th><td class="right">${money(p.aporte_empleador)}</td></tr>
      <tr><th scope="row">Mutual</th><td class="right">${money(p.mutual)}</td></tr>
      <tr><th scope="row">Total aportes</th><td class="right">${money(p.total_aportes)}</td></tr>
      <tr><th scope="row">Costo empresa</th><td class="right"><b>${money(p.employer_cost)}</b></td></tr>
    </tbody></table>`;
  };
  const updatePreview = () => {
    clearTimeout(timer);
    const version = ++previewVersion;
    if (advanced.disabled) return;
    const { gross_salary, non_taxable, contract_type } = form(advanced);
    const payload = { mode: 'avanzado', gross_salary, non_taxable: non_taxable ?? 0, contract_type };
    if (!gross_salary) { output.textContent = 'Ingresa el sueldo imponible para ver los aportes.'; return; }
    if (row?.mode === 'avanzado' && ['gross_salary', 'non_taxable', 'contract_type'].every((key) => row[key] === payload[key])) {
      draw(row.breakdown);
      return;
    }
    output.textContent = 'Calculando aportes…';
    timer = setTimeout(async () => {
      try {
        const breakdown = await POST('/payroll/preview', payload);
        if (version === previewVersion && f.isConnected) draw(breakdown);
      } catch (error) {
        if (version === previewVersion && f.isConnected) output.textContent = error.message;
      }
    }, 150);
  };
  const toggleMode = () => {
    const isAdvanced = f.elements.mode.value === 'avanzado';
    simple.hidden = simple.disabled = isAdvanced;
    advanced.hidden = advanced.disabled = !isAdvanced;
    updatePreview();
  };
  f.elements.mode.onchange = toggleMode;
  f.elements.gross_salary.oninput = f.elements.non_taxable.oninput = updatePreview;
  f.elements.contract_type.onchange = updatePreview;
  toggleMode();
  f.onsubmit = act(async () => {
    const data = form(f);
    if (data.mode === 'simple') {
      delete data.contract_type;
      delete data.gross_salary;
      delete data.non_taxable;
    } else {
      delete data.employer_cost;
      data.non_taxable ??= 0;
    }
    data.impuesto_unico ??= 0;
    if (row) await PUT('/payroll/' + row.id, data);
    else await POST('/payroll', data);
    closeModal();
    toast('Sueldo guardado');
    await reload();
  });
}

const TAX_REGIMES = {
  '14D3': 'Pro Pyme General (14 D N°3)',
  '14D8': 'Pro Pyme Transparente (14 D N°8)',
  '14A': 'General (14 A)',
};

function pageTaxSettings(el) {
  const numeric = (name, value) => inp(name, value, 'type="number" step="any" min="0" required');
  el.innerHTML = `<form class="card" id="tax-settings">
    <h2>Impuestos</h2>
    <div class="grid g2">
      ${financeField('Régimen tributario', sel('tax_regime', Object.entries(TAX_REGIMES), S.tax_regime))}
      ${financeField('Tasa de PPM (%)', numeric('ppm_rate', S.ppm_rate))}
      ${financeField('Tasa de IDPC (%)', numeric('idpc_rate', S.idpc_rate))}
      ${financeField('Remanente inicial de IVA', inp('iva_remanente_inicial', S.iva_remanente_inicial, 'type="number" step="1" min="0" required'))}
      ${financeField('Período tributario inicial (opcional)', inp('tax_start_period', S.tax_start_period, 'type="month"'))}
    </div>
    <h2>Honorarios</h2>
    ${financeField('Retención predeterminada (%)', numeric('honorarios_retention_rate', S.honorarios_retention_rate))}
    <h2>Aportes del empleador</h2>
    <div class="grid g2">${Object.entries(PAYROLL_FIELDS).map(([name, label]) => financeField(label, numeric(name, S.payroll_rates[name]))).join('')}</div>
    <p class="small muted">Valores referenciales: confírmalos con tu contador</p>
    <p class="small muted">Valores revisados el 2026-11-17</p>
    <button class="btn primary">Guardar</button>
  </form>`;
  const f = $('#tax-settings', el);
  f.elements.tax_regime.onchange = () => {
    const rates = S.tax_regime_defaults[f.elements.tax_regime.value];
    f.elements.ppm_rate.value = rates.ppm_rate;
    f.elements.idpc_rate.value = rates.idpc_rate;
  };
  f.onsubmit = act(async (e) => {
    const { tax_regime, ppm_rate, idpc_rate, iva_remanente_inicial, tax_start_period, honorarios_retention_rate, ...payroll_rates } = form(e.target);
    S = await PUT('/settings', { tax_regime, ppm_rate, idpc_rate, iva_remanente_inicial, tax_start_period, honorarios_retention_rate, payroll_rates });
    toast('Guardado');
  });
}

const impuestosUrl = (period, year) => '#/impuestos?' + new URLSearchParams({ period, year: String(year).padStart(4, '0') });
const taxMonthLabel = new Intl.DateTimeFormat('es-CL', { month: 'long', timeZone: 'UTC' });

function taxAmounts(rows) {
  return `<table class="totals"><tbody>${rows.map(([label, amount, emphasis]) => `
    <tr ${emphasis ? 'class="grand"' : ''}><th scope="row">${esc(label)}</th><td class="right">${money(amount)}</td></tr>`).join('')}</tbody></table>`;
}

async function pageImpuestos(el) {
  const hash = location.hash;
  const params = new URLSearchParams(hash.split('?')[1]);
  const period = params.get('period');
  const year = params.get('year');
  const q = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(period) ? '?' + new URLSearchParams({ period }) : '';
  const month = await GET('/tax/month' + q);
  if (location.hash !== hash) return;
  const yearValue = /^(?!0000)\d{4}$/.test(year) ? year : month.period.slice(0, 4);
  const annual = await GET('/tax/year?' + new URLSearchParams({ year: yearValue }));
  if (location.hash !== hash) return;

  const f29 = [
    ['IVA débito de boletas', month.ventas.boletas.iva],
    ['IVA débito de facturas', month.ventas.facturas.iva],
    ['IVA débito total', month.iva_debito],
    ['IVA crédito', month.iva_credito],
    ['Remanente anterior', month.remanente_anterior],
    ['IVA a pagar', month.iva_a_pagar],
    ['Remanente siguiente', month.remanente_siguiente],
    [`PPM (${month.ppm_rate.toLocaleString('es-CL')}%)`, month.ppm],
    ['Retención de honorarios', month.retencion_honorarios],
    ['Impuesto único', month.impuesto_unico],
    ['Total estimado', month.total_f29, true],
  ];
  const { resultado } = month;
  const result = [
    ['Ingresos netos', resultado.ingresos_netos], ['Costo de ventas', resultado.costo_ventas],
    ['Gastos deducibles', resultado.gastos], ['Sueldos', resultado.sueldos], ['Honorarios', resultado.honorarios],
    ['Utilidad', resultado.utilidad, true],
  ];
  const transparent = annual.regime === '14D8';
  let balanceLabel = 'Saldo estimado (F22)';
  if (transparent) balanceLabel = 'PPM imputables a los dueños';
  else if (annual.saldo_estimado < 0) balanceLabel = 'Posible devolución';
  else if (annual.saldo_estimado > 0) balanceLabel = 'A pagar en abril (F22)';
  const income = [
    ['Ingresos netos', annual.ingresos_netos], ['Costo de ventas', annual.costo_ventas],
    ['Gastos deducibles', annual.gastos], ['Sueldos', annual.sueldos], ['Honorarios', annual.honorarios],
    ['Renta líquida estimada', annual.renta_liquida_estimada, true],
    [`IDPC (${annual.idpc_rate.toLocaleString('es-CL')}%)`, annual.idpc], ['PPM acumulado', annual.ppm_acumulado],
    [balanceLabel, Math.abs(annual.saldo_estimado), true],
  ];

  el.innerHTML = pageTop('Impuestos') + `<div class="grid">
    <aside class="card tax-disclaimer" aria-label="Alcance de la estimación"><strong>${esc(month.disclaimer)}</strong></aside>
    <div class="row"><label for="tax-month">Mes</label><input id="tax-month" type="month" value="${esc(month.period)}"></div>
    ${month.anuladas > 0 ? '<div class="card" role="status">Si anulaste una factura ya emitida en el SII, debes emitir una nota de crédito electrónica de anulación.</div>' : ''}
    <div class="grid g2">
      <section class="card" id="f29-estimado"><h2>F29 estimado</h2>${taxAmounts(f29)}
        <p class="small muted">El plazo general es el día 12 del mes siguiente. Puede extenderse al día 20 si declaras y pagas por internet y cumples los requisitos del SII. Para declaraciones sin pago por internet, el plazo llega al día 28. Consulta el calendario del SII para el período.</p>
        <p class="small muted">Remanente sin reajuste UTM.</p>
      </section>
      <section class="card" id="resultado-mes"><h2>Resultado del mes</h2>${taxAmounts(result)}</section>
    </div>
    <section class="card" id="renta-anual">
      <div class="row" style="justify-content:space-between"><h2>Renta anual estimada</h2><button class="btn" id="export-impuestos">Exportar CSV</button></div>
      <form class="row" id="tax-year-form"><label for="tax-year">Año comercial</label>
        <input id="tax-year" type="number" min="1" max="9999" step="1" value="${esc(annual.year)}" required><button class="btn">Ver año</button>
      </form>
      <div class="table-wrap"><table style="margin-top:10px">
        <thead><tr><th>Mes</th><th class="right">Ventas netas</th><th class="right">IVA crédito</th><th class="right">IVA a pagar</th>
          <th class="right">PPM</th><th class="right">Retención de honorarios</th><th class="right">Impuesto único</th>
          <th class="right">Total F29</th><th class="right">Utilidad</th></tr></thead>
        <tbody>${annual.meses.map((m) => `<tr><th scope="row"><a href="${esc(impuestosUrl(m.period, annual.year))}" ${m.period === month.period ? 'aria-current="true"' : ''}>
          ${esc(taxMonthLabel.format(new Date(m.period + '-01T00:00:00Z')))}</a></th>
          <td class="right">${money(m.ppm_base)}</td><td class="right">${money(m.iva_credito)}</td><td class="right">${money(m.iva_a_pagar)}</td>
          <td class="right">${money(m.ppm)}</td><td class="right">${money(m.retencion_honorarios)}</td><td class="right">${money(m.impuesto_unico)}</td>
          <td class="right">${money(m.total_f29)}</td><td class="right">${money(m.resultado.utilidad)}</td></tr>`).join('')}</tbody>
      </table></div>
      <div class="hr"></div><h3>${esc(TAX_REGIMES[annual.regime])}</h3>${taxAmounts(income)}
      <p class="small muted">${esc(annual.nota_regimen)}</p>
    </section>
  </div>`;
  $('#tax-month', el).onchange = (e) => {
    if (e.target.value) location.hash = impuestosUrl(e.target.value, annual.year);
  };
  $('#tax-year-form', el).onsubmit = (e) => {
    e.preventDefault();
    location.hash = impuestosUrl(month.period, Number($('#tax-year', el).value));
  };
  $('#export-impuestos', el).onclick = () => exportTaxYear(annual);
}

function exportTaxYear(annual) {
  const fields = [
    ['ventas_netas', (m) => m.ppm_base], ['iva_débito', (m) => m.iva_debito], ['iva_crédito', (m) => m.iva_credito],
    ['iva_a_pagar', (m) => m.iva_a_pagar], ['ppm', (m) => m.ppm],
    ['retención_honorarios', (m) => m.retencion_honorarios], ['impuesto_único', (m) => m.impuesto_unico],
    ['total_f29', (m) => m.total_f29], ['utilidad', (m) => m.resultado.utilidad],
  ];
  const totals = fields.map(([, value]) => annual.meses.reduce((sum, m) => sum + value(m), 0));
  downloadFinanceCsv(`impuestos-${String(annual.year).padStart(4, '0')}.csv`, [
    ['período', ...fields.map(([label]) => label), 'idpc_anual', 'saldo_renta_anual'],
    ...annual.meses.map((m) => [m.period, ...fields.map(([, value]) => value(m)), '', '']),
    ['Total anual', ...totals, annual.idpc, annual.saldo_estimado],
  ]);
}
