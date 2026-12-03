'use strict';

const EXPENSE_DOCUMENTS = {
  factura: 'Factura afecta a IVA', factura_exenta: 'Factura exenta', factura_compra_sin_iva: 'Factura de compra sin IVA',
  boleta: 'Boleta', sin_documento: 'Sin respaldo tributario', otro: 'Otro documento',
};
const PURCHASE_GROUPS = { with_credit: 'Con IVA crédito', without_credit: 'Documentadas sin IVA crédito', undocumented: 'Sin respaldo tributario' };
const purchaseGroup = (row) => row.doc_type === 'sin_documento' ? 'undocumented' : row.iva_credit ? 'with_credit' : 'without_credit';
const purchaseSummaryRows = (totals) => Object.entries(PURCHASE_GROUPS).map(([key, title]) => [title, totals[key] || 0]);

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
    sum[purchaseGroup(e)] += e.total;
    return sum;
  }, { net: 0, iva: 0, total: 0, credit: 0, with_credit: 0, without_credit: 0, undocumented: 0 });
  const buttons = '<button class="btn" id="export-gastos">Exportar CSV</button><button class="btn primary" id="new-gasto">+ Registrar gasto</button>';
  el.innerHTML = pageTop('Gastos', buttons) + nav + `<div class="grid g3 expense-groups">${purchaseSummaryRows(totals).map(([title, value]) => `<div class="card stat"><div class="l">${title}</div><div class="n">${money(value)}</div></div>`).join('')}</div><div class="card">
    ${financeMonthInput(month)}
    <div class="expense-filter">${field('Ver gastos por respaldo', sel('purchase_group', [['', 'Todos'], ...Object.entries(PURCHASE_GROUPS)], ''))}</div>
    ${rows.length ? `<div class="table-wrap"><table class="expense-table" style="margin-top:10px">
      <thead><tr><th>Fecha</th><th>Categoría</th><th>Proveedor</th><th>Documento</th><th class="right">Neto</th><th class="right">IVA</th><th class="right">Total</th><th>IVA crédito</th><th>Acciones</th></tr></thead>
      <tbody>${rows.map((e) => `<tr data-expense-group="${purchaseGroup(e)}"><td>${d(e.date)}</td><td>${esc(e.category)}${e.description ? `<div class="small muted">${esc(e.description)}</div>` : ''}</td>
        <td>${esc(e.supplier_name || '—')}${e.inventory_item_id ? `<div class="small"><a href="#/inventory/${e.inventory_item_id}">Ver ítem</a></div>` : e.po_id ? `<div class="small"><a href="#/purchase-orders/${e.po_id}">Ver OC</a></div>` : ''}</td>
        <td>${esc(EXPENSE_DOCUMENTS[e.doc_type])}${e.folio ? ` · ${esc(e.folio)}` : ''}</td>
        <td class="right">${money(e.net)}</td><td class="right">${money(e.iva)}</td><td class="right">${money(e.total)}</td><td>${e.iva_credit ? 'Sí' : 'No'}</td>
        <td><div class="small muted">Gasto #${e.id}</div><div class="row"><button class="btn sm" data-edit-expense="${e.id}">${e.inventory_qty != null ? 'Editar respaldo' : 'Editar'}</button>${e.inventory_qty == null ? `<button class="btn sm danger" data-delete-expense="${e.id}">Eliminar</button>` : ''}</div></td></tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="4" scope="row">Totales del mes</th><td class="right">${money(totals.net)}</td><td class="right">${money(totals.iva)}</td><td class="right">${money(totals.total)}</td><td>${money(totals.credit)}</td><td></td></tr></tfoot>
      </table></div>` : '<div class="empty">Aún no hay gastos este mes.</div>'}
    </div>`;
  const reload = () => pageGastos(el);
  bindFinanceMonth(el, 'gastos');
  $('[name=purchase_group]', el).onchange = (event) => {
    const group = event.target.value;
    $$('[data-expense-group]', el).forEach((row) => { row.hidden = !!group && row.dataset.expenseGroup !== group; });
  };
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
  if (expense?.inventory_qty != null) {
    const m = modal(`<h2>Editar respaldo de la compra</h2><p class="balance-note">${esc(EXPENSE_DOCUMENTS[expense.doc_type])} · ${money(expense.total)}</p><form>
      ${financeField('Fecha', inp('date', expense.date, 'type="date" required'))}${financeField('Proveedor', inp('supplier_name', expense.supplier_name))}
      ${financeField('RUT del proveedor', inp('supplier_rut', formatRut(expense.supplier_rut)))}${financeField('Folio', inp('folio', expense.folio))}
      ${financeField('Descripción', inp('description', expense.description))}<button class="btn primary">Guardar respaldo</button></form>`);
    $('form', m).onsubmit = act(async (e) => { await PUT('/expenses/' + expense.id, form(e.target)); closeModal(); toast('Respaldo guardado'); await reload(); });
    return;
  }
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
      <label class="check"><input type="checkbox" name="iva_credit" ${expense?.iva_credit ? 'checked' : ''}> Usar IVA crédito con respaldo</label>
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
    const net = numberValue(f.elements.net) || 0;
    const saved = expense?.doc_type === 'factura' && net === expense.net;
    const iva = numberValue(f.elements.iva) ?? (saved ? expense.iva : ivaFromNet(net));
    $('#expense-iva-preview', f).textContent = 'IVA del gasto: ' + money(iva) + ' · Total: ' + money(net + iva);
  };
  const toggleAmounts = () => {
    const factura = f.elements.doc_type.value === 'factura';
    invoice.hidden = invoice.disabled = !factura;
    other.hidden = other.disabled = factura;
    f.elements.deductible.disabled = f.elements.doc_type.value === 'sin_documento';
    if (f.elements.deductible.disabled) f.elements.deductible.checked = false;
    if (factura) previewIva();
  };
  f.elements.doc_type.onchange = () => {
    const selected = f.elements.doc_type.value;
    f.elements.deductible.checked = expense?.doc_type === selected ? !!expense.deductible : selected !== 'sin_documento';
    f.elements.iva_credit.checked = expense?.doc_type === selected && !!expense.iva_credit;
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
        <td>${esc(h.folio || '-')}</td><td class="right">${money(h.gross)}</td><td class="right">${h.retention_mode === 'emisor' ? `<span class="small muted">PPM del prestador ${money(h.provider_ppm)}</span>` : `${money(h.retention)} <span class="small muted">(${esc(h.retention_rate.toLocaleString('es-CL'))}%)</span>`}</td>
        <td class="right">${money(h.net_paid)}<div class="small muted">${paidLabel(h.paid, h.net_paid)} · N.º ${h.id}</div></td><td><div class="row"><button class="btn sm" data-edit-honorario="${h.id}">Editar</button>
        <button class="btn sm danger" data-delete-honorario="${h.id}">Eliminar</button></div></td></tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="3" scope="row">Totales del mes</th><td class="right">${money(totals.gross)}</td><td class="right">${money(totals.retention)}</td><td class="right">${money(totals.net)}</td><td></td></tr></tfoot>
    </table></div>` : '<div class="empty">Aún no hay honorarios este mes.</div>'}
  </div>`;
  const reload = () => pageGastos(el);
  bindFinanceMonth(el, 'honorarios');
  $('#new-honorario', el).onclick = () => editHonorario(null, month, reload);
  $('#export-honorarios', el).onclick = () => downloadFinanceCsv(`honorarios-${month}.csv`, [
    ['fecha', 'prestador', 'rut', 'folio', 'descripción', 'bruto', 'modalidad', 'tasa', 'retención_receptor', 'ppm_prestador', 'pago_al_prestador'],
    ...rows.map((h) => [h.date, h.provider_name, formatRut(h.provider_rut), h.folio, h.description, h.gross, h.retention_mode, h.retention_rate, h.retention, h.provider_ppm, h.net_paid]),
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
      ${financeField('Quién entera la retención', sel('retention_mode', [['receptor', 'Retiene el taller'], ['emisor', 'PPM a cargo del prestador']], h?.retention_mode || 'receptor'))}
      ${financeField('Tasa excepcional (%)', inp('retention_rate', '', 'type="number" min="0" max="100" step="any"'))}
      ${financeField('Respaldo de la excepción', inp('retention_reason', h?.retention_reason))}
    </div>
    ${financeField('Descripción', inp('description', h?.description))}
    <p id="honorario-preview" aria-live="polite"></p>
    <p class="small muted">Valores referenciales: confírmalos con tu contador</p>
    <div class="row"><button class="btn primary">Guardar</button><button class="btn" type="button" data-action="close-modal">Cancelar</button></div>
  </form>`);
  const f = $('#honorario-form', m);
  let version = 0;
  const preview = async () => {
    const current = ++version;
    const date = f.elements.date.value;
    const mode = f.elements.retention_mode.value;
    if (!date) return;
    const gross = numberValue(f.elements.gross) || 0;
    try {
      const rate = numberValue(f.elements.retention_rate) ?? (date === h?.date && mode === h?.retention_mode ? h.retention_rate : (await GET('/honorarios/rate?' + new URLSearchParams({ date }))).rate);
      if (current !== version || !f.isConnected) return;
      const retention = Math.round(gross * rate / 100);
      $('#honorario-preview', f).textContent = rate == null ? 'Ingresa una tasa respaldada para este año.' : mode === 'emisor'
        ? `PPM del prestador: ${money(retention)} · Pago del taller: ${money(gross)}`
        : `Retención del taller: ${money(retention)} · Líquido: ${money(gross - retention)}`;
    } catch (error) { if (current === version && f.isConnected) $('#honorario-preview', f).textContent = error.message; }
  };
  f.elements.gross.oninput = f.elements.retention_rate.oninput = preview;
  f.elements.date.onchange = f.elements.retention_mode.onchange = preview;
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
        <td class="right">${money(row.employer_cost)}<div class="small muted">${paidLabel(row.paid, row.employer_cost)} · N.º ${row.id}</div></td><td class="right">${money(row.impuesto_unico)}</td>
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
      ${p.rates?.fapp_sis_cev_pct ? `<tr><th scope="row">Aporte a pensión (incluye ${esc(p.rates.fapp_sis_cev_pct.toLocaleString('es-CL'))}% para SIS y CEV)</th><td class="right">${money(p.aporte_empleador)}</td></tr>` : `<tr><th scope="row">SIS</th><td class="right">${money(p.sis)}</td></tr>
      <tr><th scope="row">Aporte a pensión</th><td class="right">${money(p.aporte_empleador)}</td></tr>`}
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
    const payload = { mode: 'avanzado', period: f.elements.period.value, gross_salary, non_taxable: non_taxable ?? 0, contract_type };
    if (!gross_salary) { output.textContent = 'Ingresa el sueldo imponible para ver los aportes.'; return; }
    if (row?.mode === 'avanzado' && ['period', 'gross_salary', 'non_taxable', 'contract_type'].every((key) => row[key] === payload[key])) {
      draw(row.breakdown);
      return;
    }
    output.innerHTML = '<span class="loading-inline"><i class="spinner" aria-hidden="true"></i>Calculando aportes…</span>';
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
  f.elements.contract_type.onchange = f.elements.period.onchange = updatePreview;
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

