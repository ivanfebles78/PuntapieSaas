// Cálculo puro de las estadísticas de ventas. Recibe ventas ya en hora local
// de la tienda («YYYY-MM-DDTHH:MM»), los gastos por mes y los objetivos; no
// sabe si los datos son reales o simulados.

import { SHIFTS, SHIFT_CUTOFF_HOUR } from './shop-hours.js';

export { SHIFT_CUTOFF_HOUR };
export const PAYMENT_METHODS = Object.freeze(['efectivo', 'tarjeta', 'bizum', 'bonos', 'vales']);
// Un vale sale de una devolución de algo ya vendido (y ya contado): se cuenta
// cuánto se cobra en vales, pero no suma a la facturación.
export const NON_REVENUE_METHODS = Object.freeze(['vales']);
export const isRevenue = (sale) => !NON_REVENUE_METHODS.includes(sale.method);
const DAILY_CHART_DAYS = 30;
const SUNDAY = 7; // weekday(): lunes = 1 … domingo = 7
const DAY_MS = 86400000;

/* ---------- Fechas como texto ---------- */

const toTime = (day) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day, n) => new Date(toTime(day) + n * DAY_MS).toISOString().slice(0, 10);
/** 1 = lunes … 7 = domingo */
export const weekday = (day) => ((new Date(toTime(day)).getUTCDay() + 6) % 7) + 1;
export const weekStart = (day) => addDays(day, 1 - weekday(day));
const monthOf = (day) => day.slice(0, 7);

export function daysBetween(from, to) {
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
}

/* ---------- Agregados ---------- */

function emptyBucket() {
  return { cents: 0, tickets: 0 };
}

// Una venta puede ser un ticket (TPV) o el total de un turno y método de la caja
// diaria: entonces `count` son sus clientes y `byShift` indica que no tiene hora real.
const countOf = (sale) => sale.count ?? 1;

function groupByDay(sales) {
  const byDay = new Map();
  for (const sale of sales) {
    const day = sale.at.slice(0, 10);
    const hour = Number(sale.at.slice(11, 13));
    const bucket = byDay.get(day) ?? { ...emptyBucket(), morning: 0, afternoon: 0 };
    bucket.cents += sale.cents;
    bucket.tickets += countOf(sale);
    if (hour < SHIFT_CUTOFF_HOUR) bucket.morning += sale.cents;
    else bucket.afternoon += sale.cents;
    byDay.set(day, bucket);
  }
  return byDay;
}

function sumBy(days, byDay, keyOf) {
  const groups = new Map();
  for (const day of days) {
    const key = keyOf(day);
    const bucket = groups.get(key) ?? emptyBucket();
    const sales = byDay.get(day);
    if (sales) {
      bucket.cents += sales.cents;
      bucket.tickets += sales.tickets;
    }
    groups.set(key, bucket);
  }
  return groups;
}

function weekdayAverages(days, byDay) {
  const rows = Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, totalCents: 0, days: 0 }));
  for (const day of days) {
    const sales = byDay.get(day);
    if (!sales) continue; // sin ventas = cerrado o festivo: no cuenta en la media
    const row = rows[weekday(day) - 1];
    row.totalCents += sales.cents;
    row.days += 1;
  }
  const result = rows.map((r) => ({ weekday: r.weekday, days: r.days, avgCents: r.days ? Math.round(r.totalCents / r.days) : 0 }));
  // El domingo solo se abre en campañas concretas: va aparte y no compite por mejor/peor día.
  const open = result.filter((r) => r.days > 0 && r.weekday !== SUNDAY);
  const best = open.reduce((a, b) => (b.avgCents > (a?.avgCents ?? -1) ? b : a), null);
  const worst = open.reduce((a, b) => (b.avgCents < (a?.avgCents ?? Infinity) ? b : a), null);
  return { rows: result, best: best?.weekday ?? null, worst: worst?.weekday ?? null };
}

/** Reparto por método. `share` es sobre la facturación (sin vales); los vales van aparte. */
function paymentMethods(sales) {
  const total = sales.filter(isRevenue).reduce((t, s) => t + s.cents, 0);
  return PAYMENT_METHODS.map((id) => {
    const list = sales.filter((s) => s.method === id);
    const cents = list.reduce((t, s) => t + s.cents, 0);
    const revenue = !NON_REVENUE_METHODS.includes(id);
    return { id, cents, count: list.reduce((t, s) => t + countOf(s), 0), revenue, share: revenue && total ? cents / total : 0 };
  });
}

