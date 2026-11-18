'use strict';

const clp = new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', useGrouping: 'always', minimumFractionDigits: 0, maximumFractionDigits: 0,
});
const formatClp = (amount) => clp.format(amount);
const isMonthPeriod = (period) => typeof period === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(period);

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

function payrollEmployerCost({ gross_salary, non_taxable = 0, contract_type }, rates) {
  const base_afp = Math.min(gross_salary, Math.round(rates.tope_imponible_uf * rates.uf_value));
  const base_cesantia = Math.min(gross_salary, Math.round(rates.tope_cesantia_uf * rates.uf_value));
  const cesantiaRate = contract_type === 'plazo_fijo' ? rates.cesantia_plazo_fijo : rates.cesantia_indefinido;
  const cesantia_empleador = Math.round(base_cesantia * cesantiaRate / 100);
  const sis = Math.round(base_afp * rates.sis / 100);
  const aporte_empleador = Math.round(base_afp * rates.aporte_empleador_pension / 100);
  const mutual = Math.round(base_afp * (rates.mutual_basica + rates.mutual_adicional) / 100);
  const total_aportes = cesantia_empleador + sis + aporte_empleador + mutual;
  return { base_afp, base_cesantia, cesantia_empleador, sis, aporte_empleador, mutual, total_aportes,
    employer_cost: gross_salary + non_taxable + total_aportes };
}

const REGIME_DEFAULTS = {
  '14D3': { ppm_rate: 0.25, idpc_rate: 12.5 },
  '14D8': { ppm_rate: 0.2, idpc_rate: 0 },
  '14A': { ppm_rate: 0, idpc_rate: 27 },
};
const DISCLAIMER = 'Estimación referencial. No reemplaza a tu contador ni al SII.';

module.exports = { formatClp, isMonthPeriod, splitGross, addIva, netPrice, payrollEmployerCost, REGIME_DEFAULTS, DISCLAIMER };
