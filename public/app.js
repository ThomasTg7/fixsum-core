/* OpenRepairPOS web app — plain JavaScript, no build step. Edit and reload. */
'use strict';

// ------------------------------------------------------------------ helpers
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let S = {}; // settings
let ME = null;
const clp = new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', useGrouping: 'always', minimumFractionDigits: 0, maximumFractionDigits: 0,
});
const money = (n) => clp.format(Number(n) || 0);
const ivaFromNet = (net) => Math.round(Math.round(Number(net) || 0) * (Number(S.tax_rate) || 0) / 100);
const DOC_TYPES = { boleta: 'Boleta', factura: 'Factura' };
const formatRut = (rut) => (rut || '').replace(/\B(?=(\d{3})+-)/g, '.');
const defaultSupplier = () => S.supplier_search_enabled ? S.supplier_search_name : '';
const supplierLinkLabel = () => `Buscar en ${esc(S.supplier_search_name || 'proveedor')} ↗`;
const dt = (s) => (s ? new Date(s.includes('T') || s.endsWith('Z') ? s : s.replace(' ', 'T') + 'Z').toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const d = (s) => (s ? new Date(s.length === 10 ? s + 'T12:00' : s.replace(' ', 'T') + (s.includes('T') ? '' : 'Z')).toLocaleDateString('es-CL', { dateStyle: 'medium' }) : '');
// Local calendar date (YYYY-MM-DD) in the browser's time zone, optionally offset by days.
const localDate = (d = new Date(), addDays = 0) => { const x = new Date(d); x.setDate(x.getDate() + addDays); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const today = () => localDate();
const isRole = (r) => ({ tech: 1, manager: 2, admin: 3 }[ME?.role] >= { tech: 1, manager: 2, admin: 3 }[r]);
const LABELS = {
  roles: { tech: 'Técnico', manager: 'Encargado', admin: 'Administrador' },
  pay: { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia', store_credit: 'Saldo a favor', other: 'Otro' },
  inv: { unpaid: 'Impaga', partial: 'Pago parcial', paid: 'Pagada', void: 'Anulada' },
  po: { draft: 'Borrador', ordered: 'Pedida', partial: 'Recibida en parte', received: 'Recibida', cancelled: 'Cancelada' },
  kind: { part: 'Repuesto', product: 'Producto', service: 'Servicio', labor: 'Mano de obra' },
  appt: { booked: 'Agendada', done: 'Realizada', cancelled: 'Cancelada', no_show: 'No asistió' },
  priority: { low: 'Baja', normal: 'Normal', high: 'Alta', urgent: 'Urgente' },
  device: { Phone: 'Celular', Tablet: 'Tablet', Laptop: 'Notebook', Desktop: 'Computador de escritorio', Watch: 'Reloj', Console: 'Consola', Other: 'Otro' },
  commission: { profit: 'utilidad', revenue: 'ingresos sin IVA' },
  stockReason: {
    'Opening stock': 'Stock inicial', 'Stock count': 'Conteo de stock', Adjustment: 'Ajuste',
    'Used in repair': 'Usado en reparación', 'Removed from repair': 'Retirado de la reparación',
    Sale: 'Venta', Void: 'Anulación de venta', 'PO received': 'Recepción de orden de compra',
    Received: 'Recibido', Damaged: 'Dañado', 'Returned to supplier (RMA)': 'Devuelto al proveedor (RMA)', Lost: 'Perdido', Correction: 'Corrección',
  },
};
const label = (group, value) => group && Object.hasOwn(LABELS[group], value) ? LABELS[group][value] : value;

async function api(method, url, body) {
  const r = await fetch('/api' + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith('/login') && !url.startsWith('/setup')) { ME = null; boot(); throw new Error('Sesión cerrada'); }
  if (!r.ok) throw new Error(data.error || `Error en la solicitud (${r.status})`);
  return data;
}
const GET = (u) => api('GET', u);
const POST = (u, b = {}) => api('POST', u, b);
const PUT = (u, b = {}) => api('PUT', u, b);
const DEL = (u) => api('DELETE', u);

function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), err ? 5000 : 2200);
}
function form(el) {
  const o = {};
  for (const i of $$('[name]', el)) {
    if (i.type === 'checkbox') o[i.name] = i.checked;
    else if (i.type === 'number') o[i.name] = i.value === '' ? null : Number(i.value);
    else o[i.name] = i.value;
  }
  return o;
}
// Run an async action from a button/form with error toast.
const act = (fn) => async (e) => {
  e?.preventDefault?.();
  const b = e?.submitter || (e?.currentTarget?.tagName === 'BUTTON' ? e.currentTarget : null);
  if (b) b.disabled = true;
  try { await fn(e); } catch (err) { if (err.message !== 'Sesión cerrada') toast(err.message, true); } finally { if (b) b.disabled = false; }
};
function modal(html, { wide } = {}) {
  const m = $('#modal');
  m.innerHTML = `<div class="card ${wide ? 'wide' : ''}">${html}</div>`;
  m.hidden = false;
  m.onclick = (e) => { if (e.target === m) closeModal(); };
  $('[autofocus]', m)?.focus();
  return m.firstElementChild;
}
const closeModal = () => { $('#modal').hidden = true; $('#modal').innerHTML = ''; };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-action]');
  if (!a) return;
  if (a.dataset.action === 'close-modal') closeModal();
  if (a.dataset.action === 'menu') $('#side')?.classList.toggle('open');
});
const field = (label, input) => `<div class="field"><label>${esc(label)}</label>${input}</div>`;
const inp = (name, value = '', attrs = '') => `<input name="${name}" value="${esc(value)}" ${attrs}>`;
const sel = (name, opts, value) => `<select name="${name}">${opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`; }).join('')}</select>`;
const dur = (min) => { const m = Math.round(min || 0); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
const repairTypeSel = (value = '') => sel('repair_type', [['', '— Selecciona —'], ...(S.repair_types || []).map((x) => [x, x]), ...(value && !(S.repair_types || []).includes(value) ? [[value, value]] : [])], value);
const customInputs = (values = {}) => (S.ticket_custom_fields || []).map((k, i) => field(k, `<input data-custom="${esc(k)}" value="${esc(values[k] || '')}">`)).join('');
const readCustom = (root) => Object.fromEntries($$('[data-custom]', root).map((x) => [x.dataset.custom, x.value.trim()]).filter(([, v]) => v));
const PAY_METHODS = Object.entries(LABELS.pay).filter(([method]) => method !== 'store_credit');
function statusPill(s, group) {
  const map = { 'Listo para retiro': 'ok', Entregado: 'ok', Cancelado: '', 'Esperando repuestos': 'warn', 'Esperando aprobación': 'warn', Nuevo: 'brand', paid: 'ok', partial: 'warn', unpaid: 'bad', void: '', draft: '', ordered: 'warn', received: 'ok', done: 'ok' };
  return `<span class="pill ${Object.hasOwn(map, s) ? map[s] : ''}">${esc(label(group, s))}</span>`;
}
function printHTML(html, cls = '') {
  let p = document.getElementById('print-area');
  if (!p) { p = document.createElement('div'); p.id = 'print-area'; document.body.appendChild(p); }
  p.className = cls; p.innerHTML = html;
  setTimeout(() => window.print(), 50);
}

// ------------------------------------------------------------------ boot & auth
async function boot() {
  const st = await fetch('/api/status').then((r) => r.json());
  if (st.setup_required) return renderSetup(st);
  try { ME = await fetch('/api/me').then((r) => (r.ok ? r.json() : null)); } catch { ME = null; }
  if (!ME) return renderLogin(st.store_name);
  S = await GET('/settings');
  route();
}
function renderSetup(st = {}) {
  $('#app').innerHTML = `<div class="auth"><form class="card" id="f">
    <h1>Te damos la bienvenida a OpenRepairPOS</h1><p class="muted">Crea la cuenta de administrador de tu taller.</p>
    ${field('Nombre del taller', inp('store_name', '', 'required autofocus'))}
    ${field('Tu nombre', inp('name', '', 'required'))}
    ${field('Correo electrónico', inp('email', '', 'type="email" required'))}
    ${field('Contraseña (mínimo 8 caracteres)', inp('password', '', 'type="password" minlength="8" required'))}
    ${st.setup_code_required ? field('Código de configuración (pídeselo a quien instaló el sistema)', inp('setup_code', '', 'required autocomplete="off"')) : ''}
    <label class="check" style="margin-bottom:14px"><input type="checkbox" name="sample_data"> Cargar datos de ejemplo (órdenes de trabajo, repuestos y precios)</label>
    <button class="btn primary" style="width:100%;justify-content:center">Crear mi taller</button>
    <p class="small muted" style="margin-bottom:0">Puedes completar los datos de tu taller y ajustar el IVA en Configuración.</p></form></div>`;
  $('#f').onsubmit = act(async (e) => { await POST('/setup', { ...form(e.target), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }); boot(); });
}
function renderLogin(name) {
  $('#app').innerHTML = `<div class="auth"><form class="card" id="f">
    <h1>${esc(name || 'OpenRepairPOS')}</h1><p class="muted">Inicia sesión para continuar.</p>
    ${field('Correo electrónico', inp('email', '', 'type="email" required autofocus'))}
    ${field('Contraseña', inp('password', '', 'type="password" required'))}
    <button class="btn primary">Iniciar sesión</button></form></div>`;
  $('#f').onsubmit = act(async (e) => { await POST('/login', form(e.target)); boot(); });
}

// ------------------------------------------------------------------ router & layout
const NAV = [
  ['#/', 'Panel', 'tech'], ['#/tickets', 'Órdenes de trabajo', 'tech'], ['#/pos', 'Punto de venta', 'tech'], ['#/customers', 'Clientes', 'tech'],
  ['#/invoices', 'Ventas', 'tech'], ['#/appointments', 'Agenda', 'tech'], ['#/inventory', 'Inventario', 'tech'],
  ['#/prices', 'Lista de precios', 'tech'], ['#/purchase-orders', 'Órdenes de compra', 'manager'], ['#/gastos', 'Gastos', 'manager'], ['#/reports', 'Reportes', 'manager'], ['#/impuestos', 'Impuestos', 'manager'], ['#/settings', 'Configuración', 'admin'],
];
const ROUTES = [
  [/^\/$/, pageDashboard], [/^\/tickets$/, pageTickets], [/^\/tickets\/new$/, pageNewTicket], [/^\/tickets\/(\d+)$/, pageTicket],
  [/^\/customers$/, pageCustomers], [/^\/customers\/(\d+)$/, pageCustomer], [/^\/inventory$/, pageInventory], [/^\/inventory\/(\d+)$/, pageItem],
  [/^\/prices$/, pagePrices], [/^\/pos$/, pagePOS], [/^\/invoices$/, pageInvoices], [/^\/invoices\/(\d+)$/, pageInvoice],
  [/^\/purchase-orders$/, pagePOs], [/^\/purchase-orders\/(\d+)$/, pagePO], [/^\/appointments$/, pageAppointments],
  [/^\/gastos$/, pageGastos], [/^\/reports$/, pageReports], [/^\/impuestos$/, pageImpuestos], [/^\/settings(?:\/(\w+))?$/, pageSettings],
];
window.addEventListener('hashchange', () => ME && route());
function shell() {
  if ($('#main')) return $('#main');
  $('#app').innerHTML = `<div class="shell">
    <aside class="side" id="side"><div class="logo"><i></i>${esc(S.store_name)}</div>
      <nav>${NAV.filter((n) => isRole(n[2])).map(([h, l]) => `<a href="${h}">${l}</a>`).join('')}</nav>
      <div class="foot"><div><b>${esc(ME.name)}</b> · ${esc(label('roles', ME.role))}</div>
        <div class="row" style="margin-top:6px"><button class="btn sm" id="clock">${ME.clocked_in ? 'Marcar salida' : 'Marcar entrada'}</button><a href="#" id="logout">Cerrar sesión</a></div>
        <div style="margin-top:10px"><a href="https://openrepairpos.com" target="_blank" rel="noopener">OpenRepairPOS</a> · Software libre y gratuito</div></div>
    </aside><main id="main"></main></div>`;
  drawTimerBadge();
  $('#logout').onclick = act(async () => { await POST('/logout'); ME = null; boot(); });
  $('#clock').onclick = act(async (e) => { const r = await POST('/clock/' + (ME.clocked_in ? 'out' : 'in')); ME.clocked_in = r.clocked_in; $('#clock').textContent = r.clocked_in ? 'Marcar salida' : 'Marcar entrada'; toast(r.clocked_in ? 'Entrada registrada' : 'Salida registrada'); });
  return $('#main');
}
function refreshLogo() { const l = $('.logo'); if (l) l.innerHTML = `<i></i>${esc(S.store_name)}`; document.title = `${S.store_name} · OpenRepairPOS`; }
function drawTimerBadge() {
  let b = $('#timer-badge');
  if (!b) { b = document.createElement('a'); b.id = 'timer-badge'; b.className = 'pill ok'; b.style.cssText = 'display:block;margin:10px 10px 0;text-align:center'; $('.side nav')?.after(b); }
  const r = ME.running_timer;
  b.hidden = !r;
  if (r) { b.href = '#/tickets/' + r.ticket_id; b.textContent = `⏱ Temporizador en curso · ${r.number}`; }
}
async function route() {
  const path = location.hash.replace(/^#/, '').split('?')[0] || '/';
  const need = [[/^\/settings/, 'admin'], [/^\/(reports|purchase-orders|gastos|impuestos)(\/|$)/, 'manager']].find(([re]) => re.test(path))?.[1];
  const main = shell();
  $('#side').classList.remove('open');
  $$('.side nav a').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === '#' + (path.match(/^\/[\w-]*/)?.[0] || '/')));
  if (need && !isRole(need)) { main.innerHTML = pageTop('Sin acceso') + `<div class="card empty">Esta página requiere el rol ${esc(LABELS.roles[need])}. Pídele acceso al administrador del taller.</div>`; return; }
  for (const [re, fn] of ROUTES) {
    const m = path.match(re);
    if (m) {
      main.innerHTML = '<div class="muted">Cargando…</div>';
      try { await fn(main, ...m.slice(1)); } catch (e) { if (e.message !== 'Sesión cerrada') main.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
      return;
    }
  }
  main.innerHTML = '<div class="card empty">Página no encontrada</div>';
}
const pageTop = (title, actions = '') => `<div class="top"><div class="row"><button class="btn sm menu-btn" data-action="menu" aria-label="Menú">☰</button><h1>${title}</h1></div><div class="actions">${actions}</div></div>`;

// ------------------------------------------------------------------ dashboard
async function pageDashboard(el) {
  const x = await GET('/dashboard');
  el.innerHTML = pageTop('Panel', `<a class="btn primary" href="#/tickets/new">+ Nueva orden de trabajo</a><a class="btn" href="#/pos">Nueva venta</a>`) + `
  <div class="grid g4">
    <div class="card stat"><div class="n">${x.open_tickets}</div><div class="l">Órdenes abiertas</div></div>
    <div class="card stat ${x.overdue ? 'alert' : ''}"><div class="n">${x.overdue}</div><div class="l">Atrasadas</div></div>
    <div class="card stat"><div class="n">${x.ready_for_pickup}</div><div class="l">Listas para retiro</div></div>
    <div class="card stat"><div class="n">${money(x.today_revenue)}</div><div class="l">Ventas de hoy</div></div>
  </div>
  <div class="split" style="margin-top:14px">
    <div class="card"><h2>Reparaciones abiertas</h2>${ticketTable(x.recent)}<div style="margin-top:8px"><a href="#/tickets">Ver todas las órdenes →</a></div></div>
    <div class="grid">
      <div class="card"><h2>Citas de hoy</h2>${x.today_appointments.length ? x.today_appointments.map((a) => `<div class="note"><b>${esc(a.starts_at.slice(11, 16))}</b> ${esc(a.title)}<div class="small muted">${esc(a.customer_name || '')} ${esc(a.customer_phone || '')}</div></div>`).join('') : '<div class="muted">Sin citas agendadas.</div>'}</div>
      <div class="card ${x.low_stock.length && S.supplier_search_enabled && S.supplier_search_url && isRole('manager') ? 'supplier' : ''}"><h2>Stock bajo (${x.low_stock.length})</h2>
        ${x.low_stock.slice(0, 6).map((i) => `<div class="row" style="justify-content:space-between"><span>${esc(i.name)}</span><span class="pill bad">${i.stock} disponibles</span></div>`).join('') || '<div class="muted">Hay stock suficiente.</div>'}
        ${x.low_stock.length && isRole('manager') ? `<div style="margin-top:10px"><a class="btn sm primary" href="#/purchase-orders">Ver lista de reposición</a></div>` : ''}</div>
      <div class="card"><h2>Por estado</h2>${x.by_status.map((s) => `<div class="row" style="justify-content:space-between;margin:4px 0">${statusPill(s.status)}<b>${s.n}</b></div>`).join('') || '<div class="muted">Sin órdenes abiertas.</div>'}</div>
    </div>
  </div>`;
  bindRows(el);
}
function ticketTable(rows) {
  if (!rows.length) return '<div class="empty">Sin órdenes de trabajo.</div>';
  return `<div class="table-wrap"><table><tr><th>OT</th><th>Cliente</th><th>Equipo</th><th>Estado</th><th>Entrega estimada</th><th>Técnico</th></tr>
    ${rows.map((t) => `<tr class="click ${t.overdue ? 'overdue' : ''}" data-href="#/tickets/${t.id}"><td class="mono">${esc(t.number)}</td><td>${esc(t.customer_name)}<div class="small muted">${esc(t.customer_phone)}</div></td>
      <td>${esc([t.brand, t.model].join(' ').trim() || label('device', t.device_type))}<div class="small muted">${esc((t.issue || '').slice(0, 60))}</div></td><td>${statusPill(t.status)}</td>
      <td>${t.overdue ? `<span class="pill bad">${d(t.due_date)}</span>` : d(t.due_date)}</td><td>${esc(t.assigned_name || '')}</td></tr>`).join('')}</table></div>`;
}
const bindRows = (el) => $$('tr[data-href]', el).forEach((tr) => (tr.onclick = () => (location.hash = tr.dataset.href)));

// ------------------------------------------------------------------ tickets
async function pageTickets(el) {
  const view = localStorage.getItem('orp_ticket_view') || 'list';
  const users = await GET('/users');
  el.innerHTML = pageTop('Órdenes de trabajo', `<a class="btn primary" href="#/tickets/new">+ Nueva orden de trabajo</a>`) + `
    <div class="card" style="margin-bottom:14px"><form class="row" id="flt">
      <input class="grow" name="q" placeholder="Busca por número, cliente, teléfono, IMEI o equipo…" autofocus>
      ${sel('status', [['', 'Todos los estados'], ...S.ticket_statuses], '')}
      ${sel('assigned_to', [['', 'Todos los técnicos'], ...users.map((u) => [u.id, u.name])], '')}
      <label class="check"><input type="checkbox" name="open" checked> Solo abiertas</label>
      <span class="row"><button type="button" class="btn sm ${view === 'list' ? 'primary' : ''}" data-v="list">Lista</button><button type="button" class="btn sm ${view === 'kanban' ? 'primary' : ''}" data-v="kanban">Tablero</button></span>
    </form></div><div id="res"></div>`;
  const load = async () => {
    const f = form($('#flt'));
    const qs = new URLSearchParams({ q: f.q, status: f.status, open: f.open ? '1' : '' });
    if (f.assigned_to) qs.set('assigned_to', f.assigned_to);
    const rows = await GET('/tickets?' + qs);
    const v = localStorage.getItem('orp_ticket_view') || 'list';
    $('#res').innerHTML = v === 'kanban' ? kanban(rows) : `<div class="card">${ticketTable(rows)}</div>`;
    bindRows(el);
    if (v === 'kanban') bindKanban(load);
  };
  let t; $('#flt').oninput = () => { clearTimeout(t); t = setTimeout(load, 200); };
  $('#flt').onsubmit = (e) => e.preventDefault();
  $$('[data-v]', el).forEach((b) => (b.onclick = () => { localStorage.setItem('orp_ticket_view', b.dataset.v); $$('[data-v]', el).forEach((x) => x.classList.toggle('primary', x === b)); load(); }));
  load();
}
function kanban(rows) {
  const statuses = S.ticket_statuses.filter((s) => !S.closed_statuses.includes(s) || rows.some((r) => r.status === s));
  return `<div class="kanban">${statuses.map((s) => { const list = rows.filter((r) => r.status === s); return `<div class="lane" data-status="${esc(s)}"><h3><span>${esc(s)}</span><span>${list.length}</span></h3>
    ${list.map((t) => `<div class="kcard ${t.overdue ? 'overdue' : ''}" draggable="true" data-id="${t.id}"><div class="row" style="justify-content:space-between"><a class="mono" href="#/tickets/${t.id}">${esc(t.number)}</a><span class="small muted">${d(t.due_date)}</span></div>
      <div><b>${esc([t.brand, t.model].join(' ').trim())}</b></div><div class="small muted">${esc(t.customer_name)} · ${esc((t.issue || '').slice(0, 40))}</div></div>`).join('')}</div>`; }).join('')}</div>`;
}
function bindKanban(reload) {
  $$('.kcard').forEach((c) => (c.ondragstart = (e) => e.dataTransfer.setData('text', c.dataset.id)));
  $$('.lane').forEach((l) => {
    l.ondragover = (e) => { e.preventDefault(); l.classList.add('drop'); };
    l.ondragleave = () => l.classList.remove('drop');
    l.ondrop = act(async (e) => { e.preventDefault(); l.classList.remove('drop'); await PUT('/tickets/' + e.dataTransfer.getData('text'), { status: l.dataset.status }); toast('Estado actualizado'); reload(); });
  });
}

function customerPicker(container, onPick) {
  container.innerHTML = `<div class="row"><input class="grow" id="cq" placeholder="Busca por nombre, teléfono o RUT…" autocomplete="off"><button type="button" class="btn" id="cnew">+ Nuevo cliente</button></div><div id="cres"></div>`;
  let t;
  $('#cq', container).oninput = (e) => { clearTimeout(t); t = setTimeout(async () => {
    const q = e.target.value.trim(); if (!q) return ($('#cres', container).innerHTML = '');
    const rows = await GET('/customers?q=' + encodeURIComponent(q));
    $('#cres', container).innerHTML = rows.length ? `<table>${rows.slice(0, 8).map((c) => `<tr class="click" data-id="${c.id}"><td>${esc(c.first_name)} ${esc(c.last_name)}</td><td>${esc(c.phone)}</td><td class="muted">${esc(c.email)}</td></tr>`).join('')}</table>` : '<div class="muted small" style="padding:8px">Sin resultados. Puedes crear un cliente.</div>';
    $$('tr[data-id]', container).forEach((tr) => (tr.onclick = () => onPick(rows.find((c) => c.id == tr.dataset.id))));
  }, 200); };
  $('#cnew', container).onclick = () => editCustomer(null, onPick, $('#cq', container).value);
}
function editCustomer(c, done, prefill = '') {
  const isPhone = /^[\d\s()+-]+$/.test(prefill);
  const m = modal(`<h2>${c ? 'Editar cliente' : 'Nuevo cliente'}</h2><form id="cf"><div class="grid g2">
    ${field('Nombre', inp('first_name', c?.first_name || (!isPhone ? prefill.split(' ')[0] : ''), 'required autofocus'))}${field('Apellido', inp('last_name', c?.last_name || (!isPhone ? prefill.split(' ').slice(1).join(' ') : '')))}
    ${field('Teléfono', inp('phone', c?.phone || (isPhone ? prefill : ''), 'type="tel" placeholder="+56 9 1234 5678"'))}${field('Correo electrónico', inp('email', c?.email, 'type="email"'))}
    ${field('Empresa', inp('company', c?.company))}${field('Dirección', inp('address', c?.address))}${field('RUT', inp('rut', formatRut(c?.rut), 'placeholder="12.345.678-5"'))}${field('Giro', inp('giro', c?.giro))}</div>
    ${field('Notas', `<textarea name="notes">${esc(c?.notes)}</textarea>`)}
    <div class="row"><button class="btn primary">Guardar</button><button type="button" class="btn" data-action="close-modal">Cancelar</button></div></form>`);
  $('#cf', m).onsubmit = act(async (e) => { const r = c ? await PUT('/customers/' + c.id, form(e.target)) : await POST('/customers', form(e.target)); closeModal(); done(r); });
}

async function pageNewTicket(el) {
  const [users, prices] = await Promise.all([GET('/users'), GET('/prices')]);
  let customer = null;
  const pre = new URLSearchParams(location.hash.split('?')[1] || '');
  if (pre.get('customer')) customer = await GET('/customers/' + pre.get('customer'));
  el.innerHTML = pageTop('Nueva orden de trabajo') + `<form id="tf"><div class="split"><div class="grid">
    <div class="card"><h2>Cliente</h2><div id="cust"></div></div>
    <div class="card"><h2>Equipo</h2><div class="grid g3">
      ${field('Tipo', sel('device_type', Object.entries(LABELS.device), 'Phone'))}
      ${field('Marca', inp('brand', '', 'list="brands" placeholder="Apple"'))}${field('Modelo', inp('model', '', 'placeholder="iPhone 13"'))}
      ${field('IMEI / Número de serie', inp('serial'))}${field('Clave de desbloqueo o patrón', inp('passcode'))}${field('Prioridad', sel('priority', Object.entries(LABELS.priority), 'normal'))}</div>
      <datalist id="brands">${['Apple', 'Samsung', 'Google', 'Motorola', 'OnePlus', 'LG', 'Huawei', 'Xiaomi', 'Dell', 'HP', 'Lenovo'].map((b) => `<option value="${b}">`).join('')}</datalist>
      ${(S.ticket_custom_fields || []).length ? `<div class="grid g3">${customInputs()}</div>` : ''}
      ${field('Problema informado por el cliente', '<textarea name="issue" required></textarea>')}
      ${prices.length ? field('Seleccionar de la lista de precios', `<select id="pp"><option value="">—</option>${prices.map((p) => `<option value="${p.id}">${esc(p.brand)} ${esc(p.model)} – ${esc(p.repair)} (${money(p.price)})</option>`).join('')}</select>`) : ''}
    </div>
    <div class="card"><h2>Lista de chequeo de recepción</h2><div class="checks">${S.checklist.map((c, i) => `<label class="check"><input type="checkbox" name="chk_${i}"> ${esc(c)}</label>`).join('')}</div></div>
  </div><div class="grid">
    <div class="card"><h2>Reparación</h2>
      ${field('Tipo de reparación', repairTypeSel())}
      ${field('Presupuesto', inp('estimate', '', 'type="number" step="1" min="0"'))}
      <div class="grid g2">${field('Abono recibido', inp('deposit', '', 'type="number" step="1" min="0" placeholder="0"'))}${field('Medio de pago', sel('deposit_method', PAY_METHODS, 'cash'))}</div>
      ${field('Fecha estimada de entrega', inp('due_date', localDate(new Date(), 1), 'type="date"'))}
      ${field('Asignar a', sel('assigned_to', [['', 'Sin asignar'], ...users.filter((u) => u.active).map((u) => [u.id, u.name])], ''))}
      ${field('Garantía (días)', inp('warranty_days', S.default_warranty_days, 'type="number" min="0"'))}
      <button class="btn primary" style="width:100%;justify-content:center">Crear orden de trabajo</button>
    </div></div></div></form>`;
  const showCustomer = (c) => {
    customer = c;
    $('#cust').innerHTML = `<div class="row" style="justify-content:space-between"><div><b>${esc(c.first_name)} ${esc(c.last_name)}</b><div class="muted small">${esc(c.phone)} ${esc(c.email)}</div></div><button type="button" class="btn sm" id="chg">Cambiar</button></div>`;
    $('#chg').onclick = () => customerPicker($('#cust'), showCustomer);
  };
  customer ? showCustomer(customer) : customerPicker($('#cust'), showCustomer);
  if ($('#pp')) $('#pp').onchange = (e) => {
    const p = prices.find((x) => x.id == e.target.value);
    if (!p) { const f = $('#tf'); delete f.dataset.price; delete f.dataset.priceItem; delete f.dataset.priceDesc; return; }
    const f = $('#tf'); f.brand.value = p.brand; f.model.value = p.model; f.estimate.value = p.price; f.warranty_days.value = p.warranty_days;
    const rt = (S.repair_types || []).find((x) => x.toLowerCase() === p.repair.toLowerCase()) || (S.repair_types || []).find((x) => p.repair.toLowerCase().includes(x.toLowerCase().split(' ')[0]));
    if (rt) f.repair_type.value = rt;
    if (!f.issue.value) f.issue.value = p.repair; f.dataset.priceItem = p.item_id || ''; f.dataset.priceDesc = `${p.repair} – ${p.brand} ${p.model}`; f.dataset.price = p.price;
  };
  $('#tf').onsubmit = act(async (e) => {
    if (!customer) throw new Error('Busca o crea un cliente primero');
    const f = form(e.target);
    const pre_checklist = {}; S.checklist.forEach((c, i) => (pre_checklist[c] = !!f['chk_' + i]));
    const items = e.target.dataset.price ? [{ description: e.target.dataset.priceDesc, unit_price: Number(e.target.dataset.price), kind: 'labor' }] : [];
    // If the price-list entry is linked to a part, reserve it; the repair price covers part + labor.
    if (e.target.dataset.priceItem) items[0] = { item_id: Number(e.target.dataset.priceItem), description: e.target.dataset.priceDesc, unit_price: Number(e.target.dataset.price) };
    const t = await POST('/tickets', { customer_id: customer.id, device_type: f.device_type, brand: f.brand, model: f.model, serial: f.serial, passcode: f.passcode, priority: f.priority, issue: f.issue, estimate: f.estimate || 0, due_date: f.due_date, assigned_to: f.assigned_to ? Number(f.assigned_to) : null, warranty_days: f.warranty_days, pre_checklist, items, repair_type: f.repair_type, custom: readCustom(e.target), deposit: f.deposit ? { amount: f.deposit, method: f.deposit_method } : null });
    toast('Orden de trabajo ' + t.number + ' creada');
    location.hash = '#/tickets/' + t.id;
  });
}

async function pageTicket(el, id) {
  const [t, users] = await Promise.all([GET('/tickets/' + id), GET('/users')]);
  const trackUrl = `${S.public_url ? S.public_url.replace(/\/$/, '') : location.origin}/track/${t.tracking_code}`;
  const chk = (obj) => Object.keys(obj).length ? Object.entries(obj).map(([k, v]) => `<span class="pill ${v ? 'ok' : 'bad'}">${v ? '✓' : '✗'} ${esc(k)}</span>`).join(' ') : '<span class="muted">Sin registro</span>';
  el.innerHTML = pageTop(`OT <span class="mono">${esc(t.number)}</span> ${statusPill(t.status)}`, `
      <button class="btn" id="plabel">Imprimir etiqueta</button><button class="btn" id="preceipt">Imprimir comprobante</button>
      ${t.invoice_id ? `<a class="btn primary" href="#/invoices/${t.invoice_id}">Ver venta</a>` : `<button class="btn primary" id="inv">Crear venta</button>`}`) + `
  <div class="split"><div class="grid">
    <div class="card"><div class="row" style="justify-content:space-between;align-items:flex-start"><div>
      <h2>${esc([t.brand, t.model].join(' ').trim() || label('device', t.device_type))}</h2><div class="muted">${esc(label('device', t.device_type))} · IMEI / Número de serie <span class="mono">${esc(t.serial || '—')}</span>${t.passcode ? ` · Clave de desbloqueo <span class="mono">${esc(t.passcode)}</span>` : ''}</div>
      <p>${esc(t.issue)}</p>
      ${t.repair_type ? `<span class="pill brand">${esc(t.repair_type)}</span> ` : ''}${Object.entries(t.custom || {}).map(([k, v]) => `<span class="pill">${esc(k)}: ${esc(v)}</span>`).join(' ')}</div><button class="btn sm" id="edit">Editar</button></div>
      <h3>Chequeo antes de reparar</h3><div>${chk(t.pre_checklist)}</div>
      <h3 style="margin-top:10px">Chequeo después de reparar</h3><div>${chk(t.post_checklist)} <button class="btn sm" id="post">Registrar</button></div>
    </div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Repuestos y mano de obra</h2><div class="row"><button class="btn sm" id="addpart">+ Repuesto</button><button class="btn sm" id="addlabor">+ Mano de obra</button></div></div>
      ${t.items.length ? `<table><tr><th>Descripción</th><th class="right">Cantidad</th><th class="right">Precio</th><th></th></tr>${t.items.map((i) => `<tr><td>${esc(i.description)} <span class="pill">${esc(label('kind', i.kind))}</span></td><td class="right">${i.qty}</td><td class="right">${money(i.qty * i.unit_price)}</td><td class="right">${t.invoice_id ? '' : `<button class="btn sm danger" data-rm="${i.id}">✕</button>`}</td></tr>`).join('')}
        <tr><td colspan="2"><b>Total</b></td><td class="right"><b>${money(t.items_total)}</b></td><td></td></tr></table>` : `<div class="muted">Sin repuestos ni mano de obra. Presupuesto: ${money(t.estimate)}</div>`}
    </div>
    <div class="card"><h2>Notas</h2><form id="nf"><textarea name="body" placeholder="Escribe una nota…" required></textarea>
      <div class="row" style="margin-top:6px">${sel('type', [['internal', 'Interna (solo personal)'], ['diagnostic', 'Diagnóstico (visible para el cliente)']], 'internal')}<button class="btn primary">Agregar nota</button></div></form>
      <div class="notes" style="margin-top:10px">${t.notes.map((n) => `<div class="note ${n.type === 'system' ? 'system' : ''}"><div class="meta">${dt(n.created_at)} · ${esc(n.user_name || 'Sistema')} ${n.type === 'diagnostic' ? '<span class="pill brand">Visible para el cliente</span>' : n.type === 'internal' ? '<span class="pill">Interna</span>' : ''}</div>${esc(n.body)}</div>`).join('')}</div>
    </div>
  </div><div class="grid">
    <div class="card"><h2>Estado</h2>${field('Estado', sel('status', S.ticket_statuses, t.status))}
      ${field('Asignada a', sel('assigned_to', [['', 'Sin asignar'], ...users.map((u) => [u.id, u.name])], t.assigned_to || ''))}
      ${field('Fecha estimada de entrega', inp('due_date', t.due_date || '', 'type="date"'))}
      <div class="small muted">Se avisa al cliente en estos estados: ${esc(S.notify_statuses.join(', '))}</div></div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Tiempo de trabajo</h2><b>${dur(t.minutes_total)}</b></div>
      ${(() => { const mine = t.time.find((x) => !x.stopped_at && x.user_id === ME.id); return mine ? `<button class="btn danger" id="tstop" style="width:100%;justify-content:center">■ Detener temporizador (desde las ${new Date(mine.started_at).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })})</button>` : `<button class="btn primary" id="tstart" style="width:100%;justify-content:center">▶ Iniciar temporizador</button>`; })()}
      <div class="small" style="margin-top:8px">${t.time.slice(0, 6).map((x) => `<div class="row" style="justify-content:space-between"><span>${esc(x.user_name)} · ${d(x.started_at)}</span><span>${x.stopped_at ? dur(x.minutes) : '<span class="pill ok">En curso</span>'}</span></div>`).join('')}</div>
      <button class="btn sm" id="tadd" style="margin-top:6px">+ Agregar tiempo manualmente</button></div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Abonos</h2><b>${money(t.deposits.reduce((a, x) => a + x.amount, 0))}</b></div>
      ${t.deposits.length ? t.deposits.map((x) => `<div class="row small" style="justify-content:space-between"><span>${d(x.created_at)} · ${esc(label('pay', x.method))}${x.reference ? ' · ' + esc(x.reference) : ''}</span><span>${money(x.amount)} ${x.invoice_id ? '<span class="pill ok">Aplicado</span>' : isRole('manager') ? `<button class="btn sm danger" data-dep="${x.id}">✕</button>` : ''}</span></div>`).join('') : '<div class="muted small">Sin abonos.</div>'}
      ${t.invoice_id ? '' : '<button class="btn sm" id="dadd" style="margin-top:8px">+ Registrar abono</button>'}
      <div class="small muted" style="margin-top:6px">Los abonos se aplican automáticamente al crear la venta.</div></div>
    <div class="card"><h2>Cliente</h2><a href="#/customers/${t.customer_id}"><b>${esc(t.customer_name)}</b></a><div class="muted">${esc(t.customer_phone)}<br>${esc(t.customer_email)}</div>
      <div class="hr"></div><h3>Enlace de seguimiento</h3><div class="code">${esc(trackUrl)}</div><div class="row" style="margin-top:6px"><button class="btn sm" id="copy">Copiar</button><a class="btn sm" target="_blank" href="${esc(trackUrl)}">Abrir</a></div></div>
    <div class="card"><h2>Condiciones y firma</h2>${t.signature ? `<img class="sig-img" src="${esc(t.signature)}" alt="Firma"><div class="small muted">Aceptado ${dt(t.terms_accepted_at)}</div>` : `<p class="small muted">${esc(S.terms)}</p><button class="btn" id="sign">Capturar firma</button>`}</div>
    <div class="card small muted">Creada ${dt(t.created_at)}<br>Actualizada ${dt(t.updated_at)}<br>Garantía de ${esc(t.warranty_days)} días</div>
  </div></div>`;
  const reload = () => pageTicket(el, id);
  const upd = (patch) => act(async () => { await PUT('/tickets/' + t.id, patch()); toast('Guardado'); reload(); });
  $('[name=status]', el).onchange = (e) => upd(() => ({ status: e.target.value }))();
  $('[name=assigned_to]', el).onchange = (e) => upd(() => ({ assigned_to: e.target.value ? Number(e.target.value) : null }))();
  $('[name=due_date]', el).onchange = (e) => upd(() => ({ due_date: e.target.value }))();
  $('#nf').onsubmit = act(async (e) => { await POST(`/tickets/${t.id}/notes`, form(e.target)); reload(); });
  $('#copy').onclick = () => navigator.clipboard.writeText(trackUrl).then(() => toast('Enlace copiado'));
  $$('[data-rm]', el).forEach((b) => (b.onclick = act(async () => { await DEL(`/tickets/${t.id}/items/${b.dataset.rm}`); reload(); })));
  if ($('#inv')) $('#inv').onclick = () => {
    const m = modal(`<h2>Crear venta</h2><form id="invoice-form">${field('Tipo de documento', sel('doc_type', Object.entries(DOC_TYPES), 'boleta'))}<button class="btn primary">Crear venta</button></form>`);
    $('#invoice-form', m).onsubmit = act(async (e) => {
      const inv = await POST(`/tickets/${t.id}/invoice`, form(e.target));
      closeModal(); toast('Venta ' + inv.number); location.hash = '#/invoices/' + inv.id;
    });
  };
  $('#addpart').onclick = () => pickItem(async (item, qty) => { await POST(`/tickets/${t.id}/items`, { item_id: item.id, qty }); reload(); });
  $('#addlabor').onclick = () => {
    const m = modal(`<h2>Agregar mano de obra</h2><form id="lf">${field('Descripción', inp('description', 'Mano de obra', 'required autofocus'))}${field('Precio', inp('unit_price', '', 'type="number" step="1" required'))}<button class="btn primary">Agregar</button></form>`);
    $('#lf', m).onsubmit = act(async (e) => { await POST(`/tickets/${t.id}/items`, { ...form(e.target), kind: 'labor' }); closeModal(); reload(); });
  };
  $('#post').onclick = () => {
    const m = modal(`<h2>Chequeo después de reparar</h2><form id="pf"><div class="checks">${S.checklist.map((c, i) => `<label class="check"><input type="checkbox" name="c${i}" ${t.post_checklist[c] ? 'checked' : ''}> ${esc(c)}</label>`).join('')}</div><div style="margin-top:12px"><button class="btn primary">Guardar</button></div></form>`);
    $('#pf', m).onsubmit = act(async (e) => { const f = form(e.target); const post_checklist = {}; S.checklist.forEach((c, i) => (post_checklist[c] = f['c' + i])); await PUT('/tickets/' + t.id, { post_checklist }); closeModal(); reload(); });
  };
  $('#edit').onclick = () => {
    const m = modal(`<h2>Editar equipo</h2><form id="ef"><div class="grid g2">${field('Marca', inp('brand', t.brand))}${field('Modelo', inp('model', t.model))}${field('IMEI / Número de serie', inp('serial', t.serial))}${field('Clave de desbloqueo', inp('passcode', t.passcode))}${field('Presupuesto', inp('estimate', t.estimate, 'type="number" step="1"'))}${field('Prioridad', sel('priority', Object.entries(LABELS.priority), t.priority))}${field('Tipo de reparación', repairTypeSel(t.repair_type))}${customInputs(t.custom)}</div>${field('Problema', `<textarea name="issue">${esc(t.issue)}</textarea>`)}<button class="btn primary">Guardar</button></form>`);
    $('#ef', m).onsubmit = act(async (e) => { const f = form(e.target); await PUT('/tickets/' + t.id, { ...f, custom: { ...(t.custom || {}), ...readCustom(e.target) } }); closeModal(); reload(); });
  };
  if ($('#tstart')) $('#tstart').onclick = act(async () => { await POST(`/tickets/${t.id}/timer/start`); ME.running_timer = { ticket_id: t.id, number: t.number }; drawTimerBadge(); reload(); });
  if ($('#tstop')) $('#tstop').onclick = act(async () => { await POST(`/tickets/${t.id}/timer/stop`); ME.running_timer = null; drawTimerBadge(); reload(); });
  $('#tadd').onclick = () => {
    const m = modal(`<h2>Agregar tiempo</h2><form id="tf2">${field('Minutos', inp('minutes', '', 'type="number" min="1" required autofocus'))}${field('Técnico', sel('user_id', users.filter((u) => u.active).map((u) => [u.id, u.name]), ME.id))}<button class="btn primary">Agregar</button></form>`);
    $('#tf2', m).onsubmit = act(async (e) => { const f = form(e.target); await POST(`/tickets/${t.id}/time`, { minutes: f.minutes, user_id: Number(f.user_id) }); closeModal(); reload(); });
  };
  if ($('#dadd')) $('#dadd').onclick = () => {
    const m = modal(`<h2>Registrar abono</h2><form id="df">${field('Monto', inp('amount', '', 'type="number" step="1" min="1" required autofocus'))}${field('Medio de pago', sel('method', PAY_METHODS, 'cash'))}${field('Referencia (opcional)', inp('reference'))}<button class="btn primary">Guardar abono</button></form>`);
    $('#df', m).onsubmit = act(async (e) => { await POST(`/tickets/${t.id}/deposits`, form(e.target)); closeModal(); toast('Abono registrado'); reload(); });
  };
  $$('[data-dep]', el).forEach((b) => (b.onclick = act(async () => { if (!confirm('¿Quitar el abono? Hazlo solo si ya devolviste el dinero.')) return; await DEL(`/tickets/${t.id}/deposits/${b.dataset.dep}`); reload(); })));
  if ($('#sign')) $('#sign').onclick = () => signaturePad(async (dataUrl) => { await PUT('/tickets/' + t.id, { signature: dataUrl }); reload(); });
  $('#plabel').onclick = () => printHTML(`<div style="font-family:monospace;padding:4mm"><div style="font-size:20px;font-weight:700">${esc(t.number)}</div><div>${esc(t.customer_name)} ${esc(t.customer_phone)}</div><div>${esc(t.brand)} ${esc(t.model)}</div><div>${esc((t.issue || '').slice(0, 60))}</div><div>Entrega estimada: ${d(t.due_date)}</div>${t.passcode ? `<div>Clave: ${esc(t.passcode)}</div>` : ''}</div>`, 'label');
  $('#preceipt').onclick = () => printHTML(`<div class="doc">${docHead('Comprobante de recepción', t.number, t.created_at)}
    <p><b>Cliente:</b> ${esc(t.customer_name)} · ${esc(t.customer_phone)}<br><b>Equipo:</b> ${esc(t.brand)} ${esc(t.model)} · ${esc(t.serial)}<br><b>Problema:</b> ${esc(t.issue)}<br><b>Presupuesto:</b> ${money(t.estimate)} · <b>Entrega estimada:</b> ${d(t.due_date)}${t.deposit_total ? ` · <b>Abono recibido:</b> ${money(t.deposit_total)}` : ''}${Object.entries(t.custom || {}).map(([k, v]) => `<br><b>${esc(k)}:</b> ${esc(v)}`).join('')}</p>
    <p><b>Consulte el estado de su reparación:</b> ${esc(trackUrl)}</p><p style="font-size:11px">${esc(S.terms)}</p>
    ${t.signature ? `<img src="${esc(t.signature)}" style="max-width:220px">` : '<p>Firma: ______________________</p>'}</div>`);
}
function docHead(title, number, date, fiscal = false) {
  return `<div class="head"><div><div style="font-size:18px;font-weight:700">${esc(fiscal && S.store_legal_name || S.store_name)}</div>
    ${fiscal && S.store_rut ? `<div>RUT: ${esc(formatRut(S.store_rut))}</div>` : ''}
    ${fiscal && S.store_giro ? `<div>Giro: ${esc(S.store_giro)}</div>` : ''}
    <div>${esc(S.store_address)}</div><div>${esc(S.store_phone)} ${esc(S.store_email)}</div></div>
    <div style="text-align:right"><div style="font-size:18px;font-weight:700">${esc(title)}</div><div>${esc(number)}</div><div>${dt(date)}</div></div></div>`;
}
function signaturePad(onSave) {
  const m = modal(`<h2>Firma del cliente</h2><p class="small muted">${esc(S.terms)}</p><canvas class="sig" width="600" height="200"></canvas>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="ok">Aceptar y firmar</button><button class="btn" id="clr">Limpiar</button><button class="btn" data-action="close-modal">Cancelar</button></div>`);
  const c = $('canvas', m); const ctx = c.getContext('2d'); let drawing = false; let drawn = false;
  ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
  const pos = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)]; };
  c.onpointerdown = (e) => { drawing = true; c.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pos(e)); };
  c.onpointermove = (e) => { if (!drawing) return; ctx.lineTo(...pos(e)); ctx.stroke(); drawn = true; };
  c.onpointerup = () => (drawing = false);
  $('#clr', m).onclick = () => { ctx.clearRect(0, 0, c.width, c.height); drawn = false; };
  $('#ok', m).onclick = act(async () => { if (!drawn) throw new Error('Firma antes de continuar'); await onSave(c.toDataURL('image/png')); closeModal(); toast('Firma guardada'); });
}
function pickItem(onPick, { services = true } = {}) {
  const m = modal(`<h2>Agregar ítem</h2><div class="row"><input class="grow" id="iq" placeholder="Busca por nombre, SKU o código de barras…" autofocus><input id="qty" type="number" value="1" min="1" style="width:80px"></div><div id="ir" style="margin-top:8px"></div>`, { wide: true });
  const load = async () => {
    const rows = (await GET('/items?q=' + encodeURIComponent($('#iq', m).value))).filter((i) => services || i.kind !== 'service');
    $('#ir', m).innerHTML = `<table>${rows.slice(0, 30).map((i) => `<tr class="click" data-id="${i.id}"><td>${esc(i.name)}<div class="small muted mono">${esc(i.sku)}</div></td><td>${esc(label('kind', i.kind))}</td><td class="right">${i.kind === 'service' ? '' : `${i.stock} en stock`}</td><td class="right">${money(i.price)}</td></tr>`).join('')}</table>`;
    $$('tr[data-id]', m).forEach((tr) => (tr.onclick = act(async () => { await onPick(rows.find((i) => i.id == tr.dataset.id), Number($('#qty', m).value) || 1); closeModal(); })));
  };
  let t; $('#iq', m).oninput = () => { clearTimeout(t); t = setTimeout(load, 150); }; load();
}

// ------------------------------------------------------------------ customers
async function pageCustomers(el) {
  el.innerHTML = pageTop('Clientes', `<button class="btn primary" id="new">+ Nuevo cliente</button>`) + `<div class="card"><input id="q" placeholder="Busca por nombre, teléfono, correo, empresa o RUT…" autofocus><div id="res" style="margin-top:10px"></div></div>`;
  const load = async () => {
    const rows = await GET('/customers?q=' + encodeURIComponent($('#q').value));
    $('#res').innerHTML = rows.length ? `<div class="table-wrap"><table><tr><th>Nombre</th><th>Teléfono</th><th>Correo electrónico</th><th>Empresa</th><th class="right">OT</th></tr>${rows.map((c) => `<tr class="click" data-href="#/customers/${c.id}"><td>${esc(c.first_name)} ${esc(c.last_name)}</td><td>${esc(c.phone)}</td><td>${esc(c.email)}</td><td>${esc(c.company)}</td><td class="right">${c.ticket_count}</td></tr>`).join('')}</table></div>` : '<div class="empty">Aún no hay clientes.</div>';
    bindRows(el);
  };
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(load, 200); };
  $('#new').onclick = () => editCustomer(null, (c) => (location.hash = '#/customers/' + c.id));
  load();
}
async function pageCustomer(el, id) {
  const c = await GET('/customers/' + id);
  el.innerHTML = pageTop(`${esc(c.first_name)} ${esc(c.last_name)}`, `<button class="btn" id="edit">Editar</button>${isRole('manager') ? '<button class="btn" id="credit">Saldo a favor</button>' : ''}<a class="btn primary" href="#/tickets/new?customer=${c.id}">+ Nueva orden de trabajo</a>`) + `
  <div class="split"><div class="grid">
    <div class="card"><h2>OT</h2>${c.tickets.length ? `<table>${c.tickets.map((t) => `<tr class="click" data-href="#/tickets/${t.id}"><td class="mono">${esc(t.number)}</td><td>${esc(t.brand)} ${esc(t.model)}<div class="small muted">${esc(t.issue)}</div></td><td>${statusPill(t.status)}</td><td>${d(t.created_at)}</td></tr>`).join('')}</table>` : '<div class="muted">Sin registros</div>'}</div>
    <div class="card"><h2>Ventas</h2>${c.invoices.length ? `<table>${c.invoices.map((i) => `<tr class="click" data-href="#/invoices/${i.id}"><td class="mono">${esc(i.number)}</td><td>${statusPill(i.status, 'inv')}</td><td class="right">${money(i.total)}</td><td>${d(i.created_at)}</td></tr>`).join('')}</table>` : '<div class="muted">Sin registros</div>'}</div>
  </div><div class="card"><h2>Contacto</h2><div>${esc(c.phone)}</div><div>${esc(c.email)}</div><div>${esc(c.company)}</div><div>${esc(c.address)}</div>${c.rut ? `<div>RUT: ${esc(formatRut(c.rut))}</div>` : ''}${c.giro ? `<div>Giro: ${esc(c.giro)}</div>` : ''}
    <div class="hr"></div><h3>Saldo a favor</h3><div class="stat"><div class="n">${money(c.store_credit)}</div></div>
    ${c.notes ? `<div class="hr"></div><h3>Notas</h3><div>${esc(c.notes)}</div>` : ''}<div class="small muted" style="margin-top:10px">Cliente desde ${d(c.created_at)}</div></div></div>`;
  bindRows(el);
  $('#edit').onclick = () => editCustomer(c, () => pageCustomer(el, id));
  if ($('#credit')) $('#credit').onclick = () => {
    const m = modal(`<h2>Ajustar saldo a favor</h2><form id="sf">${field('Monto (usa un valor negativo para descontar)', inp('amount', '', 'type="number" step="1" required autofocus'))}${field('Motivo', inp('reason'))}<button class="btn primary">Guardar</button></form>`);
    $('#sf', m).onsubmit = act(async (e) => { await POST(`/customers/${c.id}/store-credit`, form(e.target)); closeModal(); pageCustomer(el, id); });
  };
}

// ------------------------------------------------------------------ inventory
async function pageInventory(el) {
  el.innerHTML = pageTop('Inventario', `${isRole('manager') ? '<button class="btn" id="imp">Importar CSV</button><button class="btn" id="count">Conteo de stock</button><button class="btn primary" id="new">+ Nuevo ítem</button>' : ''}`) + `
    <div class="card"><div class="row"><input class="grow" id="q" placeholder="Busca por nombre, SKU o código de barras…" autofocus>${sel('kind', [['', 'Todos los tipos'], ['part', 'Repuestos'], ['product', 'Productos'], ['service', 'Servicios']], '')}<label class="check"><input type="checkbox" id="low"> Solo stock bajo</label></div><div id="res" style="margin-top:10px"></div></div>`;
  const load = async () => {
    const qs = new URLSearchParams({ q: $('#q').value, kind: $('[name=kind]', el).value, low: $('#low').checked ? '1' : '' });
    const rows = await GET('/items?' + qs);
    $('#res').innerHTML = rows.length ? `<div class="table-wrap"><table><tr><th>Ítem</th><th>Categoría</th><th>Proveedor</th><th class="right">Costo neto</th><th class="right">Precio</th><th class="right">Stock</th></tr>
      ${rows.map((i) => `<tr class="click" data-href="#/inventory/${i.id}"><td>${esc(i.name)}<div class="small muted mono">${esc(i.sku)}</div></td><td>${esc(i.category)}</td><td>${esc(i.supplier)}</td><td class="right">${money(i.cost)}</td><td class="right">${money(i.price)}</td>
      <td class="right">${i.kind === 'service' ? '—' : `<span class="pill ${i.stock <= i.min_stock ? 'bad' : 'ok'}">${i.stock}</span>`}</td></tr>`).join('')}</table></div>` : '<div class="empty">Sin ítems.</div>';
    bindRows(el);
  };
  let t; $('#q').oninput = () => { clearTimeout(t); t = setTimeout(load, 150); };
  $('[name=kind]', el).onchange = load; $('#low').onchange = load;
  if ($('#new')) {
    $('#new').onclick = () => editItem(null, (i) => (location.hash = '#/inventory/' + i.id));
    $('#imp').onclick = importItems(load);
    $('#count').onclick = stockCount;
  }
  load();
}
function editItem(i, done) {
  const m = modal(`<h2>${i ? 'Editar ítem' : 'Nuevo ítem'}</h2><form id="itf"><div class="grid g2">
    ${field('Nombre', inp('name', i?.name, 'required autofocus'))}${field('Tipo', sel('kind', Object.entries(LABELS.kind).filter(([kind]) => kind !== 'labor'), i?.kind || 'part'))}
    ${field('SKU (vacío para asignar automáticamente)', inp('sku', i?.sku))}${field('Código de barras', inp('barcode', i?.barcode))}
    ${field('Categoría', inp('category', i?.category))}${field('Proveedor', inp('supplier', i?.supplier ?? defaultSupplier()))}
    ${field('SKU del proveedor', inp('supplier_sku', i?.supplier_sku))}${field('Umbral de stock bajo', inp('min_stock', i?.min_stock ?? 2, 'type="number" step="1"'))}
    ${field('Costo (neto)', inp('cost', i?.cost ?? '', 'type="number" step="1"'))}${field('Precio (con IVA)', inp('price', i?.price ?? '', 'type="number" step="1"'))}
    ${i ? '' : field('Stock inicial', inp('stock', 0, 'type="number"'))}<div class="field"><label>&nbsp;</label><label class="check"><input type="checkbox" name="taxable" ${i?.taxable === 0 ? '' : 'checked'}> Afecto a IVA</label></div>
    </div><button class="btn primary">Guardar</button></form>`);
  $('#itf', m).onsubmit = act(async (e) => { const f = form(e.target); const r = i ? await PUT('/items/' + i.id, f) : await POST('/items', f); closeModal(); done(r); });
}
const importItems = (reload) => () => {
  const m = modal(`<h2>Importar ítems desde CSV</h2><p class="small muted">Usa una fila de encabezado con estas columnas: name, sku, category, kind, cost, price, stock, min_stock, supplier, supplier_sku, barcode</p><input type="file" id="file" accept=".csv,text/csv"><div id="prev" class="small muted" style="margin:8px 0"></div><button class="btn primary" id="go" disabled>Importar</button>`);
  let items = [];
  $('#file', m).onchange = async (e) => {
    const text = await e.target.files[0].text();
    const rows = parseCSV(text); const head = rows.shift().map((h) => h.trim().toLowerCase());
    items = rows.filter((r) => r.some(Boolean)).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
    $('#prev', m).textContent = `Ítems listos para importar: ${items.length}.`; $('#go', m).disabled = !items.length;
  };
  $('#go', m).onclick = act(async () => { const r = await POST('/items/import', { items }); closeModal(); toast(`Ítems importados: ${r.length}`); reload(); });
};
function parseCSV(text) {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; } else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
async function stockCount() {
  const items = (await GET('/items')).filter((i) => i.kind !== 'service');
  const m = modal(`<h2>Conteo de stock</h2><p class="small muted">Ingresa las cantidades que contaste. Solo se actualizan las que cambies.</p><form id="scf"><table>${items.map((i) => `<tr><td>${esc(i.name)}<div class="small muted">${esc(i.sku)}</div></td><td class="right muted">${i.stock}</td><td style="width:100px"><input type="number" data-id="${i.id}" data-was="${i.stock}" value="${i.stock}"></td></tr>`).join('')}</table><div style="margin-top:10px"><button class="btn primary">Guardar conteo</button></div></form>`, { wide: true });
  $('#scf', m).onsubmit = act(async (e) => {
    const counts = $$('input[data-id]', m).filter((x) => x.value !== x.dataset.was).map((x) => ({ item_id: Number(x.dataset.id), counted: Number(x.value) }));
    if (counts.length) await POST('/stock-count', { counts });
    closeModal(); toast(`Ítems ajustados: ${counts.length}`); route();
  });
}
async function pageItem(el, id) {
  const i = await GET('/items/' + id);
  const net = netPrice(i.price, i.taxable, Number(S.tax_rate) || 0);
  el.innerHTML = pageTop(esc(i.name), `${i.supplier_url ? `<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(i.supplier_url)}">${supplierLinkLabel()}</a>` : ''}${isRole('manager') ? `<button class="btn" id="adj">Ajustar stock</button><button class="btn" id="ser">Agregar números de serie</button><button class="btn" id="edit">Editar</button><button class="btn danger" id="del">Archivar</button>` : ''}`) + `
  <div class="grid g4"><div class="card stat"><div class="n">${i.kind === 'service' ? '—' : i.stock}</div><div class="l">En stock (alerta con ${i.min_stock} o menos)</div></div>
    <div class="card stat"><div class="n">${money(i.price)}</div><div class="l">Precio (con IVA)</div></div><div class="card stat"><div class="n">${money(i.cost)}</div><div class="l">Costo (neto)</div></div>
    <div class="card stat"><div class="n">${net ? Math.round(((net - i.cost) / net) * 100) : 0}%</div><div class="l">Margen</div></div></div>
  <div class="grid g2" style="margin-top:14px"><div class="card"><h2>Historial de stock</h2>${i.moves.length ? `<table>${i.moves.map((m) => `<tr><td>${dt(m.created_at)}</td><td>${esc(label('stockReason', m.reason))} <span class="muted mono">${esc(m.ref)}</span></td><td class="right"><b>${m.qty > 0 ? '+' : ''}${esc(m.qty)}</b></td></tr>`).join('')}</table>` : '<div class="muted">Sin movimientos.</div>'}</div>
  <div class="card"><h2>Detalles</h2><table><tr><td class="muted">SKU</td><td class="mono">${esc(i.sku)}</td></tr><tr><td class="muted">Código de barras</td><td class="mono">${esc(i.barcode)}</td></tr><tr><td class="muted">Categoría</td><td>${esc(i.category)}</td></tr><tr><td class="muted">Proveedor</td><td>${esc(i.supplier)} <span class="mono">${esc(i.supplier_sku)}</span></td></tr><tr><td class="muted">Afecto a IVA</td><td>${i.taxable ? 'Sí' : 'No'}</td></tr></table>
    ${i.serials.length ? `<h3 style="margin-top:12px">Números de serie o IMEI</h3>${i.serials.map((s) => `<span class="pill mono">${esc(s.serial)}</span>`).join(' ')}` : ''}</div></div>`;
  if (!$('#edit')) return;
  $('#edit').onclick = () => editItem(i, () => pageItem(el, id));
  $('#del').onclick = act(async () => { if (!confirm('¿Archivar este ítem?')) return; await DEL('/items/' + id); location.hash = '#/inventory'; });
  $('#adj').onclick = () => {
    const m = modal(`<h2>Ajustar stock</h2><form id="af">${field('Cantidad (+ para sumar, − para restar)', inp('qty', '', 'type="number" required autofocus'))}${field('Motivo', sel('reason', ['Recibido', 'Dañado', 'Devuelto al proveedor (RMA)', 'Perdido', 'Corrección'], 'Recibido'))}${field('Referencia', inp('ref'))}<button class="btn primary">Guardar</button></form>`);
    $('#af', m).onsubmit = act(async (e) => { await POST(`/items/${id}/adjust`, form(e.target)); closeModal(); pageItem(el, id); });
  };
  $('#ser').onclick = () => {
    const m = modal(`<h2>Agregar números de serie o IMEI</h2><form id="sf"><textarea name="s" placeholder="Uno por línea" autofocus></textarea><button class="btn primary">Agregar</button></form>`);
    $('#sf', m).onsubmit = act(async (e) => { await POST(`/items/${id}/serials`, { serials: e.target.s.value.split('\n') }); closeModal(); pageItem(el, id); });
  };
}

// ------------------------------------------------------------------ repair price list
async function pagePrices(el) {
  const rows = await GET('/prices');
  el.innerHTML = pageTop('Lista de precios', isRole('manager') ? '<button class="btn primary" id="new">+ Agregar precio</button>' : '') + `
    <div class="card"><p class="muted small" style="margin-top:0">Usa esta lista para cotizar al recepcionar un equipo. Los asistentes conectados por MCP también pueden consultarla.</p><input id="q" placeholder="Filtrar…"><div id="res" style="margin-top:10px"></div></div>`;
  const draw = () => {
    const q = $('#q').value.toLowerCase();
    const list = rows.filter((p) => `${p.brand} ${p.model} ${p.repair}`.toLowerCase().includes(q));
    $('#res').innerHTML = list.length ? `<table><tr><th>Equipo</th><th>Reparación</th><th>Repuesto asociado</th><th class="right">Precio</th><th></th></tr>${list.map((p) => `<tr><td>${esc(p.brand)} ${esc(p.model)}</td><td>${esc(p.repair)}</td><td>${esc(p.part_name || '')}${p.part_name ? ` <span class="pill ${p.part_stock > 0 ? 'ok' : 'bad'}">${p.part_stock}</span>` : ''}</td><td class="right">${money(p.price)}</td><td class="right">${isRole('manager') ? `<button class="btn sm" data-e="${p.id}">Editar</button> <button class="btn sm danger" data-d="${p.id}">✕</button>` : ''}</td></tr>`).join('')}</table>` : '<div class="empty">Aún no hay precios.</div>';
    $$('[data-e]', el).forEach((b) => (b.onclick = () => editPrice(rows.find((p) => p.id == b.dataset.e))));
    $$('[data-d]', el).forEach((b) => (b.onclick = act(async () => { await DEL('/prices/' + b.dataset.d); pagePrices(el); })));
  };
  const editPrice = async (p) => {
    const items = (await GET('/items?kind=part'));
    const m = modal(`<h2>${p ? 'Editar precio de reparación' : 'Agregar precio de reparación'}</h2><form id="pf"><div class="grid g2">${field('Marca', inp('brand', p?.brand, 'required autofocus'))}${field('Modelo', inp('model', p?.model, 'required'))}${field('Reparación', inp('repair', p?.repair, 'required placeholder="Cambio de pantalla"'))}${field('Precio', inp('price', p?.price, 'type="number" step="1" required'))}${field('Minutos', inp('minutes', p?.minutes ?? 60, 'type="number"'))}${field('Garantía (días)', inp('warranty_days', p?.warranty_days ?? S.default_warranty_days, 'type="number"'))}</div>${field('Repuesto asociado (se reserva al recepcionar el equipo)', sel('item_id', [['', '— Sin repuesto —'], ...items.map((i) => [i.id, i.name])], p?.item_id || ''))}<button class="btn primary">Guardar</button></form>`);
    $('#pf', m).onsubmit = act(async (e) => { const f = form(e.target); p ? await PUT('/prices/' + p.id, f) : await POST('/prices', f); closeModal(); pagePrices(el); });
  };
  $('#q').oninput = draw; if ($('#new')) $('#new').onclick = () => editPrice(null); draw();
}

// ------------------------------------------------------------------ point of sale
// Igual que src/chile.js — mantener sincronizado
function splitGross(gross, ratePct) {
  gross = Math.round(gross);
  const net = Math.round(gross / (1 + ratePct / 100));
  return { net, iva: gross - net };
}

function netPrice(grossPrice, taxable, ratePct) {
  return taxable ? splitGross(grossPrice, ratePct).net : Math.round(grossPrice);
}

async function pagePOS(el) {
  const cart = []; let customer = null; let discount = 0;
  const items = await GET('/items');
  el.innerHTML = pageTop('Punto de venta') + `<div class="pos"><div class="card">
      <input id="q" placeholder="Escanea un código de barras o busca un ítem…" autofocus><div class="tiles" id="tiles" style="margin-top:10px"></div></div>
    <div class="card"><h2>Venta</h2>${field('Tipo de documento', sel('doc_type', Object.entries(DOC_TYPES), 'boleta'))}<div id="cust"></div><div class="hr"></div><div id="cart"></div></div></div>`;
  const tiles = () => {
    const q = $('#q').value.toLowerCase();
    const list = items.filter((i) => !q || `${i.name} ${i.sku} ${i.barcode} ${i.category}`.toLowerCase().includes(q)).slice(0, 60);
    $('#tiles').innerHTML = list.map((i) => `<button class="tile" data-id="${i.id}"><b>${esc(i.name)}</b><span class="muted small">${money(i.price)}${i.kind !== 'service' ? ` · ${i.stock} disponibles` : ''}</span></button>`).join('') || '<div class="muted">Sin resultados</div>';
    $$('.tile', el).forEach((b) => (b.onclick = () => add(items.find((i) => i.id == b.dataset.id))));
  };
  const add = (i) => { const l = cart.find((x) => x.item_id === i.id); l ? l.qty++ : cart.push({ item_id: i.id, description: i.name, qty: 1, unit_price: i.price, taxable: i.taxable }); draw(); };
  const totals = () => {
    const sub = Math.round(cart.reduce((a, l) => a + l.qty * Math.round(l.unit_price), 0));
    const taxBase = cart.reduce((a, l) => a + (l.taxable ? l.qty * Math.round(l.unit_price) : 0), 0);
    const disc = Math.min(Math.max(0, Math.round(discount)), sub);
    const taxableGross = Math.round(taxBase - (sub ? disc * taxBase / sub : 0));
    const { iva: tax } = splitGross(taxableGross, Number(S.tax_rate) || 0);
    return { sub, disc, tax, total: sub - disc };
  };
  const drawTotals = () => {
    const t = totals();
    const box = $('#tot'); if (!box) return;
    box.innerHTML = `<tr><td>Subtotal</td><td class="right">${money(t.sub)}</td></tr><tr><td>Descuento</td><td class="right">−${money(t.disc)}</td></tr><tr><td>IVA incluido (${esc(S.tax_rate)}%)</td><td class="right">${money(t.tax)}</td></tr><tr class="grand"><td>Total</td><td class="right">${money(t.total)}</td></tr>`;
  };
  // Inputs update the cart and totals on every keystroke without rebuilding the buttons,
  // so a click on Cash/Card right after typing is never lost.
  const draw = () => {
    $('#cart').innerHTML = cart.length ? `<table>${cart.map((l, i) => `<tr><td>${esc(l.description)}</td><td style="width:70px"><input type="number" min="1" step="1" value="${esc(l.qty)}" data-q="${i}" aria-label="Cantidad"></td><td style="width:96px"><input type="number" min="0" step="1" value="${esc(l.unit_price)}" data-p="${i}" aria-label="Precio"></td><td><button class="btn sm danger" data-x="${i}" aria-label="Quitar">✕</button></td></tr>`).join('')}</table>
      <div class="row" style="margin-top:8px"><label for="disc" style="margin:0">Descuento</label><input type="number" min="0" step="1" id="disc" value="${discount || ''}" style="width:110px"></div>
      <table class="totals" id="tot" style="margin-top:8px"></table>
      <div class="row" style="margin-top:10px">${['cash', 'card', 'transfer'].map((mth) => `<button class="btn primary" data-pay="${mth}">${label('pay', mth)}</button>`).join('')}<button class="btn" data-pay="">Guardar impaga</button><button class="btn danger" id="clear">Limpiar</button></div>`
      : '<div class="muted">El carro está vacío. Selecciona un ítem o escanea su código de barras.</div>';
    drawTotals();
    $$('[data-q]', el).forEach((x) => (x.oninput = () => { cart[x.dataset.q].qty = Math.max(0, Number(x.value) || 0); drawTotals(); }));
    $$('[data-p]', el).forEach((x) => (x.oninput = () => { cart[x.dataset.p].unit_price = Math.max(0, Number(x.value) || 0); drawTotals(); }));
    $$('[data-x]', el).forEach((x) => (x.onclick = () => { cart.splice(Number(x.dataset.x), 1); draw(); }));
    if ($('#disc')) $('#disc').oninput = (e) => { discount = Math.max(0, Number(e.target.value) || 0); drawTotals(); };
    if ($('#clear')) $('#clear').onclick = () => { cart.length = 0; discount = 0; draw(); };
    $$('[data-pay]', el).forEach((b) => (b.onclick = act(async () => {
      const lines = cart.filter((l) => l.qty > 0);
      if (!lines.length) throw new Error('El carro está vacío');
      const method = b.dataset.pay; let reference = '';
      const total = totals().total;
      if (method === 'cash') { const given = prompt(`Total ${money(total)} — ¿efectivo recibido?`, String(total)); if (given === null) return; if (Number(given) < total) throw new Error('El efectivo recibido es menor que el total. Usa «Guardar impaga» y registra un pago parcial en la venta.'); const ch = Number(given) - total; if (ch > 0.004) alert(`Vuelto: ${money(ch)}`); }
      if (method === 'card') { const ref = prompt('Referencia / últimos 4 dígitos (opcional)'); if (ref === null) return; reference = ref; }
      const inv = await POST('/invoices', { customer_id: customer?.id || null, doc_type: $('[name=doc_type]', el).value, lines, discount, payments: method ? [{ method, reference }] : [] });
      toast('Venta ' + inv.number + ' guardada'); location.hash = '#/invoices/' + inv.id;
    })));
  };
  const showCust = (c) => { customer = c; $('#cust').innerHTML = c ? `<div class="row" style="justify-content:space-between"><span><b>${esc(c.first_name)} ${esc(c.last_name)}</b> <span class="muted">${esc(c.phone)}</span></span><button class="btn sm" id="rmc">✕</button></div>` : '<button class="btn sm" id="addc">+ Asociar cliente</button>';
    if ($('#rmc')) $('#rmc').onclick = () => showCust(null);
    if ($('#addc')) $('#addc').onclick = () => { const m = modal('<h2>Cliente</h2><div id="pk"></div>'); customerPicker($('#pk', m), (c2) => { closeModal(); showCust(c2); }); };
  };
  $('#q').oninput = tiles;
  $('#q').onkeydown = (e) => { if (e.key === 'Enter') { const code = e.target.value.trim(); const hit = items.find((i) => i.barcode === code || i.sku === code); if (hit) { add(hit); e.target.value = ''; tiles(); } } };
  showCust(null); tiles(); draw();
}

// ------------------------------------------------------------------ invoices
async function pageInvoices(el) {
  el.innerHTML = pageTop('Ventas', '<a class="btn primary" href="#/pos">Nueva venta</a>') + `<div class="card"><div class="row"><input class="grow" id="q" placeholder="Busca por número, folio o cliente…">${sel('status', [['', 'Todas'], ...Object.entries(LABELS.inv)], '')}<input type="date" id="from"><input type="date" id="to"></div><div id="res" style="margin-top:10px"></div></div>`;
  const load = async () => {
    const qs = new URLSearchParams({ q: $('#q').value, status: $('[name=status]', el).value, from: $('#from').value, to: $('#to').value });
    const rows = await GET('/invoices?' + qs);
    $('#res').innerHTML = rows.length ? `<div class="table-wrap"><table><tr><th>Venta</th><th>Tipo / Folio SII</th><th>Cliente</th><th>Fecha</th><th>Estado</th><th class="right">Total</th><th class="right">Saldo pendiente</th></tr>${rows.map((i) => `<tr class="click" data-href="#/invoices/${i.id}"><td class="mono">${esc(i.number)}</td><td>${esc(DOC_TYPES[i.doc_type])}${i.folio ? ` · ${esc(i.folio)}` : ''}</td><td>${esc(i.customer_name || 'Cliente ocasional')}</td><td>${dt(i.created_at)}</td><td>${statusPill(i.status, 'inv')}</td><td class="right">${money(i.total)}</td><td class="right">${i.status === 'void' ? '—' : money(i.total - i.paid)}</td></tr>`).join('')}</table></div>` : '<div class="empty">Sin ventas.</div>';
    bindRows(el);
  };
  let t; $$('input,select', el).forEach((x) => (x.oninput = () => { clearTimeout(t); t = setTimeout(load, 200); })); load();
}
async function pageInvoice(el, id) {
  const i = await GET('/invoices/' + id);
  const factura = i.doc_type === 'factura';
  const typeLabel = DOC_TYPES[i.doc_type];
  const customerName = (factura && i.customer_company) || i.customer_name || 'Cliente ocasional';
  const taxRows = factura
    ? `<tr><td>Neto afecto</td><td class="right">${money(i.net - i.exempt)}</td></tr><tr><td>Exento</td><td class="right">${money(i.exempt)}</td></tr><tr><td>IVA ${esc(i.tax_rate)}%</td><td class="right">${money(i.tax)}</td></tr>`
    : `<tr><td>Subtotal</td><td class="right">${money(i.subtotal)}</td></tr>${i.discount ? `<tr><td>Descuento</td><td class="right">−${money(i.discount)}</td></tr>` : ''}`;
  const lineRows = i.lines.map((l) => {
    const unitPrice = factura ? netPrice(l.unit_price, l.taxable, i.tax_rate) : l.unit_price;
    return `<tr><td>${esc(l.description)}</td><td class="right">${l.qty}</td><td class="right">${money(unitPrice)}</td><td class="right">${money(l.qty * unitPrice)}</td></tr>`;
  }).join('');
  const doc = () => `<div class="doc">${docHead(`Comprobante de ${typeLabel.toLowerCase()}`, i.number, i.created_at, true)}
    ${i.folio ? `<p><b>Folio SII:</b> ${esc(i.folio)}</p>` : ''}
    <p><b>Cliente:</b> ${esc(customerName)}<br>
      ${factura ? `<b>RUT:</b> ${esc(formatRut(i.customer_rut))}<br><b>Giro:</b> ${esc(i.customer_giro)}<br><b>Dirección:</b> ${esc(i.customer_address)}<br>` : ''}
      ${esc(i.customer_phone || '')} ${esc(i.customer_email || '')}${i.ticket_number ? `<br><b>Orden de trabajo:</b> ${esc(i.ticket_number)} · Garantía de ${esc(i.warranty_days)} días` : ''}</p>
    <table><tr><th>Descripción</th><th class="right">Cantidad</th><th class="right">${factura ? 'Precio unitario neto' : 'Precio unitario'}</th><th class="right">Monto</th></tr>${lineRows}</table>
    ${factura && i.discount ? `<p class="small">Descuento aplicado en los totales: ${money(i.discount)} sobre el precio de venta.</p>` : ''}
    <table class="totals" style="width:280px;margin-left:auto;margin-top:8px">${taxRows}
      <tr class="grand"><td>Total</td><td class="right">${money(i.total)}</td></tr>
      ${factura ? '' : `<tr><td colspan="2">IVA incluido en esta compra: ${money(i.tax)}</td></tr>`}
      <tr><td>Pagado</td><td class="right">${money(i.paid)}</td></tr><tr><td><b>Saldo pendiente</b></td><td class="right"><b>${money(i.balance)}</b></td></tr>${i.overpaid ? `<tr><td colspan="2" class="small">Se agregaron ${money(i.overpaid)} del abono al saldo a favor del cliente.</td></tr>` : ''}</table>
    ${i.payments.length ? `<p class="small">Pagos: ${i.payments.map((p) => `${esc(label('pay', p.method))} ${money(p.amount)} (${dt(p.created_at)})`).join('; ')}</p>` : ''}
    <p class="small">Comprobante interno. El documento tributario electrónico se emite en el SII.</p><p class="small">${esc(S.terms)}</p></div>`;
  el.innerHTML = pageTop(`Venta <span class="mono">${esc(i.number)}</span> ${statusPill(i.status, 'inv')}`, `<button class="btn" id="printdoc">Imprimir</button>${isRole('manager') ? '<button class="btn" id="folio">Registrar folio SII</button>' : ''}${i.balance > 0 && i.status !== 'void' ? '<button class="btn primary" id="pay">Registrar pago</button>' : ''}${isRole('manager') && i.status !== 'void' ? '<button class="btn danger" id="void">Anular</button>' : ''}`) + `<div class="card">${doc()}</div>`;
  $('#printdoc').onclick = () => printHTML(doc());
  if ($('#folio')) $('#folio').onclick = () => {
    const m = modal(`<h2>Registrar folio SII</h2><form id="folio-form">${field('Folio SII', inp('folio', i.folio, 'maxlength="20" autofocus'))}<button class="btn primary">Guardar</button></form>`);
    $('#folio-form', m).onsubmit = act(async (e) => {
      await POST(`/invoices/${i.id}/folio`, form(e.target));
      closeModal(); toast('Folio guardado'); pageInvoice(el, id);
    });
  };
  if ($('#void')) $('#void').onclick = act(async () => { if (!confirm('¿Anular esta venta? Los ítems vendidos directamente volverán al stock.')) return; await POST(`/invoices/${i.id}/void`); pageInvoice(el, id); });
  if ($('#pay')) $('#pay').onclick = () => {
    const m = modal(`<h2>Registrar pago</h2><form id="pf">${field('Monto', inp('amount', i.balance, 'type="number" step="1" required autofocus'))}${field('Medio de pago', sel('method', Object.entries(LABELS.pay), 'cash'))}${field('Referencia', inp('reference'))}<button class="btn primary">Guardar pago</button></form>`);
    $('#pf', m).onsubmit = act(async (e) => { await POST(`/invoices/${i.id}/payments`, form(e.target)); closeModal(); toast('Pago registrado'); pageInvoice(el, id); });
  };
}

// ------------------------------------------------------------------ purchase orders
async function pagePOs(el) {
  const [pos, reorder] = await Promise.all([GET('/purchase-orders'), GET('/parts-order-list')]);
  const hasSupplierLinks = reorder.some((r) => r.supplier_url);
  el.innerHTML = pageTop('Órdenes de compra', '<button class="btn primary" id="new">+ Nueva orden de compra</button>') + `
  ${reorder.length ? `<div class="card ${hasSupplierLinks ? 'supplier' : ''}" style="margin-bottom:14px"><div class="row" style="justify-content:space-between"><div><h2 style="margin:0">Lista de reposición</h2><div class="small muted">Ítems en el umbral de stock bajo o por debajo: ${reorder.length}.</div></div>
    ${reorder.length ? '<div class="row"><button class="btn" id="csv">Descargar lista de reposición</button><button class="btn primary" id="mkpo">Crear OC para todos</button></div>' : ''}</div>
    ${reorder.length ? `<table style="margin-top:10px"><tr><th>Ítem</th><th class="right">Stock</th><th class="right">Cantidad sugerida</th><th></th></tr>${reorder.map((r) => `<tr><td>${esc(r.name)}<div class="small muted mono">${esc(r.supplier_sku || r.sku)}</div></td><td class="right">${r.stock} / ${r.min_stock}</td><td class="right"><b>${r.suggested_qty}</b></td><td class="right">${r.supplier_url ? `<a class="btn sm" target="_blank" rel="noopener noreferrer" href="${esc(r.supplier_url)}">${supplierLinkLabel()}</a>` : esc(r.supplier || '')}</td></tr>`).join('')}</table>` : ''}</div>` : ''}
  <div class="card">${pos.length ? `<table><tr><th>OC</th><th>Proveedor</th><th>Estado</th><th>Fecha de creación</th><th class="right">Líneas</th><th class="right">Total</th></tr>${pos.map((p) => `<tr class="click" data-href="#/purchase-orders/${p.id}"><td class="mono">${esc(p.number)}</td><td>${esc(p.supplier)}</td><td>${statusPill(p.status, 'po')}</td><td>${d(p.created_at)}</td><td class="right">${p.line_count}</td><td class="right">${money(p.total)}</td></tr>`).join('')}</table>` : '<div class="empty">Aún no hay órdenes de compra.</div>'}</div>`;
  bindRows(el);
  if ($('#csv')) $('#csv').onclick = () => {
    const csv = [`name,sku,supplier_sku,in_stock,order_qty${hasSupplierLinks ? ',enlace_proveedor' : ''}`, ...reorder.map((r) => [r.name, r.sku, r.supplier_sku, r.stock, r.suggested_qty, ...(hasSupplierLinks ? [r.supplier_url] : [])].map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))].join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `reposicion-${today()}.csv`; a.click();
  };
  if ($('#mkpo')) $('#mkpo').onclick = act(async () => { const po = await POST('/purchase-orders', { lines: reorder.map((r) => ({ item_id: r.item_id, qty: r.suggested_qty })) }); location.hash = '#/purchase-orders/' + po.id; });
  $('#new').onclick = async () => {
    const lines = [];
    const all = (await GET('/items')).filter((i) => i.kind !== 'service');
    const m = modal(`<h2>Nueva orden de compra</h2>${field('Proveedor', inp('supplier', defaultSupplier(), 'id="sup" placeholder="Nombre del proveedor"'))}
      <div class="row"><input class="grow" id="iq" placeholder="Busca repuestos para agregar…"></div><div id="ir"></div><div class="hr"></div><div id="ls"></div>
      <div class="row" style="margin-top:8px"><button class="btn primary" id="save">Crear orden de compra</button></div>`, { wide: true });
    const draw = () => {
      $('#ls', m).innerHTML = lines.length ? `<table>${lines.map((l, i) => `<tr><td>${esc(l.name)}</td><td style="width:80px"><input type="number" min="1" value="${l.qty}" data-q="${i}"></td><td style="width:100px"><input type="number" step="1" value="${l.unit_cost}" data-c="${i}"></td><td><button class="btn sm danger" data-r="${i}">✕</button></td></tr>`).join('')}</table>` : '<div class="muted small">Aún no hay ítems.</div>';
      $$('[data-q]', m).forEach((x) => (x.onchange = () => (lines[x.dataset.q].qty = Number(x.value))));
      $$('[data-c]', m).forEach((x) => (x.onchange = () => (lines[x.dataset.c].unit_cost = Number(x.value))));
      $$('[data-r]', m).forEach((x) => (x.onclick = () => { lines.splice(x.dataset.r, 1); draw(); }));
    };
    $('#iq', m).oninput = (e) => {
      const q = e.target.value.toLowerCase();
      const hits = q ? all.filter((i) => `${i.name} ${i.sku} ${i.supplier_sku}`.toLowerCase().includes(q)).slice(0, 8) : [];
      $('#ir', m).innerHTML = hits.map((i) => `<div class="row" style="justify-content:space-between;padding:4px 0"><span>${esc(i.name)} <span class="muted small">${i.stock} en stock</span></span><button class="btn sm" data-a="${i.id}">Agregar</button></div>`).join('');
      $$('[data-a]', m).forEach((b) => (b.onclick = () => { const i = all.find((x) => x.id == b.dataset.a); lines.push({ item_id: i.id, name: i.name, qty: Math.max(1, i.min_stock * 2 - i.stock), unit_cost: i.cost }); draw(); }));
    };
    $('#save', m).onclick = act(async () => { if (!lines.length) throw new Error('Agrega al menos un ítem'); const po = await POST('/purchase-orders', { supplier: $('#sup', m).value, lines }); closeModal(); location.hash = '#/purchase-orders/' + po.id; });
    draw();
  };
}
async function pagePO(el, id) {
  const p = await GET('/purchase-orders/' + id);
  el.innerHTML = pageTop(`OC <span class="mono">${esc(p.number)}</span> ${statusPill(p.status, 'po')}`, `${p.status === 'draft' ? '<button class="btn" id="ord">Marcar como pedida</button>' : ''}${['draft', 'ordered', 'partial'].includes(p.status) ? '<button class="btn primary" id="rcv">Recepcionar</button>' : ''}<button class="btn" id="printdoc">Imprimir</button>`) + `
    <div class="card"><div class="muted">Proveedor: <b>${esc(p.supplier)}</b> · Creada el ${d(p.created_at)}</div>
    <table style="margin-top:10px"><tr><th>Ítem</th><th>SKU del proveedor</th><th class="right">Cantidad pedida</th><th class="right">Cantidad recibida</th><th class="right">Costo unitario neto</th><th class="right">Monto</th></tr>${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="mono">${esc(l.supplier_sku)}</td><td class="right">${l.qty}</td><td class="right">${l.received_qty}</td><td class="right">${money(l.unit_cost)}</td><td class="right">${money(l.qty * l.unit_cost)}</td></tr>`).join('')}
    <tr><td colspan="5"><b>Total</b></td><td class="right"><b>${money(p.total)}</b></td></tr></table></div>`;
  if ($('#ord')) $('#ord').onclick = act(async () => { await POST(`/purchase-orders/${id}/status`, { status: 'ordered' }); pagePO(el, id); });
  if ($('#rcv')) $('#rcv').onclick = () => {
    const m = modal(`<h2>Recepcionar ítems</h2><form id="rf">
      <table>${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="muted right">${l.received_qty}/${l.qty}</td><td style="width:90px"><input type="number" data-l="${l.id}" value="${l.qty - l.received_qty}" min="0" step="any" aria-label="Cantidad a recepcionar"></td></tr>`).join('')}</table>
      <div class="hr"></div><label class="check"><input type="checkbox" id="with-invoice"> Registrar factura del proveedor</label>
      <fieldset id="supplier-invoice" hidden disabled>
        <legend>Factura del proveedor</legend>
        <div class="grid g2">
          <div class="field"><label for="supplier-folio">Folio</label>${inp('folio', '', 'id="supplier-folio" required')}</div>
          <div class="field"><label for="supplier-date">Fecha</label>${inp('date', today(), 'id="supplier-date" type="date" required')}</div>
        </div>
        <div class="field"><label for="supplier-net">Neto</label>${inp('net', '', 'id="supplier-net" type="number" min="1" step="1" required aria-describedby="supplier-iva"')}</div>
        <p class="small muted" id="supplier-iva" aria-live="polite"></p>
      </fieldset>
      <div style="margin-top:10px"><button class="btn primary">Ingresar al stock</button></div></form>`);
    const invoice = $('#supplier-invoice', m);
    $('#with-invoice', m).onchange = (e) => { invoice.hidden = invoice.disabled = !e.target.checked; };
    const showIva = () => { $('#supplier-iva', m).textContent = 'IVA calculado: ' + money(ivaFromNet($('#supplier-net', m).value)); };
    $('#supplier-net', m).oninput = showIva;
    showIva();
    $('#rf', m).onsubmit = act(async () => {
      const lines = $$('[data-l]', m).map((x) => ({ line_id: Number(x.dataset.l), qty: Number(x.value) }));
      if (!lines.some((line) => line.qty > 0)) throw new Error('Ingresa una cantidad para recepcionar');
      const supplier_invoice = invoice.disabled ? undefined : form(invoice);
      await POST(`/purchase-orders/${id}/receive`, { lines, supplier_invoice });
      closeModal(); toast(supplier_invoice ? 'Stock y factura registrados' : 'Stock actualizado'); pagePO(el, id);
    });
  };
  $('#printdoc').onclick = () => printHTML(`<div class="doc">${docHead('Orden de compra', p.number, p.created_at)}<p><b>Proveedor:</b> ${esc(p.supplier)}</p><table><tr><th>Ítem</th><th>SKU del proveedor</th><th>Cantidad</th><th>Costo unitario</th></tr>${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${esc(l.supplier_sku)}</td><td>${l.qty}</td><td>${money(l.unit_cost)}</td></tr>`).join('')}</table><p><b>Total ${money(p.total)}</b></p></div>`);
}

