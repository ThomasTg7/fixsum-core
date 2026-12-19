/* Fixsum web app — plain JavaScript, no build step. Edit and reload. */
'use strict';

// ------------------------------------------------------------------ helpers
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let S = {}; // settings
let ME = null;
const isDemoWorkshop = location.pathname === '/taller';
const clp = new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', useGrouping: 'always', minimumFractionDigits: 0, maximumFractionDigits: 0,
});
const money = (n) => clp.format(Number(n) || 0);
const pesoFormat = new Intl.NumberFormat('es-CL', { useGrouping: 'always', maximumFractionDigits: 0 });
const PESO_FIELDS = new Set(['estimate', 'deposit', 'cost', 'price', 'net', 'iva', 'total', 'gross', 'amount', 'unit_price', 'unit_cost',
  'received', 'discount', 'employer_cost', 'gross_salary', 'non_taxable', 'impuesto_unico', 'iva_remanente_inicial', 'diagnostic_fee']);
function pesoValue(value) {
  const plain = String(value).replace(/[.$\s]/g, '').replace('−', '-');
  return /^-?\d+$/.test(plain) && Number.isSafeInteger(Number(plain)) ? Number(plain) : null;
}
// Accepts the Chilean "40.845,32" and the plain "40845.32" for values with decimals such as the UF.
function decimalValue(value) {
  let text = String(value).trim().replace(/\s/g, '');
  if (!text) return null;
  if (text.includes(',')) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
}
const numberValue = (input) => input.hasAttribute('data-clp') ? pesoValue(input.value)
  : input.hasAttribute('data-decimal') ? decimalValue(input.value) : input.value === '' ? null : Number(input.value);
function formatPesoInput(input) {
  const value = pesoValue(input.value);
  const { min, max } = input.dataset;
  const error = input.value && value === null ? 'Ingresa un monto en pesos enteros.'
    : value !== null && min !== undefined && value < Number(min) ? `El mínimo es ${money(min)}.`
    : value !== null && max !== undefined && value > Number(max) ? `El máximo es ${money(max)}.` : '';
  input.setCustomValidity(error);
  if (value === null || (value === 0 && input.value.startsWith('-'))) return;
  const after = input.value.slice(input.selectionEnd).replace(/\D/g, '').length;
  const display = pesoFormat.format(value);
  if (input.value === display) return;
  input.value = display;
  let caret = display.length;
  for (let remaining = after; caret > 0 && remaining > 0;) if (/\d/.test(display[--caret])) remaining--;
  input.setSelectionRange(caret, caret);
}
function setPeso(input, value) {
  input.value = value == null ? '' : pesoFormat.format(value);
  formatPesoInput(input);
}
document.addEventListener('input', (event) => { if (event.target.matches('input[data-clp]')) formatPesoInput(event.target); }, true);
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
    Sale: 'Venta', Void: 'Anulación de venta', 'PO received': 'Recepción de orden de compra', 'Purchase received': 'Compra ingresada',
    Received: 'Recibido', Damaged: 'Dañado', 'Returned to supplier (RMA)': 'Devuelto al proveedor (RMA)', Lost: 'Perdido', Correction: 'Corrección',
  },
};
const label = (group, value) => group && Object.hasOwn(LABELS[group], value) ? LABELS[group][value] : value;

async function api(method, url, body, signal) {
  const r = await fetch('/api' + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith('/login') && !url.startsWith('/setup')) {
    ME = null;
    if (isDemoWorkshop) location.replace('/#taller-demo');
    else boot();
    throw new Error('Sesión cerrada');
  }
  if (!r.ok) {
    const message = typeof data?.error === 'string' && data.error;
    throw Object.assign(new Error(message || `Error en la solicitud (${r.status})`), { status: message ? r.status : undefined });
  }
  return data;
}
const GET = (u) => api('GET', u);
const POST = (u, b = {}) => api('POST', u, b);
const PUT = (u, b = {}) => api('PUT', u, b);
const DEL = (u) => api('DELETE', u);

async function copyLink(url, title) {
  try {
    await navigator.clipboard.writeText(url);
    toast('Enlace copiado');
  } catch {
    const dialog = modal(`<h2>${esc(title)}</h2>${field('Copia este enlace para compartirlo', inp('share_url', url, 'readonly autofocus'))}`);
    $('input', dialog).select();
  }
}

function noticeMarkup() {
  return `<div class="notice" hidden>
    <span class="notice-icon" aria-hidden="true"></span>
    <p class="notice-text" aria-hidden="true"></p>
    <button type="button" class="btn icon-btn notice-close" aria-label="Cerrar aviso">${icon('close')}</button>
  </div><span class="sr-only" role="status"></span>`;
}

function toast(msg, err = false) {
  const dialogFeedback = $$('.modal[open] .modal-feedback').at(-1);
  const region = dialogFeedback || $('#toast');
  const notice = $('.notice', region);
  const status = $('[role="status"]', region);
  const returnFocus = document.activeElement;
  notice.dataset.tone = err ? 'error' : 'success';
  $('.notice-icon', notice).innerHTML = icon(err ? 'alert' : 'check');
  $('.notice-text', notice).textContent = msg;
  notice.hidden = false;
  status.textContent = err ? `Error. ${msg}` : msg;

  const close = $('.notice-close', notice);
  function dismiss() {
    const restore = document.activeElement === close;
    clearTimeout(notice.dismissTimer);
    notice.onpointerleave = notice.onfocusout = null;
    notice.hidden = true;
    status.textContent = '';
    if (restore && returnFocus?.isConnected && !notice.contains(returnFocus)) {
      returnFocus.focus({ preventScroll: true });
    }
  }
  const duration = err ? 7500 : 4500;
  function scheduleDismiss() {
    clearTimeout(notice.dismissTimer);
    notice.dismissTimer = setTimeout(() => {
      if (!notice.matches(':hover, :focus-within')) dismiss();
    }, duration);
  }
  close.onclick = dismiss;
  clearTimeout(notice.dismissTimer);
  const automatic = !err || !dialogFeedback;
  notice.onpointerleave = notice.onfocusout = automatic ? scheduleDismiss : null;
  if (automatic) scheduleDismiss();
}
const ICONS = {
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M9 21v-7h6v7"/>',
  work: '<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1M9 11h6m-6 4h6"/>',
  pos: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18m-14 5h4"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 5a3 3 0 0 1 0 6m2 3a4 4 0 0 1 3 4v2"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9m4-15.75-8 4.5"/>',
  tag: '<path d="M3 5v6l9 9 8-8-9-9H5a2 2 0 0 0-2 2Z"/><circle cx="7.5" cy="7.5" r=".8"/>',
  cart: '<path d="M3 4h2l2.2 10h11.6L21 7H6"/><circle cx="9" cy="19" r="1.3"/><circle cx="17" cy="19" r="1.3"/>',
  receipt: '<path d="M5 3h14v18l-3-2-4 2-4-2-3 2V3Zm4 5h6m-6 5h6"/>',
  chart: '<path d="M4 4v16h16M8 15v-3m5 3V9m5 6V6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1m-8.6 8.6-2.1 2.1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5M12 16.5h.01"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  logout: '<path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m5-12 4 4-4 4m4-4H9"/>',
};
const icon = (name) => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

const skeletonRows = (count = 3) => Array.from({ length: count }, () => '<div class="skeleton-row"><i></i><span><i></i><i></i></span><i></i></div>').join('');
function loadingView(path) {
  const dashboard = path === '/';
  return `<div role="status" class="sr-only">Cargando página…</div><div class="loading-view" aria-hidden="true">
    <div class="skeleton-title"><i></i><i></i></div>
    ${dashboard ? `<div class="dashboard-stats">${'<div class="card skeleton-stat"><i></i><i></i><i></i></div>'.repeat(4)}</div>` : ''}
    <div class="card">${skeletonRows(4)}</div></div>`;
}
function form(el) {
  const o = {};
  for (const i of $$('[name]', el)) {
    if (i.type === 'checkbox') o[i.name] = i.checked;
    else if (i.type === 'number' || i.hasAttribute('data-clp') || i.hasAttribute('data-decimal')) o[i.name] = numberValue(i);
    else o[i.name] = i.value;
  }
  return o;
}
// Run an async action from a button/form with error toast.
const act = (fn) => async (e) => {
  e?.preventDefault?.();
  const target = e?.currentTarget;
  const b = e?.submitter || (target?.tagName === 'BUTTON' || target?.tagName === 'SELECT' || target?.tagName === 'INPUT' ? target : null);
  if (b?.disabled) return;
  if (b) { b.disabled = true; b.setAttribute('aria-busy', 'true'); }
  try { await fn(e); } catch (err) { if (err.message !== 'Sesión cerrada') toast(err.message, true); } finally {
    if (b) { b.disabled = false; b.removeAttribute('aria-busy'); }
  }
};
function modal(html, { wide, nested = false } = {}) {
  const m = nested ? document.createElement('dialog') : $('#modal');
  if (nested) { m.className = 'modal'; m.dataset.nested = ''; document.body.append(m); }
  m.innerHTML = `<div class="card ${wide ? 'wide' : ''}"><button type="button" class="btn icon-btn modal-close" data-action="close-modal" aria-label="Cerrar">${icon('close')}</button>${html}<div class="modal-feedback">${noticeMarkup()}</div></div>`;
  const heading = $('h2', m);
  if (heading) { heading.id = nested ? 'nested-modal-title' : 'modal-title'; m.setAttribute('aria-labelledby', heading.id); }
  else m.removeAttribute('aria-labelledby');
  if (!m.open) m.showModal();
  m.dataset.dirty = '';
  m.dataset.route = location.hash;
  m.oninput = () => { m.dataset.dirty = '1'; };
  m.onchange = m.oninput;
  m.onclick = (e) => { if (e.target === m) dismissModal(m); };
  m.oncancel = (e) => { e.preventDefault(); dismissModal(m); };
  $('[autofocus]', m)?.focus();
  return m.firstElementChild;
}
function dismissModal(m = $('#modal')) {
  if (m.dataset.dirty && !confirm('¿Cerrar y descartar los cambios sin guardar?')) return;
  closeModal(m);
}
function closeModal(m = $('#modal')) {
  if (m.id === 'modal') $$('.modal[data-nested]').reverse().forEach((dialog) => closeModal(dialog));
  if (m.open) m.close();
  if (m.hasAttribute('data-nested')) m.remove();
  else m.replaceChildren();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#side.open')) showMenu(false, true); });
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-action]');
  if (!a) return;
  if (a.dataset.action === 'close-modal') dismissModal(a.closest('dialog') || undefined);
  if (a.dataset.action === 'menu') showMenu(a.getAttribute('aria-expanded') !== 'true', true);
  if (a.dataset.action === 'close-menu') showMenu(false, true);
  if (a.dataset.action === 'retry-page') route();
  if (a.dataset.action === 'retry-boot') boot();
  if (a.dataset.action === 'clock') toggleClock(e);
});
const pendingPosSales = new Map();
const pendingReceipts = new Map();
window.addEventListener('beforeunload', (e) => {
  if (!pendingPosSales.size && !pendingReceipts.size && !$('dialog[open][data-dirty="1"], #tf[data-dirty="1"]')) return;
  e.preventDefault();
  e.returnValue = '';
});
const newOperationId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

function bindReceipt(el, { url, id, title, confirmed, reload }) {
  const userId = ME.id;
  const page = location.hash;
  const key = userId + ':' + url;
  const retry = $('[data-receipt-retry]', el);
  const start = $$('[data-receipt-start]', el);
  const sync = () => {
    const pending = pendingReceipts.has(key);
    retry.hidden = !pending;
    start.forEach((button) => { button.hidden = pending; });
  };
  function showRetry() {
    const pending = pendingReceipts.get(key);
    if (!pending) return;
    const m = modal(`<h2>${title}</h2><p>No se pudo confirmar el registro. Reintenta con los mismos datos antes de volver a cobrar.</p>
      <p><strong>${money(pending.body.amount)}</strong> · ${esc(label('pay', pending.body.method))}</p>
      <button type="button" class="btn primary" autofocus>Reintentar registro</button>`);
    $('.primary', m).onclick = act(() => submit());
  }
  async function submit(data) {
    if (ME?.id !== userId || !el.isConnected) return;
    const previous = pendingReceipts.get(key);
    if (!previous && !data) return;
    const pending = previous || { body: { ...data, operation_id: newOperationId() }, sending: false };
    if (pending.sending) return;
    pendingReceipts.set(key, pending);
    pending.sending = true;
    sync();
    const dialog = $('#modal').firstElementChild;
    try {
      const result = await api('POST', url, pending.body, AbortSignal.timeout(15000));
      if (result?.id !== id) throw new Error('Respuesta de registro incompleta');
    } catch (error) {
      pending.sending = false;
      if ([400, 404, 409].includes(error.status)) {
        pendingReceipts.delete(key);
        sync();
        if (data === undefined && dialog?.isConnected) closeModal();
        throw error;
      }
      if (dialog?.isConnected && ME?.id === userId) {
        // Keep the confirmed amount and payment details fixed until the server answers.
        if (data !== undefined) showRetry();
        else toast('Sigue pendiente la confirmación. Puedes reintentar.', true);
      }
      return;
    }
    pendingReceipts.delete(key);
    sync();
    if (ME?.id !== userId || location.hash !== page) return;
    if (dialog?.isConnected) closeModal();
    toast(confirmed);
    if (el.isConnected) await reload();
    else await route();
  }
  retry.onclick = showRetry;
  sync();
  return submit;
}
const field = (label, input) => `<label class="field"><span class="field-label">${esc(label)}</span>${input}</label>`;
function peso(name, value, attrs = '') {
  const safeAttrs = attrs.replace(/\b(?:type|step|inputmode)="[^"]*"/g, '').replace(/\b(min|max)="/g, 'data-$1="');
  return `<input name="${name}" type="text" inputmode="${/\bmin="\d/.test(attrs) ? 'numeric' : 'text'}" data-clp autocomplete="off" value="${value === '' || value == null ? '' : esc(pesoFormat.format(value))}" ${safeAttrs}>`;
}
const inp = (name, value = '', attrs = '') => PESO_FIELDS.has(name) && attrs.includes('type="number"')
  ? peso(name, value, attrs)
  : `<input name="${name}" value="${esc(value)}" ${attrs}>`;
