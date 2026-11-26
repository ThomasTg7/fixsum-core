// The whole app as one fetch-style handler: (Request) → Response.
// server.js (Node.js) and worker.mjs (Cloudflare) are thin wrappers around this.
const { handleApi } = require('./api');
const { handleMcp } = require('./mcp');
const notify = require('./notify');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  // Only our own scripts may run; blocks injected <script> and inline event handlers.
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'",
};

// serveAsset(pathname, request) returns a Response for a file in public/.
// ip is the client address, used for login throttling.
async function handle(request, serveAsset, ip = '', { demo = false } = {}) {
  const url = new URL(request.url);
  const path = url.pathname;

  let res;
  if (path === '/health') res = Response.json({ ok: true });
  else if (path === '/planes/config') {
    const email = String(process.env.FIXSUM_CONTACT_EMAIL || '').trim();
    const contactEmail = /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) ? email : '';
    res = Response.json({ demo, contact_email: contactEmail }, { headers: { 'Cache-Control': 'no-store' } });
  }
  else if (path.startsWith('/api/')) res = await handleApi(request, path.slice(4), ip, { demo });
  else if (path === '/mcp' || path.startsWith('/mcp/')) res = await handleMcp(request, path);
  else if (path === '/privacidad') {
    const notice = require('./services').getSettings().privacy_notice;
    const escape = (value) => value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    res = new Response(`<!doctype html><html lang="es-CL"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Aviso de privacidad</title><link rel="stylesheet" href="/brand.css"><link rel="stylesheet" href="/app.css"><main class="card"><h1>Aviso de privacidad del taller</h1><p style="white-space:pre-wrap">${escape(notice || 'Solicita el aviso directamente al taller.')}</p><a href="/cotizar">Ir al cotizador</a></main></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  else if (path.startsWith('/track/')) res = await serveAsset('/track.html', request);
  else if (path === '/cotizar' || path === '/cotizar/') res = await serveAsset('/quote.html', request);
  else if (path === '/planes' || path === '/planes/') res = await serveAsset('/planes.html', request);
  else if (path === '/contacto' || path === '/contacto/') res = await serveAsset('/contacto.html', request);
  // The demo opens on the sample shop page so a link to it shows a shop what its own page would look like.
  else if (demo && (path === '/' || path === '/servicio-tecnico')) res = await serveAsset('/vitrina.html', request);
  else if (demo && path === '/taller') res = await serveAsset('/index.html', request);
  else res = await serveAsset(path === '/' ? '/index.html' : path, request);

  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (demo && ['/', '/planes', '/planes/', '/contacto', '/contacto/', '/servicio-tecnico', '/vitrina.html'].includes(path)) {
    out.headers.append('X-Robots-Tag', 'noindex');
  }
  if (demo && (path === '/' || path === '/servicio-tecnico' || path === '/vitrina.html')) {
    out.headers.set('Content-Security-Policy', SECURITY_HEADERS['Content-Security-Policy'] + '; frame-src https://www.google.com');
  }
  if (path.startsWith('/api/') || path.startsWith('/mcp')) out.headers.set('Cache-Control', 'no-store');
  if (path.startsWith('/track/')) {
    out.headers.set('Cache-Control', 'no-store');
    out.headers.set('Referrer-Policy', 'no-referrer');
  }
  if (!demo && notify.nextRun() != null) notify.background(notify.drain());
  return out;
}

module.exports = { handle };
