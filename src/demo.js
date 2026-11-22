// The Node demo uses the regular shop UI and services with one disposable, in-memory database per browser.
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomBytes } = require('node:crypto');
const { setDriver, migrate, tx } = require('./db');
const { nodeDriver } = require('./drivers/node');
const { saveUser } = require('./auth');
const { cookieOf, sameOrigin, sessionCookie } = require('./api');
const { seedDemo } = require('./seed');
const S = require('./services');

const VISITOR = 'fixsum_demo_visitor';
const DURATION = 30 * 60;
const LIMIT = 32;

function createDemoHandler(handle) {
  const scope = new AsyncLocalStorage();
  const shops = new Map();
  const db = () => scope.getStore()?.driver || reference.driver;
  setDriver({
    all: (...args) => db().all(...args),
    get: (...args) => db().get(...args),
    run: (...args) => db().run(...args),
    exec: (...args) => db().exec(...args),
    transaction: (...args) => db().transaction(...args),
  });
  const reference = createShop();

  function createShop() {
    const driver = nodeDriver(':memory:');
    const shop = { driver, expires: Date.now() + DURATION * 1000, active: 0 };
    try {
      scope.run(shop, () => {
        migrate();
        tx(() => {
          const user = saveUser({
            name: 'Encargado demo', email: 'demo@example.invalid', password: randomBytes(24).toString('hex'), role: 'manager',
          });
          shop.userId = user.id;
          S.updateSettings({ store_name: 'Fixsum Rancagua', store_phone: '+56964673277', store_address: 'Paseo Independencia 650, Rancagua' });
          seedDemo(user);
          const sample = S.listTickets({}).find((ticket) => ticket.status === 'En reparación');
          shop.sampleCode = sample.tracking_code;
          S.addNote({ ticket_id: sample.id, type: 'diagnostic', body: 'Ya confirmamos la falla de pantalla. Estamos instalando el repuesto y luego revisaremos el táctil.' }, user);
        });
      });
      return shop;
    } catch (error) {
      driver.close();
      throw error;
    }
  }

  function unavailable() {
    return new Response('El taller de demostración está ocupado. Vuelve a intentar en unos minutos.', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  return async function demoHandler(request, serveAsset, ip) {
    const url = new URL(request.url);
    const path = url.pathname;
    const entering = path === '/demo/entrar';
    const tracking = path === '/demo/orden';
    const now = Date.now();
    for (const [key, shop] of shops) {
      if (shop.expires <= now && !shop.active) {
        shop.driver.close();
        shops.delete(key);
      }
    }
    let token = cookieOf(request, VISITOR);
    let shop = shops.get(token);
    if (shop?.expires <= now) shop = undefined;

    if (entering || tracking) {
      if (request.method !== (entering ? 'POST' : 'GET')) return new Response(null, { status: 405, headers: { Allow: entering ? 'POST' : 'GET' } });
      if (entering && !sameOrigin(request, url)) return new Response(null, { status: 403 });
      if (!shop) {
        if (shops.size >= LIMIT) return unavailable();
        token = randomBytes(24).toString('base64url');
        shop = createShop();
        shops.set(token, shop);
      }
      const headers = new Headers({ Location: entering ? '/taller' : '/track/' + shop.sampleCode, 'Cache-Control': 'no-store' });
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      headers.append('Set-Cookie', `${VISITOR}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DURATION}${secure}`);
      if (entering) headers.append('Set-Cookie', scope.run(shop, () => sessionCookie(shop.userId, url, true)));
      return new Response(null, { status: 303, headers });
    }
    if (path === '/mcp' || path.startsWith('/mcp/')) return new Response(null, { status: 404 });
    if (path === '/cotizar' || path === '/cotizar/') return Response.redirect(new URL('/servicio-tecnico#cotizar', url));
    if (!shop && path === '/taller') return Response.redirect(new URL('/#taller-demo', url));
    if (!shop && path.startsWith('/api/track/')) {
      return Response.json({ error: 'Orden de trabajo no encontrada' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    if (!shop && path.startsWith('/api/') && path !== '/api/quotes/phones') {
      return Response.json({ error: 'Abre el taller de demostración' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
    if (!shop) return handle(request, serveAsset, ip, { demo: true });

    shop.active++;
    try {
      return await scope.run(shop, () => handle(request, serveAsset, ip, { demo: true }));
    } finally {
      shop.active--;
    }
  };
}

module.exports = { createDemoHandler };
