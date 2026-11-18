// Fills an empty database with demo data: npm run seed
// Creates admin login  admin@example.com / changeme123  — for local testing only.
const path = require('node:path');
const { setDriver, migrate, get } = require('../src/db');
const { nodeDriver } = require('../src/drivers/node');
setDriver(nodeDriver(process.env.DB_FILE || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'openrepairpos.db')));
migrate();
const S = require('../src/services');
const A = require('../src/auth');
const { seedDemo } = require('../src/seed');

if (get('SELECT COUNT(*) AS n FROM tickets').n > 0) {
  console.log('La base de datos ya tiene órdenes de trabajo. Se omitió la carga de ejemplo.');
  process.exit(0);
}
const admin = A.needsSetup()
  ? A.saveUser({ name: 'Paula Pérez', email: 'admin@example.com', password: 'changeme123', role: 'admin' })
  : get('SELECT * FROM users ORDER BY id LIMIT 1');
const tech = A.saveUser({ name: 'Álex Fuentes', email: 'tech@example.com', password: 'changeme123', role: 'tech' });
S.updateSettings({ store_name: 'Servicio Técnico de Ejemplo', store_phone: '+56 9 5550 0100', store_address: 'Av. Providencia 123, Santiago' });
seedDemo(admin, tech);
console.log('Datos de ejemplo cargados. Inicia sesión con admin@example.com / changeme123.');
