#!/usr/bin/env node
// Fixsum on Node.js (self-hosting / Docker). Start with: npm start
// For the one-click Cloudflare version see src/worker.js and wrangler.jsonc.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createHmac, randomBytes } = require('node:crypto');
const { setDriver, migrate } = require('./src/db');
const { nodeDriver, shopDatabaseFile } = require('./src/drivers/node');

const demo = process.env.FIXSUM_DEMO === '1' || process.argv.includes('--demo');
const demoStorage = demo && process.env.FIXSUM_DEMO_STATE === 'blob'
  ? require('./src/demo-storage').createDemoStorage() : null;
if (demo) {
  process.env.SESSION_SECRET = demoStorage
    ? createHmac('sha256', process.env.BLOB_READ_WRITE_TOKEN).update('fixsum-demo-session-v1').digest('hex')
    : randomBytes(32).toString('hex');
  delete process.env.DEVICE_PASSCODE_KEYS;
}
const { handle } = require('./src/app');
const notify = require('./src/notify');
const requestHandler = demo ? require('./src/demo').createDemoHandler(handle, demoStorage) : handle;
if (!demo) {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  setDriver(nodeDriver(shopDatabaseFile(dataDir)));
  migrate();
}

// Optional SMTP email (Node only — on Cloudflare use RESEND_API_KEY instead).
if (!demo && process.env.SMTP_HOST) {
  const nodemailer = require('nodemailer');
  const t = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: Number(process.env.SMTP_PORT) === 465,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 10000,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  notify.setSmtp(({ to, subject, text, id }) => t.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: { name: '', address: to }, subject, text, messageId: `<${id}@fixsum.local>` }));
}

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
async function serveAsset(pathname) {
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { return new Response('Bad request', { status: 400 }); }
  const file = path.join(PUBLIC, path.normalize(decoded).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC + path.sep)) return new Response('Not found', { status: 404 });
  if (path.basename(file).startsWith('_')) return new Response('Not found', { status: 404 }); // config files like _headers (used by Cloudflare)
  try {
    const data = await fs.promises.readFile(file);
    return new Response(data, { headers: { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' } });
  } catch { return new Response('Not found', { status: 404 }); }
}

// Behind a reverse proxy (Caddy, nginx, Cloudflare Tunnel) set TRUST_PROXY=1 so the real
// client IP and https scheme are used. Without it, forwarded headers are ignored (they can be forged).
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const MAX_BODY = 6 * 1024 * 1024;

// Translate Node's request/response objects to the standard Request/Response the app uses.
const server = http.createServer(async (req, res) => {
  try {
    const first = (h) => String(req.headers[h] || '').split(',')[0].trim();
    const proto = TRUST_PROXY && first('x-forwarded-proto') ? first('x-forwarded-proto') : 'http';
    const host = (TRUST_PROXY && first('x-forwarded-host')) || req.headers.host || 'localhost';
    const ip = (TRUST_PROXY && (first('cf-connecting-ip') || first('x-forwarded-for'))) || req.socket.remoteAddress || '';
    let url;
    try { url = new URL(`${proto}://${host}${req.url}`).href; } catch { res.writeHead(400); return res.end('Bad request'); }
    if (Number(req.headers['content-length'] || 0) > MAX_BODY) { res.writeHead(413); return res.end('Request too large'); }
    const chunks = []; let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) { res.writeHead(413); res.end('Request too large'); req.destroy(); return; }
      chunks.push(c);
    }
    const body = chunks.length && !['GET', 'HEAD'].includes(req.method) ? Buffer.concat(chunks) : undefined;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const response = await requestHandler(new Request(url, { method: req.method, headers, body }), serveAsset, ip);
    const outgoing = Object.fromEntries(response.headers);
    if (response.headers.has('set-cookie')) outgoing['set-cookie'] = response.headers.getSetCookie();
    res.writeHead(response.status, outgoing);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end('Server error');
  }
});

const PORT = Number(process.env.PORT || (demo ? 3100 : 3000));
if (require.main === module) {
  if (!demo) {
    notify.background(notify.drain());
    setInterval(() => notify.background(notify.drain()), 30000).unref();
  }
  server.listen(PORT, process.env.HOST || (demo ? '127.0.0.1' : '0.0.0.0'), () => {
    console.log(demo ? `Demo Fixsum en http://127.0.0.1:${server.address().port}` : `Fixsum running at http://localhost:${server.address().port}`);
    if (!demo) console.log(`MCP endpoint:            http://localhost:${server.address().port}/mcp`);
  });
}
module.exports = server;
