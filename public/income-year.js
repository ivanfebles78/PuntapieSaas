import { api } from './api.js';
import { h } from './dom.js';
import { formatEuros, monthLabel } from './format.js';
import { showToast } from './toast.js';
import { syncYearPicker, yearPicker } from './years.js';

// Ventas › Caja diaria › Ingresos del año: total, meses y días del año elegido
// (caja diaria y TPV juntos, igual que en Estadísticas).

const WEEKDAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const count = new Intl.NumberFormat('es-ES', { useGrouping: 'always' });
const esDate = (iso) => iso.split('-').reverse().join('/');
const plural = (n, one, many) => `${count.format(n)} ${n === 1 ? one : many}`;

function totals(d) {
  const partial = d.from === d.businessStart ? ` · desde el ${esDate(d.from)}` : '';
  return h('div', { class: 'income-total' }, [
    h('span', { class: 'total-label', text: `Ingresos de ${d.year}${partial}` }),
    h('strong', { class: 'income-amount', text: formatEuros(d.totalCents) }),
    h('span', { class: 'field-hint', text: `${plural(d.customers, 'cliente', 'clientes')}${d.vouchersCents ? ` · aparte, ${formatEuros(d.vouchersCents)} en vales (no suman)` : ''}` }),
  ]);
}

function monthTiles(d, selected) {
  return h('ul', { class: 'caja-recent' }, d.months.map((m) => h('li', {}, h('button', {
    type: 'button', class: `caja-day${m.month === selected ? ' is-current' : ''}`, 'data-income-month': m.month, 'aria-pressed': String(m.month === selected),
  }, [
    h('span', { class: 'caja-day-date', text: monthLabel(m.month).split(' ')[0] }),
    h('span', { class: 'caja-day-total', text: formatEuros(m.cents) }),
    h('span', { class: 'income-days', text: plural(m.days, 'día', 'días') }),
  ]))));
}

function dayTiles(d, month) {
  const days = d.days.filter((x) => x.day.startsWith(month));
  return [
    h('h3', { class: 'caja-recent-title', text: `Días de ${monthLabel(month).toLowerCase()}` }),
    days.length ? h('ul', { class: 'caja-recent' }, days.map((x) => h('li', {}, h('button', {
      type: 'button', class: 'caja-day', 'data-open-day': x.day,
    }, [
      h('span', { class: 'caja-day-date', text: `${WEEKDAYS[new Date(`${x.day}T00:00:00Z`).getUTCDay()]} ${x.day.slice(8)}/${x.day.slice(5, 7)}` }),
      h('span', { class: 'caja-day-total', text: x.status === 'abierto' || x.cents ? formatEuros(x.cents) : 'Festivo' }),
    ])))) : h('p', { class: 'field-hint', text: 'Ningún día con ventas apuntadas.' }),
  ];
}

/**
 * Bloque con su propio estado. Los días llevan data-open-day: los abre la
 * pantalla de la caja. `refresh` vuelve a leer el año (tras guardar un día).
 */
export function incomeByYear() {
  const state = { year: null, month: null, data: null, request: 0 };
  const body = h('div', { 'aria-live': 'polite' });
  const node = h('section', { class: 'income-year' }, [
    h('div', { class: 'income-head' }, [h('h2', { class: 'caja-recent-title', text: 'Ingresos por año' }), yearPicker('Año de los ingresos')]),
    body,
  ]);

  function render() {
    const { data: d, month } = state;
    syncYearPicker(node, d.years, [d.year]);
    body.replaceChildren(totals(d), monthTiles(d, month), ...(month ? dayTiles(d, month) : []));
  }

  async function refresh() {
    state.request += 1;
    const { request } = state;
    const res = await api('GET', `/api/ventas/ingresos${state.year ? `?anio=${state.year}` : ''}`);
    if (request !== state.request) return; // ya se ha pedido otro año
    if (!res.ok) return void showToast(res.error, { tone: 'error' });
    state.data = res.data;
    render();
  }

  node.addEventListener('click', (e) => {
    const year = e.target.closest('[data-year]');
    const month = e.target.closest('[data-income-month]');
    if (year) {
      Object.assign(state, { year: Number(year.dataset.year), month: null });
      refresh();
    } else if (month) {
      state.month = state.month === month.dataset.incomeMonth ? null : month.dataset.incomeMonth;
      render();
      node.querySelector(`[data-income-month="${month.dataset.incomeMonth}"]`)?.focus();
    }
  });
  return { node, refresh };
}
