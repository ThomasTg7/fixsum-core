// Persistent demo state for serverless Node deployments. Live shops never use this store.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync, gunzipSync } = require('node:zlib');
const { nodeDriver } = require('./drivers/node');

const PREFIX = 'fixsum-demo/';
const MAX_SNAPSHOT = 1024 * 1024;
const TOKEN = /^(\d{13})-[A-Za-z0-9_-]{32}$/;
const changes = (driver) => driver.get('SELECT total_changes() AS count', []).count;

function createDemoStorage(blob = require('@vercel/blob')) {
  function temporary(bytes) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fixsum-demo-'));
    const file = path.join(directory, 'shop.db');
    const snapshot = path.join(directory, 'snapshot.db');
    let driver;
    function close() {
      try {
        driver?.close();
      } finally {
        for (const name of [file, file + '-wal', file + '-shm', snapshot]) fs.rmSync(name, { force: true });
        fs.rmdirSync(directory);
      }
    }
    try {
      if (bytes) fs.writeFileSync(file, bytes);
      driver = nodeDriver(file);
      return { driver, snapshot, close };
    } catch (error) {
      close();
      throw error;
    }
  }

  async function save(token, temp, shop, etag) {
    temp.driver.run('VACUUM INTO ?', [temp.snapshot]);
    try {
      const body = gzipSync(JSON.stringify({
        userId: shop.userId,
        sampleCode: shop.sampleCode,
        database: fs.readFileSync(temp.snapshot).toString('base64'),
      }));
      if (body.length > MAX_SNAPSHOT) throw new Error('La sesión demo superó su tamaño máximo.');
      // A stale request must never overwrite a newer snapshot from another instance.
      return await blob.put(PREFIX + token, body, {
        access: 'private',
        contentType: 'application/octet-stream',
        ...(etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false }),
      });
    } catch (error) {
      if (error instanceof blob.BlobPreconditionFailedError) {
        throw Object.assign(new Error('La sesión cambió antes de guardar.'), { code: 'DEMO_WRITE_CONFLICT' });
      }
      throw error;
    } finally {
      fs.rmSync(temp.snapshot, { force: true });
    }
  }

  return {
    async open(token) {
      const match = TOKEN.exec(token || '');
      if (!match || Number(match[1]) <= Date.now()) return null;
      // Compression turns the object's version into a weak ETag that conditional PUT rejects.
      const stored = await blob.get(PREFIX + token, {
        access: 'private', useCache: false, headers: { 'Accept-Encoding': 'identity' },
      });
      if (!stored) return null;
      const body = Buffer.from(await new Response(stored.stream).arrayBuffer());
      const { userId, sampleCode, database } = JSON.parse(gunzipSync(body));
      if (Number(match[1]) <= Date.now()) return null;
      const temp = temporary(Buffer.from(database, 'base64'));
      const initialChanges = changes(temp.driver);
      const shop = { ...temp, userId, sampleCode, expires: Number(match[1]) };
      shop.saveChanges = async () => {
        if (changes(temp.driver) !== initialChanges) await save(token, temp, shop, stored.blob.etag);
      };
      return shop;
    },
    async create(token, limit, initialize) {
      const { blobs, hasMore } = await blob.list({ prefix: PREFIX, limit: limit * 2 });
      const expired = blobs.filter(({ pathname }) => Number(TOKEN.exec(pathname.slice(PREFIX.length))?.[1]) <= Date.now());
      if (expired.length) await blob.del(expired.map(({ pathname }) => pathname));
      if (hasMore || blobs.length - expired.length >= limit) return null;
      const temp = temporary();
      try {
        const shop = initialize(temp.driver);
        await save(token, temp, shop);
        return { ...shop, close: temp.close };
      } catch (error) {
        temp.close();
        throw error;
      }
    },
  };
}

module.exports = { createDemoStorage };