const PPM_MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre']
  .map((name, i) => [String(i + 1).padStart(2, '0'), name[0].toUpperCase() + name.slice(1)]);
// Payments are registered in Impuestos → Conciliación with the record number shown here.
const paidLabel = (paid, total) => !paid ? 'Sin pagos registrados' : paid >= total ? 'Pagado' : `Pagado ${money(paid)}`;
const TAX_REGIMES = {
  '14D3': 'Pro Pyme General (14 D N°3)',
  '14D8': 'Pro Pyme Transparente (14 D N°8)',
  '14A': 'General (14 A)',
};

function pageTaxSettings(el) {
  el.innerHTML = `<form class="card" id="select-fiscal-period"><h2>Parámetros por período</h2>
    ${financeField('Año tributario comercial o mes previsional', inp('period', today().slice(0, 4), 'required placeholder="2026 o 2026-07"'))}
    <button class="btn">Consultar período</button></form><div id="fiscal-period"></div>`;
  const chooser = $('#select-fiscal-period', el);
  chooser.onsubmit = act(async () => {
    const period = chooser.elements.period.value.trim();
    if (!/^[1-9]\d{3}(-(0[1-9]|1[0-2]))?$/.test(period)) throw new Error('Ingresa el año (AAAA) o el mes (AAAA-MM)');
    const path = `/fiscal-parameters/${period}`;
    const target = $('#fiscal-period', el);
    const { parameters: p } = await GET(path);
    const numeric = (name, label, attrs = '') => financeField(label, inp(name, p?.[name], `type="number" step="any" min="0" ${attrs}`));
    target.innerHTML = `<form class="card" id="save-fiscal-period"><h2>${esc(period)}</h2>
      <p>${p ? 'Parámetros respaldados por el taller.' : 'Este período está pendiente de confirmar.'}</p>
      <div class="grid g2">${period.length === 4 ? `
        ${financeField('Régimen', sel('regime', [['', 'Selecciona'], ...Object.entries(TAX_REGIMES)], p?.regime || ''))}
        ${financeField('Tramo de PPM', sel('ppm_bracket', [['', 'Pendiente'], ['inicio', 'Inicio de actividades'], ['hasta_50000', 'Hasta 50.000 UF'], ['sobre_50000', 'Más de 50.000 UF']], p?.ppm_bracket || ''))}
        ${numeric('ppm_rate', 'Tasa especial de PPM (%)', 'max="100"')}${numeric('idpc_rate', 'Tasa especial de IDPC (%)', 'max="100"')}
        <p class="small muted" style="grid-column:1/-1">Deja vacías las tasas especiales para usar la tasa legal del año. Pro Pyme General: 12,5% de 2025 a 2027, 15% en 2028 y 23% desde 2029. Régimen General: 27% en 2026, 25,5% en 2027, 24% en 2028 y 23% desde 2029.</p>
        <fieldset style="grid-column:1/-1"><legend>Factores de actualización de PPM (SII)</legend>
          <p class="small muted">Copia de la tabla del SII el factor de cada mes en que pagaste PPM. Los pagos de diciembre no se actualizan.</p>
          <div class="grid g4">${PPM_MONTHS.map(([m, name]) => financeField(name, inp('ppm_factor_' + m, p?.ppm_factors?.[m] ?? '', 'type="number" step="0.001" min="0.5" max="2" placeholder="1,000"'))).join('')}</div>
        </fieldset>` : `
        ${financeField('Valor de la UF', inp('uf_value', p?.uf_value ?? '', 'required inputmode="decimal" data-decimal placeholder="40.845,32"'))}${numeric('tope_imponible_uf', 'Tope imponible (UF)', 'required')}
        ${numeric('tope_cesantia_uf', 'Tope de cesantía (UF)', 'required')}${numeric('mutual_adicional', 'Mutual adicional (%)', 'max="100"')}
        ${numeric('sis', 'SIS respaldado cuando corresponde (%)', 'max="100"')}`}
        ${financeField('Fuente o respaldo', inp('source', p?.source, 'required'))}</div>
      <button class="btn primary">Confirmar parámetros</button></form>`;
    $('#save-fiscal-period', target).onsubmit = act(async (e) => {
      const values = form(e.target);
      if (period.length === 4) {
        values.ppm_factors = {};
        for (const [m] of PPM_MONTHS) {
          values.ppm_factors[m] = values['ppm_factor_' + m];
          Reflect.deleteProperty(values, 'ppm_factor_' + m);
        }
      } else if (!Number.isFinite(values.uf_value)) throw new Error('Ingresa la UF con sus decimales, por ejemplo 40.845,32');
      await PUT(path, values);
      toast('Parámetros guardados');
    });
  });
}

