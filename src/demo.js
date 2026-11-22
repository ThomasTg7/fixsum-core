// The Node demo uses the regular shop UI and services with one disposable database per browser.
const { AsyncLocalStorage } = require('node:async_hooks');
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { setDriver, migrate, tx } = require('./db');
const { nodeDriver } = require('./drivers/node');
const { saveUser } = require('./auth');
const { cookieOf, sameOrigin, sessionCookie } = require('./api');
const { seedDemo } = require('./seed');
const S = require('./services');

const VISITOR = 'fixsum_demo_visitor';
const DURATION = 30 * 60;
const LIMIT = 32;

function createDemoHandler(handle, storage = null) {
  const scope = new AsyncLocalStorage();
  const shops = new Map();
  const trackingKey = createHash('sha256').update('fixsum-demo-tracking-v1:').update(process.env.SESSION_SECRET || randomBytes(32)).digest();
  const db = () => scope.getStore()?.driver || reference.driver;
  setDriver({
    all: (...args) => db().all(...args),
    get: (...args) => db().get(...args),
    run: (...args) => db().run(...args),
    exec: (...args) => db().exec(...args),
    transaction: (...args) => db().transaction(...args),
  });
  const reference = createLocalShop();

  function createLocalShop() {
    const driver = nodeDriver(':memory:');
    try {
      return createShop(driver);
    } catch (error) {
      driver.close();
      throw error;
    }
  }

  function createShop(driver) {
    const shop = { driver, expires: Date.now() + DURATION * 1000, active: 0 };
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
    if (path === '/mcp' || path.startsWith('/mcp/')) return new Response(null, { status: 404 });
    if (path === '/cotizar' || path === '/cotizar/') return Response.redirect(new URL('/servicio-tecnico#cotizar', url));
    if (entering && request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    if (tracking && request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
    if (entering && !sameOrigin(request, url)) return new Response(null, { status: 403 });

    const needsShop = entering || tracking || path === '/taller' || path.startsWith('/api/');
    if (!needsShop) return handle(request, serveAsset, ip, { demo: true });
    const now = Date.now();
    for (const [key, shop] of shops) {
      if (shop.expires <= now && !shop.active) {
        shop.driver.close();
        shops.delete(key);
      }
    }

    const publicTracking = request.method === 'GET' && /^\/api\/track\/([a-f0-9]{32})$/.exec(path);
    const shared = publicTracking && url.searchParams.get('demo');
    let token = shared ? readTrackingGrant(shared, publicTracking[1]) : cookieOf(request, VISITOR);
    let shop;
    try {
      shop = storage ? await storage.open(token) : shops.get(token);
      if (!storage && shop?.expires <= now) shop = undefined;
      if (entering || tracking) {
        if (!shop) {
          const expires = now + DURATION * 1000;
          token = expires + '-' + randomBytes(24).toString('base64url');
          if (storage) {
            shop = await storage.create(token, LIMIT, createShop);
            if (!shop) return unavailable();
          } else {
            if (shops.size >= LIMIT) return unavailable();
            shop = createLocalShop();
            shops.set(token, shop);
          }
        }
        return enterShop(shop, token, entering, url);
      }
      const response = await serveShop(shop, request, serveAsset, ip, path, url);
      if (shop && request.method === 'GET' && /^\/api\/tickets\/\d+$/.test(path) && response.ok) {
        const ticket = await response.json();
        ticket.demo_tracking_grant = trackingGrant(token, ticket.tracking_code);
        return Response.json(ticket, response);
      }
      return response;
    } catch (error) {
      if (!storage) throw error;
      if (error.code === 'DEMO_WRITE_CONFLICT') {
        return Response.json({ error: 'Otra solicitud actualizó la demo. Vuelve a intentar.' }, {
          status: 409, headers: { 'Cache-Control': 'no-store' },
        });
      }
      console.error('No se pudo acceder a la sesión demo:', error.name);
      if (path.startsWith('/api/')) return Response.json({ error: 'La sesión demo está temporalmente indisponible. Vuelve a intentar.' }, {
        status: 503, headers: { 'Cache-Control': 'no-store' },
      });
      return unavailable();
    } finally {
      if (storage) shop?.close();
    }
  };

  // Share only the specified tracking page. The visitor cookie stays private and
  // a grant cannot be redeemed for workshop access.
  function trackingGrant(token, code) {
    if (!code) return '';
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', trackingKey, iv);
    cipher.setAAD(Buffer.from(code));
    return Buffer.concat([iv, cipher.update(token), cipher.final(), cipher.getAuthTag()]).toString('base64url');
  }

  function readTrackingGrant(grant, code) {
    if (!/^[A-Za-z0-9_-]{99}$/.test(grant)) return null;
    try {
      const bytes = Buffer.from(grant, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', trackingKey, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(code));
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString();
    } catch {
      return null;
    }
  }

  function enterShop(shop, token, entering, url) {
    const headers = new Headers({ Location: entering ? '/taller' : '/track/' + shop.sampleCode, 'Cache-Control': 'no-store' });
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    headers.append('Set-Cookie', `${VISITOR}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.ceil((shop.expires - Date.now()) / 1000))}${secure}`);
    if (entering) headers.append('Set-Cookie', scope.run(shop, () => sessionCookie(shop.userId, url, true)));
    return new Response(null, { status: 303, headers });
  }

  async function serveShop(shop, request, serveAsset, ip, path, url) {
    if (!shop && path === '/taller') return Response.redirect(new URL('/#taller-demo', url));
    if (!shop && path.startsWith('/api/track/')) {
      return Response.json({ error: 'Orden de trabajo no encontrada' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    if (!shop && path.startsWith('/api/') && path !== '/api/quotes/phones') {
      return Response.json({ error: 'Abre el taller de demostración' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
    if (!shop) return handle(request, serveAsset, ip, { demo: true });

    if (storage) {
      const response = await scope.run(shop, () => handle(request, serveAsset, ip, { demo: true }));
      await shop.saveChanges();
      return response;
    }

    shop.active++;
    try {
      return await scope.run(shop, () => handle(request, serveAsset, ip, { demo: true }));
    } finally {
      shop.active--;
    }
  }
}

module.exports = { createDemoHandler };
