// Public repair-status page. Shows only what the shop chose to share (no internal notes or passcodes).
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clp = new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', useGrouping: 'always', minimumFractionDigits: 0, maximumFractionDigits: 0,
});
const money = (n) => clp.format(Number(n) || 0);
const code = location.pathname.split('/').pop();
fetch('/api/track/' + encodeURIComponent(code)).then((r) => r.ok ? r.json() : Promise.reject()).then((t) => {
  document.title = `${t.store.name} – ${t.number}`;
  const idx = t.statuses.indexOf(t.status);
  document.getElementById('app').innerHTML = `
    <h1>${esc(t.store.name)}</h1><p class="muted">Orden de trabajo ${esc(t.number)} · ${esc(t.device)}</p>
    <div class="card"><h2>Estado de su reparación · ${esc(t.status)}</h2>
      <ul class="steps">${t.statuses.map((s, i) => `<li class="${i < idx ? 'done' : i === idx ? 'now' : ''}"><i></i>${esc(s)}</li>`).join('')}</ul>
      ${t.due_date ? `<p>Fecha estimada de entrega: <b>${new Date(t.due_date + 'T12:00').toLocaleDateString('es-CL')}</b></p>` : ''}
      ${t.estimate ? `<p>Presupuesto: <b>${esc(money(t.estimate))}</b></p>` : ''}
    </div>
    ${t.updates.length ? `<div class="card" style="margin-top:12px"><h2>Novedades del técnico</h2>${t.updates.map((u) => `<div class="note"><div class="meta">${new Date(u.at.replace(' ', 'T') + 'Z').toLocaleString('es-CL')}</div>${esc(u.body)}</div>`).join('')}</div>` : ''}
    <div class="card" style="margin-top:12px"><h2>Contacto del taller</h2><p>${[t.store.phone, t.store.address].filter(Boolean).map(esc).join('<br>')}${t.store.hours ? `<br><span class="muted">${esc(t.store.hours)}</span>` : ''}</p></div>
    <p class="small muted" style="text-align:center;margin-top:20px">Seguimiento con <a href="https://openrepairpos.com" target="_blank" rel="noopener">OpenRepairPOS</a></p>`;
}).catch(() => { document.getElementById('app').innerHTML = '<div class="card empty">No encontramos su orden de trabajo. Revise el enlace o contacte al taller.</div>'; });