const impuestosUrl = (period, year) => '#/impuestos?' + new URLSearchParams({ period, year: String(year).padStart(4, '0') });
const taxMonthLabel = new Intl.DateTimeFormat('es-CL', { month: 'long', timeZone: 'UTC' });
const taxValue = (amount) => amount == null ? 'Pendiente' : money(amount);

function taxAmounts(rows) {
  return `<table class="totals"><tbody>${rows.map(([label, amount, emphasis]) => `
    <tr ${emphasis ? 'class="grand"' : ''}><th scope="row">${esc(label)}</th><td class="right">${taxValue(amount)}</td></tr>`).join('')}</tbody></table>`;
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
    ['IVA débito total', month.iva_debito],
    ['IVA crédito', month.iva_credito],
    ['IVA de compras sin crédito (informativo)', month.iva_sin_credito],
    ['IVA retenido en facturas de compra', month.iva_retenido],
    ['Remanente anterior', month.remanente_anterior],
    ['Reajuste del remanente', month.reajuste_remanente],
    ['IVA a pagar', month.iva_a_pagar],
    ['Remanente siguiente', month.remanente_siguiente],
    ['Pago Provisional Mensual (PPM) estimado', month.ppm],
    ['Pago Provisional Mensual (PPM) registrado', month.ppm_pagado],
    ['Retención de boletas de honorarios', month.retencion_honorarios],
    ['Impuesto Único de Segunda Categoría retenido', month.impuesto_unico],
  ];
  const transparent = annual.regime === '14D8';
  const income = [
    ['Base de renta anual estimada', annual.renta_liquida_estimada],
    ...(!transparent ? [['Impuesto de Primera Categoría (IDPC) estimado', annual.idpc]] : []),
    ['Pagos Provisionales Mensuales (PPM) estimados del año', annual.ppm_acumulado],
    ['Pagos Provisionales Mensuales (PPM) pagados y registrados', annual.ppm_pagado],
    ['PPM actualizados para imputar al impuesto anual', annual.ppm_actualizado],
    ...(annual.regime === '14D3' ? [['Saldo de renta anual estimado', annual.saldo_estimado, true]] : []),
  ];

  el.innerHTML = pageTop('Impuestos') + `<div class="grid">
    <aside class="card tax-disclaimer" aria-label="Alcance de la estimación"><strong>${esc(month.disclaimer)}</strong></aside>
    <div class="row"><label for="tax-month">Mes</label><input id="tax-month" type="month" value="${esc(month.period)}"></div>
    <section class="card"><h2>Conciliación tributaria</h2><ul>${month.pendientes.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      <p>${month.ventas_sin_conciliar} ventas internas y ${month.compras_sin_conciliar} gastos con crédito pendiente de respaldar.</p>
      <button class="btn" id="open-ledger">Ver documentos y movimientos</button></section>
    ${month.anuladas > 0 ? '<div class="card" role="status">Si anulaste una venta con documento tributario electrónico, revisa su nota de crédito en el SII.</div>' : ''}
    <div class="grid g2">
      <section class="card" id="f29-estimado"><h2>Impuestos mensuales (F29)</h2>${taxAmounts(f29)}
        <p class="small muted">Consulta el total del Formulario 29 en el SII.</p>
      </section>
      <section class="card"><h2>Base de renta del mes</h2>${taxAmounts([['Ingresos percibidos', month.renta.percibidos], ['Egresos pagados', month.renta.pagados], ['Ajustes respaldados', month.renta.ajuste], ['Base estimada', month.renta.base]])}</section>
    </div>
    <section class="card" id="renta-anual">
      <div class="row" style="justify-content:space-between"><h2>Renta anual estimada</h2><button class="btn" id="export-impuestos">Exportar CSV</button></div>
      <form class="row" id="tax-year-form"><label for="tax-year">Año comercial</label>
        <input id="tax-year" type="number" min="1" max="9999" step="1" value="${esc(annual.year)}" required><button class="btn">Ver año</button>
      </form>
      <div class="table-wrap"><table style="margin-top:10px">
        <thead><tr><th>Mes</th><th class="right">IVA crédito</th><th class="right">IVA a pagar</th>
          <th class="right">PPM estimado</th><th class="right">PPM registrado</th><th class="right">Retención de honorarios</th><th class="right">Impuesto Único de Segunda Categoría</th></tr></thead>
        <tbody>${annual.meses.map((m) => `<tr><th scope="row"><a href="${esc(impuestosUrl(m.period, annual.year))}" ${m.period === month.period ? 'aria-current="true"' : ''}>
          ${esc(taxMonthLabel.format(new Date(m.period + '-01T00:00:00Z')))}</a></th>
          <td class="right">${taxValue(m.iva_credito)}</td><td class="right">${taxValue(m.iva_a_pagar)}</td>
          <td class="right">${taxValue(m.ppm)}</td><td class="right">${taxValue(m.ppm_pagado)}</td>
          <td class="right">${taxValue(m.retencion_honorarios)}</td><td class="right">${taxValue(m.impuesto_unico)}</td></tr>`).join('')}</tbody>
      </table></div>
      <div class="hr"></div><h3>${esc(TAX_REGIMES[annual.regime] || 'Régimen tributario por confirmar')}</h3>${taxAmounts(income)}
      ${annual.pendientes?.length ? `<ul>${annual.pendientes.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      <p class="small muted">${esc(annual.nota_regimen)}</p>
      <p class="small muted">Los PPM son anticipos del impuesto a la renta. El monto pagado muestra lo que registraste en Fixsum. Cuando falten antecedentes, la estimación aparecerá como pendiente.</p>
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
  $('#open-ledger', el).onclick = act(() => taxLedgerModal(month.period, () => pageImpuestos(el)));
}

