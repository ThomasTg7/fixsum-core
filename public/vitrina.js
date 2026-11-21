'use strict';

const $ = (selector) => document.querySelector(selector);
const brand = $('#brand');
const model = $('#model');
const serviceList = $('#services');
const variants = $('#variants');
const labelByRepair = new Map([
  ['cambio de pantalla', ['Pantalla', 'screen']],
  ['cambio de bateria', ['Batería', 'battery']],
  ['puerto de carga', ['Puerto de carga', 'charge']],
  ['cambio de tapa trasera', ['Tapa trasera', 'back-cover']],
  ['tapa trasera', ['Tapa trasera', 'back-cover']],
]);
const fold = (value) => value.trim().toLocaleLowerCase('es-CL').normalize('NFD').replace(/\p{M}/gu, '');
const collator = new Intl.Collator('es-CL', { numeric: true, sensitivity: 'base' });
const money = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', useGrouping: 'always' });
let prices = [];
let service = '';

function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}

function icon(id) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  return svg;
}

function setSummary(quote) {
  const total = $('#summary');
  const send = $('#send-quote');
  if (!quote) {
    total.replaceChildren(node('p', 'Los precios y detalles aparecerán aquí cuando elijas una opción.'));
    send.removeAttribute('href');
    send.setAttribute('aria-disabled', 'true');
    return;
  }
  const details = [quote.minutes > 0 && quote.minutes + ' min estimados', quote.warranty_days > 0 && quote.warranty_days + ' días de garantía'].filter(Boolean);
  const device = quote.model.startsWith(quote.brand) ? quote.model : quote.brand + ' ' + quote.model;
  const price = money.format(quote.price);
  total.replaceChildren(node('strong', price), node('p', device + ' · ' + quote.variant));
  if (details.length) total.append(node('small', details.join(' · ')));
  const message = [
    '¡Hola! Quiero consultar por esta cotización de Fixsum:',
    'Equipo: ' + device,
    'Servicio: ' + quote.repair,
    'Repuesto: ' + quote.variant,
    'Precio referencial: ' + price,
    ...(details.length ? ['Detalles: ' + details.join(' · ')] : []),
    '¿Me pueden confirmar el precio y la disponibilidad?',
  ].join('\n');
  send.href = 'https://wa.me/56964673277?text=' + encodeURIComponent(message);
  send.removeAttribute('aria-disabled');
}

function matchingPrices() {
  return prices.filter((price) => fold(price.repair) === service);
}

function showOptions(select, placeholder, rows, key) {
  const names = [...new Map(rows.map((row) => [fold(row[key]), row[key]])).values()].sort(collator.compare);
  select.replaceChildren(new Option(placeholder, ''), ...names.map((name) => new Option(name, name)));
  select.disabled = !names.length;
}

function showVariants() {
  const rows = matchingPrices().filter((p) => fold(p.brand) === fold(brand.value) && fold(p.model) === fold(model.value));
  variants.replaceChildren(...rows.map((quote) => {
    const input = node('input');
    input.type = 'radio';
    input.name = 'variant';
    input.addEventListener('change', () => setSummary(quote));
    const label = node('label');
    label.className = 'variant-option';
    label.append(input, node('span', quote.variant), node('strong', money.format(quote.price)));
    return label;
  }));
  $('#variants-field').hidden = !rows.length;
  setSummary(null);
}

function showModels() {
  showOptions(model, 'Selecciona el modelo', matchingPrices().filter((p) => fold(p.brand) === fold(brand.value)), 'model');
  showVariants();
}

function showServices() {
  const services = new Map(prices.map(({ repair }) => [fold(repair), repair]));
  const keys = [...new Set([...labelByRepair.keys(), ...services.keys()])].filter((key) => services.has(key));
  serviceList.replaceChildren(...keys.map((key) => {
    const button = node('button');
    const [name, symbol] = labelByRepair.get(key) || [services.get(key), 'workshop'];
    button.type = 'button';
    button.className = 'service-option';
    button.setAttribute('aria-pressed', 'false');
    button.append(icon(symbol), node('span', name));
    button.addEventListener('click', () => {
      if (service === key) return;
      service = key;
      for (const sibling of serviceList.children) sibling.setAttribute('aria-pressed', String(sibling === button));
      showOptions(brand, 'Selecciona la marca', matchingPrices(), 'brand');
      showModels();
      $('#catalog-status').textContent = 'Elige la marca y el modelo de tu celular.';
    });
    return button;
  }));
}

