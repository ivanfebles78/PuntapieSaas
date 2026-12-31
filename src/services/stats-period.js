import { config } from '../config.js';
import { HttpError } from '../http-error.js';

// Qué días entran en una consulta: los últimos N meses o uno o varios años.
// Cada año va por separado (contabilidad de 2026, de 2027…): del 1 de enero,
// o del día en que la tienda pasó a ser nuestra, al 31 de diciembre o a hoy.

const SHOP_TIME_ZONE = 'Atlantic/Canary';
const YEAR_PATTERN = /^20\d{2}$/;
export const PERIODS = Object.freeze({ '3m': 3, '6m': 6, '12m': 12, anio: null });

/** Fecha y hora actuales en la tienda: { day: 'YYYY-MM-DD', time: 'HH:MM' }. */
export function nowInShop(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: SHOP_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** Primer día del periodo: N meses naturales hasta el actual, o el año en curso. */
export function periodStart(period, today) {
  if (!Object.hasOwn(PERIODS, period)) throw new HttpError(400, 'Periodo no válido (3m, 6m, 12m o anio).', 'INVALID_PERIOD');
  const [year, month] = today.split('-').map(Number);
  if (PERIODS[period] === null) return `${year}-01-01`;
  const start = new Date(Date.UTC(year, month - PERIODS[period], 1));
  return start.toISOString().slice(0, 10);
}

/** El día dado o, si es anterior, el día en que la tienda pasó a ser nuestra. */
export function notBeforeStart(day, businessStart = config.businessStart) {
  return businessStart && day < businessStart ? businessStart : day;
}

/**
 * Primer día que cuenta: el del periodo o, si es anterior, el día en que la
 * tienda pasó a ser nuestra (lo de antes era del dueño anterior).
 */
export function statsStart(period, today, businessStart = config.businessStart) {
  return notBeforeStart(periodStart(period, today), businessStart);
}

/** Años que se pueden elegir: desde el primero de la tienda hasta el actual. */
export function availableYears(today, businessStart = config.businessStart) {
  const last = Number(today.slice(0, 4));
  const first = businessStart ? Math.min(last, Number(businessStart.slice(0, 4))) : last;
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

/** «2027,2026» → [2026, 2027]. Solo años que existan en la tienda. */
export function readYears(value, today, businessStart = config.businessStart) {
  const available = availableYears(today, businessStart);
  const parts = String(value ?? '').split(',');
  if (parts.some((p) => !YEAR_PATTERN.test(p) || !available.includes(Number(p)))) {
    throw new HttpError(400, `Año no válido (${available.join(', ')}).`, 'INVALID_YEAR');
  }
  return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}

/** Primer y último día que cuentan de un año. */
export function yearRange(year, today, businessStart = config.businessStart) {
  const end = `${year}-12-31`;
  return { from: notBeforeStart(`${year}-01-01`, businessStart), to: end < today ? end : today };
}

/**
 * Tramos de días de la consulta. `years` («2026,2027») manda sobre `period`;
 * «anio» es el año en curso. En los periodos por meses, `years` es null.
 */
export function resolvePeriod({ period = 'anio', years }, today, businessStart = config.businessStart) {
  const from = statsStart(period, today, businessStart);
  if (years === undefined && PERIODS[period] !== null) return { years: null, ranges: [{ from, to: today }] };
  const selected = readYears(years ?? today.slice(0, 4), today, businessStart);
  return { years: selected, ranges: selected.map((y) => yearRange(y, today, businessStart)) };
}
