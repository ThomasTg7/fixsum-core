'use strict';

const clp = new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', useGrouping: 'always', minimumFractionDigits: 0, maximumFractionDigits: 0,
});
const formatClp = (amount) => clp.format(amount);

function splitGross(gross, ratePct) {
  gross = Math.round(gross);
  const net = Math.round(gross / (1 + ratePct / 100));
  return { net, iva: gross - net };
}

function addIva(net, ratePct) {
  const iva = Math.round(net * ratePct / 100);
  return { net, iva, total: net + iva };
}

function netPrice(grossPrice, taxable, ratePct) {
  return taxable ? splitGross(grossPrice, ratePct).net : Math.round(grossPrice);
}

const REGIME_DEFAULTS = {
  '14D3': { ppm_rate: 0.25, idpc_rate: 12.5 },
  '14D8': { ppm_rate: 0.2, idpc_rate: 0 },
  '14A': { ppm_rate: 0, idpc_rate: 27 },
};
const DISCLAIMER = 'Estimación referencial. No reemplaza a tu contador ni al SII.';

module.exports = { formatClp, splitGross, addIva, netPrice, REGIME_DEFAULTS, DISCLAIMER };