async function loadCatalog() {
  const status = $('#catalog-status');
  const retry = $('#catalog-retry');
  retry.hidden = true;
  status.textContent = 'Cargando catálogo…';
  $('#quote').setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/quotes/phones', { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error();
    ({ prices } = await response.json());
    showServices();
    status.textContent = prices.length ? 'Selecciona un tipo de reparación.' : 'El taller aún no tiene precios publicados.';
  } catch {
    status.textContent = 'No pudimos cargar los precios. Puedes reintentar o escribirnos por WhatsApp.';
    retry.hidden = false;
  } finally {
    $('#quote').removeAttribute('aria-busy');
  }
}

brand.addEventListener('change', showModels);
model.addEventListener('change', () => {
  $('#catalog-status').textContent = model.value ? '' : 'Elige el modelo de tu celular.';
  showVariants();
});
$('#catalog-retry').addEventListener('click', loadCatalog);
loadCatalog();

const dialog = $('#track-dialog');
const trackingInput = $('#tracking-code');
const trackingError = $('#tracking-error');
document.querySelectorAll('[data-open-tracking]').forEach((button) => {
  button.addEventListener('click', () => {
    trackingError.hidden = true;
    trackingInput.removeAttribute('aria-invalid');
    dialog.showModal();
  });
});
dialog.addEventListener('click', (event) => {
  if (event.target === dialog) dialog.close();
});
$('#tracking-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const value = trackingInput.value.trim();
  const code = value.match(/^[\w-]{1,128}$/)?.[0] || value.match(/^(?:https?:\/\/[^/\s]+)?\/track\/([\w-]{1,128})\/?(?:[?#].*)?$/i)?.[1];
  if (code) {
    location.assign('/track/' + encodeURIComponent(code));
    return;
  }
  trackingError.textContent = 'Pega un enlace de seguimiento o escribe el código que te dio el taller.';
  trackingError.hidden = false;
  trackingInput.setAttribute('aria-invalid', 'true');
  trackingInput.focus();
});

const mapButton = $('#load-map');
mapButton.addEventListener('click', () => {
  const map = $('#map');
  map.hidden = !map.hidden;
  mapButton.setAttribute('aria-expanded', String(!map.hidden));
  mapButton.textContent = map.hidden ? 'Ver mapa' : 'Ocultar mapa';
  if (!map.hidden && !map.childElementCount) {
    const frame = node('iframe');
    frame.title = 'Ubicación de ejemplo en Rancagua, Google Maps';
    frame.referrerPolicy = 'no-referrer';
    frame.src = 'https://www.google.com/maps?output=embed&q=' + encodeURIComponent('Paseo Independencia 650, Rancagua, Chile');
    map.append(frame);
  }
});

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const scene = $('#phone-scene');
let animationPending = false;
function paintScroll() {
  animationPending = false;
  const amount = reduceMotion.matches ? 0 : Math.min(1, Math.max(0, scrollY / scene.offsetHeight));
  scene.style.setProperty('--scroll', amount.toFixed(3));
}
addEventListener('scroll', () => {
  if (!animationPending) {
    animationPending = true;
    requestAnimationFrame(paintScroll);
  }
}, { passive: true });
reduceMotion.addEventListener('change', paintScroll);
paintScroll();

const observer = new IntersectionObserver((items) => {
  for (const item of items) {
    if (!item.isIntersecting) continue;
    if (item.boundingClientRect.top > 0) item.target.classList.add('enter-section');
    observer.unobserve(item.target);
  }
}, { threshold: 0.15 });
document.querySelectorAll('.section-heading, .about-copy, .demo-card').forEach((section) => observer.observe(section));
