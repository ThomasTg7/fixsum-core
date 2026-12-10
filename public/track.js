// Public tracking renders only the fields shared by the tracking endpoint.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clp = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', useGrouping: 'always' });
const date = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Santiago' });
const dateTime = new Intl.DateTimeFormat('es-CL', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Santiago' });
const formatted = (value, formatter) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? formatter.format(time) : 'Por confirmar';
};
const tracking = document.getElementById('tracking');
document.getElementById('appearance').innerHTML = themeControl();
const code = location.pathname.split('/').filter(Boolean).pop();

const messages = {
  Nuevo: 'El taller recibió tu equipo.',
  'En diagnóstico': 'El taller está revisando tu equipo para identificar la falla.',
  'Esperando aprobación': 'El taller espera tu confirmación para continuar.',
  'Esperando repuestos': 'El taller espera el repuesto para continuar.',
  'En reparación': 'El taller está trabajando en tu equipo.',
  'Listo para retiro': 'Tu equipo está listo. Coordina el retiro con el taller.',
  Entregado: 'El taller registró la entrega de tu equipo.',
  Cancelado: 'Esta orden está cancelada. Si tienes dudas, comunícate con el taller.',
};
const icon = (path) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const icons = {
  phone: icon('<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
  date: icon('<rect x="3.5" y="5" width="17" height="16" rx="3"/><path d="M7.5 3v4m9-4v4M4 10h16"/>'),
  money: icon('<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.1m12 0h.1"/>'),
  check: icon('<path d="m5 12 4 4 10-10"/>'),
};
const methods = { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia', store_credit: 'Saldo a favor', other: 'Otro medio' };
const amount = (value) => esc(clp.format(Number(value) || 0));

// Abonos and payments the shop recorded, with what is still owed.
function paymentsCard(t) {
  const list = Array.isArray(t.payments) ? t.payments : [];
  if (!list.length && !(t.total > 0)) return '';
  const rows = list.map((p) => `
    <li><span><b>${p.deposit ? 'Abono' : 'Pago'}</b> · ${esc(Object.hasOwn(methods, p.method) ? methods[p.method] : 'Otro medio')}<time>${esc(formatted(String(p.at).replace(' ', 'T') + (String(p.at).includes('T') ? '' : 'Z'), dateTime))}</time></span><strong>${amount(p.amount)}</strong></li>`).join('');
  return `<section class="track-card track-payments"><h2>Abonos y pagos</h2>
    ${rows ? `<ul class="track-payment-list">${rows}</ul>` : '<p>Aún no hay abonos registrados.</p>'}
    <dl class="track-totals">
      ${t.total > 0 ? `<div><dt>Total de la reparación</dt><dd>${amount(t.total)}</dd></div>` : ''}
      <div><dt>Pagado</dt><dd>${amount(t.paid)}</dd></div>
      ${t.total > 0 ? `<div class="track-balance${t.balance > 0 ? '' : ' paid'}"><dt>${t.balance > 0 ? 'Saldo por pagar' : 'Sin saldo pendiente'}</dt><dd>${amount(t.balance)}</dd></div>` : ''}
    </dl></section>`;
}

function render(t) {
  document.title = `${t.number} · ${t.store.name} · Fixsum`;
  const active = t.statuses.indexOf(t.status);
  const cancelled = t.status === 'Cancelado';
  const name = t.customer_first_name?.trim();
  const phone = String(t.store.phone ?? '').replace(/[^+\d]/g, '');
  const contactLink = /^\+?\d{6,15}$/.test(phone) ? `<a class="track-contact-button" href="tel:${phone}">Llamar al taller</a>` : '';
  tracking.innerHTML = `
    <section class="track-intro track-enter">
      <div>
        <p class="track-kicker">${esc(t.store.name)} · ${esc(t.number)}</p>
        <h1>${name ? 'Hola, ' + esc(name) + '.' : 'Tu reparación'}</h1>
        <p class="track-device">${esc(t.device || 'Equipo en el taller')}</p>
      </div>
      <div class="track-hero-icon" aria-hidden="true">${icons.phone}</div>
    </section>
    <div class="track-grid track-enter">
      <section class="track-card track-status">
        <p class="track-kicker">Estado actual</p>
        <h2${cancelled ? ' class="track-cancelled"' : ''}>${esc(t.status)}</h2>
        <p class="track-description">${esc(Object.hasOwn(messages, t.status) ? messages[t.status] : 'Puedes consultar al taller para conocer más detalles.')}</p>
        ${active >= 0 && !cancelled ? `<ol class="track-steps" aria-label="Etapas de la orden">${t.statuses.map((step, i) => `
          <li class="${i < active ? 'past' : i === active ? 'active' : 'pending'}"${i === active ? ' aria-current="step"' : ''}>
            <span class="step-marker" aria-hidden="true">${i < active ? icons.check : ''}</span><span>${esc(step)}</span>
          </li>`).join('')}</ol>` : ''}
      </section>
      <div class="track-details">
        <section class="track-card">
          <h2>Detalles de tu orden</h2>
          <dl class="track-data">
            <div><dt>${icons.date} Entrega estimada</dt><dd>${esc(formatted(t.due_date + 'T15:00:00Z', date))}</dd></div>
            <div><dt>${icons.money} Presupuesto</dt><dd>${(t.total ?? t.estimate) > 0 ? amount(t.total ?? t.estimate) : 'Por confirmar'}</dd></div>
          </dl>
        </section>
        ${paymentsCard(t)}
        ${t.updates.length ? `<section class="track-card"><h2>Novedades del técnico</h2><ul class="track-updates">${t.updates.map((update) => `
          <li><time>${esc(formatted(update.at.replace(' ', 'T') + 'Z', dateTime))}</time><p>${esc(update.body)}</p></li>`).join('')}</ul></section>` : ''}
        <section class="track-card"><h2>Contacto del taller</h2>
          ${[t.store.address, t.store.hours, t.store.phone].filter(Boolean).map((item) => `<p>${esc(item)}</p>`).join('')}
          ${contactLink}${name ? '<a class="track-contact-button" href="https://wa.me/56964673277" target="_blank" rel="noopener noreferrer">WhatsApp</a>' : ''}
        </section>
      </div>
    </div>
    <footer class="track-footer">
      <p>El enlace vence el ${esc(formatted(t.expires_at, dateTime))}.</p>
      <div>${name ? '<a href="/">Volver al inicio</a>' : '<a href="/cotizar">Cotizar una reparación</a>'}<a href="/privacidad">Aviso de privacidad</a></div>
    </footer>`;
}

async function loadTracking() {
  const retrying = document.activeElement?.id === 'tracking-retry';
  tracking.setAttribute('aria-busy', 'true');
  try {
    const endpoint = new URL('/api/track/' + encodeURIComponent(code), location.origin);
    const grant = new URLSearchParams(location.search).get('demo');
    if (grant) endpoint.searchParams.set('demo', grant);
    const response = await fetch(endpoint.pathname + endpoint.search, { credentials: 'same-origin', signal: AbortSignal.timeout(10000) });
    if (response.status === 404 || response.status === 410) {
      tracking.innerHTML = '<section class="track-card track-message track-enter" role="status"><h1>Enlace sin vigencia</h1><p>Revisa el enlace o pídele uno nuevo al taller.</p><a href="/privacidad">Aviso de privacidad</a></section>';
      return;
    }
    if (!response.ok) throw new Error();
    render(await response.json());
  } catch {
    tracking.innerHTML = '<section class="track-card track-message track-enter" role="status"><h1>Seguimiento temporalmente indisponible</h1><p>Revisa tu conexión o vuelve a intentar en unos minutos.</p><button class="track-contact-button" id="tracking-retry">Reintentar</button></section>';
    document.getElementById('tracking-retry').onclick = loadTracking;
  } finally {
    tracking.removeAttribute('aria-busy');
    if (retrying) {
      const focus = document.getElementById('tracking-retry') || tracking.querySelector('h1');
      if (focus.tagName === 'H1') focus.tabIndex = -1;
      focus.focus();
    }
  }
}
loadTracking();