function shifts(sales, byDay) {
  const result = {
    manana: { ...emptyBucket(), daysWon: 0, start: SHIFTS.manana.start, end: SHIFTS.manana.end },
    tarde: { ...emptyBucket(), daysWon: 0, start: SHIFTS.tarde.start, end: SHIFTS.tarde.end },
    cutoffHour: SHIFT_CUTOFF_HOUR,
  };
  for (const sale of sales) {
    const target = Number(sale.at.slice(11, 13)) < SHIFT_CUTOFF_HOUR ? result.manana : result.tarde;
    target.cents += sale.cents;
    target.tickets += countOf(sale);
  }
  for (const day of byDay.values()) {
    if (day.morning > day.afternoon) result.manana.daysWon += 1;
    else if (day.afternoon > day.morning) result.tarde.daysWon += 1;
  }
  return result;
}

/** Franjas horarias: solo con tickets que tienen hora (TPV), no con totales de la caja diaria. */
function hours(allSales, openDays) {
  const sales = allSales.filter((s) => !s.byShift);
  const byHour = new Map();
  for (const sale of sales) {
    const hour = Number(sale.at.slice(11, 13));
    const bucket = byHour.get(hour) ?? emptyBucket();
    bucket.cents += sale.cents;
    bucket.tickets += 1;
    byHour.set(hour, bucket);
  }
  const fromDailyTotals = allSales.length > sales.length;
  if (byHour.size === 0) return { rows: [], best: null, worst: null, fromDailyTotals };
  const first = Math.min(...byHour.keys());
  const last = Math.max(...byHour.keys());
  const rows = [];
  for (let hour = first; hour <= last; hour += 1) {
    const b = byHour.get(hour) ?? emptyBucket();
    rows.push({ hour, cents: b.cents, tickets: b.tickets, avgPerDayCents: openDays ? Math.round(b.cents / openDays) : 0 });
  }
  const withSales = rows.filter((r) => r.cents > 0);
  const best = withSales.reduce((a, b) => (b.cents > a.cents ? b : a), withSales[0]);
  const worst = withSales.reduce((a, b) => (b.cents < a.cents ? b : a), withSales[0]);
  return { rows, best: best?.hour ?? null, worst: worst?.hour ?? null, fromDailyTotals };
}

/* ---------- Objetivos ---------- */

/**
 * Objetivos de un mes («YYYY-MM»): los suyos propios (`byMonth`) o, si no
 * tiene, los generales. Cada mes guarda su diario, semanal y mensual.
 */
export function targetsForMonth(targets, month) {
  const custom = targets.byMonth?.[month];
  if (custom?.monthlyCents) return { dailyCents: custom.dailyCents, weeklyCents: custom.weeklyCents, monthlyCents: custom.monthlyCents };
  return { dailyCents: targets.dailyCents, weeklyCents: targets.weeklyCents, monthlyCents: targets.monthlyCents };
}

/**
 * Un año: ventas (sin vales) desde `from` (1 de enero o el día en que
 * la tienda pasó a ser nuestra) hasta `today` (el
 * 31/12 si el año ya está cerrado), frente a su objetivo anual (la suma
 * de los objetivos mensuales de sus meses) y a lo que tocaría llevar hoy
 * (meses ya cerrados enteros + la parte del mes en curso).
 */
export function yearProgress({ sales, targets, from, today }) {
  const year = today.slice(0, 4);
  const firstMonth = Number(from.slice(5, 7));
  const thisMonth = Number(today.slice(5, 7));
  let targetCents = 0;
  let expectedCents = 0;
  for (let m = firstMonth; m <= 12; m += 1) {
    const month = `${year}-${String(m).padStart(2, '0')}`;
    const monthTarget = targetsForMonth(targets, month).monthlyCents;
    targetCents += monthTarget;
    if (m < thisMonth) expectedCents += monthTarget;
    if (m === thisMonth) {
      const daysInMonth = new Date(Date.UTC(Number(year), m, 0)).getUTCDate();
      expectedCents += Math.round((monthTarget * Number(today.slice(8, 10))) / daysInMonth);
    }
  }
  const cents = sales.filter((s) => isRevenue(s) && s.at.slice(0, 10) >= from && s.at.slice(0, 10) <= today).reduce((t, s) => t + s.cents, 0);
  return { year: Number(year), from, cents, targetCents, expectedCents };
}