// ------------------------------------------------------------------ appointments
async function pageAppointments(el) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const from = localDate(start);
  const to = localDate(start, 13);
  const rows = await GET(`/appointments?from=${from}&to=${to}`);
  const days = [...Array(14)].map((_, i) => localDate(start, i));
  el.innerHTML = pageTop('Agenda', '<button class="btn primary" id="new">+ Agendar cita</button>') + `<div class="grid g2">${days.map((day) => { const list = rows.filter((a) => a.starts_at.slice(0, 10) === day); return `<div class="card"><h3>${new Date(day + 'T12:00').toLocaleDateString('es-CL', { weekday: 'long', month: 'short', day: 'numeric' })}</h3>${list.map((a) => `<div class="note row" style="justify-content:space-between;${a.status === 'done' ? 'opacity:.55' : ''}"><div>${a.status === 'done' ? statusPill(a.status, 'appt') + ' ' : ''}<b>${esc(a.starts_at.slice(11, 16))}</b> ${esc(a.title)} ${a.source === 'ai' ? '<span class="pill brand">IA</span>' : ''}<div class="small muted">${esc(a.customer_name || '')} ${esc(a.customer_phone || '')} ${esc(a.notes)}</div></div><div class="row">${a.status === 'done' ? '' : `<button class="btn sm" data-done="${a.id}">Marcar realizada</button>`}<button class="btn sm danger" data-cx="${a.id}">✕</button></div></div>`).join('') || '<div class="muted small">—</div>'}</div>`; }).join('')}</div>`;
  $$('[data-done]', el).forEach((b) => (b.onclick = act(async () => { await PUT('/appointments/' + b.dataset.done, { status: 'done' }); toast('Cita marcada como realizada'); pageAppointments(el); })));
  $$('[data-cx]', el).forEach((b) => (b.onclick = act(async () => { await PUT('/appointments/' + b.dataset.cx, { status: 'cancelled' }); pageAppointments(el); })));
  $('#new').onclick = () => {
    const m = modal(`<h2>Agendar cita</h2><form id="af"><div class="grid g2">${field('Fecha', inp('date', from, 'type="date" required'))}${field('Hora', inp('time', '10:00', 'type="time" required'))}${field('Nombre del cliente', inp('name', '', 'required autofocus'))}${field('Teléfono', inp('phone', '', 'type="tel" placeholder="+56 9 1234 5678"'))}${field('Minutos', inp('minutes', 30, 'type="number"'))}${field('Motivo de la cita', inp('title', '', 'required placeholder="Pantalla de iPhone 13"'))}</div>${field('Notas', '<textarea name="notes"></textarea>')}<button class="btn primary">Agendar</button></form>`);
    $('#af', m).onsubmit = act(async (e) => { const f = form(e.target); await POST('/appointments', { ...f, starts_at: `${f.date}T${f.time}` }); closeModal(); pageAppointments(el); });
  };
}

