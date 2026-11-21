const crypto = require('node:crypto');
const { all, get, run, tx } = require('./db');

function error(message, status) {
  return new (require('./services').AppError)(message, status);
}

// The first key writes new records. Other entries decrypt backups and records pending rotation.
function keyring() {
  const keys = new Map();
  for (const entry of (process.env.DEVICE_PASSCODE_KEYS || '').split(',').filter(Boolean)) {
    const match = /^([a-zA-Z0-9_-]{1,40}):([a-fA-F0-9]{64})$/.exec(entry.trim());
    if (!match || keys.has(match[1])) throw error('Revisa la configuración de claves de equipos', 503);
    keys.set(match[1], Buffer.from(match[2], 'hex'));
  }
  return keys;
}

function enabled() {
  try { return keyring().size > 0; } catch { return false; }
}

function activeKey(keys) {
  const key = keys.entries().next().value;
  if (!key) throw error('El taller debe habilitar el resguardo de claves antes de guardarlas', 503);
  return key;
}

function seal(ticketId, value, [keyId, key]) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`ticket-passcode:${ticketId}:${keyId}`));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  run(`INSERT INTO ticket_passcodes (ticket_id, key_id, iv, ciphertext, tag) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(ticket_id) DO UPDATE SET key_id = excluded.key_id, iv = excluded.iv,
         ciphertext = excluded.ciphertext, tag = excluded.tag`,
  ticketId, keyId, iv.toString('hex'), ciphertext.toString('hex'), cipher.getAuthTag().toString('hex'));
}

function unseal(row, keys) {
  const key = keys.get(row.key_id);
  if (!key) throw error('Falta la llave de resguardo para esta clave de equipo', 503);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(row.iv, 'hex'));
    decipher.setAAD(Buffer.from(`ticket-passcode:${row.ticket_id}:${row.key_id}`));
    decipher.setAuthTag(Buffer.from(row.tag, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    throw error('No se pudo abrir la clave del equipo. Revisa la llave de resguardo.', 503);
  }
}

function isClosed(ticket, settings) {
  return !!ticket.closed_at || ['Entregado', 'Cancelado'].includes(ticket.status) || settings.closed_statuses.includes(ticket.status);
}

function authorized(ticket, actor) {
  return !!actor?.id && !actor.api_key_id &&
    (['admin', 'manager'].includes(actor.role) || (actor.role === 'tech' && ticket.assigned_to === actor.id));
}

function canManage(ticket, actor, settings) {
  return authorized(ticket, actor) && !isClosed(ticket, settings);
}

function ticketAccess(id) {
  const ticket = get('SELECT id, status, assigned_to, closed_at FROM tickets WHERE id = ?', id);
  if (!ticket) throw error('Orden de trabajo no encontrada', 404);
  return ticket;
}

function clear(ticketId) {
  run('DELETE FROM ticket_passcodes WHERE ticket_id = ?', ticketId);
  run("UPDATE tickets SET passcode = '' WHERE id = ? AND COALESCE(passcode, '') <> ''", ticketId);
}

function save(ticket, actor, settings, value, { reception = false } = {}) {
  if (!actor?.id || actor.api_key_id || (!reception && !authorized(ticket, actor))) {
    throw error('Tu sesión no tiene permiso para cambiar la clave de este equipo', 403);
  }
  if (isClosed(ticket, settings)) throw error('La orden de trabajo está cerrada', 409);
  if (value === null) { clear(ticket.id); return; }
  if (typeof value !== 'string' || !value.trim() || value.length > 128) throw error('Ingresa una clave válida de hasta 128 caracteres');
  seal(ticket.id, value, activeKey(keyring()));
  run("UPDATE tickets SET passcode = '' WHERE id = ? AND COALESCE(passcode, '') <> ''", ticket.id);
}

function info(ticket, actor, settings) {
  if (!canManage(ticket, actor, settings)) return {};
  const stored = get('SELECT 1 FROM ticket_passcodes WHERE ticket_id = ?', ticket.id);
  return { can_manage_passcode: true, has_device_passcode: !!stored };
}

function reveal(ticket, actor, settings) {
  if (!authorized(ticket, actor)) throw error('Tu sesión no tiene permiso para mostrar la clave de este equipo', 403);
  return tx(() => {
    const row = get('SELECT * FROM ticket_passcodes WHERE ticket_id = ?', ticket.id);
    if (isClosed(ticket, settings) || !row) throw error('La orden no tiene una clave disponible', 404);
    const passcode = unseal(row, keyring());
    run('INSERT INTO ticket_passcode_access (ticket_id, user_id) VALUES (?, ?)', ticket.id, actor.id);
    return { passcode };
  });
}

function maintenanceRows(settings, keyId) {
  return all(`SELECT t.id, t.status, t.closed_at,
                COALESCE(t.passcode, '') <> '' AS legacy, p.key_id
              FROM tickets t LEFT JOIN ticket_passcodes p ON p.ticket_id = t.id
              WHERE COALESCE(t.passcode, '') <> '' OR p.ticket_id IS NOT NULL ORDER BY t.id`)
    .filter((t) => t.legacy || isClosed(t, settings) || t.key_id !== keyId);
}

function maintenance(settings, actor, input) {
  return tx(() => {
    const keys = keyring();
    const [keyId, key] = activeKey(keys);
    const rows = maintenanceRows(settings, keyId);
    const closed = (t) => isClosed(t, settings);
    const preview = {
      legacy_active: rows.filter((t) => t.legacy && !closed(t)).length,
      closed_to_clear: rows.filter(closed).length,
      encrypted_to_rotate: rows.filter((t) => !t.legacy && !closed(t)).length,
      active_key_id: keyId,
    };
    const snapshot = crypto.createHmac('sha256', key).update(JSON.stringify(rows)).digest('hex');
    if (!input) return { ...preview, snapshot };
    if (input.snapshot !== snapshot || input.restoration_verified !== true) {
      throw error('Revisa la vista previa y confirma que probaste la restauración del respaldo', 409);
    }
    for (const row of rows) {
      if (closed(row)) { clear(row.id); continue; }
      const value = row.legacy ? get('SELECT passcode FROM tickets WHERE id = ?', row.id).passcode
        : unseal(get('SELECT * FROM ticket_passcodes WHERE ticket_id = ?', row.id), keys);
      seal(row.id, value, [keyId, key]);
      run("UPDATE tickets SET passcode = '' WHERE id = ?", row.id);
    }
    run("INSERT INTO audit_log (actor, action, detail) VALUES (?, 'ticket.passcode.maintenance', ?)", actor.name, JSON.stringify(preview));
    return preview;
  });
}

function accessLog() {
  return all('SELECT ticket_id, user_id, created_at FROM ticket_passcode_access ORDER BY id DESC LIMIT 200');
}

module.exports = { enabled, ticketAccess, info, save, clear, isClosed, reveal, maintenance, accessLog };
