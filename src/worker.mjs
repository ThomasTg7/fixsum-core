// Fixsum on Cloudflare (the one-click "Deploy to Cloudflare" version).
// Static files (public/) are served by Cloudflare directly; API, MCP and tracking pages come here.
// All data lives in one Durable Object with built-in SQLite — one shop per deployment, no database to set up.
import { DurableObject } from 'cloudflare:workers';
import { setDriver, migrate } from './db.js';
import { durableDriver } from './drivers/durable.js';
import { handle } from './app.js';
import { drain, nextRun, setBackground } from './notify.js';

export class Shop extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    setDriver(durableDriver(ctx.storage));
    setBackground((p) => ctx.waitUntil(Promise.all([p, this.schedule()]).then(() => this.schedule())));
    migrate();
  }

  fetch(request) {
    return handle(request, (pathname) => this.env.ASSETS.fetch(new URL(pathname, request.url)), request.headers.get('cf-connecting-ip') || '');
  }

  async schedule() {
    const next = nextRun();
    if (next != null) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }

  async alarm() {
    await this.schedule();
    await drain();
    await this.schedule();
  }
}

export default {
  fetch(request, env) {
    return env.SHOP.get(env.SHOP.idFromName('shop')).fetch(request);
  },
};
