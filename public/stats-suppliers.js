import { h } from './dom.js';
import { formatEuros } from './format.js';

// Gasto por proveedor: ranking con el desglose mes a mes, el total y su peso.

const SHORT_MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];
const monthShort = (month) => `${SHORT_MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(2, 4)}`;
const pct = new Intl.NumberFormat('es-ES', { style: 'percent', maximumFractionDigits: 1 });
const SORTS = Object.freeze([['desc', 'Más gasto'], ['asc', 'Menos gasto'], ['name', 'A–Z']]);

const SORTERS = Object.freeze({
  desc: (a, b) => b.totalCents - a.totalCents,
  asc: (a, b) => a.totalCents - b.totalCents,
  name: (a, b) => a.name.localeCompare(b.name, 'es'),
});

function tile(label, value, detail, extra = '') {
  return h('div', { class: `sup-tile ${extra}` }, [
    h('span', { class: 'kpi-label', text: label }),
    h('strong', { class: 'sup-tile-value', text: value }),
    detail ? h('span', { class: 'sup-tile-detail', text: detail }) : null,
  ]);
}

function summary({ rows, totalCents }) {
  const top = rows[0];
  const bottom = rows.at(-1);
  const share = (r) => `${formatEuros(r.totalCents)} · ${pct.format(r.share)} del total`;
  return h('div', { class: 'sup-summary' }, [
    tile('Más gasto', top.name, share(top), 'is-top'),
    rows.length > 1 ? tile('Menos gasto', bottom.name, share(bottom), 'is-bottom') : null,
    tile('Total a proveedores', formatEuros(totalCents), `${rows.length} ${rows.length === 1 ? 'proveedor' : 'proveedores'}`),
    tile('Los 3 primeros', pct.format(rows.slice(0, 3).reduce((t, r) => t + r.share, 0)), 'del gasto total'),
  ]);
}

/** Barra del peso relativo (CSSOM: la CSP no permite style=""). */
function shareBar(fraction) {
  const bar = h('span', { class: 'sup-bar', 'aria-hidden': 'true' });
  bar.style.setProperty('--w', `${Math.round(fraction * 1000) / 10}%`);
  return bar;
}

function table(data, sort) {
  const { months, monthTotals, totalCents } = data;
  // Puesto y etiquetas según el ranking por gasto, ordene como ordene la tabla.
  const rank = new Map(data.rows.map((r, i) => [r.name, i + 1]));
  const last = data.rows.length;
  const rows = [...data.rows].sort(SORTERS[sort]);
  const maxShare = Math.max(...data.rows.map((r) => r.share));
  const cell = (cents) => h('td', { class: `num${cents ? '' : ' is-zero'}`, text: cents ? formatEuros(cents) : '—' });
  return h('div', { class: 'history-scroll' }, h('table', { class: 'history sup-table' }, [
    h('thead', {}, h('tr', {}, [
      h('th', { scope: 'col', class: 'sup-name-col', text: 'Proveedor' }),
      ...months.map((m) => h('th', { scope: 'col', text: monthShort(m) })),
      h('th', { scope: 'col', text: '%' }),
      h('th', { scope: 'col', class: 'sup-total-col', text: 'Total' }),
    ])),
    h('tbody', {}, rows.map((r) => {
      const pos = rank.get(r.name);
      const tone = last > 1 && pos === 1 ? 'is-top' : last > 1 && pos === last ? 'is-bottom' : '';
      return h('tr', { class: tone }, [
        h('th', { scope: 'row', class: 'sup-name-col' }, h('div', { class: 'sup-name' }, [
          h('span', { class: 'sup-rank', text: String(pos) }),
          h('span', { class: 'sup-who' }, [
            h('strong', { text: r.name }),
            h('small', { text: `${r.invoices} ${r.invoices === 1 ? 'factura' : 'facturas'} · ${r.activeMonths} ${r.activeMonths === 1 ? 'mes' : 'meses'}` }),
            shareBar(maxShare ? r.share / maxShare : 0),
          ]),
        ])),
        ...r.months.map(cell),
        h('td', { class: 'num sup-share', text: pct.format(r.share) }),
        h('td', { class: 'num sup-total-col', text: formatEuros(r.totalCents) }),
      ]);
    })),
    h('tfoot', {}, h('tr', {}, [
      h('th', { scope: 'row', class: 'sup-name-col', text: 'Total' }),
      ...monthTotals.map(cell),
      h('td', { class: 'num', text: '100 %' }),
      h('td', { class: 'num sup-total-col', text: formatEuros(totalCents) }),
    ])),
  ]));
}

/** Bloque completo; el orden de la tabla se cambia sin recargar los datos. */
export function supplierSpendBlock(data) {
  if (!data?.rows?.length) {
    return h('p', { class: 'sup-empty', text: 'No hay facturas de proveedor con vencimiento en este periodo.' });
  }
  let sort = 'desc';
  const holder = h('div', {}, table(data, sort));
  const buttons = SORTS.map(([id, label]) => h('button', { type: 'button', 'aria-pressed': String(id === sort), text: label, 'data-sup-sort': id }));
  const bar = h('div', { class: 'segmented sup-sort', role: 'group', 'aria-label': 'Ordenar proveedores' }, buttons);
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-sup-sort]');
    if (!b || b.dataset.supSort === sort) return;
    sort = b.dataset.supSort;
    buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    holder.replaceChildren(table(data, sort));
  });
  return h('div', { class: 'sup-block' }, [summary(data), bar, holder]);
}
