// SQLite driver for self-hosting on Node.js 22.5+ (built-in node:sqlite — nothing to compile).
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

function nodeDriver(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  let depth = 0; // nestable transactions via savepoints
  return {
    close: () => db.close(),
    all: (sql, p) => db.prepare(sql).all(...p),
    get: (sql, p) => db.prepare(sql).get(...p),
    run: (sql, p) => { const r = db.prepare(sql).run(...p); return { lastInsertRowid: Number(r.lastInsertRowid), changes: r.changes }; },
    exec: (sql) => db.exec(sql),
    transaction(fn) {
      const sp = `sp${depth}`;
      const outer = depth === 0;
      db.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
      depth++;
      try {
        const r = fn();
        db.exec(outer ? 'COMMIT' : `RELEASE ${sp}`);
        return r;
      } catch (e) {
        db.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
        throw e;
      } finally {
        depth--;
      }
    },
  };
}

function shopDatabaseFile(directory) {
  if (process.env.DB_FILE) return process.env.DB_FILE;
  const current = path.join(directory, 'fixsum.db');
  const legacy = path.join(directory, 'openrepairpos.db');
  return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
}

module.exports = { nodeDriver, shopDatabaseFile };
