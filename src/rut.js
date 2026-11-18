'use strict';

function cleanRut(value) {
  const compact = String(value ?? '').replace(/[.\s-]/g, '').toUpperCase();
  if (!/^\d{1,8}[\dK]$/.test(compact)) return '';
  return `${compact.slice(0, -1)}-${compact.at(-1)}`;
}

function isValidRut(value) {
  const rut = cleanRut(value);
  if (!rut) return false;
  const [body, verifier] = rut.split('-');
  let sum = 0;
  for (let offset = 0; offset < body.length; offset++) {
    sum += Number(body.at(-1 - offset)) * (2 + offset % 6);
  }
  return verifier === '0123456789K'[(11 - sum % 11) % 11];
}

function formatRut(value) {
  return cleanRut(value).replace(/\B(?=(\d{3})+-)/g, '.');
}

module.exports = { cleanRut, isValidRut, formatRut };