// ------------------------------------------------------------------ reports
async function pageReports(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const r = await GET('/reports?' + q);
  const max = Math.max(1, ...r.daily.map((x) => x.revenue));
  el.innerHTML = pageTop('Reportes', `<form class="row" id="rf"><input type="date" name="from" value="${esc(r.from)}"><input type="date" name="to" value="${esc(r.to)}"><button class="btn">Aplicar</button><button type="button" class="btn" id="csv">Exportar CSV</button><a class="btn" href="#/impuestos">Ver impuestos</a></form>`) + `
  <div class="grid g4"><div class="card stat"><div class="n">${money(r.sales.net_revenue)}</div><div class="l">Ventas netas (sin IVA)</div></div><div class="card stat"><div class="n">${money(r.sales.gross_profit)}</div><div class="l">Utilidad bruta</div></div>
    <div class="card stat"><div class="n">${r.tickets_closed}<span class="muted" style="font-size:14px"> / ${r.tickets_created}</span></div><div class="l">OT cerradas / creadas</div></div><div class="card stat"><div class="n">${money(r.inventory_value)}</div><div class="l">Valor del inventario al costo</div></div></div>
  <div class="grid g2" style="margin-top:14px">
    <div class="card"><h2>Ventas diarias</h2>${r.daily.map((x) => `<div class="row small" style="margin:3px 0"><span style="width:84px">${d(x.day)}</span><div class="grow"><div class="bar" style="width:${(x.revenue / max) * 100}%"></div></div><span style="width:80px" class="right">${money(x.revenue)}</span></div>`).join('') || '<div class="muted">Sin ventas en el período.</div>'}</div>
    <div class="card"><h2>Medios de pago</h2><table>${r.payments_by_method.map((p) => `<tr><td>${esc(label('pay', p.method))}</td><td class="right">${money(p.amount)}</td></tr>`).join('') || '<tr><td class="muted">Sin registros</td></tr>'}</table>
      <h2 style="margin-top:14px">Resumen</h2><table><tr><td>Ventas</td><td class="right">${r.sales.invoices}</td></tr><tr><td>IVA de las ventas</td><td class="right">${money(r.sales.tax)}</td></tr><tr><td>Costo de ventas</td><td class="right">${money(r.sales.cogs)}</td></tr><tr><td>Saldos pendientes</td><td class="right">${money(r.sales.outstanding)}</td></tr></table></div>
    <div class="card"><h2>Equipos más reparados</h2><table>${r.top_repairs.map((x) => `<tr><td>${esc(label('device', x.device))}</td><td class="right">${x.n}</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}</table></div>
    <div class="card"><h2>Ítems más vendidos</h2><table>${r.top_items.map((x) => `<tr><td>${esc(x.description)}</td><td class="right">${x.qty}</td><td class="right">${money(x.revenue)}</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}</table></div>
    <div class="card"><h2>Órdenes abiertas por estado</h2><table>${r.tickets_by_status.filter((x) => !S.closed_statuses.includes(x.status)).map((x) => `<tr><td>${statusPill(x.status)}</td><td class="right">${x.n}</td></tr>`).join('')}</table>
      ${r.deposits_held ? `<p class="small muted" style="margin-bottom:0">Abonos en órdenes abiertas: <b>${money(r.deposits_held)}</b></p>` : ''}</div>
  </div>
  <div class="card" style="margin-top:14px"><h2>Utilidad por tipo de reparación</h2>${r.by_repair_type.length ? `<div class="table-wrap"><table><tr><th>Tipo de reparación</th><th class="right">Reparaciones</th><th class="right">Ingresos netos</th><th class="right">Costo de repuestos</th><th class="right">Utilidad</th><th class="right">Utilidad por reparación</th><th class="right">Margen</th></tr>
    ${r.by_repair_type.map((x) => `<tr><td>${esc(x.repair_type === 'Unspecified' ? 'Sin especificar' : x.repair_type)}</td><td class="right">${x.jobs}</td><td class="right">${money(x.revenue)}</td><td class="right">${money(x.cost)}</td><td class="right"><b>${money(x.profit)}</b></td><td class="right">${money(x.profit_per_job)}</td><td class="right">${x.margin_pct}%</td></tr>`).join('')}</table></div>` : '<div class="muted">Sin reparaciones vendidas en el período. Selecciona un tipo de reparación en cada OT para ver este desglose.</div>'}
    <p class="small muted" style="margin-bottom:0">Los ingresos de reparaciones se muestran sin IVA y con los descuentos aplicados.</p></div>
  <div class="card" style="margin-top:14px"><h2>Técnicos</h2>${r.by_technician.length ? `<div class="table-wrap"><table><tr><th>Técnico</th><th class="right">OT cerradas</th><th class="right">Horas registradas</th><th class="right">Ingresos netos</th><th class="right">Utilidad</th><th class="right">Ingresos por hora</th><th class="right">Comisión</th></tr>
    ${r.by_technician.map((x) => `<tr><td>${esc(x.tech)}</td><td class="right">${x.closed}</td><td class="right">${x.hours}</td><td class="right">${money(x.revenue)}</td><td class="right">${money(x.profit)}</td><td class="right">${x.hours ? money(x.revenue / x.hours) : '—'}</td><td class="right">${x.commission_rate ? `<b>${money(x.commission)}</b> <span class="small muted">(${x.commission_rate}% sobre ${esc(label('commission', x.commission_basis))})</span>` : '<span class="muted small">Sin tasa</span>'}</td></tr>`).join('')}</table></div>` : '<div class="muted">—</div>'}
    <p class="small muted" style="margin-bottom:0">Define las tasas en Configuración → Usuarios y la base de la comisión en Configuración → Órdenes de trabajo.</p></div>`;
  $('#rf').onsubmit = (e) => { e.preventDefault(); location.hash = '#/reports?' + new URLSearchParams(form(e.target)); };
  $('#csv').onclick = () => { const q2 = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`; const csv = ['day,invoices,revenue', ...r.daily.map((x) => `${x.day},${x.invoices},${x.revenue}`), '', 'repair_type,jobs,revenue,parts_cost,profit,margin_pct', ...r.by_repair_type.map((x) => [x.repair_type, x.jobs, x.revenue, x.cost, x.profit, x.margin_pct].map(q2).join(',')), '', 'technician,closed,hours,revenue,profit,commission', ...r.by_technician.map((x) => [x.tech, x.closed, x.hours, x.revenue, x.profit, x.commission].map(q2).join(','))].join('\n'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `sales-${r.from}-${r.to}.csv`; a.click(); };
}

// ------------------------------------------------------------------ settings
async function pageSettings(el, tab = 'store') {
  const tabs = [['store', 'Taller'], ['tickets', 'Órdenes de trabajo'], ['users', 'Usuarios'], ['ai', 'IA y API'], ['integrations', 'Webhooks'], ['parts', 'Proveedor'], ['tax', 'Tributario']];
  el.innerHTML = pageTop('Configuración') + `<div class="tabs">${tabs.map(([k, l]) => `<a href="#/settings/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</div><div id="tab"></div>`;
  const t = $('#tab');
  if (tab === 'tax') return pageTaxSettings(t);
  const saveForm = (f, fields) => act(async (e) => { const v = form(e.target); const patch = {}; for (const k of fields) patch[k] = v[k]; S = await PUT('/settings', patch); refreshLogo(); toast('Guardado'); });
  if (tab === 'store') {
    t.innerHTML = `<form class="card" id="sf"><div class="grid g2">${field('Nombre del taller', inp('store_name', S.store_name))}${field('Razón social', inp('store_legal_name', S.store_legal_name))}${field('RUT', inp('store_rut', formatRut(S.store_rut), 'placeholder="12.345.678-5"'))}${field('Giro', inp('store_giro', S.store_giro))}${field('Teléfono', inp('store_phone', S.store_phone, 'type="tel" placeholder="+56 9 1234 5678"'))}${field('Correo electrónico', inp('store_email', S.store_email))}${field('Dirección', inp('store_address', S.store_address))}${field('Horario', inp('store_hours', S.store_hours))}${field('IVA (%)', inp('tax_rate', S.tax_rate, 'type="number" step="0.001" min="0"'))}${field('Zona horaria (para el panel y los reportes)', inp('timezone', S.timezone, 'list="tzs" placeholder="America/Santiago"') + `<datalist id="tzs">${(Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : []).map((z) => `<option value="${z}">`).join('')}</datalist>`)}${field('URL pública (para enlaces de seguimiento)', inp('public_url', S.public_url, 'placeholder="https://servicio.mitaller.cl"'))}</div>
      ${field('Condiciones (se muestran al firmar y en los comprobantes)', `<textarea name="terms">${esc(S.terms)}</textarea>`)}<button class="btn primary">Guardar</button></form>`;
    $('#sf').onsubmit = saveForm($('#sf'), ['store_name', 'store_legal_name', 'store_rut', 'store_giro', 'store_phone', 'store_email', 'store_address', 'store_hours', 'currency', 'tax_rate', 'timezone', 'public_url', 'terms']);
  }
  if (tab === 'tickets') {
    t.innerHTML = `<form class="card" id="sf"><div class="grid g2">${field('Prefijo de OT', inp('ticket_prefix', S.ticket_prefix))}${field('Prefijo de venta', inp('invoice_prefix', S.invoice_prefix))}${field('Garantía predeterminada (días)', inp('default_warranty_days', S.default_warranty_days, 'type="number"'))}${field('Cargo por diagnóstico', inp('diagnostic_fee', S.diagnostic_fee, 'type="number" step="1"'))}</div>
      ${field('Estados (uno por línea, en el orden del flujo)', `<textarea name="ticket_statuses" rows="8">${esc(S.ticket_statuses.join('\n'))}</textarea>`)}
      ${field('Estados de cierre (uno por línea)', `<textarea name="closed_statuses">${esc(S.closed_statuses.join('\n'))}</textarea>`)}
      ${field('Estados que se informan al cliente (uno por línea)', `<textarea name="notify_statuses">${esc(S.notify_statuses.join('\n'))}</textarea>`)}
      ${field('Lista de chequeo del equipo (un ítem por línea)', `<textarea name="checklist" rows="8">${esc(S.checklist.join('\n'))}</textarea>`)}
      <div class="grid g2">${field('Tipos de reparación para los reportes de utilidad (uno por línea)', `<textarea name="repair_types" rows="8">${esc((S.repair_types || []).join('\n'))}</textarea>`)}
      ${field('Campos adicionales de la OT (uno por línea)', `<textarea name="ticket_custom_fields" rows="8" placeholder="VIN\nKilometraje\nColor">${esc((S.ticket_custom_fields || []).join('\n'))}</textarea>`)}</div>
      ${field('Base de la comisión del técnico', sel('commission_basis', [['profit', 'Utilidad (ingresos netos menos costo de repuestos)'], ['revenue', 'Ingresos sin IVA']], S.commission_basis))}
      <p class="small muted">Para enviar avisos por correo o SMS, configura el servicio de correo o Twilio en el servidor. Consulta el README.</p><button class="btn primary">Guardar</button></form>`;
    $('#sf').onsubmit = act(async (e) => { const v = form(e.target); const lines = (k) => v[k].split('\n').map((x) => x.trim()).filter(Boolean); S = await PUT('/settings', { ticket_prefix: v.ticket_prefix, invoice_prefix: v.invoice_prefix, default_warranty_days: v.default_warranty_days, diagnostic_fee: v.diagnostic_fee, ticket_statuses: lines('ticket_statuses'), closed_statuses: lines('closed_statuses'), notify_statuses: lines('notify_statuses'), checklist: lines('checklist'), repair_types: lines('repair_types'), ticket_custom_fields: lines('ticket_custom_fields'), commission_basis: v.commission_basis }); toast('Guardado'); });
  }
  if (tab === 'users') {
    const users = await GET('/users');
    t.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h2>Equipo</h2><button class="btn primary" id="nu">+ Agregar usuario</button></div><table><tr><th>Nombre</th><th>Correo electrónico</th><th>Rol</th><th class="right">Comisión</th><th>Estado</th><th></th></tr>${users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${esc(label('roles', u.role))}</td><td class="right">${u.commission_rate ? u.commission_rate + '%' : '—'}</td><td>${u.active ? '<span class="pill ok">Activo</span>' : '<span class="pill">Desactivado</span>'}</td><td class="right"><button class="btn sm" data-u="${u.id}">Editar</button></td></tr>`).join('')}</table>
      <p class="small muted"><b>Técnico</b> accede a las órdenes, los clientes y el punto de venta. <b>Encargado</b> también gestiona inventario, compras, reportes y anulaciones. <b>Administrador</b> también gestiona la configuración, los usuarios y las llaves de API. Puedes agregar usuarios sin límite.</p></div>`;
    const edit = (u) => { const m = modal(`<h2>${u ? 'Editar usuario' : 'Agregar usuario'}</h2><form id="uf">${field('Nombre', inp('name', u?.name, 'required autofocus'))}${field('Correo electrónico', inp('email', u?.email, 'type="email" required'))}${field('Rol', sel('role', Object.entries(LABELS.roles), u?.role || 'tech'))}${field(`Comisión (% sobre ${label('commission', S.commission_basis)} de sus reparaciones)`, inp('commission_rate', u?.commission_rate || 0, 'type="number" min="0" max="100" step="0.5"'))}${field(u ? 'Nueva contraseña (déjala en blanco para mantener la actual)' : 'Contraseña (mínimo 8 caracteres)', inp('password', '', `type="password" ${u ? '' : 'required minlength="8"'}`))}${u ? `<label class="check" style="margin-bottom:12px"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Activo</label>` : ''}<button class="btn primary">Guardar</button></form>`);
      $('#uf', m).onsubmit = act(async (e) => { const f = form(e.target); if (!f.password) delete f.password; u ? await PUT('/users/' + u.id, f) : await POST('/users', f); closeModal(); pageSettings(el, 'users'); }); };
    $('#nu').onclick = () => edit(null); $$('[data-u]', t).forEach((b) => (b.onclick = () => edit(users.find((u) => u.id == b.dataset.u))));
  }
  if (tab === 'ai') {
    const keys = await GET('/api-keys');
    const base = (S.public_url || location.origin).replace(/\/$/, '');
    t.innerHTML = `<div class="grid g2"><div class="card"><h2>Conectar Claude o ChatGPT</h2>
      <p>OpenRepairPOS incluye un <b>servidor MCP</b>. Los asistentes de IA pueden consultar órdenes de trabajo, cotizar reparaciones, agendar citas, revisar el stock y generar reportes.</p>
      <h3>1. Crea una llave</h3><p class="small">Crea una llave de API y cópiala. Se muestra una sola vez.</p>
      <h3>2. Agrega el conector</h3><div class="small"><b>Claude</b> (claude.ai o aplicación de escritorio): Configuración → Conectores → Agregar conector personalizado. Pega la URL de abajo.<br><b>ChatGPT</b>: Configuración → Aplicaciones y conectores → Avanzado → Modo desarrollador → Crear conector. Pega la URL y selecciona «Sin autenticación».<br><b>Claude Code</b>: <span class="mono">claude mcp add --transport http openrepairpos ${esc(base)}/mcp --header "Authorization: Bearer TU_LLAVE"</span></div>
      <div class="code" style="margin-top:8px">${esc(base)}/mcp/TU_LLAVE</div>
      <p class="small muted">Para conectarte desde Claude.ai o ChatGPT, el servidor debe estar disponible por HTTPS desde internet. Consulta el despliegue en el README. Protege la URL como una contraseña.</p></div>
      <div class="card"><div class="row" style="justify-content:space-between"><h2>Llaves de API</h2><button class="btn primary" id="nk">+ Crear llave</button></div><div id="newkey"></div>
      ${keys.length ? `<table><tr><th>Nombre</th><th>Llave</th><th>Último uso</th><th></th></tr>${keys.map((k) => `<tr><td>${esc(k.name)}</td><td class="mono">${esc(k.prefix)}…</td><td>${k.last_used_at ? dt(k.last_used_at) : 'Nunca'}</td><td class="right"><button class="btn sm danger" data-k="${k.id}">Revocar</button></td></tr>`).join('')}</table>` : '<div class="muted">Aún no hay llaves.</div>'}
      <p class="small muted">Las mismas llaves funcionan con la API REST. Usa <span class="mono">Authorization: Bearer orp_…</span> en cualquier ruta <span class="mono">/api/…</span>.</p></div></div>`;
    $('#nk').onclick = act(async () => { const name = prompt('Nombre de la llave (p. ej. "Claude", "ChatGPT", "Zapier")', 'Claude'); if (!name) return; const k = await POST('/api-keys', { name }); await pageSettings(el, 'ai'); $('#newkey').innerHTML = `<div class="card api-key" style="margin:10px 0"><b>Copia la llave ahora. Se muestra una sola vez.</b><div class="code" style="margin-top:6px">URL de MCP: ${esc(base)}/mcp/${esc(k.key)}\nLlave: ${esc(k.key)}</div><p class="small muted" style="margin:6px 0">Si tu asistente admite el encabezado Authorization: Bearer …, úsalo. La URL puede quedar en los registros.</p><button class="btn sm" id="cp">Copiar URL de MCP</button></div>`; $('#cp').onclick = () => navigator.clipboard.writeText(`${base}/mcp/${k.key}`).then(() => toast('Enlace copiado')); });
    $$('[data-k]', t).forEach((b) => (b.onclick = act(async () => { if (!confirm('¿Revocar esta llave? Los asistentes que la usan perderán el acceso.')) return; await DEL('/api-keys/' + b.dataset.k); pageSettings(el, 'ai'); })));
  }
  if (tab === 'integrations') {
    const events = {
      'ticket.created': 'Orden de trabajo creada',
      'ticket.status_changed': 'Estado de orden de trabajo actualizado',
      'ticket.deposit': 'Abono registrado',
      'invoice.created': 'Venta creada',
      'invoice.paid': 'Venta pagada',
      'invoice.voided': 'Venta anulada',
      'customer.created': 'Cliente creado',
      'appointment.booked': 'Cita agendada',
      'stock.low': 'Stock bajo',
    };
    const hooks = [...(S.webhooks || [])];
    const draw = () => {
      t.innerHTML = `<div class="card"><h2>Webhooks</h2><p>Envía eventos a otras aplicaciones, como Zapier, Make, n8n y Google Sheets, o a tus propios scripts. OpenRepairPOS envía una solicitud POST con JSON a cada URL cuando se producen los eventos seleccionados.</p>
        ${hooks.map((h, i) => `<div class="card" style="margin-bottom:10px;box-shadow:none"><div class="row"><input class="grow" data-url="${i}" value="${esc(h.url)}" placeholder="https://hooks.zapier.com/…"><button class="btn sm danger" data-del="${i}">Quitar</button></div>
          <div class="checks" style="margin-top:8px"><label class="check"><input type="checkbox" data-ev="${i}" value="*" ${(h.events || ['*']).includes('*') ? 'checked' : ''}> Todos los eventos</label>${Object.entries(events).map(([e, name]) => `<label class="check"><input type="checkbox" data-ev="${i}" value="${e}" ${(h.events || []).includes(e) ? 'checked' : ''}> ${name}</label>`).join('')}</div></div>`).join('') || '<div class="muted" style="margin-bottom:10px">Aún no hay webhooks.</div>'}
        <div class="row"><button class="btn" id="wadd">+ Agregar webhook</button><button class="btn primary" id="wsave">Guardar</button><button class="btn" id="wtest">Enviar evento de prueba</button></div>
        <p class="small muted">Cada solicitud lleva un cuerpo JSON <span class="mono">{ event, at, data }</span>. Configura la variable de entorno <span class="mono">WEBHOOK_SECRET</span> para firmar las solicitudes (encabezado <span class="mono">X-OpenRepairPOS-Signature</span>, HMAC-SHA256). Para otras integraciones, usa la API REST o las llaves MCP de la pestaña IA y API.</p></div>`;
      const collect = () => hooks.forEach((h, i) => { h.url = $(`[data-url="${i}"]`, t).value.trim(); const ev = $$(`[data-ev="${i}"]:checked`, t).map((x) => x.value); h.events = ev.includes('*') || !ev.length ? ['*'] : ev; });
      $('#wadd', t).onclick = () => { collect(); hooks.push({ url: '', events: ['*'] }); draw(); };
      $$('[data-del]', t).forEach((b) => (b.onclick = () => { collect(); hooks.splice(Number(b.dataset.del), 1); draw(); }));
      $('#wsave', t).onclick = act(async () => { collect(); S = await PUT('/settings', { webhooks: hooks.filter((h) => h.url) }); toast('Webhooks guardados'); });
      $('#wtest', t).onclick = act(async () => { await POST('/webhooks/test'); toast('Evento de prueba enviado a los webhooks guardados'); });
    };
    draw();
  }
  if (tab === 'parts') {
    t.innerHTML = `<form class="card" id="sf"><h2>Búsqueda de repuestos</h2>
      <label class="check"><input type="checkbox" name="supplier_search_enabled" ${S.supplier_search_enabled ? 'checked' : ''}> Habilitar búsqueda de repuestos</label>
      <div class="field"><label for="supplier-name">Nombre del proveedor</label>${inp('supplier_search_name', S.supplier_search_name, 'id="supplier-name"')}</div>
      <div class="field"><label for="supplier-url">URL de búsqueda</label>${inp('supplier_search_url', S.supplier_search_url, 'id="supplier-url" type="url" aria-describedby="supplier-url-help" placeholder="https://proveedor.example/buscar?q={query}"')}</div>
      <p class="small muted" id="supplier-url-help">Incluye {query} donde va la búsqueda. Se reemplaza por el SKU del proveedor o, si está vacío, por el nombre del ítem.</p>
      <button class="btn primary">Guardar</button></form>`;
    $('#sf').onsubmit = saveForm($('#sf'), ['supplier_search_enabled', 'supplier_search_name', 'supplier_search_url']);
  }

}

window.closeModal = closeModal;
boot();
