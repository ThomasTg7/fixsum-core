const { all, get, run, tx } = require('./db');
const { AppError, audit, localToday, getSettings } = require('./services');

const kinds = ['acceso', 'rectificacion', 'supresion', 'oposicion', 'portabilidad', 'bloqueo'];
const trim = (value) => String(value ?? '').trim().slice(0, 4000);
const today = () => localToday(getSettings().timezone);
function addDays(date, days) {
  const time = new Date(date + 'T00:00:00Z');
  time.setUTCDate(time.getUTCDate() + days);
  return time.toISOString().slice(0, 10);
}
function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && addDays(date, 0) === date;
}
function list(customerId) {
  return all('SELECT * FROM privacy_requests WHERE customer_id = ? ORDER BY id DESC', customerId);
}
function request(id) {
  const row = get('SELECT * FROM privacy_requests WHERE id = ?', id);
  if (!row) throw new AppError('Solicitud de privacidad no encontrada', 404);
  return row;
}
function create(customerId, data, actor) {
  if (!kinds.includes(data.kind)) throw new AppError('Selecciona el derecho solicitado');
  if (!get('SELECT 1 FROM customers WHERE id = ?', customerId)) throw new AppError('Cliente no encontrado', 404);
  const date = data.received_on || today();
  if (!validDate(date) || date > today()) throw new AppError('Ingresa la fecha en que recibiste la solicitud');
  return tx(() => {
    const id = Number(run('INSERT INTO privacy_requests (customer_id, kind, received_on, due_on, created_by) VALUES (?,?,?,?,?)',
      customerId, data.kind, date, addDays(date, 30), actor.id).lastInsertRowid);
    audit(actor.name, 'privacy.create', { request_id: id });
    return request(id);
  });
}
function review(id, data, actor) {
  return tx(() => {
    const r = request(id);
    const date = today();
    if (r.resolved_on) throw new AppError('La solicitud ya está resuelta', 409);
    switch (data.action) {
      case 'acknowledge':
        run('UPDATE privacy_requests SET acknowledged_on = COALESCE(acknowledged_on, ?) WHERE id = ?', date, id);
        break;
      case 'verify':
        run('UPDATE privacy_requests SET verified_on = COALESCE(verified_on, ?) WHERE id = ?', date, id);
        break;
      case 'extend':
        if (r.extended_on || date > r.due_on || data.communicated !== true) throw new AppError('Registra una sola prórroga, comunicada antes del vencimiento');
        run('UPDATE privacy_requests SET extended_on = ?, due_on = ? WHERE id = ?', date, addDays(r.due_on, 30), id);
        break;
      case 'resolve': {
        const values = [trim(data.resolution), trim(data.delivery), trim(data.retention_reason), trim(data.review_on)];
        if (!values[0] || !values[1]) throw new AppError('Registra la resolución fundada y la forma de respuesta');
        if (values[2] && (!validDate(values[3]) || values[3] < date)) throw new AppError('Indica una fecha de revisión para la excepción de conservación');
        run('UPDATE privacy_requests SET resolved_on = ?, resolution = ?, delivery = ?, retention_reason = ?, review_on = ? WHERE id = ?', date, ...values, id);
        break;
      }
      default: throw new AppError('Selecciona una acción para la solicitud');
    }
    audit(actor.name, 'privacy.' + data.action, { request_id: id });
    return request(id);
  });
}
function preview(id) {
  const r = request(id);
  const customer = get('SELECT rut, store_credit FROM customers WHERE id = ?', r.customer_id);
  const tickets = all('SELECT id, number, closed_at, signature, status, warranty_days FROM tickets WHERE customer_id = ?', r.customer_id);
  const invoices = get('SELECT COUNT(*) AS count FROM invoices WHERE customer_id = ?', r.customer_id).count;
  const todayTime = Date.parse(today());
  const holds = tickets.filter((t) => !validDate(t.closed_at?.slice(0, 10)) || t.signature ||
    (t.status !== 'Cancelado' && Date.parse(t.closed_at.slice(0, 10)) + (t.warranty_days || 0) * 86400000 >= todayTime)).map(({ id, number }) => ({ id, number }));
  return { customer_id: r.customer_id, tickets: tickets.length, invoices_preserved: invoices, orders_on_hold: holds,
    can_anonymize: r.kind === 'supresion' && !!r.verified_on && !r.anonymized_at && !r.retention_reason && !customer.rut && !customer.store_credit && !holds.length };
}
function anonymize(id, data, actor) {
  return tx(() => {
    const impact = preview(id);
    if (!impact.can_anonymize || data.backup_verified !== true || data.customer_id !== impact.customer_id) {
      throw new AppError('Revisa las excepciones y confirma el cliente y la restauración del respaldo', 409);
    }
    const customerId = impact.customer_id;
    run("UPDATE customers SET first_name = 'Cliente anonimizado', last_name = '', phone = '', email = '', address = '', company = '', notes = '', giro = '' WHERE id = ?", customerId);
    run("UPDATE tickets SET serial = '', passcode = '', issue = '', custom = '{}', tracking_revoked_at = CURRENT_TIMESTAMP WHERE customer_id = ?", customerId);
    run('DELETE FROM ticket_passcodes WHERE ticket_id IN (SELECT id FROM tickets WHERE customer_id = ?)', customerId);
    run("DELETE FROM ticket_notes WHERE type IN ('diagnostic','internal') AND ticket_id IN (SELECT id FROM tickets WHERE customer_id = ?)", customerId);
    run("UPDATE appointments SET name = '', phone = '', notes = '' WHERE customer_id = ?", customerId);
    run('UPDATE privacy_requests SET anonymized_at = CURRENT_TIMESTAMP WHERE id = ?', id);
    audit(actor.name, 'privacy.anonymize', { request_id: id, customer_id: customerId });
    return request(id);
  });
}

module.exports = { list, create, review, preview, anonymize };
