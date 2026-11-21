// Shared permissions for API keys. Staff sessions still use the role on each REST route.
const AREAS = ['tickets', 'customers', 'inventory', 'prices', 'sales', 'purchases', 'appointments', 'reports', 'finance', 'shop'];
const READ_SCOPES = AREAS.map((area) => area + ':read');
const WRITE_SCOPES = AREAS.filter((area) => !['reports', 'shop'].includes(area)).map((area) => area + ':write');
const SCOPES = [...READ_SCOPES, ...WRITE_SCOPES];
const PROFILES = {
  read: READ_SCOPES,
  operate: SCOPES,
  legacy: READ_SCOPES,
};

const allowed = (actor, ...scopes) => scopes.every((scope) => actor.scopes?.includes(scope));
const bearerOf = (request) => /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '')?.[1] || '';

const REST_AREAS = {
  customers: 'customers', tickets: 'tickets', 'ticket-options': 'tickets',
  items: 'inventory', 'stock-count': 'inventory', 'parts-order-list': 'inventory',
  prices: 'prices', quote: 'prices', invoices: 'sales', 'purchase-orders': 'purchases',
  appointments: 'appointments', reports: 'reports', expenses: 'finance', honorarios: 'finance',
  tax: 'finance', dashboard: 'shop', me: 'shop',
};
const REST_EXTRA = {
  'POST /tickets/:id/new-item': ['inventory:write', 'finance:write'],
  'POST /tickets/:id/invoice': ['sales:write'],
  'GET /tickets/:id/invoice-preview': ['sales:read'],
  'POST /items/with-stock': ['finance:write'],
  'POST /items/:id/purchase': ['finance:write'],
  'POST /purchase-orders/:id/receive': ['inventory:write', 'finance:write'],
};

function restScopes(method, path) {
  if (['/tickets/:id/timer/:action', '/tickets/:id/tracking', '/tickets/:id/notifications',
    '/notifications/:id/retry', '/tax/ledger/:period', '/tax/movements', '/tax/documents'].includes(path)) return null;
  const area = REST_AREAS[path.split('/')[1]];
  return area ? [area + (method === 'GET' ? ':read' : ':write'), ...(REST_EXTRA[method + ' ' + path] || [])] : null;
}

module.exports = { SCOPES, PROFILES, allowed, bearerOf, restScopes };
