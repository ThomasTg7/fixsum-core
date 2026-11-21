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
    values = { regime, ppm_bracket, reduced_idpc: typeof reduced_idpc === 'boolean' ? reduced_idpc : null,
      ppm_rate: ppm_rate == null ? null : rate(ppm_rate, 'el PPM'), idpc_rate: idpc_rate == null ? null : rate(idpc_rate, 'el IDPC') };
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
function incomeParameters(period) {
  const year = period.slice(0, 4);
  const p = read(year);
  if (!p) return { regime: null, ppm_rate: null, idpc_rate: null };
  const high = p.ppm_bracket === 'sobre_50000';
  const relief = period >= '2025-08' && period <= '2027-12';
  let ppm = null;
  if (p.regime === '14D3' && p.ppm_bracket) ppm = (high ? 0.5 : 0.25) / (relief ? 2 : 1);
  if (p.regime === '14D8' && p.ppm_bracket) ppm = high ? 0.5 : 0.2;
  let idpc = p.regime === '14A' ? 27 : p.regime === '14D8' ? 0 : 25;
  if (p.regime === '14D3' && year >= '2025' && year <= '2028') {
    idpc = p.reduced_idpc === null ? null : p.reduced_idpc ? (year === '2028' ? 15 : 12.5) : 25;
  }
  return { ...p, ppm_rate: p.ppm_rate ?? ppm, idpc_rate: p.regime === '14D8' ? 0 : p.idpc_rate ?? idpc };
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

module.exports = { read, save, honorarioRate, rate, incomeParameters, payrollParameters };