const sel = (name, opts, value) => `<select name="${name}">${opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`; }).join('')}</select>`;
const dur = (min) => { const m = Math.round(min || 0); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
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
  try {
    const st = await GET('/status');
    if (st.setup_required) return renderSetup(st);
    const session = await fetch('/api/me');
    if (session.status === 401) {
      if (isDemoWorkshop) return location.replace('/#taller-demo');
      return renderLogin(st.store_name);
    }
    if (!session.ok) throw new Error('No se pudo revisar la sesión');
    ME = await session.json();
    S = await GET('/settings');
    return route();
  } catch (err) {
    if (err.message === 'Sesión cerrada') return;
    $('#app').innerHTML = '<div class="auth"><div class="card"><h1>No pudimos abrir el taller</h1><p class="muted">Revisa tu conexión con el servidor.</p><button class="btn primary" data-action="retry-boot">Reintentar</button></div></div>';
  }
}
function renderSetup(st = {}) {
  if (!st.setup_ready) {
    $('#app').innerHTML = '<div class="auth"><div class="card"><h1>Falta el código de instalación</h1><p>Configura SETUP_CODE en el servidor y vuelve a abrir esta página.</p><button class="btn primary" data-action="retry-boot">Reintentar</button></div></div>';
    return;
  }
  $('#app').innerHTML = `<div class="auth"><form class="card" id="f">
    <div class="appearance-bar"><span class="logo-mark" aria-hidden="true"></span>${themeControl()}</div>
    <h1>Te damos la bienvenida a Fixsum</h1><p class="muted">Crea la cuenta de administrador de tu taller.</p>
    ${field('Nombre del taller', inp('store_name', '', 'required autofocus'))}
    ${field('Tu nombre', inp('name', '', 'required'))}
    ${field('Correo electrónico', inp('email', '', 'type="email" required'))}
    ${field('Contraseña (mínimo 8 caracteres)', inp('password', '', 'type="password" minlength="8" required'))}
    ${field('Código de configuración', inp('setup_code', '', 'type="password" required autocomplete="off"'))}
    <label class="check" style="margin-bottom:14px"><input type="checkbox" name="sample_data"> Cargar datos de ejemplo (órdenes de trabajo, repuestos y precios)</label>
    <button class="btn primary" style="width:100%;justify-content:center">Crear mi taller</button>
    <p class="small muted" style="margin-bottom:0">Puedes completar los datos de tu taller y ajustar el IVA en Configuración.</p></form></div>`;
  $('#f').onsubmit = act(async (e) => { await POST('/setup', { ...form(e.target), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }); boot(); });
}
function renderLogin(name) {
  $('#app').innerHTML = `<div class="auth"><form class="card" id="f">
    <div class="appearance-bar"><span class="logo-mark" aria-hidden="true"></span>${themeControl()}</div>
    <h1>${esc(name || 'Fixsum')}</h1><p class="muted">Inicia sesión para continuar.</p>
    ${field('Correo electrónico', inp('email', '', 'type="email" required autofocus'))}
    ${field('Contraseña', inp('password', '', 'type="password" required'))}
    <div class="row"><button class="btn primary">Iniciar sesión</button><a class="btn" href="/cotizar">Cotizar reparación</a></div></form></div>`;
  $('#f').onsubmit = act(async (e) => { await POST('/login', form(e.target)); boot(); });
}

// ------------------------------------------------------------------ router & layout
const NAV = [
  ['Taller', [
    ['#/', 'Panel', 'tech', 'home'], ['#/tickets', 'Órdenes de trabajo', 'tech', 'work', 'Órdenes'],
    ['#/pos', 'Punto de venta', 'tech', 'pos', 'Venta'], ['#/customers', 'Clientes', 'tech', 'users'],
    ['#/appointments', 'Agenda', 'tech', 'calendar'],
  ]],
  ['Inventario', [
    ['#/inventory', 'Inventario', 'tech', 'box'], ['#/prices', 'Lista de precios', 'tech', 'tag'],
    ['#/purchase-orders', 'Órdenes de compra', 'manager', 'cart'],
  ]],
  ['Administración', [
    ['#/invoices', 'Ventas', 'tech', 'receipt'], ['#/gastos', 'Gastos', 'manager', 'receipt'],
    ['#/reports', 'Reportes', 'manager', 'chart'], ['#/impuestos', 'Impuestos', 'manager', 'chart'],
    ['#/settings', 'Configuración', 'admin', 'settings'],
  ]],
];
const navLink = ([href, title, , symbol, short], compact = false) =>
  `<a href="${href}" data-nav>${icon(symbol)}<span>${compact && short || title}</span></a>`;
const ROUTES = [
  [/^\/$/, pageDashboard], [/^\/tickets$/, pageTickets], [/^\/tickets\/new$/, pageNewTicket], [/^\/tickets\/(\d+)$/, pageTicket],
  [/^\/customers$/, pageCustomers], [/^\/customers\/(\d+)$/, pageCustomer], [/^\/inventory$/, pageInventory], [/^\/inventory\/(\d+)$/, pageItem],
  [/^\/prices$/, pagePrices], [/^\/pos$/, pagePOS], [/^\/invoices$/, pageInvoices], [/^\/invoices\/(\d+)$/, pageInvoice],
  [/^\/purchase-orders$/, pagePOs], [/^\/purchase-orders\/(\d+)$/, pagePO], [/^\/appointments$/, pageAppointments],
  [/^\/gastos$/, pageGastos], [/^\/reports$/, pageReports], [/^\/impuestos$/, pageImpuestos], [/^\/settings(?:\/(\w+))?$/, pageSettings],
];
window.addEventListener('hashchange', () => ME && route());
const mobileNav = matchMedia('(max-width: 820px)');
mobileNav.addEventListener('change', () => showMenu(false));

function clockContents() {
  const time = ME.clocked_in ? ME.clock_in : ME.clock_out;
  return `<div class="clock-status"><span class="stat-icon ${ME.clocked_in ? 'green' : ''}">${icon('clock')}</span><span><b>${ME.clocked_in ? 'Jornada activa' : 'Fuera de jornada'}</b>${time ? `<small>${ME.clocked_in ? 'Entrada' : 'Última salida'} · ${esc(dt(time))}</small>` : '<small>Marca la entrada para iniciar tu jornada.</small>'}</span></div>
    <button type="button" class="btn ${ME.clocked_in ? '' : 'primary'}" data-action="clock">${ME.clocked_in ? 'Marcar salida' : 'Marcar entrada'}</button>`;
}
let clockPending = false;
async function toggleClock(event) {
  if (clockPending || !ME) return;
  const buttons = $$('[data-action="clock"]');
  clockPending = true;
  for (const button of buttons) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
  const focused = event.target.closest('button');
  const box = focused?.closest('[data-clock]');
  try {
    const state = await POST('/clock/' + (ME.clocked_in ? 'out' : 'in'));
    if (!ME) return;
    Object.assign(ME, state);
    $$('[data-clock]').forEach((panel) => { panel.innerHTML = clockContents(); });
    if (box?.isConnected) $('[data-action="clock"]', box).focus({ preventScroll: true });
    toast(state.clocked_in ? 'Entrada registrada' : 'Salida registrada');
  } catch (err) { if (err.message !== 'Sesión cerrada') toast(err.message, true); }
  finally {
    clockPending = false;
    for (const button of buttons) { button.disabled = false; button.removeAttribute('aria-busy'); }
  }
}

function showMenu(open, moveFocus = false) {
  const side = $('#side');
  if (!side) return;
  const isOpen = open && mobileNav.matches;
  const toggle = $('[data-action="menu"]');
  side.classList.toggle('open', isOpen);
  side.inert = mobileNav.matches && !isOpen;
  $('#main').inert = isOpen;
  toggle.setAttribute('aria-expanded', String(isOpen));
  $('#menu-backdrop').hidden = !isOpen;
  if (moveFocus) (isOpen ? $('.side-close', side) : toggle).focus();
}

// When the sidebar is taller than the screen (an iPad in landscape), it scrolls with the page and then
// stays put with its bottom in view, so every link and the clock are reachable by scrolling the page.
function fitSide() {
  const side = $('#side');
  if (side) side.style.setProperty('--side-top', `${Math.min(0, Math.round(innerHeight - side.offsetHeight))}px`);
}
function shell() {
  if ($('#main')) return $('#main');
  $('#app').innerHTML = `<div class="shell">
    <button type="button" id="menu-backdrop" class="menu-backdrop" data-action="close-menu" aria-label="Cerrar menú" tabindex="-1" hidden></button>
    <aside class="side" id="side"><div class="side-header"><a class="logo" href="#/" data-nav><span class="logo-mark" aria-hidden="true"></span><span><b id="shop-name">${esc(S.store_name)}</b><small>Fixsum</small></span></a>
      <button type="button" class="btn icon-btn side-close" data-action="close-menu" aria-label="Cerrar menú">${icon('close')}</button></div>
      <nav class="desktop-nav" aria-label="Menú del taller">${NAV.map(([group, links]) => `<div class="nav-group"><p>${group}</p>${links.filter(([, , role]) => isRole(role)).map((link) => navLink(link)).join('')}</div>`).join('')}</nav>
      <div class="foot"><div class="account-row"><div class="account-name"><span class="account-avatar" aria-hidden="true">${esc(ME.name.trim().slice(0, 1).toUpperCase())}</span><span><b>${esc(ME.name)}</b><small>${esc(label('roles', ME.role))}</small></span></div><button type="button" class="btn icon-btn" id="logout" aria-label="Cerrar sesión" title="Cerrar sesión">${icon('logout')}</button></div>
        <div class="clock-panel compact" data-clock>${clockContents()}</div>
        ${themeControl()}</div>
    </aside>
    ${isDemoWorkshop ? '<div class="workspace-main"><div class="workshop-demo-bar"><span>Modo demo · Usa datos ficticios</span><a href="/">Volver al inicio</a></div>' : ''}
    <main id="main" tabindex="-1"></main>${isDemoWorkshop ? '</div>' : ''}
    <nav class="dock" aria-label="Navegación rápida">${NAV[0][1].slice(0, 4).map((link) => navLink(link, true)).join('')}
      <button type="button" data-action="menu" aria-controls="side" aria-expanded="false">${icon('more')}<span>Más</span></button>
    </nav></div>`;
  drawTimerBadge();
  fitSide();
  if (typeof ResizeObserver === 'function') new ResizeObserver(fitSide).observe($('#side'));
  if (!fitSide.bound) { fitSide.bound = true; addEventListener('resize', fitSide); }
  $('#logout').onclick = act(async () => {
    await POST('/logout');
    ME = null;
    if (isDemoWorkshop) location.replace('/#taller-demo');
    else boot();
  });
  $('.side').addEventListener('click', (e) => { if (e.target.closest('[data-nav]') && $('.side.open')) showMenu(false, true); });
  return $('#main');
}
function refreshLogo() { const name = $('#shop-name'); if (name) name.textContent = S.store_name; document.title = `${S.store_name} · Fixsum`; }
function drawTimerBadge() {
  let b = $('#timer-badge');
  if (!b) { b = document.createElement('a'); b.id = 'timer-badge'; b.className = 'timer-badge'; $('.desktop-nav')?.after(b); }
  const r = ME.running_timer;
  b.hidden = !r;
  if (r) { b.href = '#/tickets/' + r.ticket_id; b.innerHTML = `${icon('clock')}<span>Temporizador · ${esc(r.number)}</span>`; }
}
async function route() {
  const requestedHash = location.hash;
  const intake = $('#tf[data-dirty="1"]');
  const dialog = $('dialog[open][data-dirty="1"]');
  const editingHash = intake?.dataset.route ?? dialog?.dataset.route;
  if (editingHash != null && editingHash !== requestedHash && !confirm('¿Salir y descartar los cambios sin guardar?')) {
    history.replaceState(null, '', editingHash);
    return;
  }
  const path = requestedHash.replace(/^#/, '').split('?')[0] || '/';
  const need = [[/^\/settings/, 'admin'], [/^\/(reports|purchase-orders|gastos|impuestos)(\/|$)/, 'manager']].find(([re]) => re.test(path))?.[1];
  const main = shell();
  closeModal();
  showMenu(false);
  const previousPath = main.dataset.path;
  main.dataset.path = path;
  const section = '#' + (path.match(/^\/[\w-]*/)?.[0] || '/');
  $$('nav [data-nav]').forEach((a) => {
    const current = a.getAttribute('href') === section;
    a.classList.toggle('on', current);
    if (current) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  $('[data-action="menu"]').classList.toggle('on', !$('.dock a.on'));
  const page = document.createElement('div');
  const changed = previousPath && previousPath !== path;
  page.className = changed ? 'page page-transition' : 'page';
  page.innerHTML = loadingView(path);
  main.replaceChildren(page);
  if (changed) { window.scrollTo(0, 0); main.focus({ preventScroll: true }); }
  if (need && !isRole(need)) { page.innerHTML = pageTop('Sin acceso') + `<div class="card empty">Esta página requiere el rol ${esc(LABELS.roles[need])}. Pídele acceso al administrador del taller.</div>`; return; }
  for (const [re, fn] of ROUTES) {
    const m = path.match(re);
    if (m) {
      try { await fn(page, ...m.slice(1)); } catch (e) {
        if (page.isConnected && e.message !== 'Sesión cerrada') page.innerHTML = pageTop('No pudimos cargar la página') + `<div class="card empty" role="alert"><p>${esc(e.message)}</p><button class="btn" data-action="retry-page">Reintentar</button></div>`;
      }
      return;
    }
  }
  page.innerHTML = pageTop('Página no encontrada') + '<a class="btn" href="#/">Volver al panel</a>';
}
const pageTop = (title, actions = '') => `<header class="top"><h1>${title}</h1>${actions ? `<div class="actions">${actions}</div>` : ''}</header>`;
const searchBox = (attrs) => `<span class="search-box">${icon('search')}<input type="search" ${attrs}></span>`;

function resultLoader(box, request, render) {
  let timer;
  let version = 0;
  return function load(delay = 0) {
    clearTimeout(timer);
    const current = ++version;
    const refresh = async () => {
      if (!box.isConnected) return;
      box.setAttribute('aria-busy', 'true');
      try {
        const rows = await request();
        if (box.isConnected && current === version) render(rows);
      } catch (error) {
        if (box.isConnected && current === version && error.message !== 'Sesión cerrada') {
          box.innerHTML = `<div class="empty" role="alert"><p>${esc(error.message)}</p><button type="button" class="btn sm">Reintentar</button></div>`;
          $('button', box).onclick = () => load();
        }
      } finally {
        if (current === version) box.removeAttribute('aria-busy');
      }
    };
    if (delay) timer = setTimeout(refresh, delay);
    else return refresh();
  };
}

// ------------------------------------------------------------------ dashboard
async function pageDashboard(el) {
  const x = await GET('/dashboard');
  if (!el.isConnected) return;
  const date = new Intl.DateTimeFormat('es-CL', { dateStyle: 'full' }).format(new Date());
  const stats = [
    ['Órdenes abiertas', x.open_tickets, 'work', 'info'],
    ['Atrasadas', x.overdue, 'clock', x.overdue ? 'red' : ''],
    ['Listas para retiro', x.ready_for_pickup, 'check', 'green'],
    ['Ventas de hoy', money(x.today_revenue), 'pos', 'green'],
  ];
  el.innerHTML = `<header class="dashboard-hero"><div class="hero-intro"><p>${esc(date)}</p><h1>Panel del taller</h1></div>
    <div class="hero-actions"><a class="btn primary" href="#/tickets/new">${icon('plus')}Nueva orden</a><a class="btn" href="#/pos">${icon('pos')}Nueva venta</a></div></header>
    <section class="card clock-panel" data-clock aria-label="Jornada de trabajo">${clockContents()}</section>
    <div class="dashboard-stats">${stats.map(([label, value, symbol, tone]) => `<div class="card stat"><span class="stat-icon ${tone}">${icon(symbol)}</span><div class="l">${label}</div><div class="n">${value}</div></div>`).join('')}</div>
    <div class="split dashboard-content">
      <section class="card ticket-card"><header class="section-header"><h2>Reparaciones abiertas</h2><a class="text-link" href="#/tickets">Ver órdenes${icon('right')}</a></header>${ticketList(x.recent)}</section>
      <div class="grid dashboard-aside">
        <section class="card"><header class="section-header"><h2>Citas de hoy</h2><a class="text-link" href="#/appointments">Agenda${icon('right')}</a></header>
          ${x.today_appointments.length ? x.today_appointments.map((a) => `<div class="activity-row"><b>${esc(a.starts_at.slice(11, 16))}</b><div><b>${esc(a.title)}</b><div class="small muted">${esc(a.customer_name || '')}</div></div></div>`).join('') : '<div class="overview-empty">'+ icon('calendar') + '<span>Sin citas agendadas.</span></div>'}</section>
        <section class="card"><header class="section-header"><h2>Stock bajo</h2>${isRole('manager') ? `<a class="text-link" href="#/purchase-orders">Reposición${icon('right')}</a>` : ''}</header>
          ${x.low_stock.slice(0, 6).map((i) => `<div class="activity-row stock-row"><span>${esc(i.name)}</span><span class="pill ${i.stock <= 0 ? 'bad' : 'warn'}">${i.stock} disp.</span></div>`).join('') || '<div class="overview-empty">'+ icon('box') + '<span>Hay stock suficiente.</span></div>'}</section>
        <section class="card"><h2>Órdenes por estado</h2>${x.by_status.map((s) => `<div class="activity-row stock-row">${statusPill(s.status)}<b>${s.n}</b></div>`).join('') || '<div class="muted">Sin órdenes abiertas.</div>'}</section>
      </div>
    </div>`;
}
// statusPicker: show a status selector beside each row (Órdenes de trabajo list)
// so the status can be changed without opening the order.
function ticketList(rows, { statusPicker = false } = {}) {
  if (!rows.length) return '<div class="empty">Sin órdenes de trabajo.</div>';
  const due = (t) => t.due_date ? `<small class="${t.overdue ? 'overdue-text' : ''}">${t.overdue ? 'Atrasada · ' : 'Entrega · '}${esc(d(t.due_date))}</small>` : '';
  const statuses = (t) => [...new Set([...S.ticket_statuses, t.status])];
  return `<ul class="ticket-list ${statusPicker ? 'with-picker' : ''}">${rows.map((t) => `<li class="ticket-item"><a class="ticket-row" href="#/tickets/${t.id}">
    <span class="ticket-icon">${icon('work')}</span>
    <span class="ticket-main"><strong>${esc([t.brand, t.model].join(' ').trim() || label('device', t.device_type))}</strong>
      <span class="ticket-meta">${esc(t.number)} · ${esc(t.customer_name)}${t.assigned_name ? ` · ${esc(t.assigned_name)}` : ''}</span>
      ${t.issue ? `<span class="ticket-issue">${esc(t.issue)}</span>` : ''}</span>
    ${statusPicker ? '' : `<span class="ticket-status">${statusPill(t.status)}${due(t)}</span>`}
    <span class="ticket-next">${icon('right')}</span></a>
    ${statusPicker ? `<div class="ticket-quick"><label class="status-picker tone-${LANE_TONES[t.status] || 'info'}"><span class="sr-only">Estado de ${esc(t.number)}</span>
      <select data-status-of="${t.id}" data-current="${esc(t.status)}">${statuses(t).map((s) => `<option value="${esc(s)}" ${s === t.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>${due(t)}</div>` : ''}</li>`).join('')}</ul>`;
}
function bindStatusPickers(root, reload) {
  $$('[data-status-of]', root).forEach((select) => (select.onchange = async () => {
    const status = select.value;
    const picker = select.closest('.status-picker');
    select.disabled = true;
    try {
      await PUT('/tickets/' + select.dataset.statusOf, { status });
      select.dataset.current = status;
      picker.className = `status-picker tone-${LANE_TONES[status] || 'info'}`;
      toast(`Estado actualizado: ${status}`);
      // A closed status drops out of "Solo abiertas", so refresh the list after a moment.
      if (S.closed_statuses.includes(status)) setTimeout(reload, 900);
    } catch (error) {
      select.value = select.dataset.current;
      if (error.message !== 'Sesión cerrada') toast(error.message, true);
    } finally {
      select.disabled = false;
    }
  }));
}
const bindRows = (el) => $$('tr[data-href]', el).forEach((tr) => {
  const cell = tr.cells[0];
  if (cell && !cell.querySelector('a')) {
    const link = document.createElement('a');
    link.href = tr.dataset.href;
    link.append(...cell.childNodes);
    cell.append(link);
  }
  tr.onclick = (e) => { if (!e.target.closest('a, button, input, select, textarea')) location.hash = tr.dataset.href; };
});

// ------------------------------------------------------------------ tickets
// The chosen view and filters are remembered on this device, so coming back to
// Órdenes de trabajo (or reloading) opens the board again if that was the last view.
const TICKET_PREFS = 'orp_ticket_prefs';
function ticketPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(TICKET_PREFS) || '{}');
    const legacy = localStorage.getItem('orp_ticket_view');
    return { view: saved.view || legacy || 'list', status: saved.status || '', assigned_to: saved.assigned_to || '', open: saved.open !== false };
  } catch { return { view: 'list', status: '', assigned_to: '', open: true }; }
}
function saveTicketPrefs(prefs) {
  try { localStorage.setItem(TICKET_PREFS, JSON.stringify(prefs)); } catch { /* Storage can be disabled. */ }
}

