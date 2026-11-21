// Customer notifications. Each channel is optional and switched on by settings in the environment:
//   Email:   RESEND_API_KEY + EMAIL_FROM (works everywhere, incl. Cloudflare)
//            or SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/SMTP_FROM (Node.js self-hosting only)
//   SMS:     TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM
//   Webhook: NOTIFY_WEBHOOK_URL  (receives JSON; plug into Zapier/Make/n8n or any SMS provider)
const { all, get, run } = require('./db');
let smtpSend = null; // set by server.js when SMTP is configured (Node only)
function setSmtp(fn) { smtpSend = fn; }

// Work that should finish after the response is sent. On Cloudflare this is ctx.waitUntil (set by worker.mjs).
let keepAlive = (p) => p;
function setBackground(fn) { keepAlive = fn; }
function background(promise) { keepAlive(Promise.resolve(promise).catch(() => console.error('No se pudo procesar la cola de avisos'))); }

// Outbound webhook (plugins/integrations). Signed with an HMAC header when WEBHOOK_SECRET is set.
async function postWebhook(url, payload, id, signed = true) {
  const body = JSON.stringify(payload);
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Fixsum-Webhook', 'Idempotency-Key': id };
  if (signed && process.env.WEBHOOK_SECRET) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(process.env.WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
    const signature = 'sha256=' + [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
    headers['X-Fixsum-Signature'] = signature;
    headers['X-OpenRepairPOS-Signature'] = signature; // Preserve deployed webhook consumers.
  }
  const r = await fetch(url, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(10000) });
  check(r);
}
function check(response) {
  if (!response.ok) throw Object.assign(new Error('El proveedor rechazó el aviso'), { providerStatus: response.status });
}
async function sendEmail(to, subject, text, id) {
  // Notifications have one recipient. Accept a mailbox, never an address header or list.
  if (to.length > 254 || !/^[a-z0-9!#$%&'*+\/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+\/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(to)) {
    throw new Error('Correo del cliente inválido');
  }
  if (process.env.RESEND_API_KEY) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': id },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to, subject, text }),
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    return check(r);
  }
  const result = await smtpSend({ to, subject, text, id });
  if (result?.accepted && !result.accepted.length) throw new Error('El proveedor rechazó el destinatario');
}

function message(ticket, s) {
  const device = [ticket.brand, ticket.model].filter(Boolean).join(' ') || 'equipo';
  const link = s.public_url && ticket.tracking_code && !ticket.tracking_revoked_at && Date.parse(ticket.tracking_expires_at) > Date.now()
    ? `${s.public_url.replace(/\/$/, '')}/track/${ticket.tracking_code}` : '';
  const lines = {
    'Esperando aprobación': `Ya revisamos su ${device} y necesitamos su aprobación para continuar.`,
    'Esperando repuestos': `Estamos esperando repuestos para su ${device}. Le avisaremos cuando lleguen.`,
    'Listo para retiro': `¡Buenas noticias! Su ${device} está listo para retiro.`,
  };
  const body = `${s.store_name}. ${lines[ticket.status] || `El estado de la reparación de su ${device} cambió a «${ticket.status}».`} Orden de trabajo ${ticket.number}.${link ? ` Revise el seguimiento en ${link}` : ''}${s.store_phone ? ` Si tiene dudas, llámenos al ${s.store_phone}.` : ''}`;
  return { subject: `${s.store_name} – ${ticket.number}: ${ticket.status}`, body };
}

function enqueue(channel, event, payload, ticketId = null) {
  run('INSERT INTO notification_outbox (id,ticket_id,channel,event,payload) VALUES (?,?,?,?,?)',
    crypto.randomUUID(), ticketId, channel, event, JSON.stringify(payload));
}
function enqueueWebhook(url, payload) {
  enqueue('integration', payload.event, { url, payload }, payload.event.startsWith('ticket.') ? payload.data.id : null);
}
function channels(ticket) {
  return [
    ...(ticket.customer_email && (process.env.RESEND_API_KEY || smtpSend) ? ['email'] : []),
    ...(ticket.customer_phone && process.env.TWILIO_SID && process.env.TWILIO_TOKEN && process.env.TWILIO_FROM ? ['sms'] : []),
    ...(process.env.NOTIFY_WEBHOOK_URL ? ['webhook'] : []),
  ];
}
function enqueueStatus(ticket) {
  for (const channel of channels(ticket)) enqueue(channel, 'ticket.status', { status: ticket.status }, ticket.id);
}
async function deliver(row) {
  const payload = JSON.parse(row.payload);
  const settings = require('./services').getSettings();
  if (row.channel === 'integration') {
    if (!settings.webhooks.some((hook) => hook.url === payload.url)) throw new Error('Canal desactivado');
    return postWebhook(payload.url, payload.payload, row.id);
  }
  const ticket = get(`SELECT t.number,t.status,t.brand,t.model,t.tracking_code,t.tracking_expires_at,t.tracking_revoked_at,
    c.email AS customer_email,c.phone AS customer_phone FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.id=?`, row.ticket_id);
  if (!ticket || ticket.status !== payload.status || !channels(ticket).includes(row.channel)) throw new Error('Aviso desactualizado');
  const { subject, body } = message(ticket, settings);
  if (row.channel === 'email') return sendEmail(ticket.customer_email, subject, body, row.id);
  if (row.channel === 'sms') {
    const auth = btoa(`${process.env.TWILIO_SID}:${process.env.TWILIO_TOKEN}`);
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_SID}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: process.env.TWILIO_FROM, To: ticket.customer_phone, Body: body }),
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    return check(r);
  }
  return postWebhook(process.env.NOTIFY_WEBHOOK_URL, { event: 'ticket.status', ticket: { number: ticket.number, status: ticket.status }, subject, message: body }, row.id, false);
}

let active;
function drain() {
  if (active) return Promise.resolve();
  active = work().finally(() => { active = null; });
  return active;
}
async function work() {
  for (const row of all("SELECT * FROM notification_outbox WHERE state IN ('pending','sending') AND retry_at<=? ORDER BY created_at,id LIMIT 50", Date.now())) {
    if (!run("UPDATE notification_outbox SET state='sending',attempts=attempts+1,retry_at=? WHERE id=? AND state IN ('pending','sending') AND retry_at<=?", Date.now() + 120000, row.id, Date.now()).changes) continue;
    try {
      await deliver(row);
      run("UPDATE notification_outbox SET state='accepted',error=NULL,payload='{}' WHERE id=?", row.id);
    } catch (error) {
      const summary = Number.isInteger(error.providerStatus) ? `Respuesta HTTP ${error.providerStatus}` : 'El canal no pudo procesar el aviso';
      run("UPDATE notification_outbox SET state='failed',error=? WHERE id=?", summary, row.id);
    }
  }
}
function nextRun() {
  return get("SELECT MIN(retry_at) AS at FROM notification_outbox WHERE state IN ('pending','sending')").at;
}
function list(ticketId) {
  return all('SELECT id,ticket_id,channel,event,state,attempts,error,created_at FROM notification_outbox WHERE (? IS NULL OR ticket_id=?) ORDER BY created_at DESC,id LIMIT 50', ticketId, ticketId);
}
function retry(id) {
  const { AppError } = require('./services');
  if (!run("UPDATE notification_outbox SET state='pending',retry_at=0,error=NULL WHERE id=? AND state='failed'", id).changes) throw new AppError('Solo puedes reintentar un aviso fallido', 409);
  return { ok: true };
}

module.exports = { enqueueWebhook, enqueueStatus, drain, nextRun, list, retry, setSmtp, setBackground, background };