function exportTaxYear(annual) {
  const fields = [
    ['ventas_netas', (m) => m.resultado.ingresos_netos], ['iva_débito', (m) => m.iva_debito], ['iva_crédito', (m) => m.iva_credito],
    ['iva_compras_sin_crédito', (m) => m.iva_sin_credito],
    ['compras_con_iva_crédito', (m) => m.compras.with_credit], ['compras_documentadas_sin_crédito', (m) => m.compras.without_credit],
    ['compras_sin_respaldo', (m) => m.compras.undocumented], ['costo_no_deducible', (m) => m.resultado.costo_no_deducible],
    ['iva_a_pagar', (m) => m.iva_a_pagar], ['ppm', (m) => m.ppm],
    ['retención_honorarios', (m) => m.retencion_honorarios], ['impuesto_único', (m) => m.impuesto_unico],
    ['ppm_pagado', (m) => m.ppm_pagado], ['utilidad_comercial', (m) => m.resultado.utilidad],
    ['cobros_caja', (m) => m.caja.received], ['pagos_caja', (m) => m.caja.paid], ['renta_simulada', (m) => m.renta.base],
    ['ventas_sin_conciliar', (m) => m.ventas_sin_conciliar], ['compras_sin_conciliar', (m) => m.compras_sin_conciliar],
  ];
  const totals = fields.map(([, value]) => annual.meses.some((m) => value(m) == null) ? '' : annual.meses.reduce((sum, m) => sum + value(m), 0));
  downloadFinanceCsv(`impuestos-${String(annual.year).padStart(4, '0')}.csv`, [
    ['período', ...fields.map(([label]) => label), 'idpc_simulado', 'saldo_renta_simulado', 'pendientes'],
    ...annual.meses.map((m) => [m.period, ...fields.map(([, value]) => value(m)), '', '', m.pendientes.join(' / ')]),
    ['Total anual', ...totals, annual.idpc, annual.saldo_estimado],
  ]);
}

