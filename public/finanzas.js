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
  const nav = `<nav class="tabs" aria-label="Finanzas">${Object.entries(tabs).map(([key, title]) => `
    <a href="${esc(gastosUrl(key, month))}" ${key === tab ? 'class="on" aria-current="page"' : ''}>${title}</a>`).join('')}</nav>`;
  if (tab === 'honorarios') return pageHonorarios(el, month, nav, hash);
  if (tab !== 'gastos') {
    el.innerHTML = pageTop('Gastos') + nav + `<div class="card empty">${tabs[tab]} estará disponible más adelante.</div>`;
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
