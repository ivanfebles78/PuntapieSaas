import { config } from '../config.js';
import { HttpError } from '../http-error.js';
import { listExpenses } from './expenses.js';
import { readCents } from './money.js';
import { availableYears, notBeforeStart, nowInShop, periodStart, resolvePeriod, statsStart, yearRange } from './stats-period.js';
import { computeStats, daysBetween, weekStart, yearProgress } from './stats.js';
import { simulateExpenses, simulateSales, simulateSupplierItems } from './stats-sim.js';
import { computeSupplierSpend } from './supplier-spend.js';
import { allSchedules } from './schedules.js';
import { buildStaffing, computeStaffStats, simulatedSchedules } from './staff-stats.js';

export { nowInShop, periodStart, statsStart };

const SHOP_TIME_ZONE = 'Atlantic/Canary';
const TARGETS_KEY = 'sales_targets';
// Objetivos propios de algunos meses: { 'YYYY-MM': { dailyCents, weeklyCents, monthlyCents } }.
const MONTH_TARGETS_KEY = 'sales_targets_by_month';
const MONTH_PATTERN = /^20\d{2}-(0[1-9]|1[0-2])$/;
export const DEFAULT_TARGETS = Object.freeze({ dailyCents: 50000, weeklyCents: 300000, monthlyCents: 1200000 });

/* ---------- Objetivos ---------- */

// Un mes de objetivo son 24 días de tienda y una semana, 6 (500 €/día = 3.000 €/semana = 12.000 €/mes).
export const DAYS_PER_MONTH = 24;
export const DAYS_PER_WEEK = 6;

/** Guardado antiguo (solo el mensual, en céntimos) → los tres objetivos del mes. */
function monthEntry(value) {
  if (typeof value === 'number') {
    return { dailyCents: Math.round(value / DAYS_PER_MONTH), weeklyCents: Math.round((value * DAYS_PER_WEEK) / DAYS_PER_MONTH), monthlyCents: value };
  }
  return value;
}

/** Objetivos generales y, en `byMonth`, los de los meses que tienen los suyos. */
export async function getTargets(pool) {
  const rows = (await pool.query('SELECT key, value FROM settings WHERE key = ANY($1)', [[TARGETS_KEY, MONTH_TARGETS_KEY]])).rows;
  const value = (key) => rows.find((r) => r.key === key)?.value ?? {};
  const { dailyCents, weeklyCents, monthlyCents } = { ...DEFAULT_TARGETS, ...value(TARGETS_KEY) };
  const byMonth = Object.fromEntries(Object.entries(value(MONTH_TARGETS_KEY)).map(([month, v]) => [month, monthEntry(v)]));
  return { dailyCents, weeklyCents, monthlyCents, byMonth };
}

export function readTargetMonth(value) {
  const month = String(value ?? '');
  if (!MONTH_PATTERN.test(month)) throw new HttpError(400, 'El mes no es válido (AAAA-MM).', 'INVALID_MONTH');
  return month;
}

/**
 * Pone (o, con `targets` null, quita) los objetivos propios de un mes.
 * Los demás meses no se tocan. Devuelve { before, after } de ese mes.
 */
export async function saveMonthTargets(pool, month, targets, userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = (await client.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [MONTH_TARGETS_KEY])).rows[0]?.value ?? {};
    const next = Object.fromEntries(Object.entries(current).filter(([m]) => m !== month));
    if (targets) next[month] = { dailyCents: targets.dailyCents, weeklyCents: targets.weeklyCents, monthlyCents: targets.monthlyCents };
    await client.query(
      `INSERT INTO settings (key, value, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [MONTH_TARGETS_KEY, JSON.stringify(next), userId],
    );
    await client.query('COMMIT');
    return { before: current[month] ? monthEntry(current[month]) : null, after: next[month] ?? null };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function readTargets(body) {
  const targets = {
    dailyCents: readCents(body?.daily, 'El objetivo diario'),
    weeklyCents: readCents(body?.weekly, 'El objetivo semanal'),
    monthlyCents: readCents(body?.monthly, 'El objetivo mensual'),
  };
  if (Object.values(targets).some((v) => v <= 0)) {
    throw new HttpError(400, 'Los objetivos deben ser mayores que 0.', 'INVALID_TARGET');
  }
  return targets;
}

export async function saveTargets(pool, targets, userId) {
  await pool.query(
    `INSERT INTO settings (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [TARGETS_KEY, JSON.stringify({ dailyCents: targets.dailyCents, weeklyCents: targets.weeklyCents, monthlyCents: targets.monthlyCents }), userId],
  );
  return targets;
}

/* ---------- Datos reales ---------- */

