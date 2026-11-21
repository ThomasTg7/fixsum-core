'use strict';

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);
const clp = new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', maximumFractionDigits: 0, useGrouping: 'always',
});
const money = (value) => clp.format(value);
const content = $('#quote-content');
$('#appearance').innerHTML = themeControl();

function showStore(store) {
  $('#quote-store').textContent = store.name || 'Fixsum';
  const phone = String(store.phone ?? '').replace(/[^+\d]/g, '');
  const canCall = /^\+?\d{6,15}$/.test(phone);
  const contact = $('#quote-contact');
  contact.innerHTML = [
    store.address && `<span>${esc(store.address)}</span>`,
    canCall && `<a class="btn" href="tel:${phone}">Llamar al taller</a>`,
  ].filter(Boolean).join('');
  contact.hidden = !contact.firstChild;
}

function render(prices) {
  if (!prices.length) {
    content.innerHTML = '<div class="card empty">El taller todavía no tiene precios publicados. Contáctalo para cotizar tu reparación.</div>';
    return;
  }
  content.innerHTML = `
    <section class="card" aria-label="Equipo y reparación">
      <div class="grid g3 quote-selects">
        <label class="field">Marca<select id="quote-brand"></select></label>
        <label class="field">Modelo<select id="quote-model"></select></label>
        <label class="field">Reparación<select id="quote-repair"></select></label>
      </div>
    </section>
    <div class="quote-results" id="quote-results" hidden>
      <section class="card"><fieldset class="quote-variants"><legend>Tipo de repuesto</legend><div id="quote-variants"></div></fieldset></section>
      <section class="card quote-total">
        <h2>Tu cotización</h2>
        <div id="quote-estimate" aria-live="polite">Selecciona un tipo de repuesto.</div>
        <p class="small muted">El taller confirma el precio final y la disponibilidad después de revisar el equipo.</p>
      </section>
    </div>`;
  const brand = $('#quote-brand');
  const model = $('#quote-model');
  const repair = $('#quote-repair');
  const results = $('#quote-results');
  const variants = $('#quote-variants');
  const estimate = $('#quote-estimate');
  const collator = new Intl.Collator('es-CL', { numeric: true, sensitivity: 'base' });
  const fold = (value) => value.trim().toLocaleLowerCase('es-CL');
  const names = (rows, key) => [...new Map(rows.map((p) => [fold(p[key]), p[key]])).values()].sort(collator.compare);
  const options = (select, placeholder, choices) => {
    select.replaceChildren(new Option(placeholder, ''), ...choices.map((name) => new Option(name, name)));
    select.disabled = choices.length === 0;
  };
  const forBrand = () => prices.filter((p) => fold(p.brand) === fold(brand.value));
  const forModel = () => forBrand().filter((p) => fold(p.model) === fold(model.value));
  let choices = [];
  function showVariants() {
    choices = forModel().filter((p) => fold(p.repair) === fold(repair.value));
    results.hidden = choices.length === 0;
    estimate.textContent = 'Selecciona un tipo de repuesto.';
    variants.innerHTML = choices.map((p, i) => `<label class="quote-variant">
      <input type="radio" name="quote-variant" value="${i}">
      <span>${esc(p.variant)}</span><strong>${money(p.price)}</strong>
    </label>`).join('');
  }
  function showRepairs() {
    options(repair, 'Selecciona la reparación', names(forModel(), 'repair'));
    showVariants();
  }
  function showModels() {
    options(model, 'Selecciona el modelo', names(forBrand(), 'model'));
    showRepairs();
  }
  variants.onchange = (event) => {
    const p = choices[Number(event.target.value)];
    if (!p) return;
    const details = [
      p.minutes > 0 && `${p.minutes} min estimados`,
      p.warranty_days > 0 && `${p.warranty_days} días de garantía`,
    ].filter(Boolean);
    estimate.innerHTML = `<strong class="quote-price">${money(p.price)}</strong>
      <p>${esc(p.repair)} · ${esc(p.variant)}</p>
      ${details.length ? `<p class="small muted">${details.join(' · ')}</p>` : ''}`;
  };
  brand.onchange = showModels;
  model.onchange = showRepairs;
  repair.onchange = showVariants;
  options(brand, 'Selecciona la marca', names(prices, 'brand'));
  showModels();
}

async function load() {
  try {
    const response = await fetch('/api/quotes/phones', { credentials: 'omit' });
    if (!response.ok) throw new Error();
    const { store, prices } = await response.json();
    showStore(store);
    render(prices);
  } catch {
    content.innerHTML = '<div class="card empty" role="alert"><p>No se pudieron cargar los precios.</p><button class="btn" id="quote-retry">Reintentar</button></div>';
    $('#quote-retry').onclick = (event) => {
      event.currentTarget.disabled = true;
      event.currentTarget.setAttribute('aria-busy', 'true');
      load();
    };
  }
}

load();
