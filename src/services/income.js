import { config } from '../config.js';
import { HttpError } from '../http-error.js';
import { realSales } from './sales-stats.js';
import { isRevenue } from './stats.js';
import { availableYears, nowInShop, readYears, yearRange } from './stats-period.js';
import { monthsBetween } from './money.js';

// Ingresos de un año (Ventas › Caja diaria): caja diaria y TPV juntos, por mes
// y por día. Usa las mismas ventas que Estadísticas, así que los totales cuadran.

const EMPTY = Object.freeze({ cents: 0, customers: 0 });
const countOf = (sale) => sale.count ?? 1;

function groupByDay(sales) {
  const byDay = new Map();
  for (const sale of sales) {
    const day = sale.at.slice(0, 10);
    const prev = byDay.get(day) ?? EMPTY;
    byDay.set(day, { cents: prev.cents + sale.cents, customers: prev.customers + countOf(sale) });
  }
  return byDay;
}

export async function yearIncome(pool, yearText, { now = new Date() } = {}) {
  const { day: today } = nowInShop(now);
  const selected = readYears(yearText ?? today.slice(0, 4), today);
  if (selected.length > 1) throw new HttpError(400, 'Elige un solo año.', 'INVALID_YEAR');
  const [year] = selected;
  const { from, to } = yearRange(year, today);
  const all = await realSales(pool, from, to);
  const byDay = groupByDay(all.filter(isRevenue));
  const statuses = new Map((await pool.query(
    "SELECT to_char(day, 'YYYY-MM-DD') AS day, status FROM sales_days WHERE day BETWEEN $1 AND $2", [from, to],
  )).rows.map((r) => [r.day, r.status]));

  const days = [...new Set([...byDay.keys(), ...statuses.keys()])].sort().reverse()
    .map((day) => ({ day, ...(byDay.get(day) ?? EMPTY), status: statuses.get(day) ?? 'abierto' }));
  const months = monthsBetween(`${from.slice(0, 7)}-01`, to).map((first) => {
    const month = first.slice(0, 7);
    const sold = days.filter((d) => d.day.startsWith(month) && byDay.has(d.day));
    return {
      month,
      cents: sold.reduce((t, d) => t + d.cents, 0),
      customers: sold.reduce((t, d) => t + d.customers, 0),
      days: sold.length,
    };
  });
  return {
    year,
    years: availableYears(today),
    from,
    to,
    businessStart: config.businessStart,
    totalCents: months.reduce((t, m) => t + m.cents, 0),
    customers: months.reduce((t, m) => t + m.customers, 0),
    vouchersCents: all.filter((s) => !isRevenue(s)).reduce((t, s) => t + s.cents, 0),
    months,
    days,
  };
}