/** Ventas (TPV y caja diaria) entre dos días, en hora de la tienda. */
export async function realSales(pool, from, to) {
  const result = await pool.query(
    `SELECT to_char(sold_at AT TIME ZONE $3, 'YYYY-MM-DD"T"HH24:MI') AS at, total_cents, payment_method
       FROM sales
      WHERE sold_at >= ($1::date)::timestamp AT TIME ZONE $3
        AND sold_at < (($2::date + 1))::timestamp AT TIME ZONE $3
      ORDER BY sold_at`,
    [from, to, SHOP_TIME_ZONE],
  );
  const tickets = result.rows.map((r) => ({ at: r.at, cents: r.total_cents, method: r.payment_method }));
  // Caja diaria: cada turno y método es una «venta» con sus clientes, a una
  // hora representativa del turno (no hay hora real hasta que esté el TPV).
  const daily = await pool.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, shift, method, amount_cents, customers
       FROM daily_sales WHERE day BETWEEN $1 AND $2 ORDER BY day, shift, method`,
    [from, to],
  );
  const totals = daily.rows.map((r) => ({
    at: `${r.day}T${r.shift === 'manana' ? '11:00' : '18:00'}`,
    cents: r.amount_cents,
    method: r.method,
    count: r.customers,
    byShift: true,
  }));
  return [...tickets, ...totals].sort((a, b) => a.at.localeCompare(b.at));
}

/** Gastos del periodo por mes y las filas sueltas (para el gasto por proveedor). */
async function rangeExpenses(pool, from, to) {
  const { items } = await listExpenses(pool, from.slice(0, 7) + '-01', to.slice(0, 7) + '-01', { maxMonths: 240 });
  // Los gastos con fecha anterior al inicio (p. ej. del dueño anterior) no cuentan.
  const counted = items.filter((item) => !item.date || item.date >= from);
  const byMonth = {};
  for (const item of counted) byMonth[item.month] = (byMonth[item.month] ?? 0) + item.amountCents;
  return { byMonth, items: counted };
}

/** Gastos de todos los tramos juntos (nunca comparten mes: cada tramo es un año). */
async function realExpenses(pool, ranges) {
  const parts = [];
  for (const { from, to } of ranges) parts.push(await rangeExpenses(pool, from, to));
  return { byMonth: Object.assign({}, ...parts.map((p) => p.byMonth)), items: parts.flatMap((p) => p.items) };
}

/** Ventas de todos los tramos. Un año ya cerrado se simula entero, no hasta la hora actual. */
async function loadSales(pool, ranges, { today, time, simulate }) {
  const parts = [];
  for (const { from, to } of ranges) {
    parts.push(simulate ? simulateSales(from, to, to === today ? time : undefined) : await realSales(pool, from, to));
  }
  return parts.flat();
}

/** Cada año elegido por separado: ventas, gastos, beneficio y objetivo. */
function yearTotals({ years, monthly, sales, targets, today }) {
  return years.map((year) => {
    const { from, to } = yearRange(year, today);
    const months = monthly.filter((m) => m.month.startsWith(String(year)));
    const sum = (key) => months.reduce((t, m) => t + m[key], 0);
    return {
      ...yearProgress({ sales, targets, from, today: to }),
      closed: to < today && to.endsWith('-12-31'),
      expensesCents: sum('expensesCents'),
      profitCents: sum('profitCents'),
      tickets: sum('tickets'),
    };
  });
}

/**
 * Estadísticas del periodo o de los años elegidos. Con `simulate`, ventas y gastos se generan al
 * vuelo (los objetivos sí son los reales); sin él, salen de la base de datos.
 */
export async function salesStats(pool, { period = 'anio', years, simulate = false, now = new Date() } = {}) {
  const { day: today, time } = nowInShop(now);
  const { years: selectedYears, ranges } = resolvePeriod({ period, years }, today);
  const targets = await getTargets(pool);
  const when = { today, time, simulate };
  const sales = await loadSales(pool, ranges, when);
  const months = ranges.flatMap(({ from, to }) => monthsList(from, to));
  const expenses = simulate
    ? { byMonth: simulateExpenses(months), items: simulateSupplierItems(months) }
    : await realExpenses(pool, ranges);
  // Hoy, esta semana (puede empezar en diciembre) y el año en curso, sea cual sea el periodo.
  const yearFrom = statsStart('anio', today);
  const currentFrom = [yearFrom, notBeforeStart(weekStart(today))].sort()[0];
  const currentSales = await loadSales(pool, [{ from: currentFrom, to: today }], when);
  const stats = computeStats({
    sales, currentSales, targets, today, expensesByMonth: expenses.byMonth, days: ranges.flatMap(({ from, to }) => daysBetween(from, to)),
  });
  const totals = selectedYears ? yearTotals({ years: selectedYears, monthly: stats.monthly, sales, targets, today }) : [];
  const thisYear = { ...yearProgress({ sales: currentSales, targets, from: yearFrom, today }), closed: false };
  return {
    simulated: simulate,
    selectedYears,
    years: availableYears(today),
    includesToday: ranges.at(-1).to === today,
    businessStart: config.businessStart,
    hasRealSales: simulate ? null : sales.length > 0,
    ...stats,
    // Con un solo año, su objetivo; con varios se comparan en yearTotals.
    year: !selectedYears ? thisYear : totals.length === 1 ? totals[0] : null,
    yearTotals: totals,
    suppliers: computeSupplierSpend(expenses.items, months),
  };
}

function monthsList(from, to) {
  const months = [];
  const [y, m] = from.split('-').map(Number);
  for (let i = 0; ; i += 1) {
    const month = new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7);
    if (month > to.slice(0, 7)) return months;
    months.push(month);
  }
}

/** Datos de turnos para saber quién estaba en cada turno del periodo. */
async function loadStaffing(pool, from, simulate) {
  const users = await pool.query(
    `SELECT id, name, is_active, to_char(contract_start, 'YYYY-MM-DD') AS contract_start,
            to_char(deactivated_at AT TIME ZONE $1, 'YYYY-MM-DD') AS left_on
       FROM users
      -- Solo quien vende en tienda: Iván (administra) queda fuera.
      WHERE is_seller AND (password_hash IS NOT NULL OR is_active)
      ORDER BY lower(name), id`,
    [SHOP_TIME_ZONE],
  );
  const members = users.rows.map((u) => ({ id: u.id, name: u.name, active: u.is_active, contractStart: u.contract_start, leftOn: u.left_on }));
  let schedules = await allSchedules(pool);
  const simulatedTeam = simulate && schedules.length === 0;
  // Sin turnos definidos, la simulación inventa unos para el equipo activo.
  if (simulatedTeam) schedules = simulatedSchedules(members.filter((m) => m.active), from);
  const scheduled = new Set(schedules.map((s) => s.userId));
  const vacations = (await pool.query(
    "SELECT user_id, to_char(start_date, 'YYYY-MM-DD') AS s, to_char(end_date, 'YYYY-MM-DD') AS e FROM vacations",
  )).rows.map((v) => ({ userId: v.user_id, start: v.s, end: v.e }));
  const freeShifts = (await pool.query(
    "SELECT user_id, to_char(day, 'YYYY-MM-DD') AS day, shift FROM free_shifts",
  )).rows.map((f) => ({ userId: f.user_id, day: f.day, shift: f.shift }));
  const openings = (await pool.query(
    `SELECT to_char(o.day, 'YYYY-MM-DD') AS day, o.shift, array_agg(s.user_id) AS staff
       FROM special_openings o JOIN special_opening_staff s ON s.opening_id = o.id GROUP BY o.id`,
  )).rows.map((o) => ({ day: o.day, shift: o.shift, staff: o.staff }));
  openings.forEach((o) => o.staff.forEach((id) => scheduled.add(id)));
  // Solo entra en la comparación quien tiene (o tuvo) turnos.
  const team = members.filter((m) => scheduled.has(m.id));
  return { team, simulatedTeam, staffing: buildStaffing({ members: team, schedules, vacations, freeShifts, openings }) };
}

/** Ventas por empleado según los turnos en los que estaba. */
export async function staffStats(pool, { period = 'anio', years, simulate = false, now = new Date() } = {}) {
  const { day: today, time } = nowInShop(now);
  const { years: selectedYears, ranges } = resolvePeriod({ period, years }, today);
  const sales = await loadSales(pool, ranges, { today, time, simulate });
  const { team, simulatedTeam, staffing } = await loadStaffing(pool, ranges[0].from, simulate);
  return {
    simulated: simulate,
    simulatedTeam,
    selectedYears,
    years: availableYears(today),
    from: ranges[0].from,
    to: ranges.at(-1).to,
    hasRealSales: simulate ? null : sales.length > 0,
    hasSchedules: team.length > 0,
    ...computeStaffStats({ sales, members: team.map(({ id, name, active }) => ({ id, name, active })), staffing }),
  };
}

/** Todo lo necesario para exportar las ventas del periodo (reales o simuladas). */
export async function salesExportData(pool, { period = 'anio', years, simulate = false, now = new Date() } = {}) {
  const { day: today, time } = nowInShop(now);
  const { ranges } = resolvePeriod({ period, years }, today);
  const sales = await loadSales(pool, ranges, { today, time, simulate });
  const { team, staffing } = await loadStaffing(pool, ranges[0].from, simulate);
  const staff = computeStaffStats({ sales, members: team.map(({ id, name, active }) => ({ id, name, active })), staffing });
  return { sales, team, staffing, staff, targets: await getTargets(pool), simulated: simulate, ranges };
}