async function pageTickets(el) {
  const prefs = ticketPrefs();
  const fromUrl = new URLSearchParams(location.hash.split('?')[1] || '').get('vista');
  let view = fromUrl === 'tablero' || (!fromUrl && prefs.view === 'kanban') ? 'kanban' : 'list';
  const users = await GET('/users');
  if (!el.isConnected) return;
  el.innerHTML = pageTop('Órdenes de trabajo', `<a class="btn primary" href="#/tickets/new">${icon('plus')}Nueva orden</a>`) + `
    <form class="card ticket-filters" id="flt">
      <div class="filters-top">${searchBox('name="q" aria-label="Buscar órdenes de trabajo" placeholder="Busca por cliente, OT, equipo o IMEI…"')}
        <div class="segmented" aria-label="Vista de órdenes"><button type="button" data-v="list" aria-pressed="${view === 'list'}">Lista</button><button type="button" data-v="kanban" aria-pressed="${view === 'kanban'}">Tablero</button></div>
      </div>
      <details class="filter-details"><summary>Filtros</summary><div class="row filter-row">
        ${field('Estado', sel('status', [['', 'Todos los estados'], ...S.ticket_statuses], prefs.status))}
        ${field('Técnico', sel('assigned_to', [['', 'Todos los técnicos'], ...users.map((u) => [u.id, u.name])], prefs.assigned_to))}
      </div></details>
      <label class="check open-filter"><input type="checkbox" name="open" ${prefs.open ? 'checked' : ''}> Solo abiertas</label>
    </form><div id="res" class="search-results"><div class="card" aria-hidden="true">${skeletonRows()}</div><span class="sr-only" role="status">Cargando órdenes…</span></div>`;
  const filters = $('#flt', el);
  const results = $('#res', el);
  if (prefs.status || prefs.assigned_to) $('.filter-details', el).open = true;
  const remember = () => {
    const f = form(filters);
    saveTicketPrefs({ view, status: f.status, assigned_to: f.assigned_to, open: f.open });
    // Keep the view in the address too, so back/forward and shared links open the same view.
    const hash = view === 'kanban' ? '#/tickets?vista=tablero' : '#/tickets';
    if (location.hash !== hash) history.replaceState(null, '', hash);
  };
  remember();
  const load = resultLoader(results, () => {
    const f = form(filters);
    const qs = new URLSearchParams({ q: f.q, status: f.status, open: f.open ? '1' : '' });
    if (f.assigned_to) qs.set('assigned_to', f.assigned_to);
    return GET('/tickets?' + qs);
  }, (rows) => {
    results.innerHTML = view === 'kanban' ? kanban(rows, form(filters)) : `<div class="card ticket-card">${ticketList(rows, { statusPicker: true })}</div>`;
    if (view === 'kanban') bindKanban(results, load);
    else bindStatusPickers(results, load);
  });
  filters.oninput = (e) => { if (e.target.name !== 'q') remember(); load(e.target.name === 'q' ? 180 : 0); };
  filters.onsubmit = (e) => { e.preventDefault(); load(); };
  $$('[data-v]', el).forEach((b) => (b.onclick = () => {
    if (view === b.dataset.v) return;
    view = b.dataset.v;
    $$('[data-v]', el).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    remember();
    load();
  }));
  await load();
}
const LANE_TONES = { Nuevo: 'brand', 'Esperando aprobación': 'warn', 'Esperando repuestos': 'warn', 'Listo para retiro': 'ok', Entregado: 'ok', Cancelado: 'muted' };
const initials = (name) => String(name || '').trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
function kanban(rows, f = {}) {
  // Show every open status as a lane, plus closed ones only when they hold cards.
  const statuses = f.status ? [f.status] : S.ticket_statuses.filter((s) => !S.closed_statuses.includes(s) || rows.some((r) => r.status === s));
  const extra = [...new Set(rows.map((r) => r.status))].filter((s) => !statuses.includes(s));
  const card = (t) => `<article class="kcard ${t.overdue ? 'overdue' : ''}" draggable="true" data-id="${t.id}" data-status="${esc(t.status)}">
      <a class="kcard-link" href="#/tickets/${t.id}"><span class="kcard-top"><span class="mono">${esc(t.number)}</span>${t.assigned_name ? `<span class="avatar" title="${esc(t.assigned_name)}">${esc(initials(t.assigned_name))}</span>` : ''}</span>
        <strong>${esc([t.brand, t.model].join(' ').trim() || label('device', t.device_type))}</strong>
        ${t.issue ? `<span class="kcard-issue">${esc(t.issue)}</span>` : ''}
        <span class="kcard-foot"><span>${icon('users')}${esc(t.customer_name || 'Sin cliente')}</span>${t.due_date ? `<span class="${t.overdue ? 'overdue-text' : ''}">${icon('clock')}${t.overdue ? 'Atrasada · ' : ''}${esc(d(t.due_date))}</span>` : ''}</span></a>
      <label class="kcard-move"><span class="sr-only">Mover ${esc(t.number)} a</span><select data-move="${t.id}">${[...statuses, ...extra].map((s) => `<option value="${esc(s)}" ${s === t.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
    </article>`;
  return `<p class="kanban-hint small muted">Arrastra una tarjeta a otra columna para cambiar su estado.</p>
    <div class="kanban">${[...statuses, ...extra].map((s) => {
      const list = rows.filter((r) => r.status === s);
      return `<section class="lane tone-${LANE_TONES[s] || 'info'}" data-status="${esc(s)}" aria-label="${esc(s)}">
        <header class="lane-head"><span class="lane-dot"></span><h3>${esc(s)}</h3><span class="lane-count">${list.length}</span></header>
        <div class="lane-cards">${list.map(card).join('') || '<p class="lane-empty">Sin órdenes</p>'}</div></section>`;
    }).join('')}</div>`;
}
function bindKanban(root, reload) {
  const move = async (id, status) => {
    try {
      await PUT('/tickets/' + id, { status });
      toast(`Estado actualizado: ${status}`);
    } catch (error) {
      if (error.message !== 'Sesión cerrada') toast(error.message, true);
    }
    await reload();
  };
  $$('.kcard', root).forEach((c) => {
    c.ondragstart = (e) => { e.dataTransfer.setData('text', c.dataset.id); e.dataTransfer.effectAllowed = 'move'; c.classList.add('dragging'); };
    c.ondragend = () => c.classList.remove('dragging');
  });
  $$('.lane', root).forEach((l) => {
    l.ondragover = (e) => { e.preventDefault(); l.classList.add('drop'); };
    l.ondragleave = (e) => { if (!l.contains(e.relatedTarget)) l.classList.remove('drop'); };
    l.ondrop = (e) => {
      e.preventDefault();
      l.classList.remove('drop');
      const id = e.dataTransfer.getData('text');
      const from = $(`.kcard[data-id="${CSS.escape(id)}"]`, root)?.dataset.status;
      if (id && from !== l.dataset.status) move(id, l.dataset.status);
    };
  });
  // Phones can't drag, so each card also has a small "move to" selector.
  $$('[data-move]', root).forEach((s) => (s.onchange = () => move(s.dataset.move, s.value)));
}

function customerPicker(container, onPick, { canCreate = true, nested = false } = {}) {
  container.innerHTML = `<div class="customer-search">${searchBox('id="cq" aria-label="Buscar cliente" placeholder="Nombre, teléfono o RUT" autocomplete="off"')}${canCreate ? `<button type="button" class="btn" id="cnew">${icon('plus')}Nuevo cliente</button>` : ''}</div><div id="cres" class="search-results"></div>`;
  const input = $('#cq', container);
  const results = $('#cres', container);
  const load = resultLoader(results, () => {
    const q = input.value.trim();
    return q ? GET('/customers?q=' + encodeURIComponent(q)) : null;
  }, (rows) => {
    results.innerHTML = !rows ? '' : rows.length ? `<div class="customer-results">${rows.slice(0, 8).map((c) => `<button type="button" class="customer-result" data-id="${c.id}"><span class="ticket-icon">${icon('users')}</span><span><b>${esc(c.first_name)} ${esc(c.last_name)}</b><small>${esc(c.phone || c.email)}</small></span>${icon('right')}</button>`).join('')}</div>` : `<p class="muted small search-empty">${canCreate ? 'Sin resultados. Puedes crear un cliente.' : 'Sin resultados. Prueba buscar por nombre o RUT.'}</p>`;
    $$('[data-id]', results).forEach((b) => (b.onclick = () => onPick(rows.find((c) => c.id === Number(b.dataset.id)))));
  });
  input.oninput = () => load(input.value.trim() ? 160 : 0);
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); load(); } };
  if (canCreate) $('#cnew', container).onclick = () => editCustomer(null, onPick, input.value, { nested });
}
function editCustomer(c, done, prefill = '', { nested = false } = {}) {
  const isPhone = /^[\d\s()+-]+$/.test(prefill);
  const m = modal(`<h2>${c ? 'Editar cliente' : 'Nuevo cliente'}</h2><form id="cf"><div class="grid g2">
    ${field('Nombre', inp('first_name', c?.first_name || (!isPhone ? prefill.split(' ')[0] : ''), 'required autofocus'))}${field('Apellido', inp('last_name', c?.last_name || (!isPhone ? prefill.split(' ').slice(1).join(' ') : '')))}
    ${field('Teléfono', inp('phone', c?.phone || (isPhone ? prefill : ''), 'type="tel" placeholder="+56 9 1234 5678"'))}${field('Correo electrónico', inp('email', c?.email, 'type="email"'))}
    ${field('Empresa', inp('company', c?.company))}${field('Dirección', inp('address', c?.address))}${field('RUT', inp('rut', formatRut(c?.rut), 'placeholder="12.345.678-5"'))}${field('Giro', inp('giro', c?.giro))}</div>
    ${field('Notas', `<textarea name="notes">${esc(c?.notes)}</textarea>`)}
    <div class="row"><button class="btn primary">Guardar</button><button type="button" class="btn" data-action="close-modal">Cancelar</button></div></form>`, { nested });
  $('#cf', m).onsubmit = act(async (e) => { const r = c ? await PUT('/customers/' + c.id, form(e.target)) : await POST('/customers', form(e.target)); closeModal(m.closest('dialog')); done(r); });
}

const CATALOG_LABELS = { brand: 'Marca', model: 'Modelo', issue: 'Problema frecuente', repair: 'Servicio o tipo de reparación' };
const otherChoice = '@other';
const addChoice = '@add';
// Prices for a service that does not depend on the phone, such as a liquid-damage cleaning.
const anyChoice = '@any';
const ANY_LABELS = { brand: 'Cualquier marca', model: 'Cualquier modelo' };
const anyBrand = (brand) => brand || ANY_LABELS.brand;
const anyModel = (model) => model || ANY_LABELS.model;

function catalogField(kind, { required = false } = {}) {
  const title = CATALOG_LABELS[kind];
  const other = { brand: 'Otra marca', model: 'Otro modelo', issue: 'Describe el problema', repair: 'Otro servicio o reparación' }[kind];
  const search = kind === 'model' ? `<div class="model-search" hidden>${field('Buscar modelo', '<input type="search" autocomplete="off" maxlength="100" placeholder="Ej. S24 Ultra">')}<span class="sr-only" role="status"></span></div>` : '';
  return `<div class="catalog-field" data-catalog="${kind}">${search}${field(title, `<select ${required ? 'required' : ''}></select>`)}
    <div class="catalog-other" hidden>${field(other, '<input maxlength="100" disabled>')}</div></div>`;
}

// allowAny: let brand and model be "any" (stored as an empty value), used by the price list.
function bindTicketCatalog(root, initial, defaults = {}, { allowAny = false } = {}) {
  let catalog = initial;
  const fields = new Map($$('[data-catalog]', root).map((node) => [node.dataset.catalog, {
    select: $('select', node), custom: $('.catalog-other input', node), panel: $('.catalog-other', node),
    search: $('.model-search', node),
  }]));
  const folded = (value) => String(value ?? '').trim().toLocaleLowerCase('es-CL');
  const current = (kind) => {
    const field = fields.get(kind);
    if (!field || field.select.value === anyChoice) return '';
    return field.select.value === otherChoice ? field.custom.value.trim() : field.select.value;
  };
  const anyAllowed = (kind) => allowAny && Object.hasOwn(ANY_LABELS, kind);
  const values = (kind) => {
    if (kind !== 'model') return catalog[{ brand: 'brands', issue: 'issues', repair: 'repairs' }[kind]];
    const brand = folded(current('brand'));
    const type = root.elements.device_type?.value || defaults.device_type;
    return catalog.models.filter((m) => folded(m.brand) === brand && (!m.device_type || !type || m.device_type === type)).map((m) => m.name);
  };
  const searchText = (value) => folded(value).normalize('NFD').replace(/\p{M}/gu, '');
  function reveal(field) {
    const other = field.select.value === otherChoice;
    field.panel.hidden = field.custom.disabled = !other;
    field.custom.required = other;
  }
  function fill(kind, selected) {
    const f = fields.get(kind);
    if (!f) return;
    const options = new Map(values(kind).map((value) => [folded(value), value]));
    const selectedOption = options.get(folded(selected));
    let visible = [...options.values()];
    if (f.search) {
      f.search.hidden = options.size < 15;
      const query = f.search.hidden ? '' : searchText($('input', f.search).value);
      const status = $('[role="status"]', f.search);
      status.textContent = '';
      if (query) {
        const words = query.split(/\s+/);
        visible = visible.filter((value) => {
          const name = searchText(value);
          return words.every((word) => name.includes(word));
        });
        status.textContent = visible.length === 1 ? '1 modelo encontrado' : `${visible.length} modelos encontrados`;
        if (selectedOption && !visible.includes(selectedOption)) visible.unshift(selectedOption);
      }
    }
    const prompt = visible.length || !f.search || f.search.hidden
      ? `Selecciona ${CATALOG_LABELS[kind].toLowerCase()}` : 'Sin coincidencias';
    const brandIsAny = kind === 'model' && anyAllowed('model') && fields.get('brand')?.select.value === anyChoice;
    f.select.replaceChildren(new Option(prompt, ''), ...(anyAllowed(kind) ? [new Option(ANY_LABELS[kind], anyChoice)] : []),
      ...visible.map((value) => new Option(value, value)), new Option('Otro…', otherChoice));
    f.select.add(new Option('Agregar al catálogo…', addChoice));
    f.select.value = brandIsAny || (anyAllowed(kind) && selected === anyChoice) ? anyChoice : selectedOption ?? (selected ? otherChoice : '');
    // Any brand always means any model too.
    f.select.disabled = brandIsAny;
    if (f.search && brandIsAny) f.search.hidden = true;
    f.previous = f.select.value;
    if (f.select.value === otherChoice) f.custom.value = selected;
    reveal(f);
  }
  function refreshModel(selected = '') {
    const search = fields.get('model')?.search;
    if (search) $('input', search).value = '';
    fill('model', selected);
  }
  for (const [kind, f] of fields) {
    fill(kind, defaults[kind] || '');
    if (f.search) {
      const search = $('input', f.search);
      search.oninput = () => fill(kind, current(kind));
      search.onkeydown = (event) => {
        if (event.key === 'Enter') { event.preventDefault(); f.select.focus(); }
      };
    }
    f.select.onchange = () => {
      if (f.select.value === addChoice) {
        f.select.value = f.previous;
        const brand = current('brand');
        if (kind === 'model' && !brand) { toast('Selecciona la marca antes de agregar un modelo', true); fields.get('brand').select.focus(); return; }
        const panel = modal(`<h2>Agregar al catálogo</h2><form>${field(CATALOG_LABELS[kind], '<input name="name" maxlength="100" required autofocus>')}${kind === 'model' ? `<p class="muted">Marca: ${esc(brand)}</p>` : ''}<button class="btn primary">Guardar opción</button></form>`, { nested: !!root.closest('dialog') });
        $('form', panel).onsubmit = act(async (e) => {
          const { name } = form(e.target);
          catalog = await POST('/ticket-options', { kind, name, brand });
          if (!root.isConnected) return;
          closeModal(panel.closest('dialog'));
          if (kind === 'model') $('input', f.search).value = '';
          fill(kind, name.trim());
          if (kind === 'brand') refreshModel();
          f.select.focus();
        });
        return;
      }
      f.previous = f.select.value;
      reveal(f);
      if (kind === 'brand') refreshModel();
      if (f.select.value === otherChoice) f.custom.focus();
    };
    if (kind === 'brand') f.custom.onchange = () => refreshModel(current('model'));
  }
  return { current, set: fill, refreshModel };
}

async function pageNewTicket(el) {
  const pre = new URLSearchParams(location.hash.split('?')[1] || '');
  const customerId = pre.get('customer');
  const [users, prices, catalog, selectedCustomer] = await Promise.all([GET('/users'), GET('/prices'), GET('/ticket-options'), customerId ? GET('/customers/' + encodeURIComponent(customerId)) : null]);
  if (!el.isConnected) return;
  let customer = selectedCustomer;
  const steps = ['Cliente', 'Equipo y problema', 'Presupuesto y entrega'];
  el.innerHTML = `<a class="back-link" href="#/tickets">${icon('back')}Órdenes de trabajo</a>` + pageTop('Nueva orden de trabajo') + `<form id="tf" class="intake" novalidate>
    <ol class="intake-steps" aria-label="Pasos de la orden">${steps.map((name, i) => `<li data-progress="${i}"><span>${i + 1}</span>${name}</li>`).join('')}</ol>
    <section class="card intake-section" data-step="0"><h2 tabindex="-1">Cliente</h2><div id="cust"></div><p class="field-error" id="customer-error" role="alert" hidden>Selecciona un cliente o crea uno nuevo.</p><p><a href="/privacidad" target="_blank">Aviso de privacidad del taller</a></p></section>
    <section class="card intake-section" data-step="1" hidden><h2 tabindex="-1">Equipo y problema</h2><div class="grid g3">
      <div>${field('Tipo de equipo', sel('device_type', Object.entries(LABELS.device), 'Phone'))}<div class="catalog-other" id="other-device" hidden>${field('Otro tipo de equipo', inp('device_other', '', 'maxlength="100" disabled'))}</div></div>
      ${catalogField('brand')}${catalogField('model')}</div>
      ${catalogField('issue', { required: true })}
      ${field('Detalles que informó el cliente (opcional)', '<textarea name="issue_notes" placeholder="Ej. ocurre solo cuando carga"></textarea>')}
      <details class="disclosure"><summary>Identificación y prioridad del equipo</summary><div class="grid g3">
        ${field('IMEI / Número de serie', inp('serial'))}${S.can_capture_passcode ? field('Clave de desbloqueo o patrón (opcional)', inp('passcode', '', 'type="password" autocomplete="new-password" maxlength="128"')) : ''}${field('Prioridad', sel('priority', Object.entries(LABELS.priority), 'normal'))}${customInputs()}
      </div></details>
      ${S.checklist.length ? `<details class="disclosure"><summary>Lista de chequeo de recepción</summary><div class="checks">${S.checklist.map((c, i) => `<label class="check"><input type="checkbox" name="chk_${i}"> ${esc(c)}</label>`).join('')}</div></details>` : ''}
    </section>
    <section class="card intake-section" data-step="2" hidden><h2 tabindex="-1">Presupuesto y entrega</h2>
      <div class="grid g2">${catalogField('repair')}
      ${prices.length ? field('Usar precio de referencia', '<select id="pp"></select>') : ''}
      ${field('Presupuesto (CLP)', inp('estimate', '', 'type="number" step="1" min="0" inputmode="numeric" placeholder="0"'))}
      ${field('Fecha estimada de entrega', inp('due_date', localDate(new Date(), 1), 'type="date"'))}</div>
      <details class="disclosure"><summary>Abono, técnico y garantía</summary>
        ${field('Abono recibido (CLP)', inp('deposit', '', 'type="number" step="1" min="0" inputmode="numeric" placeholder="0"'))}${field('Medio de pago', sel('deposit_method', PAY_METHODS, 'cash'))}
        ${field('Asignar a', sel('assigned_to', [['', 'Sin asignar'], ...users.filter((u) => u.active).map((u) => [u.id, u.name])], ''))}
        ${field('Garantía (días)', inp('warranty_days', S.default_warranty_days, 'type="number" min="0"'))}</details>
    </section><div class="form-actions"><a href="#/tickets" class="btn" id="intake-cancel">Cancelar</a><button type="button" class="btn" id="intake-back" hidden>${icon('back')}Atrás</button><button type="button" class="btn primary" id="intake-next">Continuar${icon('right')}</button><button class="btn primary" id="intake-save" hidden>${icon('check')}Crear orden</button></div></form>`;
  const formEl = $('#tf', el);
  const choices = bindTicketCatalog(formEl, catalog);
  formEl.elements.device_type.onchange = () => {
    const other = formEl.elements.device_type.value === 'Other';
    $('#other-device', formEl).hidden = formEl.elements.device_other.disabled = !other;
    formEl.elements.device_other.required = other;
    choices.refreshModel();
    if (other) formEl.elements.device_other.focus();
  };
  const priceSelect = $('#pp', el);
  let step = 0;
  function showStep(index, focus = true) {
    formEl.dataset.direction = index < step ? 'back' : 'forward';
    step = index;
    $$('[data-step]', formEl).forEach((panel) => { panel.hidden = Number(panel.dataset.step) !== step; });
    $$('[data-progress]', formEl).forEach((marker) => {
      const i = Number(marker.dataset.progress);
      marker.classList.toggle('complete', i < step);
      if (i === step) marker.setAttribute('aria-current', 'step');
      else marker.removeAttribute('aria-current');
    });
    $('#intake-cancel', el).hidden = step !== 0;
    $('#intake-back', el).hidden = step === 0;
    $('#intake-next', el).hidden = step === steps.length - 1;
    $('#intake-save', el).hidden = step !== steps.length - 1;
    if (step === 2 && priceSelect) {
      const current = priceSelect.value;
      // An empty brand or model in the price list fits any device.
      const fits = (kind, value) => !value || !choices.current(kind) || value.toLowerCase() === choices.current(kind).toLowerCase();
      const matching = prices.filter((p) => (!p.device_type || p.device_type === formEl.elements.device_type.value)
        && fits('brand', p.brand) && fits('model', p.model));
      priceSelect.replaceChildren(new Option(matching.length ? 'Sin precio de referencia' : 'Sin precios para este equipo', ''),
        ...matching.map((p) => new Option(`${p.brand ? `${p.brand} ${anyModel(p.model)}` : 'Cualquier equipo'} · ${[p.repair, p.variant].filter(Boolean).join(' · ')} (${money(p.price)})`, p.id)));
      if (matching.some((p) => String(p.id) === current)) priceSelect.value = current;
      else clearPriceReference();
    }
    if (focus) $(`[data-step="${step}"] h2`, formEl).focus();
  }
  function validate(index) {
    if (index === 0 && !customer) {
      showStep(index, false);
      $('#customer-error', el).hidden = false;
      $('#cq', el).focus();
      return false;
    }
    const invalid = $(':is(input, select, textarea):invalid:not([disabled])', $(`[data-step="${index}"]`, formEl));
    if (invalid) { showStep(index, false); invalid.reportValidity(); return false; }
    return true;
  }
  $('#intake-next', el).onclick = () => { if (validate(step)) showStep(step + 1); };
  $('#intake-back', el).onclick = () => showStep(step - 1);
  showStep(0, false);
  const showCustomer = (c) => {
    if (customer?.id !== c.id) formEl.dataset.dirty = '1';
    customer = c;
    $('#customer-error', el).hidden = true;
    $('#cust', el).innerHTML = `<div class="customer-selected"><span class="ticket-icon">${icon('check')}</span><div><b>${esc(c.first_name)} ${esc(c.last_name)}</b><div class="muted small">${esc(c.phone)} ${esc(c.email)}</div></div><button type="button" class="btn sm" id="chg">Cambiar</button></div>`;
    $('#chg', el).onclick = () => { customer = null; customerPicker($('#cust', el), showCustomer); $('#cq', el).focus(); };
  };
  customer ? showCustomer(customer) : customerPicker($('#cust', el), showCustomer);
  function clearPriceReference() { delete formEl.dataset.price; delete formEl.dataset.priceItem; delete formEl.dataset.priceDesc; }
  if (priceSelect) priceSelect.onchange = (e) => {
    const p = prices.find((x) => x.id == e.target.value);
    if (!p) { clearPriceReference(); return; }
    // A general price keeps the device the customer brought in.
    if (p.brand) choices.set('brand', p.brand);
    if (p.brand && p.model) choices.set('model', p.model); else if (p.brand) choices.refreshModel(choices.current('model'));
    choices.set('repair', p.repair);
    setPeso(formEl.elements.estimate, p.price);
    formEl.elements.warranty_days.value = p.warranty_days;
    formEl.dataset.priceItem = p.item_id || '';
    formEl.dataset.priceDesc = [p.repair, [p.brand, p.model].filter(Boolean).join(' '), p.variant].filter(Boolean).join(' · ');
    formEl.dataset.price = p.price;
  };
  formEl.dataset.route = location.hash;
  formEl.addEventListener('input', () => { formEl.dataset.dirty = '1'; });
  formEl.addEventListener('change', () => { formEl.dataset.dirty = '1'; });
  formEl.onsubmit = act(async (e) => {
    if (step !== 2) { if (validate(step)) showStep(step + 1); return; }
    if (![0, 1, 2].every(validate)) return;
    const f = form(e.target);
    const pre_checklist = {}; S.checklist.forEach((c, i) => (pre_checklist[c] = !!f['chk_' + i]));
    const items = e.target.dataset.price ? [{ description: e.target.dataset.priceDesc, unit_price: Number(e.target.dataset.price), kind: 'labor' }] : [];
    // If the price-list entry is linked to a part, reserve it; the repair price covers part + labor.
    if (e.target.dataset.priceItem) items[0] = { item_id: Number(e.target.dataset.priceItem), description: e.target.dataset.priceDesc, unit_price: Number(e.target.dataset.price) };
    const t = await POST('/tickets', { customer_id: customer.id, device_type: f.device_type === 'Other' ? f.device_other.trim() : f.device_type, brand: choices.current('brand'), model: choices.current('model'), serial: f.serial, passcode: f.passcode, priority: f.priority, issue: [choices.current('issue'), f.issue_notes.trim()].filter(Boolean).join('\n'), estimate: f.estimate || 0, due_date: f.due_date, assigned_to: f.assigned_to ? Number(f.assigned_to) : null, warranty_days: f.warranty_days, pre_checklist, items, repair_type: choices.current('repair'), custom: readCustom(e.target), deposit: f.deposit ? { amount: f.deposit, method: f.deposit_method } : null });
    delete formEl.dataset.dirty;
    toast('Orden de trabajo ' + t.number + ' creada');
    location.hash = '#/tickets/' + t.id;
  });
}

async function pageTicket(el, id) {
  const [t, users, notifications] = await Promise.all([GET('/tickets/' + id), GET('/users'), GET(`/tickets/${id}/notifications`)]);
  if (!el.isConnected) return;
  const trackUrl = !t.tracking_revoked_at && Date.parse(t.tracking_expires_at) > Date.now() ? `${S.public_url ? S.public_url.replace(/\/$/, '') : location.origin}/track/${t.tracking_code}` : '';
  const shareUrl = trackUrl && t.demo_tracking_grant ? trackUrl + '?demo=' + encodeURIComponent(t.demo_tracking_grant) : trackUrl;
  const chk = (obj) => Object.keys(obj).length ? Object.entries(obj).map(([k, v]) => `<span class="pill ${v ? 'ok' : 'bad'}">${v ? '✓' : '✗'} ${esc(k)}</span>`).join(' ') : '<span class="muted">Sin registro</span>';
  el.innerHTML = `<a class="back-link" href="#/tickets">${icon('back')}Órdenes de trabajo</a>` + pageTop(`${esc(t.number)}`, `
      <button class="btn" id="edit-order">${icon('edit')}Editar orden</button>
      <button class="btn" id="plabel">Imprimir etiqueta</button><button class="btn" id="preceipt">Imprimir comprobante</button>
      ${t.invoice_id ? `<a class="btn primary" href="#/invoices/${t.invoice_id}">Ver venta</a>` : `<button class="btn primary" id="inv">Crear venta</button>`}`) + `
  <section class="card ticket-progress"><div class="section-header"><h2>Seguimiento de la orden</h2>${statusPill(t.status)}</div><div class="grid g3">
      ${field('Cambiar estado', sel('status', S.ticket_statuses, t.status))}
      ${field('Asignada a', isRole('manager') ? sel('assigned_to', [['', 'Sin asignar'], ...users.map((u) => [u.id, u.name])], t.assigned_to || '') : `<div>${esc(t.assigned_name || 'Sin asignar')}</div>`)}
      ${field('Fecha estimada de entrega', inp('due_date', t.due_date || '', 'type="date"'))}</div>
      ${S.notify_statuses.length ? `<div class="small muted">Se avisa al cliente en estos estados: ${esc(S.notify_statuses.join(', '))}.</div>` : ''}</section>
  <div class="split"><div class="grid">
    <div class="card"><div class="row" style="justify-content:space-between;align-items:flex-start"><div>
      <h2>${esc([t.brand, t.model].join(' ').trim() || label('device', t.device_type))}</h2><div class="muted">${esc(label('device', t.device_type))} · IMEI / Número de serie <span class="mono">${esc(t.serial || '-')}</span></div>
      <p>${esc(t.issue)}</p>
      ${t.repair_type ? `<span class="pill brand">${esc(t.repair_type)}</span> ` : ''}${Object.entries(t.custom || {}).map(([k, v]) => `<span class="pill">${esc(k)}: ${esc(v)}</span>`).join(' ')}</div><button class="btn sm" id="edit">${icon('edit')}Editar</button></div>
      ${t.can_manage_passcode ? `<div class="row" style="margin-top:8px">${t.has_device_passcode ? '<button class="btn sm" id="show-passcode">Mostrar clave</button><button class="btn sm" id="clear-passcode">Quitar clave</button>' : ''}${S.can_capture_passcode ? `<button class="btn sm" id="set-passcode">${t.has_device_passcode ? 'Cambiar clave' : 'Guardar clave'}</button>` : ''}</div>` : ''}
      <h3>Chequeo antes de reparar</h3><div>${chk(t.pre_checklist)} <button class="btn sm" id="pre">Editar</button></div>
      <h3 style="margin-top:10px">Chequeo después de reparar</h3><div>${chk(t.post_checklist)} <button class="btn sm" id="post">Registrar</button></div>
    </div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Repuestos y mano de obra</h2><div class="row"><button class="btn sm" id="addpart">+ Repuesto</button><button class="btn sm" id="addlabor">+ Mano de obra</button></div></div>
      ${t.items.length ? `<table class="ticket-lines"><tr><th>Descripción</th><th class="right">Cantidad</th><th class="right">Precio</th><th></th></tr>${t.items.map((i) => `<tr><td>${esc(i.description)} <span class="pill">${esc(label('kind', i.kind))}</span></td><td class="right">${i.qty}</td><td class="right">${money(i.qty * i.unit_price)}${i.qty !== 1 ? `<div class="small muted">${money(i.unit_price)} c/u</div>` : ''}</td><td class="right nowrap">${t.invoice_id ? '' : `<button class="btn sm" data-line="${i.id}" aria-label="Editar ${esc(i.description)}">${icon('edit')}</button> <button class="btn sm danger" data-rm="${i.id}" aria-label="Quitar ${esc(i.description)}">✕</button>`}</td></tr>`).join('')}
        <tr><td colspan="2"><b>Total</b></td><td class="right"><b>${money(t.items_total)}</b></td><td></td></tr></table>` : `<div class="muted">Sin repuestos ni mano de obra. Presupuesto: ${money(t.estimate)}</div>`}
      ${t.invoice_id ? '<p class="small muted">Esta OT ya tiene una venta. Para cambiar repuestos o precios, anula la venta primero.</p>' : ''}
    </div>
    <div class="card"><h2>Notas</h2><form id="nf"><textarea name="body" placeholder="Escribe una nota…" required></textarea>
      <div class="row" style="margin-top:6px">${sel('type', [['internal', 'Interna (solo personal)'], ['diagnostic', 'Diagnóstico (visible para el cliente)']], 'internal')}<button class="btn primary">Agregar nota</button></div></form>
      <div class="notes" style="margin-top:10px">${t.notes.map((n) => `<div class="note ${n.type === 'system' ? 'system' : ''}"><div class="meta">${dt(n.created_at)} · ${esc(n.user_name || 'Sistema')} ${n.type === 'diagnostic' ? '<span class="pill brand">Visible para el cliente</span>' : n.type === 'internal' ? '<span class="pill">Interna</span>' : ''}</div>${esc(n.body)}</div>`).join('')}</div>
    </div>
  </div><div class="grid">
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Tiempo de trabajo</h2><b>${dur(t.minutes_total)}</b></div>
      ${(() => { const mine = t.time.find((x) => !x.stopped_at && x.user_id === ME.id); return mine ? `<button class="btn danger" id="tstop" style="width:100%;justify-content:center">■ Detener temporizador (desde las ${new Date(mine.started_at).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })})</button>` : `<button class="btn primary" id="tstart" style="width:100%;justify-content:center">▶ Iniciar temporizador</button>`; })()}
      <div class="small" style="margin-top:8px">${t.time.slice(0, 6).map((x) => `<div class="row" style="justify-content:space-between"><span>${esc(x.user_name)} · ${d(x.started_at)}</span><span>${x.stopped_at ? dur(x.minutes) : '<span class="pill ok">En curso</span>'}</span></div>`).join('')}</div>
      <button class="btn sm" id="tadd" style="margin-top:6px">+ Agregar tiempo manualmente</button></div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Abonos</h2><b>${money(t.deposits.reduce((a, x) => a + x.amount, 0))}</b></div>
      ${t.deposits.length ? t.deposits.map((x) => `<div class="row small" style="justify-content:space-between"><span>${d(x.created_at)} · ${esc(label('pay', x.method))}${x.reference ? ' · ' + esc(x.reference) : ''}</span><span>${money(x.amount)} ${x.invoice_id ? '<span class="pill ok">Aplicado</span>' : isRole('manager') ? `<button class="btn sm danger" data-dep="${x.id}">✕</button>` : ''}</span></div>`).join('') : '<div class="muted small">Sin abonos.</div>'}
      ${t.invoice_id ? '' : '<button class="btn sm" id="dadd" data-receipt-start style="margin-top:8px">+ Registrar abono</button>'}
      <button class="btn sm primary" data-receipt-retry hidden>Reintentar registro del abono</button>
      <div class="small muted" style="margin-top:6px">Los abonos se aplican automáticamente al crear la venta.</div></div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Cliente</h2>${t.invoice_id ? '' : '<button class="btn sm" id="change-customer">Cambiar cliente</button>'}</div><a href="#/customers/${t.customer_id}"><b>${esc(t.customer_name)}</b></a><div class="muted">${esc(t.customer_phone)}<br>${esc(t.customer_email)}</div>
      <div class="hr"></div><h3>Enlace de seguimiento</h3>${trackUrl ? `<div class="code">${esc(shareUrl)}</div><p>Vence ${dt(t.tracking_expires_at)}</p><button class="btn sm" id="copy">Copiar</button> <a class="btn sm" target="_blank" rel="noopener noreferrer" href="${esc(shareUrl)}">Abrir</a>` : '<p>Enlace sin vigencia.</p>'} ${isRole('manager') ? `<button class="btn sm" data-track="renew">Renovar enlace</button> ${trackUrl ? '<button class="btn sm" data-track="revoke">Revocar enlace</button>' : ''}` : ''}</div>
    <div class="card"><h2>Condiciones y firma</h2>${t.signature ? `<img class="sig-img" src="${esc(t.signature)}" alt="Firma"><div class="small muted">Aceptado ${dt(t.terms_accepted_at)}</div><p>${esc(t.accepted_terms ?? 'Esta firma antigua no tiene una copia verificable de las condiciones aceptadas.')}</p><button class="btn" id="sign">Capturar nueva firma</button>` : `<p class="small muted">${esc(S.terms)}</p><button class="btn" id="sign">Capturar firma</button>`}</div>
    ${notifications.length ? `<div class="card"><h2>Avisos</h2><ul>${notifications.map((n) => `<li>${dt(n.created_at)} · ${esc({ email: 'Correo', sms: 'SMS', webhook: 'Webhook de aviso', integration: 'Webhook de integración' }[n.channel])} · ${n.state === 'accepted' ? 'Aceptado por el proveedor' : n.state === 'failed' ? 'Falló' : 'Pendiente'}${n.error ? ` · ${esc(n.error)}` : ''}${n.state === 'failed' && isRole('manager') ? ` <button class="btn sm" data-retry-notice="${esc(n.id)}">Reintentar aviso</button>` : ''}</li>`).join('')}</ul></div>` : ''}
    <div class="card small muted">Creada ${dt(t.created_at)}<br>Actualizada ${dt(t.updated_at)}<br>Garantía de ${esc(t.warranty_days)} días</div>
  </div></div>`;
  const reload = () => pageTicket(el, id);
  $$('[data-retry-notice]', el).forEach((button) => button.onclick = act(async () => {
    await POST(`/notifications/${button.dataset.retryNotice}/retry`);
    toast('Reintento programado');
    await reload();
  }));
  const upd = (patch) => act(async (e) => {
    const control = e.currentTarget;
    const previous = t[control.name] ?? '';
    try { await PUT('/tickets/' + t.id, patch(control.value)); } catch (error) { control.value = previous; throw error; }
    toast('Orden actualizada');
    await reload();
  });
  $('[name=status]', el).onchange = upd((value) => ({ status: value }));
  if (isRole('manager')) $('[name=assigned_to]', el).onchange = upd((value) => ({ assigned_to: value ? Number(value) : null }));
  $('[name=due_date]', el).onchange = upd((value) => ({ due_date: value }));
  $('#nf').onsubmit = act(async (e) => { await POST(`/tickets/${t.id}/notes`, form(e.target)); await reload(); });
  $$('[data-track]', el).forEach((button) => button.onclick = act(async () => { if (!confirm('¿Cambiar la vigencia del enlace actual?')) return; await POST('/tickets/' + t.id + '/tracking', { action: button.dataset.track }); await reload(); }));
  if ($('#copy')) $('#copy').onclick = act(() => copyLink(shareUrl, 'Enlace de seguimiento'));
  $$('[data-rm]', el).forEach((b) => (b.onclick = act(async () => { await DEL(`/tickets/${t.id}/items/${b.dataset.rm}`); reload(); })));
  if ($('#inv')) $('#inv').onclick = act(async () => {
    const preview = await GET(`/tickets/${t.id}/invoice-preview`);
    if (!el.isConnected) return;
    if (!preview.line_count) throw new Error('Agrega un repuesto, un servicio o un presupuesto antes de crear la venta');
    settlementModal({ ...preview, create: true, initial: 'later' }, async (data, payment) => {
      const inv = await POST(`/tickets/${t.id}/invoice`, { doc_type: data.doc_type, expected_balance: preview.balance, payments: payment ? [payment] : [] });
      closeModal(); toast('Venta ' + inv.number + ' guardada'); location.hash = '#/invoices/' + inv.id;
    });
  });
  const attach = async (item, qty) => { await POST(`/tickets/${t.id}/items`, { item_id: item.id, qty }); await reload(); };
  const pickForOrder = (kind, manual) => pickItem(attach, { kind, onManual: manual, onCreate: isRole('manager')
    ? (name, qty) => editItem(null, reload, { ticketId: t.id, name, kind, qty }) : null });
  $('#addpart').onclick = () => pickForOrder('part');
  $('#addlabor').onclick = () => pickForOrder('service', () => {
    const m = modal(`<h2>Agregar mano de obra</h2><form id="lf">${field('Descripción', inp('description', 'Mano de obra', 'required autofocus maxlength="200"'))}${field('Precio', inp('unit_price', '', 'type="number" min="0" step="1" required inputmode="numeric"'))}<button class="btn primary">Agregar</button></form>`);
    $('#lf', m).onsubmit = act(async (e) => { await POST(`/tickets/${t.id}/items`, { ...form(e.target), kind: 'labor' }); closeModal(); reload(); });
  });
  $('#post').onclick = () => {
    const m = modal(`<h2>Chequeo después de reparar</h2><form id="pf"><div class="checks">${S.checklist.map((c, i) => `<label class="check"><input type="checkbox" name="c${i}" ${t.post_checklist[c] ? 'checked' : ''}> ${esc(c)}</label>`).join('')}</div><div style="margin-top:12px"><button class="btn primary">Guardar</button></div></form>`);
    $('#pf', m).onsubmit = act(async (e) => { const f = form(e.target); const post_checklist = {}; S.checklist.forEach((c, i) => (post_checklist[c] = f['c' + i])); await PUT('/tickets/' + t.id, { post_checklist }); closeModal(); reload(); });
  };
  const openEditor = (section) => act(async () => {
    const catalog = await GET('/ticket-options');
    if (el.isConnected) editTicketOrder(t, { users, catalog, reload, section });
  });
  $('#edit-order', el).onclick = openEditor('device');
  $('#edit', el).onclick = openEditor('device');
  $('#pre', el).onclick = openEditor('checklist');
  if ($('#change-customer', el)) $('#change-customer', el).onclick = openEditor('customer');
  $$('[data-line]', el).forEach((b) => (b.onclick = () => {
    const line = t.items.find((i) => i.id === Number(b.dataset.line));
    const m = modal(`<h2>Editar línea</h2><form id="lef">${field('Descripción', inp('description', line.description, 'required maxlength="200"'))}<div class="grid g2">${field('Cantidad', inp('qty', line.qty, 'type="number" min="0.01" step="any" required inputmode="decimal"'))}${field('Precio unitario (CLP)', inp('unit_price', line.unit_price, 'type="number" min="0" step="1" required inputmode="numeric"'))}</div>${line.item_id && line.kind !== 'labor' ? '<p class="small muted">Si cambias la cantidad, el stock del repuesto se ajusta solo.</p>' : ''}<div class="row"><button class="btn primary">Guardar cambios</button><button type="button" class="btn" data-action="close-modal">Cancelar</button></div></form>`);
    $('#lef', m).onsubmit = act(async (e) => { await PUT(`/tickets/${t.id}/items/${line.id}`, form(e.target)); closeModal(); toast('Línea actualizada'); await reload(); });
  }));
  if ($('#show-passcode', el)) $('#show-passcode', el).onclick = act(async () => {
    const { passcode } = await POST(`/device-passcodes/${t.id}/reveal`);
    if (!el.isConnected) return;
    const m = modal('<h2>Clave del equipo</h2><p class="mono" id="device-secret"></p><button class="btn primary" data-action="close-modal">Ocultar</button>');
    $('#device-secret', m).textContent = passcode;
    setTimeout(() => { if (m.isConnected) closeModal(m.closest('dialog')); }, 30000);
  });
  if ($('#set-passcode', el)) $('#set-passcode', el).onclick = () => {
    const m = modal(`<h2>Guardar clave del equipo</h2><form id="pf">${field('Clave de desbloqueo o patrón', inp('passcode', '', 'type="password" autocomplete="new-password" maxlength="128" required autofocus'))}<button class="btn primary">Guardar</button></form>`);
    $('#pf', m).onsubmit = act(async (e) => { await PUT(`/device-passcodes/${t.id}`, form(e.target)); if (m.isConnected) closeModal(m.closest('dialog')); await reload(); });
  };
  if ($('#clear-passcode', el)) $('#clear-passcode', el).onclick = act(async () => {
    if (!confirm('¿Quitar la clave guardada de este equipo?')) return;
    await PUT(`/device-passcodes/${t.id}`, { passcode: null });
    await reload();
  });
  if ($('#tstart')) $('#tstart').onclick = act(async () => { await POST(`/tickets/${t.id}/timer/start`); ME.running_timer = { ticket_id: t.id, number: t.number }; drawTimerBadge(); reload(); });
  if ($('#tstop')) $('#tstop').onclick = act(async () => { await POST(`/tickets/${t.id}/timer/stop`); ME.running_timer = null; drawTimerBadge(); reload(); });
  $('#tadd').onclick = () => {
    const m = modal(`<h2>Agregar tiempo</h2><form id="tf2">${field('Minutos', inp('minutes', '', 'type="number" min="1" required autofocus'))}${field('Técnico', sel('user_id', users.filter((u) => u.active).map((u) => [u.id, u.name]), ME.id))}<button class="btn primary">Agregar</button></form>`);
    $('#tf2', m).onsubmit = act(async (e) => { const f = form(e.target); await POST(`/tickets/${t.id}/time`, { minutes: f.minutes, user_id: Number(f.user_id) }); closeModal(); reload(); });
  };
  const submitDeposit = bindReceipt(el, { url: `/tickets/${t.id}/deposits`, id: t.id, title: 'Confirmar registro del abono', confirmed: 'Abono registrado', reload });
  if ($('#dadd')) $('#dadd').onclick = () => {
    const m = modal(`<h2>Registrar abono</h2><form id="df">${field('Monto', inp('amount', '', 'type="number" step="1" min="1" required autofocus'))}${field('Medio de pago', sel('method', PAY_METHODS, 'cash'))}${field('Referencia (opcional)', inp('reference'))}<button class="btn primary">Guardar abono</button></form>`);
    $('#df', m).onsubmit = act((e) => submitDeposit(form(e.target)));
  };
  $$('[data-dep]', el).forEach((b) => (b.onclick = act(async () => { if (!confirm('¿Quitar el abono? Hazlo solo si ya devolviste el dinero.')) return; await DEL(`/tickets/${t.id}/deposits/${b.dataset.dep}`); reload(); })));
  if ($('#sign')) $('#sign').onclick = () => signaturePad(async (dataUrl) => { await PUT('/tickets/' + t.id, { signature: dataUrl, accepted_terms: S.terms }); reload(); });
  $('#plabel').onclick = () => printHTML(ticketLabel(t), 'label');
  $('#preceipt').onclick = () => printHTML(ticketReceipt(t, shareUrl));
}
// One place to correct everything captured at intake: customer, device, problem, budget, delivery and reception check.
function editTicketOrder(t, { users, catalog, reload, section = 'device' }) {
  // Older orders may store the Spanish label ("Celular") instead of the internal value ("Phone").
  const deviceKey = Object.hasOwn(LABELS.device, t.device_type) ? t.device_type
    : Object.keys(LABELS.device).find((k) => LABELS.device[k].toLowerCase() === String(t.device_type || '').toLowerCase());
  const knownDevice = !!deviceKey && deviceKey !== 'Other';
  const deviceValue = knownDevice ? deviceKey : (t.device_type ? 'Other' : 'Phone');
  const sections = [['customer', 'Cliente'], ['device', 'Equipo'], ['issue', 'Problema'], ['budget', 'Presupuesto y entrega'], ...(S.checklist.length ? [['checklist', 'Chequeo de recepción']] : [])];
  const m = modal(`<h2>Editar orden ${esc(t.number)}</h2>
    <nav class="edit-jump" aria-label="Secciones de la orden">${sections.map(([key, name]) => `<button type="button" class="btn sm" data-jump="${key}">${name}</button>`).join('')}</nav>
    <form id="eo" class="order-editor" novalidate>
      <section data-section="customer"><h3>Cliente</h3>
        <div id="eo-customer"></div>
        ${t.invoice_id ? '<p class="small muted">La OT ya tiene una venta. Anula la venta para cambiar el cliente.</p>' : ''}
      </section>
      <section data-section="device"><h3>Equipo</h3><div class="grid g3">
        <div>${field('Tipo de equipo', sel('device_type', Object.entries(LABELS.device), deviceValue))}<div class="catalog-other" id="eo-other-device" ${deviceValue === 'Other' ? '' : 'hidden'}>${field('Otro tipo de equipo', inp('device_other', knownDevice ? '' : t.device_type, `maxlength="100" ${deviceValue === 'Other' ? 'required' : 'disabled'}`))}</div></div>
        ${catalogField('brand')}${catalogField('model')}
        ${field('IMEI / Número de serie', inp('serial', t.serial))}
        ${field('Prioridad', sel('priority', Object.entries(LABELS.priority), t.priority))}
        ${customInputs(t.custom)}</div>
      </section>
      <section data-section="issue"><h3>Problema</h3>
        ${field('Problema y detalles que informó el cliente', `<textarea name="issue" rows="4">${esc(t.issue)}</textarea>`)}
      </section>
      <section data-section="budget"><h3>Presupuesto y entrega</h3><div class="grid g2">
        ${catalogField('repair')}
        ${field('Presupuesto (CLP)', inp('estimate', t.estimate, 'type="number" min="0" step="1" inputmode="numeric"'))}
        ${field('Fecha estimada de entrega', inp('due_date', t.due_date || '', 'type="date"'))}
        ${field('Garantía (días)', inp('warranty_days', t.warranty_days, 'type="number" min="0" step="1" inputmode="numeric"'))}
        ${isRole('manager') ? field('Asignada a', sel('assigned_to', [['', 'Sin asignar'], ...users.filter((u) => u.active || u.id === t.assigned_to).map((u) => [u.id, u.name])], t.assigned_to || '')) : ''}
      </div>${t.items.length ? '<p class="small muted">La venta usa los repuestos y la mano de obra de la OT. Cambia sus precios en «Repuestos y mano de obra».</p>' : ''}</section>
      ${S.checklist.length ? `<section data-section="checklist"><h3>Chequeo de recepción</h3><div class="checks">${S.checklist.map((c, i) => `<label class="check"><input type="checkbox" name="pre_${i}" ${t.pre_checklist[c] ? 'checked' : ''}> ${esc(c)}</label>`).join('')}</div></section>` : ''}
      <div class="form-actions editor-actions"><button type="button" class="btn" data-action="close-modal">Cancelar</button><button class="btn primary">${icon('check')}Guardar cambios</button></div>
    </form>`, { wide: true });
  const edit = $('#eo', m);
  const choices = bindTicketCatalog(edit, catalog, { brand: t.brand, model: t.model, repair: t.repair_type, device_type: deviceValue });
  let customer = { id: t.customer_id, name: t.customer_name, phone: t.customer_phone, email: t.customer_email };
  const showCustomer = () => {
    const box = $('#eo-customer', m);
    box.innerHTML = `<div class="customer-selected"><span class="ticket-icon">${icon('users')}</span><div><b>${esc(customer.name)}</b><small>${esc([customer.phone, customer.email].filter(Boolean).join(' · '))}</small></div>${t.invoice_id ? '' : '<button type="button" class="btn sm" id="eo-change">Cambiar</button>'}</div>${customer.id !== t.customer_id ? '<p class="small muted">Se cambiará el cliente al guardar. Los abonos siguen en esta OT.</p>' : ''}`;
    if ($('#eo-change', box)) $('#eo-change', box).onclick = () => {
      customerPicker(box, (c) => {
        customer = { id: c.id, name: `${c.first_name} ${c.last_name || ''}`.trim(), phone: c.phone, email: c.email };
        m.closest('dialog').dataset.dirty = '1';
        showCustomer();
      }, { nested: true });
      box.insertAdjacentHTML('beforeend', '<button type="button" class="btn sm" id="eo-keep">Mantener cliente actual</button>');
      $('#eo-keep', box).onclick = showCustomer;
      $('#cq', box).focus();
    };
  };
  showCustomer();
  edit.elements.device_type.onchange = () => {
    const other = edit.elements.device_type.value === 'Other';
    $('#eo-other-device', m).hidden = edit.elements.device_other.disabled = !other;
    edit.elements.device_other.required = other;
    choices.refreshModel();
    if (other) edit.elements.device_other.focus();
  };
  $$('[data-jump]', m).forEach((b) => (b.onclick = () => {
    const target = $(`[data-section="${b.dataset.jump}"]`, m);
    target.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    $('input:not([type=hidden]):not([disabled]), select, textarea, button', target)?.focus({ preventScroll: true });
  }));
  const start = $(`[data-section="${section}"]`, m);
  if (start && section !== 'device') requestAnimationFrame(() => start.scrollIntoView({ block: 'start' }));
  edit.onsubmit = act(async (e) => {
    const invalid = $(':is(input, select, textarea):invalid:not([disabled])', edit);
    if (invalid) { invalid.reportValidity(); return; }
    const f = form(e.target);
    if (f.estimate == null && edit.elements.estimate.value.trim()) { edit.elements.estimate.focus(); throw new Error('Revisa el presupuesto: usa solo números'); }
    const patch = {
      device_type: f.device_type === 'Other' ? f.device_other.trim() || 'Other' : f.device_type,
      brand: choices.current('brand'), model: choices.current('model'), serial: f.serial.trim(), priority: f.priority,
      issue: f.issue.trim(), repair_type: choices.current('repair'), estimate: f.estimate ?? 0, due_date: f.due_date || null,
      warranty_days: f.warranty_days ?? t.warranty_days,
      // Configured fields come from the form (so they can be cleared); older keys no longer configured are kept.
      custom: { ...Object.fromEntries(Object.entries(t.custom || {}).filter(([k]) => !(S.ticket_custom_fields || []).includes(k))), ...readCustom(e.target) },
    };
    // Only send the reception check when a box changed, so an untouched order keeps "Sin registro".
    if (S.checklist.some((c, i) => !!f['pre_' + i] !== !!t.pre_checklist[c])) {
      patch.pre_checklist = { ...t.pre_checklist, ...Object.fromEntries(S.checklist.map((c, i) => [c, !!f['pre_' + i]])) };
    }
    if (isRole('manager')) patch.assigned_to = f.assigned_to ? Number(f.assigned_to) : null;
    if (customer.id !== t.customer_id) {
      if (!confirm(`¿Cambiar el cliente de la orden a ${customer.name}?`)) return;
      patch.customer_id = customer.id;
    }
    await PUT('/tickets/' + t.id, patch);
    closeModal();
    toast('Orden actualizada');
    await reload();
  });
}
function ticketLabel(t) {
  return `<div style="font-family:monospace;padding:4mm"><div style="font-size:20px;font-weight:700">${esc(t.number)}</div><div>${esc(t.customer_name)} ${esc(t.customer_phone)}</div><div>${esc(t.brand)} ${esc(t.model)}</div><div>${esc((t.issue || '').slice(0, 60))}</div><div>Entrega estimada: ${d(t.due_date)}</div></div>`;
}
function ticketReceipt(t, trackUrl) {
  return `<div class="doc">${docHead('Comprobante de recepción', t.number, t.created_at)}
    <p><b>Cliente:</b> ${esc(t.customer_name)} · ${esc(t.customer_phone)}<br><b>Equipo:</b> ${esc(t.brand)} ${esc(t.model)} · ${esc(t.serial)}<br><b>Problema:</b> ${esc(t.issue)}<br><b>Presupuesto:</b> ${money(t.estimate)} · <b>Entrega estimada:</b> ${d(t.due_date)}${t.deposit_total ? ` · <b>Abono recibido:</b> ${money(t.deposit_total)}` : ''}${Object.entries(t.custom || {}).map(([k, v]) => `<br><b>${esc(k)}:</b> ${esc(v)}`).join('')}</p>
    ${trackUrl ? `<p><b>Seguimiento:</b> ${esc(trackUrl)} · Vence ${dt(t.tracking_expires_at)}</p>` : ''}<p style="font-size:11px">${esc(t.signature ? t.accepted_terms ?? 'Esta firma antigua no tiene una copia verificable de las condiciones aceptadas.' : S.terms)}</p><p><a href="/privacidad">Aviso de privacidad del taller</a></p>
    ${t.signature ? `<img src="${esc(t.signature)}" style="max-width:220px">` : '<p>Firma: ______________________</p>'}</div>`;
}
// A sale passes the shop data saved when it was made, so a reprint shows what the original showed.
function docHead(title, number, date, fiscal = false, shop = S) {
  return `<div class="head"><div><div style="font-size:18px;font-weight:700">${esc(fiscal && shop.store_legal_name || shop.store_name)}</div>
    ${fiscal && shop.store_rut ? `<div>RUT: ${esc(formatRut(shop.store_rut))}</div>` : ''}
    ${fiscal && shop.store_giro ? `<div>Giro: ${esc(shop.store_giro)}</div>` : ''}
    <div>${esc(shop.store_address)}</div><div>${esc(shop.store_phone)} ${esc(shop.store_email)}</div></div>
    <div style="text-align:right"><div style="font-size:18px;font-weight:700">${esc(title)}</div><div>${esc(number)}</div><div>${dt(date)}</div></div></div>`;
}
function signaturePad(onSave) {
  const m = modal(`<h2>Firma del cliente</h2><p class="small muted">${esc(S.terms)}</p><canvas class="sig" width="600" height="200"></canvas>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="ok">Aceptar y firmar</button><button class="btn" id="clr">Limpiar</button><button class="btn" data-action="close-modal">Cancelar</button></div>`);
  const c = $('canvas', m); const ctx = c.getContext('2d'); let drawing = false; let drawn = false;
  ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
  const pos = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)]; };
  c.onpointerdown = (e) => { drawing = true; c.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pos(e)); };
  c.onpointermove = (e) => { if (!drawing) return; ctx.lineTo(...pos(e)); ctx.stroke(); drawn = true; m.closest('dialog').dataset.dirty = '1'; };
  c.onpointerup = () => (drawing = false);
  $('#clr', m).onclick = () => { ctx.clearRect(0, 0, c.width, c.height); drawn = false; };
  $('#ok', m).onclick = act(async () => { if (!drawn) throw new Error('Firma antes de continuar'); await onSave(c.toDataURL('image/png')); closeModal(); toast('Firma guardada'); });
}
function pickItem(onPick, { kind, onCreate, onManual } = {}) {
  const service = kind === 'service';
  const m = modal(`<h2>${service ? 'Agregar servicio' : 'Agregar repuesto'}</h2><div class="grid g2">${field('Buscar en el catálogo', inp('search', '', 'type="search" placeholder="Nombre, SKU o código" autofocus'))}${field('Cantidad', '<input id="qty" type="number" value="1" min="0.000001" step="any" required>')}</div>
    <div class="row">${onCreate ? `<button class="btn" id="create-item">${icon('plus')}${service ? 'Crear servicio' : 'Crear repuesto'}</button>` : ''}${onManual ? '<button class="btn" id="manual-item">Mano de obra libre</button>' : ''}</div><div id="ir" class="search-results spaced-results">${skeletonRows()}</div>`, { wide: true });
  const input = $('[name=search]', m);
  const qty = $('#qty', m);
  const results = $('#ir', m);
  const load = resultLoader(results, () => GET('/items?' + new URLSearchParams({ q: input.value, kind: service ? 'service' : '' })), (items) => {
    const rows = items.filter((i) => service || i.kind !== 'service').slice(0, 30);
    results.innerHTML = rows.length ? `<div class="customer-results">${rows.map((i) => `<button class="customer-result btn" type="button" data-id="${i.id}"><span class="ticket-icon">${icon(service ? 'work' : 'box')}</span><span><b>${esc(i.name)}</b><small>${esc(i.sku)}${service ? '' : ` · ${i.stock} en stock`}</small></span><strong>${money(i.price)}</strong></button>`).join('')}</div>` : '<p class="muted">No encontramos coincidencias en el catálogo.</p>';
    $$('[data-id]', results).forEach((button) => button.onclick = act(async () => {
      if (!qty.reportValidity()) return;
      await onPick(rows.find((item) => item.id === Number(button.dataset.id)), Number(qty.value));
      closeModal();
    }));
  });
  input.oninput = () => load(160);
  if (onCreate) $('#create-item', m).onclick = () => { if (qty.reportValidity()) onCreate(input.value.trim(), Number(qty.value)); };
  if (onManual) $('#manual-item', m).onclick = onManual;
  load();
}

// ------------------------------------------------------------------ customers
async function pageCustomers(el) {
  el.innerHTML = pageTop('Clientes', `<button class="btn primary" id="new">${icon('plus')}Nuevo cliente</button>`) + `<div class="card">${searchBox('id="q" aria-label="Buscar clientes" placeholder="Nombre, teléfono, correo, empresa o RUT"')}<div id="res" class="search-results customer-directory">${skeletonRows()}</div></div>`;
  const box = $('#res', el);
  const input = $('#q', el);
  const load = resultLoader(box, () => GET('/customers?q=' + encodeURIComponent(input.value)), (rows) => {
    box.innerHTML = rows.length ? `<ul class="ticket-list">${rows.map((c) => `<li><a class="ticket-row" href="#/customers/${c.id}"><span class="ticket-icon">${icon('users')}</span><span class="ticket-main"><strong>${esc(c.first_name)} ${esc(c.last_name)}</strong><span class="ticket-meta">${[c.phone, c.email, c.company].filter(Boolean).map(esc).join(' · ')}</span></span><span class="ticket-status"><span class="pill">${c.ticket_count} OT</span></span><span class="ticket-next">${icon('right')}</span></a></li>`).join('')}</ul>` : '<div class="empty">No se encontraron clientes.</div>';
  });
  input.oninput = () => load(180);
  $('#new').onclick = () => editCustomer(null, (c) => (location.hash = '#/customers/' + c.id));
  await load();
}
async function pageCustomer(el, id) {
  const c = await GET('/customers/' + id);
  if (!el.isConnected) return;
  el.innerHTML = pageTop(`${esc(c.first_name)} ${esc(c.last_name)}`, `<button class="btn" id="edit">Editar</button>${isRole('manager') ? '<button class="btn" id="credit">Saldo a favor</button>' : ''}<a class="btn primary" href="#/tickets/new?customer=${c.id}">+ Nueva orden de trabajo</a>`) + `
  <div class="split customer-view"><div class="grid">
    <section class="card"><h2>Órdenes de trabajo <span class="count">${c.tickets.length}</span></h2>${c.tickets.length ? `<div class="record-list">${c.tickets.map((t) => `<a class="record" href="#/tickets/${t.id}">
      <span class="record-main"><strong>${esc([t.brand, t.model].filter(Boolean).join(' ') || 'Equipo sin modelo')}</strong>${t.issue ? `<small>${esc(t.issue)}</small>` : ''}</span>
      <span class="record-side">${statusPill(t.status)}<small><span class="mono">${esc(t.number)}</span> · ${d(t.created_at)}</small></span></a>`).join('')}</div>` : '<div class="muted">Sin órdenes de trabajo</div>'}</section>
    <section class="card"><h2>Ventas <span class="count">${c.invoices.length}</span></h2>${c.invoices.length ? `<div class="record-list">${c.invoices.map((i) => `<a class="record" href="#/invoices/${i.id}">
      <span class="record-main"><strong>${money(i.total)}</strong><small><span class="mono">${esc(i.number)}</span> · ${d(i.created_at)}</small></span>
      <span class="record-side">${statusPill(i.status, 'inv')}</span></a>`).join('')}</div>` : '<div class="muted">Sin ventas</div>'}</section>
  </div><aside class="card customer-contact"><h2>Contacto</h2>
    <dl class="contact-list">${[
      ['Teléfono', c.phone && `<a href="tel:${esc(c.phone.replace(/[^+\d]/g, ''))}">${esc(c.phone)}</a>`],
      ['Correo', c.email && `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`],
      ['Empresa', esc(c.company)], ['Dirección', esc(c.address)], ['RUT', c.rut && esc(formatRut(c.rut))], ['Giro', esc(c.giro)],
    ].filter(([, value]) => value).map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('') || '<div class="muted">Sin datos de contacto</div>'}</dl>
    <div class="hr"></div><h3>Saldo a favor</h3><div class="stat"><div class="n">${money(c.store_credit)}</div></div>
    ${c.notes ? `<div class="hr"></div><h3>Notas</h3><div>${esc(c.notes)}</div>` : ''}<div class="small muted" style="margin-top:10px">Cliente desde ${d(c.created_at)}</div></aside></div>`;
  bindRows(el);
  $('#edit').onclick = () => editCustomer(c, () => pageCustomer(el, id));
  if (isRole('admin')) {
    const button = document.createElement('button');
    button.className = 'btn';
    button.textContent = 'Solicitudes de privacidad';
    button.onclick = act(() => customerPrivacy(c.id, el));
    el.append(button);
  }
  if ($('#credit')) $('#credit').onclick = () => {
    const m = modal(`<h2>Ajustar saldo a favor</h2><form id="sf">${field('Monto (usa un valor negativo para descontar)', inp('amount', '', 'type="number" step="1" required autofocus'))}${field('Motivo', inp('reason'))}<button class="btn primary">Guardar</button></form>`);
    $('#sf', m).onsubmit = act(async (e) => { await POST(`/customers/${c.id}/store-credit`, form(e.target)); closeModal(); pageCustomer(el, id); });
  };
}

// ------------------------------------------------------------------ inventory
async function customerPrivacy(id, el) {
  const rows = await GET(`/customers/${id}/privacy`);
  const kinds = [['acceso', 'Acceso'], ['rectificacion', 'Rectificación'], ['supresion', 'Supresión'], ['oposicion', 'Oposición'], ['portabilidad', 'Portabilidad'], ['bloqueo', 'Bloqueo']];
  const panel = modal(`<h2>Solicitudes de privacidad</h2><form id="new-request">${field('Derecho', sel('kind', kinds))}${field('Fecha de recepción', inp('received_on', today(), 'type="date" required'))}<button class="btn primary">Registrar solicitud</button></form>
    ${rows.map((r) => `<p><button class="btn" data-request="${r.id}">#${r.id} · ${esc(kinds.find(([key]) => key === r.kind)?.[1])}</button> ${r.resolved_on ? 'Resuelta' : `Vence ${esc(r.due_on)}`}</p>`).join('')}`);
  $('#new-request', panel).onsubmit = act(async (e) => { await POST(`/customers/${id}/privacy`, form(e.target)); await customerPrivacy(id, el); });
  $$('[data-request]', panel).forEach((button) => button.onclick = act(async () => {
    const r = rows.find((row) => row.id === Number(button.dataset.request));
    const path = `/privacy-requests/${r.id}`;
    const impact = r.kind === 'supresion' ? await GET(`${path}/anonymize`) : null;
    const detail = modal(`<h2>Solicitud #${r.id}</h2><p>Plazo ${esc(r.due_on)} · Acuse ${esc(r.acknowledged_on || 'pendiente')} · Identidad ${esc(r.verified_on || 'pendiente')}</p>
      ${r.resolved_on ? `<p>${esc(r.resolution)} · ${esc(r.delivery)}</p>` : `<form id="review-request">${field('Acción', sel('action', [['acknowledge', 'Registrar acuse'], ['verify', 'Confirmar identidad'], ['extend', 'Registrar prórroga comunicada'], ['resolve', 'Resolver']]))}${field('Resolución fundada', inp('resolution'))}${field('Canal seguro de respuesta', inp('delivery'))}${field('Motivo de conservación', inp('retention_reason'))}${field('Revisión de conservación', inp('review_on', '', 'type="date"'))}<button class="btn primary">Registrar acción</button></form>`}
      ${impact ? `<p>${impact.tickets} OT · ${impact.invoices_preserved} ventas conservadas · ${impact.orders_on_hold.length} OT protegidas</p>${impact.can_anonymize ? '<button class="btn danger" id="anonymize">Anonimizar datos seleccionados</button>' : '<p>Anonimización no disponible para esta solicitud.</p>'}` : ''}<button class="btn" id="back-privacy">Volver</button>`);
    $('#back-privacy', detail).onclick = act(() => customerPrivacy(id, el));
    const review = $('#review-request', detail);
    if (review) review.onsubmit = act(async (e) => {
      const data = form(e.target);
      if (data.action === 'extend' && !confirm('¿Ya comunicaste la prórroga al titular?')) return;
      await PUT(path, { ...data, communicated: data.action === 'extend' });
      await customerPrivacy(id, el);
    });
    const anonymize = $('#anonymize', detail);
    if (anonymize) anonymize.onclick = act(async () => {
      if (!confirm('¿Verificaste la restauración del respaldo y revisaste qué datos deben conservarse? Los datos seleccionados se borrarán de la base activa.')) return;
      await POST(`${path}/anonymize`, { customer_id: id, backup_verified: true });
      closeModal();
      await pageCustomer(el, id);
    });
  }));
}

async function pageInventory(el) {
  el.innerHTML = pageTop('Inventario', `${isRole('manager') ? '<button class="btn" id="imp">Importar CSV</button><button class="btn" id="count">Conteo de stock</button><button class="btn primary" id="new">+ Nuevo ítem</button>' : ''}`) + `
    <div class="card"><div class="row inventory-filters"><div class="grow">${searchBox('id="q" aria-label="Buscar en inventario" placeholder="Nombre, SKU o código de barras"')}</div>${sel('kind', [['', 'Todos los tipos'], ['part', 'Repuestos'], ['product', 'Productos'], ['service', 'Servicios']], '')}<label class="check"><input type="checkbox" id="low"> Solo stock bajo</label></div><div id="res" class="search-results spaced-results">${skeletonRows()}</div></div>`;
  const box = $('#res', el);
  const load = resultLoader(box, () => {
    const qs = new URLSearchParams({ q: $('#q').value, kind: $('[name=kind]', el).value, low: $('#low').checked ? '1' : '' });
    return GET('/items?' + qs);
  }, (rows) => {
    box.innerHTML = rows.length ? `<div class="table-wrap"><table class="mobile-records inventory-records"><tr><th>Ítem</th><th>Categoría</th><th>Proveedor</th><th class="right">Costo neto</th><th class="right">Precio</th><th class="right">Stock</th></tr>
      ${rows.map((i) => `<tr class="click" data-href="#/inventory/${i.id}"><td>${esc(i.name)}<div class="small muted mono">${esc(i.sku)}</div></td><td>${esc(i.category)}</td><td>${esc(i.supplier)}</td><td class="right">${money(i.cost)}</td><td class="right">${money(i.price)}</td>
      <td class="right">${i.kind === 'service' ? '—' : `<span class="pill ${i.stock <= i.min_stock ? 'bad' : 'ok'}">${i.stock}</span>`}</td></tr>`).join('')}</table></div>` : '<div class="empty">Sin ítems.</div>';
    bindRows(el);
  });
  $('#q').oninput = () => load(160);
  $('[name=kind]', el).onchange = $('#low').onchange = () => load();
  if ($('#new')) {
    $('#new').onclick = () => editItem(null, (i) => (location.hash = '#/inventory/' + i.id));
    $('#imp').onclick = importItems(load);
    $('#count').onclick = stockCount;
  }
  load();
}
function purchaseFields({ qty = null, supplier = '', date = today(), total = '', net = '' } = {}) {
  return `<fieldset class="purchase-fields" data-purchase><legend>Respaldo y monto de la compra</legend><div class="grid g2">
    ${field('Documento de compra', sel('doc_type', Object.entries(EXPENSE_DOCUMENTS).filter(([type]) => type !== 'otro'), 'factura'))}
    ${qty !== null ? field('Unidades compradas', inp('qty', qty, 'type="number" min="0.000001" step="any" required')) : ''}
    ${field('Fecha de compra', inp('date', date, 'type="date" required'))}${field('Proveedor o vendedor', inp('supplier_name', supplier))}
    ${field('RUT del proveedor o vendedor', inp('supplier_rut', '', 'placeholder="12.345.678-5"'))}${field('Folio del documento', inp('folio'))}${field('Detalle de la compra (opcional)', inp('description', '', 'placeholder="Ej. pantalla recuperada de un equipo usado"'))}</div>
    <div class="grid g2" data-taxable-purchase>${field('Neto de la compra (CLP)', inp('net', net, 'type="number" min="1" required'))}${field('IVA del documento (opcional)', inp('iva', '', 'type="number" min="0"'))}</div>
    <div data-untaxed-purchase hidden>${field('Total pagado (CLP)', inp('total', total, 'type="number" min="1" required'))}</div>
    <p class="muted small" data-purchase-total></p>
    <div class="purchase-flags"><label class="check" data-credit><input type="checkbox" name="iva_credit"> Usar IVA crédito del documento</label>
    <label class="check" data-deductible><input type="checkbox" name="deductible" checked> Considerar costo deducible en la estimación</label></div>
    <p class="muted small" data-undocumented hidden>Quedará como salida de dinero y costo operativo, sin IVA crédito ni deducción en la estimación.</p></fieldset>`;
}
function bindPurchase(root) {
  const section = $('[data-purchase]', root);
  const named = (name) => $(`[name="${name}"]`, section);
  const enable = (selector, visible) => {
    const group = $(selector, section);
    group.hidden = !visible;
    $$('input', group).forEach((input) => { input.disabled = !visible; });
  };
  const amounts = () => {
    const taxed = named('doc_type').value === 'factura';
    const net = numberValue(named('net')) || 0;
    const iva = numberValue(named('iva')) ?? ivaFromNet(net);
    $('[data-purchase-total]', section).textContent = taxed ? `IVA ${money(iva)} · Total ${money(net + iva)}` : '';
  };
  const toggle = () => {
    const doc = named('doc_type').value;
    const taxed = doc === 'factura';
    enable('[data-taxable-purchase]', taxed);
    enable('[data-untaxed-purchase]', !taxed);
    enable('[data-credit]', taxed);
    enable('[data-deductible]', doc !== 'sin_documento');
    named('folio').required = ['factura', 'factura_exenta', 'factura_compra_sin_iva'].includes(doc);
    named('supplier_rut').required = doc === 'factura_compra_sin_iva';
    $('[data-undocumented]', section).hidden = doc !== 'sin_documento';
    amounts();
  };
  named('doc_type').onchange = toggle;
  named('net').oninput = named('iva').oninput = amounts;
  toggle();
  return () => {
    const data = form(section);
    data.deductible = data.doc_type !== 'sin_documento' && data.deductible;
    data.iva_credit = data.doc_type === 'factura' && data.iva_credit;
    if (data.doc_type === 'factura') delete data.total;
    else { delete data.net; delete data.iva; }
    return data;
  };
}

function editItem(i, done, { ticketId = null, name = '', kind = 'part', qty = 1 } = {}) {
  const m = modal(`<h2>${i ? 'Editar ítem' : ticketId ? (kind === 'service' ? 'Crear servicio' : 'Crear repuesto') : 'Nuevo ítem'}</h2><form id="itf"><div class="grid g2">
    ${field('Nombre', inp('name', i?.name ?? name, 'required autofocus'))}${field('Tipo', sel('kind', Object.entries(LABELS.kind).filter(([kind]) => kind !== 'labor'), i?.kind || kind))}
    ${field('SKU (vacío para asignar automáticamente)', inp('sku', i?.sku))}${field('Código de barras', inp('barcode', i?.barcode))}
    ${field('Categoría', inp('category', i?.category))}${field('Proveedor', inp('supplier', i?.supplier ?? defaultSupplier()))}
    ${field('SKU del proveedor', inp('supplier_sku', i?.supplier_sku))}${field('Umbral de stock bajo', inp('min_stock', i?.min_stock ?? 2, 'type="number" step="1"'))}
    <div data-manual-cost>${field('Costo unitario (CLP)', inp('cost', i?.cost ?? '', 'type="number" min="0"'))}</div>${field('Precio de venta (CLP)', inp('price', i?.price ?? '', 'type="number" min="0"'))}
    ${ticketId ? field('Cantidad para esta orden', inp('use_qty', qty, 'type="number" min="0.000001" step="any" required')) : ''}
    <label class="check"><input type="checkbox" name="taxable" ${i?.taxable === 0 ? '' : 'checked'}> Venta afecta a IVA</label></div>
    ${i ? '' : `<div data-stock-entry>${field('Origen del inventario', sel('stock_source', [['opening', 'Stock que ya tengo'], ['purchase', 'Registrar una compra']], 'opening'))}
      <div data-opening>${field('Stock inicial', inp('stock', ticketId && kind !== 'service' ? qty : 0, 'type="number" min="0" step="any"'))}</div></div>
      ${purchaseFields({ qty: ticketId ? qty : 1, supplier: defaultSupplier() })}`}
    <button class="btn primary">${ticketId ? 'Crear y agregar a la orden' : 'Guardar ítem'}</button></form>`, { wide: !i });
  const entry = $('#itf', m);
  const purchase = i ? null : bindPurchase(entry);
  const sync = () => {
    const stock = entry.elements.kind.value !== 'service';
    const buying = stock && entry.elements.stock_source.value === 'purchase';
    const p = $('[data-purchase]', entry);
    p.hidden = p.disabled = !buying;
    $('[data-stock-entry]', entry).hidden = !stock;
    $('[data-opening]', entry).hidden = !stock || buying;
    $('[data-manual-cost]', entry).hidden = buying;
  };
  if (!i) { entry.elements.kind.onchange = entry.elements.stock_source.onchange = sync; sync(); }
  entry.onsubmit = act(async (e) => {
    const data = form(e.target);
    if (i) { const updated = await PUT('/items/' + i.id, data); closeModal(); await done(updated); return; }
    const stockPurchase = data.kind !== 'service' && data.stock_source === 'purchase' ? purchase() : null;
    if (data.kind === 'service') data.stock = 0;
    const result = await POST(ticketId ? `/tickets/${ticketId}/new-item` : '/items/with-stock', { item: data, purchase: stockPurchase });
    closeModal(); await done(result);
  });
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
  if (!el.isConnected) return;
  const net = netPrice(i.price, i.taxable, Number(S.tax_rate) || 0);
  el.innerHTML = pageTop(esc(i.name), `${i.supplier_url ? `<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(i.supplier_url)}">${supplierLinkLabel()}</a>` : ''}${isRole('manager') ? `${i.kind !== 'service' && i.active ? '<button class="btn primary" id="buy">Registrar compra</button>' : ''}<button class="btn" id="adj">Ajustar stock</button><button class="btn" id="ser">Agregar números de serie</button><button class="btn" id="edit">Editar</button><button class="btn danger" id="del">Archivar</button>` : ''}`) + `
  <div class="grid g4"><div class="card stat"><div class="n">${i.kind === 'service' ? '—' : i.stock}</div><div class="l">En stock (alerta con ${i.min_stock} o menos)</div></div>
    <div class="card stat"><div class="n">${money(i.price)}</div><div class="l">Precio de venta</div></div><div class="card stat"><div class="n">${money(i.cost)}</div><div class="l">Costo unitario</div></div>
    <div class="card stat"><div class="n">${net ? Math.round(((net - i.cost) / net) * 100) : 0}%</div><div class="l">Margen</div></div></div>
  <div class="grid g2" style="margin-top:14px"><div class="card"><h2>Historial de stock</h2>${i.moves.length ? `<table>${i.moves.map((m) => `<tr><td>${dt(m.created_at)}</td><td>${esc(label('stockReason', m.reason))} <span class="muted mono">${esc(m.ref)}</span></td><td class="right"><b>${m.qty > 0 ? '+' : ''}${esc(m.qty)}</b></td></tr>`).join('')}</table>` : '<div class="muted">Sin movimientos.</div>'}</div>
  <div class="card"><h2>Detalles</h2><table><tr><td class="muted">SKU</td><td class="mono">${esc(i.sku)}</td></tr><tr><td class="muted">Código de barras</td><td class="mono">${esc(i.barcode)}</td></tr><tr><td class="muted">Categoría</td><td>${esc(i.category)}</td></tr><tr><td class="muted">Proveedor</td><td>${esc(i.supplier)} <span class="mono">${esc(i.supplier_sku)}</span></td></tr><tr><td class="muted">Afecto a IVA</td><td>${i.taxable ? 'Sí' : 'No'}</td></tr></table>
    ${i.serials.length ? `<h3 style="margin-top:12px">Números de serie o IMEI</h3>${i.serials.map((s) => `<span class="pill mono">${esc(s.serial)}</span>`).join(' ')}` : ''}</div></div>`;
  if (!$('#edit')) return;
  if ($('#buy')) $('#buy').onclick = () => {
    const m = modal(`<h2>Registrar compra</h2><p class="muted">${esc(i.name)}</p><form>${purchaseFields({ qty: 1, supplier: i.supplier })}<button class="btn primary">Registrar compra e ingresar stock</button></form>`);
    const purchase = bindPurchase(m);
    $('form', m).onsubmit = act(async () => { await POST(`/items/${id}/purchase`, purchase()); closeModal(); toast('Compra y stock registrados'); await pageItem(el, id); });
  };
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
// The list is read service first (Cambio de pantalla → modelo → opciones), the way
// the owner thinks about a quote, instead of one long list of every price.
async function pagePrices(el) {
  let [rows, catalog] = await Promise.all([GET('/prices'), GET('/ticket-options')]);
  if (!el.isConnected) return;
  const manage = isRole('manager');
  const fold = (value) => String(value ?? '').trim().toLocaleLowerCase('es-CL').normalize('NFD').replace(/\p{M}/gu, '');
  const modelKey = (p) => JSON.stringify([fold(p.brand), fold(p.model)]);
  // "Any brand" is stored empty; the filter needs a value that differs from "all brands".
  const brandKey = (brand) => fold(brand) || anyChoice;
  const byId = (id) => rows.find((p) => p.id === Number(id));
  const byModel = (a, b) => a.brand.localeCompare(b.brand, 'es-CL') || a.model.localeCompare(b.model, 'es-CL', { numeric: true });
  const state = { service: '', brand: '', model: '' };
  el.innerHTML = pageTop('Lista de precios', `
    ${manage ? `<button class="btn" id="new-service">${icon('plus')}Nuevo servicio</button><button class="btn primary" id="new">${icon('plus')}Agregar precio</button>` : ''}
    <a class="btn" href="/cotizar" target="_blank" rel="noopener">Ver cotizador</a>`) + `
    <section class="card price-services-card">
      <div class="price-services-head"><h2>¿Qué servicio quieres revisar?</h2>
        <div class="row"><button class="btn sm" type="button" id="copy-quote">Copiar enlace del cotizador</button>
        ${manage ? '<button class="btn sm" type="button" id="sample-prices">Cargar precios de referencia</button>' : ''}</div></div>
      <div class="price-services" id="services" role="group" aria-label="Servicios"></div>
    </section>
    <section id="service-view"></section>`;
  const servicesBox = $('#services', el);
  const view = $('#service-view', el);

  function services() {
    const names = new Map();
    for (const name of [...catalog.repairs, ...rows.map((p) => p.repair)]) if (!names.has(fold(name))) names.set(fold(name), name.trim());
    const count = (key) => new Set(rows.filter((p) => fold(p.repair) === key).map(modelKey)).size;
    // The shop's own order of repair types (Ajustes) first, so the usual services lead.
    const order = (key) => { const i = (S.repair_types || []).findIndex((name) => fold(name) === key); return i < 0 ? Infinity : i; };
    return [...names].map(([key, name]) => ({ key, name, models: count(key) }))
      .sort((a, b) => (b.models > 0) - (a.models > 0) || order(a.key) - order(b.key) || a.name.localeCompare(b.name, 'es-CL'));
  }
  function drawServices() {
    const list = services();
    if (!list.some((s) => s.key === state.service)) state.service = list.find((s) => s.models)?.key || list[0]?.key || '';
    servicesBox.innerHTML = list.map((s) => `<button type="button" class="price-service ${s.models ? '' : 'empty'}" data-service="${esc(s.key)}" aria-pressed="${s.key === state.service}">
      <strong>${esc(s.name)}</strong><small>${s.models ? (s.models === 1 ? '1 modelo' : `${s.models} modelos`) : 'Sin precios'}</small></button>`).join('')
      + (manage ? `<button type="button" class="price-service add" id="add-service">${icon('plus')}<strong>Nuevo servicio</strong><small>Crear tipo de reparación</small></button>` : '');
    for (const button of $$('[data-service]', servicesBox)) {
      button.onclick = () => {
        if (state.service === button.dataset.service) return;
        Object.assign(state, { service: button.dataset.service, brand: '', model: '' });
        drawServices();
        drawService();
      };
    }
    if (manage) $('#add-service', servicesBox).onclick = act(newService);
    // On phones the services scroll sideways; keep the chosen one in view.
    const chosen = $('[aria-pressed="true"]', servicesBox);
    if (chosen && servicesBox.scrollWidth > servicesBox.clientWidth) servicesBox.scrollLeft = chosen.offsetLeft - servicesBox.offsetLeft - 4;
  }

  function drawService() {
    const service = services().find((s) => s.key === state.service);
    if (!service) {
      view.innerHTML = `<p class="card empty">Aún no hay servicios. ${manage ? 'Crea el primero con «Nuevo servicio».' : ''}</p>`;
      return;
    }
    const prices = rows.filter((p) => fold(p.repair) === state.service);
    const models = new Map();
    for (const p of prices) {
      const key = modelKey(p);
      if (!models.has(key)) models.set(key, { key, brand: p.brand, model: p.model, prices: [] });
      models.get(key).prices.push(p);
    }
    const brands = [...new Map(prices.map((p) => [fold(p.brand), p.brand])).values()].sort((a, b) => a.localeCompare(b, 'es-CL'));
    if (state.brand && !brands.some((b) => brandKey(b) === state.brand)) state.brand = '';
    if (state.model && !models.has(state.model)) state.model = '';
    const cheapest = prices.length ? Math.min(...prices.map((p) => p.price)) : 0;
    const published = prices.filter((p) => p.published).length;
    view.innerHTML = `<div class="card price-service-view">
      <header class="price-service-title">
        <div><h2>${esc(service.name)}</h2><p class="muted small">${prices.length
          ? `${models.size === 1 ? '1 modelo' : `${models.size} modelos`} · desde ${money(cheapest)} · ${published} de ${prices.length} ${prices.length === 1 ? 'opción publicada' : 'opciones publicadas'} en el cotizador`
          : 'Este servicio aún no tiene precios.'}</p></div>
        ${manage ? `<button class="btn primary" id="add-here">${icon('plus')}Agregar modelo y precio</button>` : ''}
      </header>
      ${prices.length ? `<div class="price-filters">
        ${field('Marca', `<select id="brand-filter"><option value="">Todas las marcas</option>${brands.map((b) => `<option value="${esc(brandKey(b))}" ${brandKey(b) === state.brand ? 'selected' : ''}>${esc(anyBrand(b))}</option>`).join('')}</select>`)}
        ${field('Buscar modelo', '<input type="search" id="model-filter" placeholder="Ej. iPhone 13 o A54" autocomplete="off">')}
      </div>
      <div class="price-browser">
        <div class="price-model-list" id="model-list" role="list"></div>
        <div class="price-model-detail" id="model-detail"></div>
      </div>` : `<div class="empty">${manage ? 'Agrega el primer modelo con su precio para que aparezca en el cotizador.' : 'Pide a un encargado que agregue precios para este servicio.'}</div>`}
    </div>`;
    if (manage) $('#add-here', view).onclick = act(() => editPrice(null, { defaults: { repair: service.name } }));
    if (!prices.length) return;
    const browser = $('.price-browser', view);
    const listBox = $('#model-list', view);
    const detail = $('#model-detail', view);
    const queryInput = $('#model-filter', view);
    function drawList() {
      const words = fold(queryInput.value).split(/\s+/).filter(Boolean);
      const visible = [...models.values()]
        .filter((m) => (!state.brand || brandKey(m.brand) === state.brand) && words.every((w) => fold(`${anyBrand(m.brand)} ${anyModel(m.model)} ${m.prices.map((p) => p.variant).join(' ')}`).includes(w)))
        .sort(byModel);
      listBox.innerHTML = visible.length ? visible.map((m) => {
        const from = Math.min(...m.prices.map((p) => p.price));
        const live = m.prices.some((p) => p.published);
        return `<button type="button" role="listitem" class="price-model" data-model="${esc(m.key)}" aria-current="${m.key === state.model}">
          <span><strong>${esc(m.brand ? anyModel(m.model) : 'Cualquier marca y modelo')}</strong><small>${esc(anyBrand(m.brand))} · ${m.prices.length === 1 ? '1 opción' : `${m.prices.length} opciones`}${live ? '' : ' · Solo taller'}</small></span>
          <span class="price-from"><small>desde</small>${money(from)}</span>${icon('right')}</button>`;
      }).join('') : '<div class="empty">No encontramos modelos con ese filtro.</div>';
      for (const button of $$('[data-model]', listBox)) button.onclick = () => { state.model = button.dataset.model; drawList(); drawDetail(true); };
    }
    function drawDetail(focus = false) {
      const m = models.get(state.model);
      browser.classList.toggle('has-model', Boolean(m));
      if (!m) {
        detail.innerHTML = `<div class="price-model-placeholder">${icon('tag')}<p>Elige un modelo para ver sus opciones de repuesto y precios.</p></div>`;
        return;
      }
      const options = [...m.prices].sort((a, b) => a.price - b.price);
      detail.innerHTML = `<button type="button" class="btn sm price-back" id="back-models">${icon('back')}Volver a modelos</button>
        <div class="price-detail-head"><div><small class="muted">${esc(anyBrand(m.brand))} · ${esc(service.name)}</small><h3 tabindex="-1">${esc(m.brand ? anyModel(m.model) : 'Cualquier marca y modelo')}</h3></div>
          ${manage ? `<button class="btn" data-add-variant="${options[0].id}">${icon('plus')}Agregar opción</button>` : ''}</div>
        <div class="price-options">${options.map((p) => `<article class="price-option">
          <div class="price-option-main"><strong>${esc(p.variant || 'Precio base')}</strong>
            <span class="pill ${p.published ? 'ok' : ''}">${p.published ? 'En el cotizador' : 'Solo taller'}</span></div>
          <b class="price-amount">${money(p.price)}</b>
          <p class="price-option-meta small muted">${[p.minutes ? `${p.minutes} min` : '', p.warranty_days ? `${p.warranty_days} días de garantía` : '', p.part_name ? `${esc(p.part_name)} · ${esc(p.part_stock)} en stock` : ''].filter(Boolean).join(' · ') || 'Sin detalles'}</p>
          ${manage ? `<div class="price-option-actions"><button class="btn sm" data-edit="${p.id}">Editar</button>
            ${p.published ? `<button class="btn sm" data-hide="${p.id}">Despublicar</button>` : `<button class="btn sm" data-show="${p.id}">Publicar</button>`}
            <button class="btn sm danger" data-delete="${p.id}">Eliminar</button></div>` : ''}</article>`).join('')}</div>`;
      $('#back-models', detail).onclick = () => { state.model = ''; drawList(); drawDetail(); listBox.scrollIntoView({ block: 'nearest' }); };
      for (const button of $$('[data-edit],[data-add-variant],[data-hide],[data-show],[data-delete]', detail)) button.onclick = act(() => changePrice(button.dataset));
      if (focus) {
        $('h3', detail).focus({ preventScroll: true });
        if (matchMedia('(max-width: 860px)').matches) detail.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    }
    $('#brand-filter', view).onchange = (e) => { state.brand = e.target.value; drawList(); };
    queryInput.oninput = drawList;
    // On wide screens the detail sits beside the list, so open the first model instead of an empty panel.
    if (!state.model && !matchMedia('(max-width: 860px)').matches) {
      state.model = [...models.values()].filter((m) => !state.brand || brandKey(m.brand) === state.brand)
        .sort(byModel)[0]?.key || '';
    }
    drawList();
    drawDetail();
  }

  async function reload(p) {
    [rows, catalog] = await Promise.all([GET('/prices'), GET('/ticket-options')]);
    if (!el.isConnected) return;
    if (p) Object.assign(state, { service: fold(p.repair), model: modelKey(p) });
    drawServices();
    drawService();
  }

  function newService() {
    const m = modal(`<h2>Nuevo servicio</h2>
      <p class="muted">Crea un tipo de reparación, por ejemplo «Cambio de cámara» o «Limpieza de placa». Después agrégale modelos y precios.</p>
      <form>${field('Nombre del servicio', inp('name', '', 'required autofocus maxlength="100" placeholder="Ej. Cambio de cámara trasera"'))}
      <button class="btn primary">Crear servicio</button></form>`);
    $('form', m).onsubmit = act(async (e) => {
      const name = e.target.elements.name.value.trim();
      catalog = await POST('/ticket-options', { kind: 'repair', name });
      closeModal();
      Object.assign(state, { service: fold(name), brand: '', model: '' });
      drawServices();
      drawService();
      toast('Servicio creado. Ahora agrégale un modelo y su precio.');
    });
  }

  // group: existing price whose brand, model and service a new option copies.
  // defaults: values to pre-fill when starting a new model.
  const editPrice = async (p, { group = p, defaults = {} } = {}) => {
    const [items, options] = await Promise.all([GET('/items?kind=part'), GET('/ticket-options')]);
    if (!el.isConnected) return;
    catalog = options;
    const addingOption = Boolean(group && !p);
    const knownPhone = group && catalog.models.some((model) => model.brand === group.brand && model.name === group.model && model.device_type === 'Phone');
    const deviceType = p?.device_type ?? (group && !knownPhone ? group.device_type : 'Phone');
    const parts = items.map((item) => [item.id, item.name]);
    if (p?.item_id && !items.some((item) => item.id === p.item_id)) parts.unshift([p.item_id, p.part_name]);
    const m = modal(`<h2>${p ? 'Editar precio' : addingOption ? `Agregar opción · ${esc(group.brand ? anyModel(group.model) : 'Cualquier marca y modelo')}` : 'Agregar precio de reparación'}</h2>
      <form><div class="grid g2">
        ${field('Tipo de equipo', sel('device_type', [['Phone', 'Celular'], ['', 'Otro tipo de equipo']], deviceType))}
        ${catalogField('repair', { required: true })}${catalogField('brand', { required: true })}${catalogField('model', { required: true })}
        <p class="small muted price-any-hint">¿El precio no depende del equipo, como un baño químico? Elige «Cualquier marca» o «Cualquier modelo».</p>
        ${field('Tipo de repuesto', inp('variant', p?.variant, `maxlength="100" placeholder="Ej. OLED alternativo" list="price-variant-options" ${addingOption ? 'required autofocus' : ''}`))}
        <datalist id="price-variant-options">${['Original', 'Original reacondicionado', 'OLED alternativo', 'Incell alternativo', 'LCD alternativo', 'Alternativa compatible'].map((v) => `<option value="${esc(v)}"></option>`).join('')}</datalist>
        ${field('Precio final (CLP)', inp('price', p?.price, 'type="number" min="0" required'))}
        ${field('Tiempo estimado (minutos)', inp('minutes', p?.minutes ?? 60, 'type="number" min="0" step="1"'))}
        ${field('Garantía (días)', inp('warranty_days', p?.warranty_days ?? S.default_warranty_days, 'type="number" min="0" step="1"'))}
      </div>
      ${field('Repuesto asociado (opcional)', sel('item_id', [['', 'Sin repuesto'], ...parts], p?.item_id || ''))}
      <div class="price-publish"><label class="check"><input type="checkbox" name="published" ${p?.published ? 'checked' : ''}> Publicar en el cotizador</label>
      <p class="muted small">El cliente verá el tipo de repuesto y el precio de la reparación.</p></div>
      <button class="btn primary">Guardar precio</button></form>`);
    const f = $('form', m);
    const choices = bindTicketCatalog(f, catalog, { brand: group ? group.brand || anyChoice : undefined, model: group ? group.model || anyChoice : undefined, repair: group?.repair || defaults.repair }, { allowAny: true });
    function publication() {
      const phone = f.elements.device_type.value === 'Phone';
      const visible = f.elements.published;
      $('.price-publish', f).hidden = visible.disabled = !phone;
      if (!phone) visible.checked = false;
      f.elements.variant.required = visible.checked || addingOption;
    }
    f.elements.device_type.onchange = () => { choices.refreshModel(); publication(); };
    f.elements.published.onchange = publication;
    publication();
    f.onsubmit = act(async (e) => {
      const data = { ...form(e.target), brand: choices.current('brand'), model: choices.current('model'), repair: choices.current('repair') };
      const saved = p ? await PUT('/prices/' + p.id, data) : await POST('/prices', data);
      closeModal();
      await reload(saved);
      toast(saved.published ? 'Precio guardado y publicado' : 'Precio guardado');
    });
  };
  async function changePrice({ edit, addVariant, hide, show, delete: remove }) {
    if (edit) return editPrice(byId(edit));
    if (addVariant) return editPrice(null, { group: byId(addVariant) });
    if (hide || show) {
      const saved = await PUT('/prices/' + (hide || show), { published: Boolean(show) });
      await reload(saved);
      toast(show ? 'Precio publicado en el cotizador' : 'Precio despublicado');
    }
    if (remove && confirm('¿Eliminar este precio de la lista?')) {
      const p = byId(remove);
      await DEL('/prices/' + remove);
      await reload(p);
      toast('Precio eliminado');
    }
  }
  $('#copy-quote', el).onclick = act(() => copyLink(new URL('/cotizar', S.public_url || location.origin).href, 'Enlace del cotizador'));
  if (manage) {
    $('#new', el).onclick = act(() => editPrice(null, { defaults: { repair: services().find((s) => s.key === state.service)?.name } }));
    $('#new-service', el).onclick = act(newService);
    $('#sample-prices', el).onclick = () => {
      const m = modal('<h2>Cargar precios de referencia</h2><p>Se agregarán precios editables de pantallas, baterías, puertos de carga y tapas para celulares. Revisa cada precio antes de publicarlo.</p><form><button class="btn primary">Cargar como borradores</button></form>');
      $('form', m).onsubmit = act(async () => {
        const { added } = await POST('/prices/phone-examples');
        closeModal();
        await reload();
        toast(added ? `${added} precios de referencia agregados` : 'Los precios de referencia ya están cargados');
      });
    };
  }
  drawServices();
  drawService();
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
  const userId = ME.id;
  const cart = []; let customer = null; let discount = 0;
  const items = await GET('/items');
  if (!el.isConnected) return;
  el.innerHTML = pageTop('Punto de venta') + `<div class="pos-workspace" data-pos-view="catalog">
    <div class="pos-switch segmented" aria-label="Vista del punto de venta"><button type="button" data-pos-tab="catalog" aria-pressed="true">Productos</button><button type="button" data-pos-tab="cart" aria-pressed="false">Carro <span id="pos-count">0</span></button></div>
    <div class="pos"><section class="card pos-catalog"><h2>Productos y servicios</h2>
      ${searchBox('id="q" aria-label="Buscar o escanear un ítem" placeholder="Buscar o escanear un código" autocomplete="off"')}<div class="tiles" id="tiles"></div></section>
      <section class="card pos-cart"><h2>Tu venta</h2>${field('Tipo de documento', sel('doc_type', Object.entries(DOC_TYPES), 'boleta'))}<div id="cust"></div><div id="cart"></div></section>
    </div><button class="btn primary pos-jump" type="button" id="pos-jump" data-pos-tab="cart" hidden>${icon('cart')}<span>Ver carro</span><strong></strong></button></div>`;
  const workspace = $('.pos-workspace', el);
  $$('[data-pos-tab]', el).forEach((tab) => {
    tab.onclick = () => {
      workspace.dataset.posView = tab.dataset.posTab;
      $$('.pos-switch button', workspace).forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.posTab === tab.dataset.posTab)));
      window.scrollTo(0, 0);
      if (tab.id === 'pos-jump') $('.pos-switch [data-pos-tab="cart"]', workspace).focus();
    };
  });
  const tiles = () => {
    const q = $('#q').value.toLowerCase();
    const list = items.filter((i) => !q || `${i.name} ${i.sku} ${i.barcode} ${i.category}`.toLowerCase().includes(q)).slice(0, 60);
    $('#tiles').innerHTML = list.map((i) => `<button class="tile" data-id="${i.id}"><span class="tile-icon">${icon(i.kind === 'service' ? 'work' : 'box')}</span><b>${esc(i.name)}</b><span class="tile-foot"><strong>${money(i.price)}</strong>${i.kind !== 'service' ? `<small>${i.stock} disp.</small>` : ''}<span aria-hidden="true">${icon('plus')}</span></span></button>`).join('') || '<div class="muted empty">Sin resultados</div>';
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
    $('#pos-count', el).textContent = cart.reduce((sum, line) => sum + line.qty, 0);
    const jump = $('#pos-jump', el);
    jump.hidden = !cart.length;
    $('strong', jump).textContent = money(t.total);
    const box = $('#tot'); if (!box) return;
    box.innerHTML = `<tr><td>Subtotal</td><td class="right">${money(t.sub)}</td></tr><tr><td>Descuento</td><td class="right">−${money(t.disc)}</td></tr><tr><td>IVA incluido (${esc(S.tax_rate)}%)</td><td class="right">${money(t.tax)}</td></tr><tr class="grand"><td>Total</td><td class="right">${money(t.total)}</td></tr>`;
  };
  // Inputs update the cart and totals on every keystroke without rebuilding the buttons,
  // so a click on checkout right after typing is never lost.
  const draw = () => {
    const pending = pendingPosSales.get(userId);
    $$('.pos-catalog, [name=doc_type], #cust', el).forEach((control) => { control.inert = !!pending; });
    if (pending) {
      $('#cart', el).innerHTML = pending.sending
        ? '<p role="status">Guardando la venta…</p>'
        : '<p role="status">No se pudo confirmar si la venta quedó guardada. Reintenta el registro antes de volver a cobrar.</p><button class="btn primary" id="retry-sale">Reintentar registro</button>';
      const retry = $('#retry-sale', el);
      if (retry) retry.onclick = act(() => submitSale(pending));
      return;
    }
    $('#cart').innerHTML = cart.length ? `<div class="cart-lines">${cart.map((l, i) => `<div class="cart-line"><strong>${esc(l.description)}</strong><button class="btn icon-btn danger" data-x="${i}" aria-label="Quitar ${esc(l.description)}">${icon('close')}</button><label>Cantidad<input type="number" min="1" step="1" inputmode="numeric" value="${esc(l.qty)}" data-q="${i}"></label>${field('Precio unitario (CLP)', peso('unit_price', l.unit_price, `min="0" data-p="${i}"`))}</div>`).join('')}</div>
      ${field('Descuento (CLP)', peso('discount', discount || '', 'min="0" id="disc" placeholder="0"'))}
      <table class="totals" id="tot"></table>
      <div class="cart-actions"><button class="btn primary" id="checkout">Cobrar</button><button class="btn" id="save-unpaid">Guardar impaga</button><button class="btn danger" id="clear">Limpiar carro</button></div>`
      : `<div class="cart-empty">${icon('cart')}<p>El carro está vacío</p><span>Agrega un producto o escanea su código.</span></div>`;
    drawTotals();
    $$('[data-q]', el).forEach((x) => (x.oninput = () => { cart[x.dataset.q].qty = Math.max(0, Number(x.value) || 0); drawTotals(); }));
    $$('[data-p]', el).forEach((x) => (x.oninput = () => { cart[x.dataset.p].unit_price = Math.max(0, numberValue(x) || 0); drawTotals(); }));
    $$('[data-x]', el).forEach((x) => (x.onclick = () => { cart.splice(Number(x.dataset.x), 1); draw(); }));
    if ($('#disc')) $('#disc').oninput = (e) => { discount = Math.max(0, numberValue(e.target) || 0); drawTotals(); };
    if ($('#clear')) $('#clear').onclick = () => { cart.length = 0; discount = 0; draw(); };
    if ($('#save-unpaid', el)) $('#save-unpaid', el).onclick = act(() => saveSale([]));
    if ($('#checkout', el)) $('#checkout', el).onclick = checkout;
  };
  async function saveSale(payments) {
    if (pendingPosSales.has(userId) || !el.isConnected) return;
    if (!$$('[data-clp]', el).every((input) => input.reportValidity())) return;
    const lines = cart.filter((l) => l.qty > 0).map((line) => ({ ...line }));
    if (!lines.length) throw new Error('Agrega al menos un ítem con cantidad mayor a cero');
    const operation_id = newOperationId();
    const body = { operation_id, customer_id: customer?.id || null, doc_type: $('[name=doc_type]', el).value, lines, discount, payments };
    await submitSale({ body, sending: false });
  }
  async function submitSale(pending) {
    if (pending.sending || ME?.id !== userId) return;
    const onPos = () => ME?.id === userId && location.hash.split('?')[0] === '#/pos';
    pending.sending = true;
    pendingPosSales.set(userId, pending);
    draw();
    let inv;
    try {
      inv = await api('POST', '/invoices', pending.body, AbortSignal.timeout(15000));
      if (!Number.isSafeInteger(inv?.id)) throw new Error('Respuesta de venta incompleta');
    } catch (error) {
      pending.sending = false;
      if ([400, 404, 409].includes(error.status)) {
        pendingPosSales.delete(userId);
        if (el.isConnected) draw();
        else if (onPos()) route();
        throw error;
      }
      if (onPos()) {
        if (el.isConnected) {
          if ($('#checkout-form')) closeModal();
          showPendingSale();
          $('#retry-sale', el)?.focus();
        } else {
          route();
        }
      }
      return;
    }
    pendingPosSales.delete(userId);
    if (ME?.id !== userId) return;
    if (onPos()) { closeModal(); location.hash = '#/invoices/' + inv.id; }
    toast('Venta ' + inv.number + ' guardada');
  }
  function showPendingSale() {
    draw();
    $('.pos-switch [data-pos-tab="cart"]', el).click();
  }
  function checkout() {
    if (pendingPosSales.has(userId)) return;
    if (!$$('[data-clp]', el).every((input) => input.reportValidity())) return;
    const total = totals().total;
    const m = modal(`<h2>Cobrar venta</h2><div class="checkout-total"><span>Total a cobrar</span><strong>${money(total)}</strong></div><form id="checkout-form">
      ${field('Medio de pago', sel('method', PAY_METHODS.filter(([value]) => ['cash', 'card', 'transfer'].includes(value)), 'cash'))}
      <div id="cash-payment">${field('Efectivo recibido (CLP)', inp('received', total, `type="number" inputmode="numeric" min="${total}" step="1" required`))}<p class="checkout-change" id="change" role="status"></p></div>
      <div id="card-payment" hidden>${field('Referencia (opcional)', inp('reference', '', 'placeholder="Ej. últimos 4 dígitos"'))}</div>
      <button class="btn primary checkout-submit">Confirmar pago</button></form>`);
    const f = $('#checkout-form', m);
    const toggle = () => {
      const cash = f.elements.method.value === 'cash';
      const card = f.elements.method.value === 'card';
      $('#cash-payment', m).hidden = f.elements.received.disabled = !cash;
      $('#card-payment', m).hidden = f.elements.reference.disabled = !card;
      if (cash) $('#change', m).textContent = `Vuelto: ${money(Math.max(0, (numberValue(f.elements.received) ?? 0) - total))}`;
    };
    f.elements.method.onchange = f.elements.received.oninput = toggle;
    f.onsubmit = act(async () => {
      const method = f.elements.method.value;
      await saveSale([{ method, reference: method === 'card' ? f.elements.reference.value : '' }]);
    });
    toggle();
  }
  const showCust = (c) => { customer = c; $('#cust').innerHTML = c ? `<div class="customer-selected"><span class="ticket-icon">${icon('users')}</span><span><b>${esc(c.first_name)} ${esc(c.last_name)}</b><small class="muted">${esc(c.phone)}</small></span><button class="btn icon-btn" id="rmc" aria-label="Quitar cliente">${icon('close')}</button></div>` : `<button class="btn sm" id="addc">${icon('plus')}Asociar cliente</button>`;
    if ($('#rmc')) $('#rmc').onclick = () => showCust(null);
    if ($('#addc')) $('#addc').onclick = () => { const m = modal('<h2>Cliente</h2><div id="pk"></div>'); customerPicker($('#pk', m), (c2) => { closeModal(); showCust(c2); }); };
  };
  const search = $('#q', el);
  search.oninput = tiles;
  search.onkeydown = (e) => { if (e.key === 'Enter') { const code = e.target.value.trim(); const hit = code && items.find((i) => i.barcode === code || i.sku === code); if (hit) { add(hit); e.target.value = ''; tiles(); } } };
  showCust(null); tiles();
  if (pendingPosSales.has(userId)) showPendingSale();
  else {
    draw();
    if (!mobileNav.matches) search.focus({ preventScroll: true });
  }
}

// ------------------------------------------------------------------ invoices
function settlementModal({ create = false, total, deposit_total = 0, balance, excess = 0, initial = 'full' }, onSave) {
  const options = [...(create ? [['later', 'Dejar saldo']] : []), ...(balance > 1 ? [['partial', 'Abono']] : []), ['full', 'Pagar saldo']];
  let selected = balance ? initial : 'later';
  const m = modal(`<h2>${create ? 'Crear venta de la orden' : 'Registrar pago'}</h2>
    <dl class="settlement-summary"><div><dt>Total de la venta</dt><dd>${money(total)}</dd></div>
      <div><dt>Abonos de la orden</dt><dd>${money(deposit_total)}</dd></div><div><dt>Saldo pendiente</dt><dd>${money(balance)}</dd></div></dl>
    ${excess ? `<p class="balance-note">El excedente de ${money(excess)} se agregará al saldo a favor del cliente.</p>` : ''}
    <form id="settlement-form">${create ? field('Tipo de documento', sel('doc_type', Object.entries(DOC_TYPES), 'boleta')) : ''}
    ${balance ? `<div class="segmented settlement-options" aria-label="Cómo registrar el pago">${options.map(([value, label]) => `<button type="button" data-settle="${value}">${label}</button>`).join('')}</div>` : ''}
    <fieldset id="payment-details"><legend>Datos del pago</legend><div id="partial-details">${field('Monto del abono (CLP)', inp('amount', '', `type="number" min="1" max="${balance - 1}" required`))}</div>
      ${field('Medio de pago', sel('method', create ? PAY_METHODS : Object.entries(LABELS.pay), 'cash'))}${field('Referencia (opcional)', inp('reference'))}</fieldset>
    <p class="balance-note" id="balance-after" role="status"></p><button class="btn primary checkout-submit" id="settlement-save"></button></form>`);
  const f = $('#settlement-form', m);
  const preview = () => {
    const amount = selected === 'full' ? balance : selected === 'partial' ? numberValue(f.elements.amount) : 0;
    $('#balance-after', m).textContent = `Saldo después de esta operación: ${money(Math.max(0, balance - (amount || 0)))}`;
  };
  const toggle = () => {
    const paying = selected !== 'later';
    const partial = selected === 'partial';
    $('#payment-details', m).hidden = $('#payment-details', m).disabled = !paying;
    $('#partial-details', m).hidden = f.elements.amount.disabled = !partial;
    $$('[data-settle]', m).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.settle === selected)));
    $('#settlement-save', m).textContent = create ? (paying ? 'Crear venta y registrar pago' : 'Crear venta') : (partial ? 'Registrar abono' : 'Confirmar pago del saldo');
    preview();
  };
  $$('[data-settle]', m).forEach((b) => b.onclick = () => { selected = b.dataset.settle; toggle(); });
  f.elements.amount.oninput = preview;
  f.onsubmit = act(async (e) => {
    const data = form(e.target);
    await onSave(data, selected === 'later' ? null : { amount: selected === 'full' ? balance : data.amount, method: data.method, reference: data.reference });
  });
  toggle();
}

async function pageInvoices(el) {
  el.innerHTML = pageTop('Ventas', `<a class="btn primary" href="#/pos">${icon('plus')}Nueva venta</a>`) + `<div class="card"><div class="row sales-filters"><div class="grow">${searchBox('id="q" aria-label="Buscar ventas" placeholder="Número, folio o cliente"')}</div>${sel('status', [['', 'Todas'], ...Object.entries(LABELS.inv)], '')}<input type="date" id="from" aria-label="Desde"><input type="date" id="to" aria-label="Hasta"></div><div id="res" class="search-results spaced-results">${skeletonRows()}</div></div>`;
  const box = $('#res', el);
  const load = resultLoader(box, () => {
    const qs = new URLSearchParams({ q: $('#q').value, status: $('[name=status]', el).value, from: $('#from').value, to: $('#to').value });
    return GET('/invoices?' + qs);
  }, (rows) => {
    box.innerHTML = rows.length ? `<div class="table-wrap"><table class="mobile-records sales-records"><tr><th>Venta</th><th>Tipo / Folio SII</th><th>Cliente</th><th>Fecha</th><th>Estado</th><th class="right">Total</th><th class="right">Saldo pendiente</th></tr>${rows.map((i) => `<tr class="click" data-href="#/invoices/${i.id}"><td class="mono">${esc(i.number)}</td><td>${esc(DOC_TYPES[i.doc_type])}${i.folio ? ` · ${esc(i.folio)}` : ''}</td><td>${esc(i.customer_name || 'Cliente ocasional')}</td><td>${dt(i.created_at)}</td><td>${statusPill(i.status, 'inv')}</td><td class="right">${money(i.total)}</td><td class="right">${i.status === 'void' ? '—' : money(i.total - i.paid)}</td></tr>`).join('')}</table></div>` : '<div class="empty">Sin ventas.</div>';
    bindRows(el);
  });
  $$('input,select', el).forEach((x) => (x.oninput = () => load(x.id === 'q' ? 180 : 0)));
  await load();
}
async function pageInvoice(el, id) {
  const i = await GET('/invoices/' + id);
  if (!el.isConnected) return;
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
  const doc = () => `<div class="doc">${docHead(`Comprobante de ${typeLabel.toLowerCase()}`, i.number, i.created_at, true, i.issuer || S)}
    ${i.folio ? `<p><b>Folio SII:</b> ${esc(i.folio)}</p>` : ''}
    <p><b>Cliente:</b> ${esc(customerName)}<br>
      ${factura ? `<b>RUT:</b> ${esc(formatRut(i.customer_rut))}<br><b>Giro:</b> ${esc(i.customer_giro)}<br><b>Dirección:</b> ${esc(i.customer_address)}<br>` : ''}
      ${esc(i.customer_phone || '')} ${esc(i.customer_email || '')}${i.ticket_number ? `<br><b>Orden de trabajo:</b> ${esc(i.ticket_number)} · Garantía de ${esc(i.warranty_days)} días` : ''}</p>
    <table><tr><th>Descripción</th><th class="right">Cantidad</th><th class="right">${factura ? 'Precio unitario neto' : 'Precio unitario'}</th><th class="right">Monto</th></tr>${lineRows}</table>
    ${factura && i.discount ? `<p class="small">Descuento aplicado en los totales: ${money(i.discount)} sobre el precio de venta.</p>` : ''}
    <table class="totals" style="width:280px;margin-left:auto;margin-top:8px">${taxRows}
      <tr class="grand"><td>Total</td><td class="right">${money(i.total)}</td></tr>
      ${factura ? '' : `<tr><td colspan="2">IVA incluido en esta compra: ${money(i.tax)}</td></tr>`}
      ${i.deposit_total ? `<tr><td>Abonos de la orden</td><td class="right">${money(i.deposit_total)}</td></tr>` : ''}
      <tr><td>${i.deposit_total ? 'Otros pagos recibidos' : 'Pagado'}</td><td class="right">${money(i.paid - i.deposit_total)}</td></tr><tr><td><b>Saldo pendiente</b></td><td class="right"><b>${money(i.balance)}</b></td></tr>${i.overpaid ? `<tr><td colspan="2" class="small">Se agregaron ${money(i.overpaid)} del abono al saldo a favor del cliente.</td></tr>` : ''}</table>
    ${i.payments.length ? `<p class="small">Pagos: ${i.payments.map((p) => `${p.deposit_id != null ? 'Abono previo · ' : ''}${esc(label('pay', p.method))} ${money(p.amount)} (${dt(p.created_at)})`).join('; ')}</p>` : ''}
    <p class="small">Comprobante interno. El documento tributario electrónico se emite en el SII.</p><p class="small">${esc(S.terms)}</p></div>`;
  const canPay = i.balance > 0 && i.status !== 'void';
  const paymentActions = canPay ? `<button class="btn primary" data-receipt-start data-payment="full">Pagar saldo · ${money(i.balance)}</button>${i.balance > 1 ? '<button class="btn" data-receipt-start data-payment="partial">Registrar abono</button>' : ''}` : '';
  el.innerHTML = pageTop(`Venta <span class="mono">${esc(i.number)}</span> ${statusPill(i.status, 'inv')}`, `<button class="btn" id="printdoc">Imprimir</button>${!i.folio || isRole('manager') ? `<button class="btn" id="folio">${i.folio ? 'Cambiar folio SII' : 'Registrar folio SII'}</button>` : ''}${paymentActions}<button class="btn primary" data-receipt-retry hidden>Reintentar registro del pago</button>${isRole('manager') && i.status !== 'void' ? '<button class="btn danger" id="void">Anular</button>' : ''}`) + `<div class="card">${doc()}</div>`;
  $('#printdoc').onclick = () => printHTML(doc());
  if ($('#folio')) $('#folio').onclick = () => {
    const m = modal(`<h2>Registrar folio SII</h2><form id="folio-form">${field('Folio SII', inp('folio', i.folio, 'maxlength="15" inputmode="numeric" pattern="[0-9]*" autofocus'))}<button class="btn primary">Guardar</button></form>`);
    $('#folio-form', m).onsubmit = act(async (e) => {
      await POST(`/invoices/${i.id}/folio`, form(e.target));
      closeModal(); toast('Folio guardado'); pageInvoice(el, id);
    });
  };
  if ($('#void')) $('#void').onclick = act(async () => { if (!confirm('¿Anular esta venta? Los ítems vendidos directamente volverán al stock.')) return; await POST(`/invoices/${i.id}/void`); pageInvoice(el, id); });
  const submitPayment = bindReceipt(el, { url: `/invoices/${i.id}/payments`, id: i.id, title: 'Confirmar registro del pago', confirmed: 'Pago registrado', reload: () => pageInvoice(el, id) });
  $$('[data-payment]', el).forEach((button) => button.onclick = () => settlementModal({ ...i, initial: button.dataset.payment }, (_, payment) => submitPayment(payment)));
}

// ------------------------------------------------------------------ purchase orders
async function pagePOs(el) {
  const [pos, reorder] = await Promise.all([GET('/purchase-orders'), GET('/parts-order-list')]);
  if (!el.isConnected) return;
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
      $('#ls', m).innerHTML = lines.length ? `<table>${lines.map((l, i) => `<tr><td>${esc(l.name)}</td><td style="width:80px"><input type="number" min="1" value="${l.qty}" data-q="${i}" aria-label="Cantidad"></td><td style="width:110px">${peso('unit_cost', l.unit_cost, `min="0" data-c="${i}" aria-label="Costo unitario (CLP)"`)}</td><td><button class="btn sm danger" data-r="${i}" aria-label="Quitar">✕</button></td></tr>`).join('')}</table>` : '<div class="muted small">Aún no hay ítems.</div>';
      $$('[data-q]', m).forEach((x) => (x.onchange = () => (lines[x.dataset.q].qty = Number(x.value))));
      $$('[data-c]', m).forEach((x) => (x.oninput = () => (lines[x.dataset.c].unit_cost = numberValue(x) || 0)));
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
  if (!el.isConnected) return;
  el.innerHTML = pageTop(`OC <span class="mono">${esc(p.number)}</span> ${statusPill(p.status, 'po')}`, `${p.status === 'draft' ? '<button class="btn" id="ord">Marcar como pedida</button>' : ''}${['draft', 'ordered', 'partial'].includes(p.status) ? '<button class="btn primary" id="rcv">Recepcionar</button>' : ''}<button class="btn" id="printdoc">Imprimir</button>`) + `
    <div class="card"><div class="muted">Proveedor: <b>${esc(p.supplier)}</b> · Creada el ${d(p.created_at)}</div>
    <table style="margin-top:10px"><tr><th>Ítem</th><th>SKU del proveedor</th><th class="right">Cantidad pedida</th><th class="right">Cantidad recibida</th><th class="right">Costo unitario neto</th><th class="right">Monto</th></tr>${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="mono">${esc(l.supplier_sku)}</td><td class="right">${l.qty}</td><td class="right">${l.received_qty}</td><td class="right">${money(l.unit_cost)}</td><td class="right">${money(l.qty * l.unit_cost)}</td></tr>`).join('')}
    <tr><td colspan="5"><b>Total</b></td><td class="right"><b>${money(p.total)}</b></td></tr></table></div>`;
  if ($('#ord')) $('#ord').onclick = act(async () => { await POST(`/purchase-orders/${id}/status`, { status: 'ordered' }); pagePO(el, id); });
  if ($('#rcv')) $('#rcv').onclick = () => {
    const m = modal(`<h2>Recepcionar ítems</h2><form id="rf">
      <table>${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="muted right">${l.received_qty}/${l.qty}</td><td style="width:90px"><input type="number" data-l="${l.id}" value="${l.qty - l.received_qty}" min="0" max="${l.qty - l.received_qty}" step="any" aria-label="Cantidad a recepcionar de ${esc(l.name)}"></td></tr>`).join('')}</table>
      <div class="hr"></div><label class="check"><input type="checkbox" id="with-invoice"> Registrar también como compra en Gastos</label>
      ${purchaseFields({ supplier: p.supplier })}
      <div style="margin-top:10px"><button class="btn primary">Ingresar al stock</button></div></form>`);
    const invoice = $('[data-purchase]', m);
    const purchase = bindPurchase(m);
    invoice.hidden = invoice.disabled = true;
    $('#with-invoice', m).onchange = (e) => { invoice.hidden = invoice.disabled = !e.target.checked; };
    $('#rf', m).onsubmit = act(async () => {
      const lines = $$('[data-l]', m).map((x) => ({ line_id: Number(x.dataset.l), qty: Number(x.value) }));
      if (!lines.some((line) => line.qty > 0)) throw new Error('Ingresa una cantidad para recepcionar');
      const supplier_purchase = invoice.disabled ? undefined : purchase();
      await POST(`/purchase-orders/${id}/receive`, { lines, supplier_purchase });
      closeModal(); toast(supplier_purchase ? 'Stock y compra registrados' : 'Stock actualizado'); await pagePO(el, id);
    });
  };
  $('#printdoc').onclick = () => printHTML(`<div class="doc">${docHead('Orden de compra', p.number, p.created_at)}<p><b>Proveedor:</b> ${esc(p.supplier)}</p><table><tr><th>Ítem</th><th>SKU del proveedor</th><th>Cantidad</th><th>Costo unitario</th></tr>${p.lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${esc(l.supplier_sku)}</td><td>${l.qty}</td><td>${money(l.unit_cost)}</td></tr>`).join('')}</table><p><b>Total ${money(p.total)}</b></p></div>`);
}

// ------------------------------------------------------------------ appointments
// Weekly agenda drawn as a timetable: one column per day, appointments placed
// as blocks at their hour and sized by their length. Phones show one day at a time.
const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
function weekStart(value) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? new Date(value + 'T12:00') : new Date();
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return localDate(date);
}
// Overlapping appointments share the column side by side.
function agendaColumns(list) {
  const placed = [];
  let group = [];
  let groupEnd = -1;
  const flush = () => { const cols = Math.max(...group.map((g) => g.col)) + 1; group.forEach((g) => { g.cols = cols; }); group = []; };
  for (const a of list) {
    const start = minutesOf(a.starts_at.slice(11, 16));
    const end = start + Math.max(15, a.minutes || 30);
    if (group.length && start >= groupEnd) flush();
    const taken = new Set(group.filter((g) => g.end > start).map((g) => g.col));
    let col = 0;
    while (taken.has(col)) col++;
    const item = { a, start, end, col };
    group.push(item);
    placed.push(item);
    groupEnd = Math.max(groupEnd, end);
  }
  if (group.length) flush();
  return placed;
}

async function pageAppointments(el) {
  const query = new URLSearchParams(location.hash.split('?')[1] || '');
  const monday = weekStart(query.get('semana'));
  const days = [...Array(7)].map((_, i) => localDate(new Date(monday + 'T12:00'), i));
  const rows = await GET(`/appointments?from=${days[0]}&to=${days[6]}`);
  if (!el.isConnected) return;
  const todayKey = today();
  const selected = days.includes(query.get('dia')) ? query.get('dia') : days.includes(todayKey) ? todayKey : days[0];
  // Default opening hours, stretched to fit any appointment outside them.
  let firstHour = 9;
  let lastHour = 19;
  for (const a of rows) {
    const start = minutesOf(a.starts_at.slice(11, 16));
    firstHour = Math.min(firstHour, Math.floor(start / 60));
    lastHour = Math.max(lastHour, Math.ceil((start + (a.minutes || 30)) / 60));
  }
  lastHour = Math.min(24, lastHour);
  const hours = [...Array(lastHour - firstHour)].map((_, i) => firstHour + i);
  const dayName = (day, style) => new Date(day + 'T12:00').toLocaleDateString('es-CL', style);
  const weekLabel = `${dayName(days[0], { day: 'numeric', month: 'short' })} – ${dayName(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const link = (params) => '#/appointments?' + new URLSearchParams(params);
  const shift = (n) => localDate(new Date(monday + 'T12:00'), n);
  const booked = rows.filter((a) => a.status !== 'done').length;
  const block = ({ a, start, end, col, cols }) => {
    // Positions are in hours times --hour, so CSS can make the hours taller on phones.
    const top = ((start - firstHour * 60) / 60).toFixed(3);
    const hoursLong = ((end - start) / 60).toFixed(3);
    const endTime = `${String(Math.floor(end / 60) % 24).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
    const tip = [`${a.starts_at.slice(11, 16)}–${endTime}`, a.title, a.customer_name, label('appt', a.status)].filter(Boolean).join(' · ');
    return `<button type="button" class="agenda-block status-${esc(a.status)} ${end - start < 45 ? 'short' : ''}" data-appt="${a.id}" title="${esc(tip)}"
      style="top:calc(var(--hour) * ${top});height:max(26px, calc(var(--hour) * ${hoursLong} - 3px));left:calc(${(col / cols) * 100}% + 3px);width:calc(${100 / cols}% - 6px)">
      <span class="agenda-time">${esc(a.starts_at.slice(11, 16))}–${endTime}</span>
      <strong>${esc(a.title || 'Cita')}</strong>${a.customer_name ? `<span class="agenda-who">${esc(a.customer_name)}</span>` : ''}
      ${a.source === 'ai' ? '<span class="pill brand">IA</span>' : ''}</button>`;
  };
  el.innerHTML = pageTop('Agenda', '<button class="btn primary" id="new">+ Agendar cita</button>') + `
    <section class="card agenda">
      <header class="agenda-toolbar">
        <div class="agenda-nav"><a class="btn icon-btn" href="${link({ semana: shift(-7) })}" aria-label="Semana anterior">${icon('back')}</a>
          <a class="btn" href="${link({ semana: weekStart() })}">Hoy</a>
          <a class="btn icon-btn" href="${link({ semana: shift(7) })}" aria-label="Semana siguiente">${icon('right')}</a></div>
        <h2>${esc(weekLabel)}</h2>
        <span class="small muted">${booked === 1 ? '1 cita pendiente' : `${booked} citas pendientes`} esta semana</span>
      </header>
      <nav class="agenda-days" aria-label="Días de la semana">${days.map((day) => {
        const n = rows.filter((a) => a.starts_at.slice(0, 10) === day).length;
        return `<a href="${link({ semana: monday, dia: day })}" class="${day === selected ? 'on' : ''} ${day === todayKey ? 'today' : ''}" ${day === selected ? 'aria-current="date"' : ''}>
          <small>${esc(dayName(day, { weekday: 'short' }).replace('.', ''))}</small><b>${new Date(day + 'T12:00').getDate()}</b>${n ? `<i>${n}</i>` : '<i class="none"></i>'}</a>`;
      }).join('')}</nav>
      <div class="agenda-grid" style="--rows:${hours.length}">
        <div class="agenda-head agenda-corner"></div>
        ${days.map((day) => `<div class="agenda-head ${day === todayKey ? 'today' : ''} ${day === selected ? 'selected' : ''}"><small>${esc(dayName(day, { weekday: 'short' }).replace('.', ''))}</small><b>${new Date(day + 'T12:00').getDate()}</b></div>`).join('')}
        <div class="agenda-hours">${hours.map((h) => `<span>${String(h).padStart(2, '0')}:00</span>`).join('')}</div>
        ${days.map((day) => {
          const list = rows.filter((a) => a.starts_at.slice(0, 10) === day);
          const now = new Date();
          const nowMin = now.getHours() * 60 + now.getMinutes();
          const nowLine = day === todayKey && nowMin >= firstHour * 60 && nowMin <= lastHour * 60
            ? `<span class="agenda-now" style="top:calc(var(--hour) * ${((nowMin - firstHour * 60) / 60).toFixed(3)})"></span>` : '';
          return `<div class="agenda-day ${day === todayKey ? 'today' : ''} ${day === selected ? 'selected' : ''}" data-day="${day}" aria-label="${esc(dayName(day, { weekday: 'long', day: 'numeric', month: 'long' }))}">
            ${hours.map((h) => `<button type="button" class="agenda-slot" data-slot="${day}T${String(h).padStart(2, '0')}" aria-label="Agendar el ${esc(dayName(day, { weekday: 'long', day: 'numeric' }))} a las ${h}:00"></button>`).join('')}
            ${nowLine}${agendaColumns(list).map(block).join('')}
            ${list.length ? '' : '<span class="agenda-free">Sin citas</span>'}</div>`;
        }).join('')}
      </div>
    </section>`;
  const reload = () => pageAppointments(el);
  // Clicking an empty hour books there; the half hour depends on where the click lands.
  $$('[data-slot]', el).forEach((slot) => (slot.onclick = (e) => {
    const half = e.offsetY > slot.offsetHeight / 2 ? '30' : '00';
    const [date, hour] = slot.dataset.slot.split('T');
    appointmentForm({ date, time: `${hour}:${half}` }, reload);
  }));
  $$('[data-appt]', el).forEach((b) => (b.onclick = () => appointmentDetail(rows.find((a) => a.id === Number(b.dataset.appt)), reload)));
  $('#new').onclick = () => appointmentForm({ date: selected < todayKey ? todayKey : selected, time: '10:00' }, reload);
  // Start the view at the first appointment (or the start of the day) instead of the top.
  const grid = $('.agenda-grid', el);
  const earliest = Math.min(...$$('.agenda-block', el).map((b) => b.offsetTop));
  if (Number.isFinite(earliest) && grid.scrollHeight > grid.clientHeight) grid.scrollTop = Math.max(0, earliest - 40);
}

function appointmentDetail(a, reload) {
  const when = new Date(a.starts_at.slice(0, 10) + 'T12:00').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
  const phone = a.customer_phone ? `<a href="tel:${esc(a.customer_phone.replace(/[^+\d]/g, ''))}">${esc(a.customer_phone)}</a>` : '';
  const m = modal(`<h2>${esc(a.title || 'Cita')}</h2>
    <dl class="contact-list appointment-info">
      <div><dt>Cuándo</dt><dd>${esc(when)}, ${esc(a.starts_at.slice(11, 16))} · ${dur(a.minutes)}</dd></div>
      <div><dt>Estado</dt><dd>${statusPill(a.status, 'appt')}${a.source === 'ai' ? ' <span class="pill brand">Agendada por IA</span>' : ''}</dd></div>
      ${a.customer_name ? `<div><dt>Cliente</dt><dd>${a.customer_id ? `<a href="#/customers/${a.customer_id}">${esc(a.customer_name)}</a>` : esc(a.customer_name)}</dd></div>` : ''}
      ${phone ? `<div><dt>Teléfono</dt><dd>${phone}</dd></div>` : ''}
      ${a.notes ? `<div><dt>Notas</dt><dd>${esc(a.notes)}</dd></div>` : ''}
    </dl>
    <div class="row form-actions-inline">
      ${a.status === 'booked' ? '<button class="btn primary" data-set="done">Marcar realizada</button><button class="btn" data-set="no_show">No asistió</button>' : '<button class="btn" data-set="booked">Volver a agendada</button>'}
      <button class="btn danger" data-set="cancelled">Cancelar cita</button></div>`);
  $$('[data-set]', m).forEach((b) => (b.onclick = act(async () => {
    const status = b.dataset.set;
    if (status === 'cancelled' && !confirm('¿Cancelar esta cita? Dejará de aparecer en la agenda.')) return;
    await PUT('/appointments/' + a.id, { status });
    closeModal();
    toast({ done: 'Cita marcada como realizada', no_show: 'Cita marcada como no asistida', cancelled: 'Cita cancelada', booked: 'Cita agendada de nuevo' }[status]);
    reload();
  })));
}

function appointmentForm({ date, time }, reload) {
  {
    const m = modal(`<h2>Agendar cita</h2><form id="af">
      <details class="field" id="appointment-client"><summary>Buscar cliente existente</summary><div id="appointment-picker"></div></details>
      <div class="field" id="appointment-linked" hidden></div>
      <div class="grid g2">${field('Fecha', inp('date', date, 'type="date" required'))}${field('Hora', inp('time', time, 'type="time" required'))}${field('Nombre del cliente', inp('name', '', 'required autofocus'))}${field('Teléfono', inp('phone', '', 'type="tel" placeholder="+56 9 1234 5678"'))}${field('Minutos', inp('minutes', 30, 'type="number"'))}${field('Motivo de la cita', inp('title', '', 'required placeholder="Pantalla de iPhone 13"'))}</div>${field('Notas', '<textarea name="notes"></textarea>')}<button class="btn primary">Agendar</button></form>`);
    const af = $('#af', m);
    const search = $('#appointment-client', m);
    const picker = $('#appointment-picker', m);
    const linked = $('#appointment-linked', m);
    let customerId = null;
    customerPicker(picker, (customer) => {
      customerId = customer.id;
      af.elements.name.value = [customer.first_name, customer.last_name].filter(Boolean).join(' ');
      af.elements.phone.value = customer.phone || '';
      af.elements.name.readOnly = af.elements.phone.readOnly = true;
      linked.innerHTML = `<div class="customer-selected"><span class="ticket-icon" aria-hidden="true">${icon('check')}</span><div><b>${esc(af.elements.name.value)}</b><small>Cliente asociado</small></div><button class="btn sm" type="button">Cambiar</button></div>`;
      linked.hidden = false;
      search.open = false;
      m.closest('dialog').dataset.dirty = '1';
      $('button', linked).onclick = () => {
        customerId = null;
        af.elements.name.readOnly = af.elements.phone.readOnly = false;
        linked.hidden = true;
        search.open = true;
        $('#cq', picker).focus();
      };
      af.elements.title.focus();
    }, { canCreate: false });
    af.onsubmit = act(async () => {
      const { date, time, ...data } = form(af);
      try {
        await POST('/appointments', { ...data, customer_id: customerId, starts_at: `${date}T${time}` });
      } catch (error) {
        if (error.status === 409) {
          search.open = true;
          $('#cq', picker).focus();
        }
        throw error;
      }
      closeModal();
      toast('Cita agendada');
      await reload();
    });
  }
}

// ------------------------------------------------------------------ reports
async function pageReports(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const r = await GET('/reports?' + q);
  if (!el.isConnected) return;
  const max = Math.max(1, ...r.daily.map((x) => x.revenue));
  el.innerHTML = pageTop('Reportes', `<form class="row" id="rf"><input type="date" name="from" value="${esc(r.from)}"><input type="date" name="to" value="${esc(r.to)}"><button class="btn">Aplicar</button><button type="button" class="btn" id="csv">Exportar CSV</button><a class="btn" href="#/impuestos">Ver impuestos</a></form>`) + `
  <div class="grid g4"><div class="card stat"><div class="n">${money(r.sales.net_revenue)}</div><div class="l">Ventas netas (sin IVA)</div></div><div class="card stat"><div class="n">${money(r.sales.gross_profit)}</div><div class="l">Utilidad bruta</div></div>
    <div class="card stat"><div class="n">${r.tickets_closed}<span class="muted" style="font-size:14px"> / ${r.tickets_created}</span></div><div class="l">OT cerradas / creadas</div></div><div class="card stat"><div class="n">${money(r.inventory_value)}</div><div class="l">Valor del inventario al costo</div></div></div>
  <div class="grid g2" style="margin-top:14px">
    <div class="card"><h2>Caja registrada</h2>${taxAmounts([['Cobros', r.cash.received], ['Pagos y devoluciones', r.cash.paid], ['Saldo', r.cash.balance]])}</div>
    <div class="card"><h2>Compras y gastos por respaldo</h2>${taxAmounts([...purchaseSummaryRows(r.purchases), ['IVA crédito registrado', r.purchases.iva]])}<a href="#/gastos">Ver gastos</a></div>
    <div class="card"><h2>Ventas diarias</h2>${r.daily.map((x) => `<div class="row small" style="margin:3px 0"><span style="width:84px">${d(x.day)}</span><div class="grow"><div class="bar" style="width:${(x.revenue / max) * 100}%"></div></div><span style="width:80px" class="right">${money(x.revenue)}</span></div>`).join('') || '<div class="muted">Sin ventas en el período.</div>'}</div>
    <div class="card"><h2>Cobros y devoluciones por medio</h2>${r.payments_by_method.length ? `<div class="table-wrap"><table>
      <thead><tr><th scope="col">Medio</th><th scope="col" class="right">Cobros</th><th scope="col" class="right">Devoluciones</th><th scope="col" class="right">Neto</th></tr></thead>
      <tbody>${r.payments_by_method.map((p) => `<tr><td>${p.method === 'unknown' ? 'Sin medio registrado' : esc(label('pay', p.method))}</td><td class="right">${money(p.amount)}</td><td class="right">${money(p.refunded)}</td><td class="right">${money(p.net)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Sin registros en el período.</p>'}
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
  const tabs = [['store', 'Taller'], ['tickets', 'Órdenes de trabajo'], ['users', 'Usuarios'], ['security', 'Claves de equipos'], ['ai', 'IA y API'], ['integrations', 'Webhooks'], ['parts', 'Proveedor'], ['privacy', 'Privacidad'], ['tax', 'Tributario']];
  el.innerHTML = pageTop('Configuración') + `<div class="tabs">${tabs.map(([k, l]) => `<a href="#/settings/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</div><div id="tab"></div>`;
  const t = $('#tab');
  if (tab === 'tax') return pageTaxSettings(t);
  const saveForm = (f, fields) => act(async (e) => { const v = form(e.target); const patch = {}; for (const k of fields) patch[k] = v[k]; S = await PUT('/settings', patch); refreshLogo(); toast('Guardado'); });
  if (tab === 'privacy') {
    t.innerHTML = `<form class="card" id="privacy-form">${field('Vigencia de enlaces nuevos (días)', inp('tracking_days', S.tracking_days, 'type="number" min="1" max="365" required'))}${field('Aviso público de privacidad', `<textarea name="privacy_notice" rows="10">${esc(S.privacy_notice)}</textarea>`)}<button class="btn primary">Guardar</button> <a href="/privacidad" target="_blank">Ver aviso</a></form>`;
    $('#privacy-form').onsubmit = act(async (e) => { const data = form(e.target); S = await PUT('/settings', { ...data, tracking_days: Number(data.tracking_days) }); toast('Guardado'); });
  }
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
    if (!el.isConnected) return;
    t.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h2>Equipo</h2><button class="btn primary" id="nu">+ Agregar usuario</button></div><table><tr><th>Nombre</th><th>Correo electrónico</th><th>Rol</th><th class="right">Comisión</th><th>Estado</th><th></th></tr>${users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${esc(label('roles', u.role))}</td><td class="right">${u.commission_rate ? u.commission_rate + '%' : '—'}</td><td>${u.active ? '<span class="pill ok">Activo</span>' : '<span class="pill">Desactivado</span>'}</td><td class="right"><button class="btn sm" data-u="${u.id}">Editar</button></td></tr>`).join('')}</table>
      <p class="small muted"><b>Técnico</b> accede a las órdenes, los clientes y el punto de venta. <b>Encargado</b> también gestiona inventario, compras, reportes y anulaciones. <b>Administrador</b> también gestiona la configuración, los usuarios y las llaves de API. Puedes agregar usuarios sin límite.</p></div>`;
    const edit = (u) => { const m = modal(`<h2>${u ? 'Editar usuario' : 'Agregar usuario'}</h2><form id="uf">${field('Nombre', inp('name', u?.name, 'required autofocus'))}${field('Correo electrónico', inp('email', u?.email, 'type="email" required'))}${field('Rol', sel('role', Object.entries(LABELS.roles), u?.role || 'tech'))}${field(`Comisión (% sobre ${label('commission', S.commission_basis)} de sus reparaciones)`, inp('commission_rate', u?.commission_rate || 0, 'type="number" min="0" max="100" step="0.5"'))}${field(u ? 'Nueva contraseña (déjala en blanco para mantener la actual)' : 'Contraseña (mínimo 8 caracteres)', inp('password', '', `type="password" ${u ? '' : 'required minlength="8"'}`))}${u ? `<label class="check" style="margin-bottom:12px"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Activo</label>` : ''}<button class="btn primary">Guardar</button></form>`);
      $('#uf', m).onsubmit = act(async (e) => { const f = form(e.target); if (!f.password) delete f.password; u ? await PUT('/users/' + u.id, f) : await POST('/users', f); closeModal(); pageSettings(el, 'users'); }); };
    $('#nu').onclick = () => edit(null); $$('[data-u]', t).forEach((b) => (b.onclick = () => edit(users.find((u) => u.id == b.dataset.u))));
  }
  if (tab === 'security') {
    const open = await GET('/device-passcodes/access');
    if (!el.isConnected) return;
    t.innerHTML = `<div class="grid g2"><div class="card"><h2>Resguardo de claves de equipos</h2>
      ${S.can_capture_passcode ? '<p>Revisa cuántas claves antiguas requieren migración y cuáles requieren rotación. Prueba la restauración de un respaldo antes de aplicar los cambios.</p><button class="btn" id="preview-passcodes">Ver impacto</button>' : '<p>Configura DEVICE_PASSCODE_KEYS en el servidor para habilitar el resguardo de claves.</p>'}</div>
      <div class="card"><h2>Últimas veces que se mostró una clave</h2>
      ${open.length ? `<table><tr><th>Fecha</th><th>Orden</th><th>ID de usuario</th></tr>${open.map((event) => `<tr><td>${dt(event.created_at)}</td><td><a href="#/tickets/${event.ticket_id}">Ver OT</a></td><td>${esc(event.user_id)}</td></tr>`).join('')}</table>` : '<p class="muted">Aún no hay registros de acceso.</p>'}</div></div>`;
    if ($('#preview-passcodes', t)) $('#preview-passcodes', t).onclick = act(async () => {
      const preview = await GET('/device-passcodes/maintenance');
      if (!el.isConnected) return;
      const m = modal(`<h2>Migrar o rotar claves</h2><p>Llave de destino <b>${esc(preview.active_key_id)}</b></p>
        <ul><li>Claves activas que se cifrarán: ${preview.legacy_active}</li><li>Claves de órdenes cerradas que se quitarán: ${preview.closed_to_clear}</li><li>Claves cifradas que se rotarán: ${preview.encrypted_to_rotate}</li></ul>
        ${preview.legacy_active + preview.closed_to_clear + preview.encrypted_to_rotate ? '<form id="passcode-maintenance"><label class="check"><input type="checkbox" required> Probé la restauración del respaldo en una instalación aislada.</label><button class="btn primary" style="margin-top:12px">Aplicar cambios</button></form>' : '<p>Las claves guardadas están al día.</p>'}`);
      const confirmation = $('#passcode-maintenance', m);
      if (confirmation) confirmation.onsubmit = act(async () => {
        await POST('/device-passcodes/maintenance', { snapshot: preview.snapshot, restoration_verified: $('input', confirmation).checked });
        closeModal();
        toast('Resguardo de claves actualizado');
      });
    });
  }
  if (tab === 'ai') {
    const keys = await GET('/api-keys');
    if (!el.isConnected) return;
    const base = (S.public_url || location.origin).replace(/\/$/, '');
    t.innerHTML = `<div class="grid g2"><div class="card"><h2>Conectar Claude o ChatGPT</h2>
      <p>Fixsum incluye un <b>servidor MCP</b>. Los asistentes de IA pueden consultar órdenes de trabajo, cotizar reparaciones, agendar citas, revisar el stock y generar reportes.</p>
      <h3>1. Crea una llave</h3><p class="small">Crea una llave de API y cópiala. Se muestra una sola vez.</p>
      <h3>2. Agrega el conector</h3><p class="small">Usa un cliente MCP que admita encabezados personalizados. Ingresa la URL y agrega el encabezado <span class="mono">Authorization: Bearer TU_LLAVE</span>. Usa HTTPS para conexiones remotas.</p>
      <div class="code" style="margin-top:8px">${esc(base)}/mcp</div></div>
      <div class="card"><div class="row" style="justify-content:space-between"><h2>Llaves de API</h2><button class="btn primary" id="nk">+ Crear llave</button></div><div id="newkey"></div>
      ${keys.length ? `<table><tr><th>Nombre</th><th>Llave</th><th>Permisos</th><th>Último uso</th><th></th></tr>${keys.map((k) => `<tr><td>${esc(k.name)}</td><td class="mono">${esc(k.prefix)}…</td><td>${esc({ read: 'Solo lectura', operate: 'Operativa', legacy: 'Anterior · solo lectura', custom: 'Personalizada' }[k.profile])}</td><td>${k.last_used_at ? dt(k.last_used_at) : 'Nunca'}</td><td class="right"><button class="btn sm danger" data-k="${k.id}">Revocar</button></td></tr>`).join('')}</table>` : '<div class="muted">Aún no hay llaves.</div>'}
      <p class="small muted">La API REST usa el mismo encabezado y los mismos permisos. Si una llave estuvo incluida en una URL, crea una nueva, actualiza el cliente y revoca la anterior.</p></div></div>`;
    $('#nk').onclick = () => {
      const scopes = {
        tickets: 'Órdenes de trabajo', customers: 'Clientes', inventory: 'Inventario', prices: 'Precios',
        sales: 'Ventas', purchases: 'Órdenes de compra', appointments: 'Agenda', reports: 'Reportes',
        finance: 'Finanzas', shop: 'Taller',
      };
      const profiles = [['read', 'Solo lectura'], ['operate', 'Operativa (lectura y escritura)'], ['custom', 'Personalizada']];
      const m = modal(`<h2>Crear llave de API</h2><form id="api-key-form">${field('Nombre', inp('name', '', 'required autofocus maxlength="100"'))}
        ${field('Permisos', sel('profile', profiles, 'read'))}
        <fieldset id="api-scopes" hidden><legend>Permisos por área</legend>
        ${Object.entries(scopes).map(([area, label]) => `<div class="row">${label}
          <label class="check"><input type="checkbox" value="${area}:read" aria-label="Consultar ${label}"> Consultar</label>
          ${['reports', 'shop'].includes(area) ? '' : `<label class="check"><input type="checkbox" value="${area}:write" aria-label="Modificar ${label}"> Modificar</label>`}</div>`).join('')}</fieldset>
        <button class="btn primary">Crear llave</button></form>`);
      $('[name=profile]', m).onchange = (e) => { $('#api-scopes', m).hidden = e.target.value !== 'custom'; };
      $('#api-key-form', m).onsubmit = act(async (e) => {
        const data = form(e.target);
        if (data.profile === 'custom') data.scopes = $$('#api-scopes input:checked', m).map((checkbox) => checkbox.value);
        const k = await POST('/api-keys', data);
        closeModal();
        await pageSettings(el, 'ai');
        if (!el.isConnected) return;
        $('#newkey', el).innerHTML = `<div class="card api-key" style="margin:10px 0"><b>Copia la llave ahora. Se muestra una sola vez.</b><div class="code" style="margin-top:6px">${esc(k.key)}</div><button class="btn sm" id="cp">Copiar llave</button></div>`;
        $('#cp', el).onclick = () => navigator.clipboard.writeText(k.key).then(() => toast('Llave copiada'));
      });
    };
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
      t.innerHTML = `<div class="card"><h2>Webhooks</h2><p>Envía eventos a otras aplicaciones, como Zapier, Make, n8n y Google Sheets, o a tus propios scripts. Fixsum envía una solicitud POST con JSON a cada URL cuando se producen los eventos seleccionados.</p>
        ${hooks.map((h, i) => `<div class="card" style="margin-bottom:10px;box-shadow:none"><div class="row"><input class="grow" data-url="${i}" value="${esc(h.url)}" placeholder="https://hooks.zapier.com/…"><button class="btn sm danger" data-del="${i}">Quitar</button></div>
          <div class="checks" style="margin-top:8px"><label class="check"><input type="checkbox" data-ev="${i}" value="*" ${(h.events || ['*']).includes('*') ? 'checked' : ''}> Todos los eventos</label>${Object.entries(events).map(([e, name]) => `<label class="check"><input type="checkbox" data-ev="${i}" value="${e}" ${(h.events || []).includes(e) ? 'checked' : ''}> ${name}</label>`).join('')}</div></div>`).join('') || '<div class="muted" style="margin-bottom:10px">Aún no hay webhooks.</div>'}
        <div class="row"><button class="btn" id="wadd">+ Agregar webhook</button><button class="btn primary" id="wsave">Guardar</button><button class="btn" id="wtest">Enviar evento de prueba</button><button class="btn" id="wresults">Ver resultados</button></div>
        <p class="small muted">Cada solicitud lleva un cuerpo JSON <span class="mono">{ event, at, data }</span>. Configura la variable de entorno <span class="mono">WEBHOOK_SECRET</span> para firmar las solicitudes (encabezado <span class="mono">X-Fixsum-Signature</span>, HMAC-SHA256). Para otras integraciones, usa la API REST o las llaves MCP de la pestaña IA y API.</p></div>`;
      const collect = () => hooks.forEach((h, i) => { h.url = $(`[data-url="${i}"]`, t).value.trim(); const ev = $$(`[data-ev="${i}"]:checked`, t).map((x) => x.value); h.events = ev.includes('*') || !ev.length ? ['*'] : ev; });
      $('#wadd', t).onclick = () => { collect(); hooks.push({ url: '', events: ['*'] }); draw(); };
      $$('[data-del]', t).forEach((b) => (b.onclick = () => { collect(); hooks.splice(Number(b.dataset.del), 1); draw(); }));
      $('#wsave', t).onclick = act(async () => { collect(); S = await PUT('/settings', { webhooks: hooks.filter((h) => h.url) }); toast('Webhooks guardados'); });
      $('#wtest', t).onclick = act(async () => { await POST('/webhooks/test'); toast('Evento de prueba puesto en cola'); });
      $('#wresults', t).onclick = act(async () => {
        const rows = await GET('/notifications');
        const panel = modal(`<h2>Últimos avisos</h2>${rows.length ? `<ul>${rows.map((r) => `<li>${dt(r.created_at)} · ${esc(r.event)} · ${r.state === 'accepted' ? 'Aceptado por el proveedor' : r.state === 'failed' ? 'Falló' : 'Pendiente'}${r.error ? ` · ${esc(r.error)}` : ''} ${r.state === 'failed' ? `<button class="btn sm" data-notice="${esc(r.id)}">Reintentar</button>` : ''}</li>`).join('')}</ul>` : '<p>Sin avisos registrados.</p>'}`);
        $$('[data-notice]', panel).forEach((b) => b.onclick = act(async () => { await POST(`/notifications/${b.dataset.notice}/retry`); b.replaceWith(document.createTextNode('Reintento programado')); }));
      });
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

// Wide tables are squeezed on phones. Any table with a header row of 4+ columns
// gets each cell labelled with its column name, so CSS can show every row as a
// card under 640px. Tables marked data-keep-table (or totals/print) stay as is.
function cardTables(root = document) {
  for (const table of $$('table:not([data-cards="no"]):not(.totals):not([data-keep-table])', root)) {
    const head = [...table.rows].find((row) => row.cells.length && [...row.cells].every((cell) => cell.tagName === 'TH'));
    if (table.closest('.doc') || !head || head.cells.length < 4) {
      table.dataset.cards = 'no';
      continue;
    }
    const labels = [...head.cells].map((cell) => cell.textContent.trim());
    head.classList.add('records-head');
    table.classList.add('mobile-records');
    // Rows can be added after the first pass, so label any cell that has no label yet.
    for (const row of table.rows) {
      if (row === head) continue;
      let column = 0;
      for (const cell of row.cells) {
        if (cell.colSpan === 1 && labels[column] && !cell.dataset.label) cell.dataset.label = labels[column];
        column += cell.colSpan;
      }
    }
  }
}
// Mutation callbacks already batch each render and run before the next paint.
new MutationObserver(() => cardTables()).observe(document.body, { childList: true, subtree: true });

window.closeModal = closeModal;
$('#toast').innerHTML = noticeMarkup();
boot();