async function taxLedgerModal(period, reload) {
  const { movements, documents, closings } = await GET(`/tax/ledger/${period}`);
  const panel = modal(`<h2>Conciliación ${esc(period)}</h2><h3>Movimientos</h3><form id="fiscal-movement" class="grid g2">
    ${financeField('Tipo', sel('kind', [['pago_proveedor', 'Pago a proveedor'], ['devolucion_venta', 'Devolución de venta'], ['ppm_pagado', 'PPM pagado'], ['pago_honorario', 'Pago de honorario'], ['pago_sueldo', 'Pago de sueldo'], ['iva_remanente', 'Remanente reajustado confirmado'], ['utm', 'UTM vigente'], ['ajuste_base', 'Ajuste de base respaldado']]))}
    ${financeField('Fecha', inp('date', financeInitialDate(period), 'type="date" required'))}${financeField('Monto', inp('amount', '', 'type="number" step="1" required'))}
    ${financeField('Mes del F29 (solo PPM pagado)', inp('tax_period', '', 'type="month"'))}
    ${financeField('ID del gasto (pago a proveedor)', inp('expense_id', '', 'type="number" min="1"'))}
    <div data-fee-link hidden>${financeField('N.º del honorario', inp('honorario_id', '', 'type="number" min="1"'))}</div>
    <div data-salary-link hidden>${financeField('N.º del sueldo', inp('payroll_id', '', 'type="number" min="1"'))}</div>${financeField('ID de la venta (devolución)', inp('invoice_id', '', 'type="number" min="1"'))}
    <div id="refund-method" hidden>${financeField('Medio de devolución', sel('payment_method', [['', 'Selecciona un medio'], ...PAY_METHODS, ['unknown', 'Sin medio registrado']]))}</div>
    ${financeField('Referencia del respaldo', inp('reference', '', 'required'))}<button class="btn primary">Registrar movimiento</button></form>
    <ul>${movements.map((m) => `<li>#${m.id} · ${esc(m.date)} · ${esc(m.kind.replaceAll('_', ' '))} · ${money(m.amount)}${m.honorario_id ? ` · honorario N.º ${esc(m.honorario_id)}` : ''}${m.payroll_id ? ` · sueldo N.º ${esc(m.payroll_id)}` : ''}${m.kind === 'devolucion_venta' ? ` · ${m.payment_method ? esc(label('pay', m.payment_method)) : 'Sin medio registrado'} · <a href="#/invoices/${esc(m.invoice_id)}">Ver venta</a>` : ''}</li>`).join('')}</ul>
    <h3>Documentos externos</h3><form id="fiscal-document" class="grid g2">
    ${financeField('Operación', sel('direction', [['venta', 'Venta'], ['compra', 'Compra']]))}
    ${financeField('Documento', sel('type', [['boleta', 'Boleta'], ['factura', 'Factura'], ['boleta_exenta', 'Boleta exenta'], ['factura_exenta', 'Factura exenta'], ['factura_compra', 'Factura de compra (la emite el taller)'], ['nota_credito', 'Nota de crédito'], ['nota_debito', 'Nota de débito']]))}
    ${financeField('Fecha del documento', inp('date', financeInitialDate(period), 'type="date" required'))}${financeField('RUT del emisor', inp('issuer_rut', S.store_rut, 'required'))}
    ${financeField('Folio', inp('folio', '', 'required inputmode="numeric"'))}${financeField('IVA del documento', inp('iva', 0, 'type="number" step="1" min="0" required'))}
    ${financeField('ID del documento original (notas)', inp('reference_id', '', 'type="number" min="1"'))}
    <div data-seller>${financeField('RUT del vendedor (factura de compra)', inp('counterparty_rut', ''))}</div>
    <div data-purchase-only>${financeField('Mes en que usas el crédito', inp('credit_period', '', 'type="month"'))}</div>
    <div data-purchase-only>${financeField('IVA recuperable (uso común o sin derecho)', inp('iva_recoverable', '', 'type="number" step="1" min="0" placeholder="Todo el IVA"'))}</div>
    ${financeField('ID de la venta interna', inp('invoice_id', '', 'type="number" min="1"'))}${financeField('ID del gasto interno', inp('expense_id', '', 'type="number" min="1"'))}
    <label><input type="checkbox" name="reconciled"> Conciliado con el RCV</label><button class="btn primary">Registrar documento</button></form>
    <ul>${documents.map((d) => `<li>#${d.id} · ${esc(d.date)} · ${esc(d.type.replaceAll('_', ' '))} · folio ${esc(d.folio)} · ${d.reconciled ? 'Conciliado' : `<button class="btn sm" data-reconcile="${d.id}">Confirmar conciliación</button>`}</li>`).join('')}</ul>
    <h3>Revisiones guardadas</h3><form id="close-fiscal">${financeField('Respaldo de la revisión', inp('source', '', 'required'))}<button class="btn">Guardar revisión de este mes</button></form>
    ${closings.map((c) => `<details><summary>#${c.id} · ${dt(c.closed_at)} · ${esc(c.source)}</summary>${taxAmounts([['Resultado comercial', c.summary.utilidad_comercial], ['Cobros', c.summary.cobros], ['Pagos', c.summary.pagos], ['Base de renta', c.summary.base_renta], ['IVA débito', c.summary.iva_debito], ['IVA crédito', c.summary.iva_credito], ['PPM pagado', c.summary.ppm_pagado]])}</details>`).join('')}`, { wide: true });
  const refresh = async () => { await reload(); await taxLedgerModal(period, reload); };
  const movement = $('#fiscal-movement', panel);
  const refundMethod = movement.elements.payment_method;
  const toggleRefund = () => {
    const refund = movement.elements.kind.value === 'devolucion_venta';
    for (const [selector, kind, name] of [['[data-fee-link]', 'pago_honorario', 'honorario_id'], ['[data-salary-link]', 'pago_sueldo', 'payroll_id']]) {
      const linked = movement.elements.kind.value === kind;
      $(selector, panel).hidden = !linked;
      movement.elements[name].disabled = !linked;
      movement.elements[name].required = linked;
    }
    $('#refund-method', panel).hidden = refundMethod.disabled = !refund;
    refundMethod.required = refund;
  };
  movement.elements.kind.onchange = toggleRefund;
  toggleRefund();
  movement.onsubmit = act(async (e) => {
    const data = form(e.target);
    if (refundMethod.disabled || data.payment_method === 'unknown') delete data.payment_method;
    for (const name of ['honorario_id', 'payroll_id']) if (movement.elements[name].disabled || data[name] == null) Reflect.deleteProperty(data, name);
    await POST('/tax/movements', data);
    await refresh();
  });
  const documentForm = $('#fiscal-document', panel);
  const show = (box, visible) => {
    box.hidden = !visible;
    box.querySelectorAll('input').forEach((input) => { input.disabled = !visible; });
  };
  const togglePurchase = () => {
    const purchase = documentForm.elements.direction.value === 'compra';
    $$('[data-purchase-only]', documentForm).forEach((box) => show(box, purchase));
    show($('[data-seller]', documentForm), purchase && documentForm.elements.type.value === 'factura_compra');
  };
  documentForm.elements.direction.onchange = documentForm.elements.type.onchange = togglePurchase;
  togglePurchase();
  documentForm.onsubmit = act(async (e) => {
    const data = form(e.target);
    const payload = Object.fromEntries(Object.entries(data).filter(([key, value]) =>
      !['counterparty_rut', 'credit_period', 'iva_recoverable'].includes(key) || (value !== '' && value != null && !e.target.elements[key].disabled)));
    await POST('/tax/documents', payload);
    await refresh();
  });
  $('#close-fiscal', panel).onsubmit = act(async (e) => { await POST(`/tax/ledger/${period}`, form(e.target)); await refresh(); });
  $$('[data-reconcile]', panel).forEach((button) => button.onclick = act(async () => {
    await POST('/tax/documents', { ...documents.find((d) => d.id === Number(button.dataset.reconcile)), reconciled: true });
    await refresh();
  }));
}
