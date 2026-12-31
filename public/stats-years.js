import { lineChart } from './charts.js';
import { h } from './dom.js';
import { formatEuros } from './format.js';

// Estadísticas con varios años: cada uno por separado y mes contra mes.

const MONTHS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sept', 'Oct', 'Nov', 'Dic'];
const MAX_LINES = 5; // colores disponibles en los gráficos
const count = new Intl.NumberFormat('es-ES', { useGrouping: 'always' });
const pct = new Intl.NumberFormat('es-ES', { style: 'percent', maximumFractionDigits: 0 });
const signed = (cents) => `${cents >= 0 ? '+' : '−'}${formatEuros(Math.abs(cents))}`;
const esDate = (iso) => iso.split('-').reverse().join('/');

/** Aviso bajo el año cuando no es un año completo (el primero o el que está en curso). */
function partialNote(y) {
  if (!y.from.endsWith('-01-01')) return `desde el ${esDate(y.from)}`;
  return y.closed ? null : 'en curso';
}

function yearsTable(years) {
  return h('div', { class: 'history-scroll' }, h('table', { class: 'history' }, [
    h('thead', {}, h('tr', {}, ['Año', 'Ventas', 'Clientes', 'Gastos', 'Beneficio', 'Objetivo del año'].map((t) => h('th', { scope: 'col', text: t })))),
    h('tbody', {}, years.map((y) => {
      const note = partialNote(y);
      return h('tr', {}, [
        h('th', { scope: 'row' }, [h('span', { text: String(y.year) }), note ? h('small', { class: 'year-note', text: ` · ${note}` }) : null]),
        h('td', { class: 'num', text: formatEuros(y.cents) }),
        h('td', { class: 'num', text: count.format(y.tickets) }),
        h('td', { class: 'num', text: formatEuros(y.expensesCents) }),
        h('td', { class: `num ${y.profitCents >= 0 ? 'is-good' : 'is-bad'}`, text: signed(y.profitCents) }),
        h('td', { class: 'num', text: `${pct.format(y.targetCents ? y.cents / y.targetCents : 0)} de ${formatEuros(y.targetCents)}` }),
      ]);
    })),
  ]));
}

/** Ventas de cada mes de un año (enero a diciembre); null si ese mes no cuenta. */
function salesByMonth(year, monthly) {
  const byMonth = new Map(monthly.map((m) => [m.month, m.salesCents]));
  return MONTHS.map((_, i) => byMonth.get(`${year}-${String(i + 1).padStart(2, '0')}`) ?? null);
}

/** Tabla y gráfico comparando los años elegidos. `draw` ajusta el gráfico al ancho. */
export function yearsBlock(yearTotals, monthly, { format }) {
  const shown = yearTotals.slice(-MAX_LINES).map((y, i) => ({ year: y.year, slot: i + 1, values: salesByMonth(y.year, monthly) }));
  const chart = h('div', { class: 'chart-box' });
  const legend = h('ul', { class: 'chart-legend' }, shown.map((s) => h('li', {}, [
    h('span', { class: `legend-swatch series-${s.slot} is-line`, 'aria-hidden': 'true' }), h('span', { text: String(s.year) }),
  ])));
  const draw = () => lineChart(chart, {
    title: 'Ventas de cada mes, año contra año',
    format,
    series: shown.map((s) => ({ name: String(s.year), slot: s.slot, values: s.values })),
    labels: MONTHS,
    tooltips: MONTHS.map((m, i) => [m, ...shown.map((s) => `${s.year}: ${s.values[i] === null ? 'sin datos' : formatEuros(s.values[i])}`)]),
  });
  return { node: h('div', {}, [yearsTable(yearTotals), legend, chart]), draw };
}
