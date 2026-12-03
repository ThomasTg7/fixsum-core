const { get, run, tx } = require('./db');
const { isMonthPeriod } = require('./chile');
const { AppError, audit } = require('./services');

const HONORARIOS = [10.75, 11.5, 12.25, 13, 13.75, 14.5, 15.25, 16, 17];
const pensionSteps = [3.5, 4.25, 5, 5.7, 6.4, 7.1, 7.8, 8.5];
const percentage = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
const rate = (v, label) => {
  if (!percentage(v)) throw new AppError(`Ingresa ${label} entre 0 y 100%`);
  return v;
};

function honorarioRate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const year = Number(date.slice(0, 4));
  return year >= 2028 ? 17 : HONORARIOS[year - 2020] ?? null;
}
function read(period) {
  const row = get('SELECT * FROM fiscal_parameters WHERE period = ?', period);
  return row ? { ...JSON.parse(row.payload), source: row.source, user_id: row.user_id, updated_at: row.updated_at } : null;
}
function save(period, data, actor) {
  const source = String(data.source ?? '').trim().slice(0, 600);
  if (!source) throw new AppError('Indica la fuente o el respaldo de los parámetros');
  let values;
  if (/^[1-9]\d{3}$/.test(period)) {
    const { regime, ppm_bracket = '', reduced_idpc, ppm_rate, idpc_rate } = data;
    if (!['14D3', '14D8', '14A'].includes(regime)) throw new AppError('Selecciona el régimen tributario');
    if (!['', 'inicio', 'hasta_50000', 'sobre_50000'].includes(ppm_bracket)) throw new AppError('Selecciona el tramo de ingresos');
    // reduced_idpc is kept only so older records read the same; the legal rate no longer depends on it.
    values = { regime, ppm_bracket, reduced_idpc: typeof reduced_idpc === 'boolean' ? reduced_idpc : null,
      ppm_rate: ppm_rate == null ? null : rate(ppm_rate, 'el PPM'), idpc_rate: idpc_rate == null ? null : rate(idpc_rate, 'el IDPC') };
    const factors = ppmFactors(data.ppm_factors) ?? read(period)?.ppm_factors;
    if (factors) values.ppm_factors = factors;
  } else if (isMonthPeriod(period)) {
    const { uf_value, tope_imponible_uf, tope_cesantia_uf, mutual_adicional = 0, sis, aporte_empleador_pension } = data;
    values = { uf_value, tope_imponible_uf, tope_cesantia_uf, mutual_adicional: rate(mutual_adicional, 'la tasa adicional de mutual') };
    if ([uf_value, tope_imponible_uf, tope_cesantia_uf].some((v) => !Number.isFinite(v) || v <= 0)) throw new AppError('Ingresa la UF y los dos topes vigentes');
    if (sis != null) values.sis = rate(sis, 'el SIS');
    if (aporte_empleador_pension != null) {
      values.aporte_empleador_pension = rate(aporte_empleador_pension, 'el aporte previsional');
      if (period >= '2026-08' && values.aporte_empleador_pension < 2.5) throw new AppError('El aporte registrado debe incluir el componente de SIS y CEV');
    }
  } else throw new AppError('Ingresa un año o mes válido');
  return tx(() => {
    const previous = read(period);
    run(`INSERT INTO fiscal_parameters (period, payload, source, user_id) VALUES (?,?,?,?)
      ON CONFLICT(period) DO UPDATE SET payload=excluded.payload, source=excluded.source, user_id=excluded.user_id, updated_at=CURRENT_TIMESTAMP`,
      period, JSON.stringify(values), source, actor.id);
    audit(actor.name, 'fiscal.parameters', { period, previous, next: read(period) });
    return read(period);
  });
}
// Statutory first-category rate by commercial year. Ley 21.755 lowered Pro Pyme General to 12,5% for 2025–2027 and
// 15% for 2028; Circular 53 of 2025 treats its contribution milestone as met, so the rate does not depend on a choice.
// Ley 21.850 lowers the general regime to 25,5% (2027), 24% (2028) and 23% (from 2029), and Pro Pyme General to 23% from 2029.
function legalIdpcRate(regime, year) {
  const y = Number(year);
  if (regime === '14D8') return 0;
  if (regime === '14A') return y <= 2026 ? 27 : y === 2027 ? 25.5 : y === 2028 ? 24 : 23;
  if (regime === '14D3') return y < 2025 ? 25 : y <= 2027 ? 12.5 : y === 2028 ? 15 : 23;
  return null;
}
// Pro Pyme PPM by month. Ley 21.755 halves 14 D N°3 PPM for income from August 2025 to December 2027;
// Ley 21.850 lowers its base rate from 0,25% to 0,23% from January 2029.
function legalPpmRate(regime, bracket, period) {
  if (!bracket) return null;
  const high = bracket === 'sobre_50000';
  if (regime === '14D8') return high ? 0.5 : 0.2;
  if (regime !== '14D3') return null;
  const base = high ? 0.5 : period >= '2029-01' ? 0.23 : 0.25;
  return period >= '2025-08' && period <= '2027-12' ? base / 2 : base;
}
function incomeParameters(period) {
  const year = period.slice(0, 4);
  const p = read(year);
  if (!p) return { regime: null, ppm_rate: null, idpc_rate: null };
  return { ...p, ppm_rate: p.ppm_rate ?? legalPpmRate(p.regime, p.ppm_bracket, period),
    idpc_rate: p.regime === '14D8' ? 0 : p.idpc_rate ?? legalIdpcRate(p.regime, year) };
}
// SII publishes, for each year, the factor that updates a PPM paid in each month up to December (LIR art. 95).
// A payment made in December or later needs no update.
function ppmFactor(year, paidOn) {
  const month = paidOn.slice(0, 7);
  if (month >= `${year}-12`) return 1;
  if (month < `${year}-01`) return null;
  return read(year)?.ppm_factors?.[month.slice(5)] ?? null;
}
function ppmFactors(value) {
  if (value == null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new AppError('Ingresa los factores de actualización por mes');
  const out = {};
  for (const [month, factor] of Object.entries(value)) {
    if (!/^(0[1-9]|1[01])$/.test(month)) throw new AppError('Los factores de actualización van de enero a noviembre');
    if (factor == null || factor === '') continue;
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0.5 || factor > 2) throw new AppError('Ingresa cada factor como 1,036 o similar');
    out[month] = factor;
  }
  return out;
}
function payrollParameters(period) {
  const p = read(period);
  if (!p) throw new AppError('Configura y respalda la UF y los topes de este mes en Configuración → Tributario');
  const year = Number(period.slice(0, 4));
  const startsIn = year - Number(period.slice(5) < '08');
  const reform = startsIn >= 2026;
  const fund = reform ? 2.5 : 0;
  const pension = reform ? pensionSteps[Math.min(startsIn - 2026, pensionSteps.length - 1)] : startsIn === 2025 ? 1 : 0;
  const sis = reform ? 0 : p.sis ?? (period >= '2026-04' ? 1.62 : null);
  if (sis === null) throw new AppError('Registra la tasa SIS vigente para este mes');
  return { ...p, cesantia_indefinido: 2.4, cesantia_plazo_fijo: 3, mutual_basica: 0.93,
    aporte_empleador_pension: p.aporte_empleador_pension ?? pension, sis, fapp_sis_cev_pct: fund };
}

module.exports = { read, save, honorarioRate, rate, incomeParameters, payrollParameters, legalIdpcRate, legalPpmRate, ppmFactor };