/** Solo cuentan los periodos ya cerrados (antes de hoy) y con la tienda abierta. */
function goals({ days, byDay, today, targets }) {
  const closedDays = days.filter((d) => d < today && byDay.has(d));
  const of = (month) => targetsForMonth(targets, month);
  const dayGoal = { met: closedDays.filter((d) => byDay.get(d).cents >= of(monthOf(d)).dailyCents).length, total: closedDays.length };

  // Solo semanas enteras: la que parte el cambio de año no cuenta si se ve un único año.
  const counted = new Set(days);
  const weeks = sumBy(days.filter((d) => weekStart(d) < weekStart(today)), byDay, weekStart);
  const fullWeeks = [...weeks.entries()].filter(([start]) => counted.has(start) && counted.has(addDays(start, 6)));
  const weekGoal = { met: fullWeeks.filter(([start, b]) => b.cents >= of(monthOf(start)).weeklyCents).length, total: fullWeeks.length };

  const months = sumBy(days.filter((d) => monthOf(d) < monthOf(today)), byDay, monthOf);
  const fullMonths = [...months.entries()].filter(([month]) => counted.has(`${month}-01`));
  const monthGoal = { met: fullMonths.filter(([month, b]) => b.cents >= of(month).monthlyCents).length, total: fullMonths.length };

  return { days: dayGoal, weeks: weekGoal, months: monthGoal };
}

/* ---------- Entrada principal ---------- */

/**
 * @param {object} input
 * @param {{at: string, cents: number, method: string}[]} input.sales  ventas en hora local
 * @param {Record<string, number>} input.expensesByMonth  «YYYY-MM» → céntimos
 * @param {{dailyCents: number, weeklyCents: number, monthlyCents: number}} input.targets
 * @param {string[]} [input.days]  días que cuentan, en orden (uno o varios años); por defecto, de `from` a hoy
 * @param {string} [input.from]  primer día del periodo, si no se pasa `days`
 * @param {string} input.today  hoy
 * @param {object[]} [input.currentSales]  ventas del año en curso, para «Hoy», «Esta semana» y «Este mes»
 */
export function computeStats({ sales: allSales, expensesByMonth = {}, targets, from, today, days = daysBetween(from, today), currentSales = allSales }) {
  const sales = allSales.filter(isRevenue);
  const vouchers = allSales.filter((s) => !isRevenue(s));
  const byDay = groupByDay(sales);
  const openDays = [...byDay.keys()].length;
  const nowByDay = groupByDay(currentSales.filter(isRevenue));
  const sum = (list, from = nowByDay) => list.reduce((t, d) => t + (from.get(d)?.cents ?? 0), 0);

  // El año nuevo empieza de cero: la semana no arrastra los días de diciembre.
  const newYear = `${today.slice(0, 4)}-01-01`;
  const thisWeek = daysBetween([weekStart(today), newYear].sort().at(-1), today);
  const thisMonth = daysBetween(`${monthOf(today)}-01`, today);
  const totalCents = sum(days, byDay);
  const tickets = sales.reduce((t, s) => t + countOf(s), 0);

  // Una semana usa los objetivos del mes en que empieza.
  const of = (month) => targetsForMonth(targets, month);
  const weekly = [...sumBy(days, byDay, weekStart).entries()].map(([start, b]) => ({ weekStart: start, ...b, targetCents: of(monthOf(start)).weeklyCents }));
  const monthly = [...sumBy(days, byDay, monthOf).entries()].map(([month, b]) => {
    const expensesCents = expensesByMonth[month] ?? 0;
    return {
      month,
      salesCents: b.cents,
      tickets: b.tickets,
      expensesCents,
      profitCents: b.cents - expensesCents,
      targetCents: of(month).monthlyCents,
      targetMet: b.cents >= of(month).monthlyCents,
      complete: month < monthOf(today),
    };
  });

  return {
    period: { from: days[0], to: days.at(-1) },
    targets,
    // Los del mes en curso (los generales, o los de ese mes si tiene los suyos).
    currentTargets: of(monthOf(today)),
    kpis: {
      today: { cents: nowByDay.get(today)?.cents ?? 0, targetCents: of(monthOf(today)).dailyCents },
      week: { cents: sum(thisWeek), targetCents: of(monthOf(weekStart(today))).weeklyCents },
      month: { cents: sum(thisMonth), targetCents: of(monthOf(today)).monthlyCents },
      total: { cents: totalCents, tickets, openDays, avgTicketCents: tickets ? Math.round(totalCents / tickets) : 0 },
      vouchers: { cents: vouchers.reduce((t, s) => t + s.cents, 0), count: vouchers.reduce((t, s) => t + countOf(s), 0) },
    },
    goals: goals({ days, byDay, today, targets }),
    daily: days.slice(-DAILY_CHART_DAYS).map((day) => ({
      day, cents: byDay.get(day)?.cents ?? 0, tickets: byDay.get(day)?.tickets ?? 0, targetCents: of(monthOf(day)).dailyCents,
    })),
    weekly,
    monthly,
    weekdays: weekdayAverages(days, byDay),
    methods: paymentMethods(allSales),
    shifts: shifts(sales, byDay),
    hours: hours(sales, openDays),
  };
}
