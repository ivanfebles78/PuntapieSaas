import { barChart } from './charts.js';
import { openDialog } from './dialogs.js';
import { h } from './dom.js';
import { formatEuros } from './format.js';

// Gasto por proveedor: ranking con el desglose mes a mes, el total y su peso.
// Se puede ver en tabla o en barras y elegir qué proveedores entran (p. ej.
// solo los de calzado); la elección se recuerda en este navegador.

const SHORT_MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];
const monthShort = (month) => `${SHORT_MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(2, 4)}`;
const pct = new Intl.NumberFormat('es-ES', { style: 'percent', maximumFractionDigits: 1 });
const euros0 = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, useGrouping: 'always' });
const count = new Intl.NumberFormat('es-ES', { useGrouping: 'always' });
// Eje: hasta 9.999 € en euros exactos; desde 10.000 €, en miles («25 k»).
const axisEuros = (cents) => (cents >= 1000000 ? `${count.format(Math.round(cents / 10000) / 10).replace(',0', '')} k` : count.format(Math.round(cents / 100)));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const SORTS = Object.freeze([['desc', 'Más gasto'], ['asc', 'Menos gasto'], ['name', 'A–Z']]);
const MODES = Object.freeze([['tabla', 'Tabla'], ['barras', 'Barras']]);
const SORTERS = Object.freeze({
  desc: (a, b) => b.totalCents - a.totalCents,
  asc: (a, b) => a.totalCents - b.totalCents,
  name: (a, b) => a.name.localeCompare(b.name, 'es'),
});

/* ---------- Preferencias (solo comodidad: si no hay almacenamiento, vale la memoria) ---------- */

const STORE_KEY = 'puntapie.stats.proveedores';
const memory = { hidden: [], mode: 'tabla', sort: 'desc' };

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
    if (saved && Array.isArray(saved.hidden)) Object.assign(memory, saved);
  } catch { /* sin almacenamiento: se usa lo de memoria */ }
  return { hidden: new Set(memory.hidden), mode: memory.mode === 'barras' ? 'barras' : 'tabla', sort: SORTERS[memory.sort] ? memory.sort : 'desc' };
}

function savePrefs(prefs) {
  Object.assign(memory, { hidden: [...prefs.hidden], mode: prefs.mode, sort: prefs.sort });
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(memory));
  } catch { /* no se puede guardar: dura hasta recargar */ }
}

const keyOf = (name) => name.toLocaleLowerCase('es');

/** Los proveedores elegidos, con totales y pesos recalculados sobre ellos. */
function selection(data, hidden) {
  const chosen = data.rows.filter((r) => !hidden.has(keyOf(r.name)));
  const totalCents = chosen.reduce((t, r) => t + r.totalCents, 0);
  const rows = chosen
    .map((r) => ({ ...r, share: totalCents ? r.totalCents / totalCents : 0 }))
    .sort(SORTERS.desc);
  return {
    months: data.months,
    rows,
    totalCents,
    monthTotals: data.months.map((_, i) => rows.reduce((t, r) => t + r.months[i], 0)),
  };
}

/* ---------- Resumen ---------- */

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
    tile('Total a proveedores', formatEuros(totalCents), plural(rows.length, 'proveedor', 'proveedores')),
    rows.length > 3 ? tile('Los 3 primeros', pct.format(rows.slice(0, 3).reduce((t, r) => t + r.share, 0)), 'del gasto total') : null,
  ]);
}

/* ---------- Tabla ---------- */

/** Barra del peso relativo (CSSOM: la CSP no permite style=""). */
function shareBar(fraction, extra = '') {
  const bar = h('span', { class: `sup-bar ${extra}`, 'aria-hidden': 'true' });
  bar.style.setProperty('--w', `${Math.round(fraction * 1000) / 10}%`);
  return bar;
}

/** Puesto en el ranking y tono (1.º naranja, último verde), ordene como ordene la vista. */
function ranking(sel) {
  const rank = new Map(sel.rows.map((r, i) => [r.name, i + 1]));
  const last = sel.rows.length;
  const tone = (name) => (last > 1 && rank.get(name) === 1 ? 'is-top' : last > 1 && rank.get(name) === last ? 'is-bottom' : '');
  return { rank, tone };
}

function table(sel, sort) {
  const { months, monthTotals, totalCents } = sel;
  const { rank, tone } = ranking(sel);
  const maxShare = Math.max(...sel.rows.map((r) => r.share));
  const cell = (cents) => h('td', { class: `num${cents ? '' : ' is-zero'}`, text: cents ? formatEuros(cents) : '—' });
  return h('div', { class: 'history-scroll' }, h('table', { class: 'history sup-table' }, [
    h('thead', {}, h('tr', {}, [
      h('th', { scope: 'col', class: 'sup-name-col', text: 'Proveedor' }),
      ...months.map((m) => h('th', { scope: 'col', text: monthShort(m) })),
      h('th', { scope: 'col', text: '%' }),
      h('th', { scope: 'col', class: 'sup-total-col', text: 'Total' }),
    ])),
    h('tbody', {}, [...sel.rows].sort(SORTERS[sort]).map((r) => h('tr', { class: tone(r.name) }, [
      h('th', { scope: 'row', class: 'sup-name-col' }, h('div', { class: 'sup-name' }, [
        h('span', { class: 'sup-rank', text: String(rank.get(r.name)) }),
        h('span', { class: 'sup-who' }, [
          h('strong', { text: r.name }),
          h('small', { text: `${plural(r.invoices, 'factura', 'facturas')} · ${plural(r.activeMonths, 'mes', 'meses')}` }),
          shareBar(maxShare ? r.share / maxShare : 0),
        ]),
      ])),
      ...r.months.map(cell),
      h('td', { class: 'num sup-share', text: pct.format(r.share) }),
      h('td', { class: 'num sup-total-col', text: formatEuros(r.totalCents) }),
    ]))),
    h('tfoot', {}, h('tr', {}, [
      h('th', { scope: 'row', class: 'sup-name-col', text: 'Total' }),
      ...monthTotals.map(cell),
      h('td', { class: 'num', text: '100 %' }),
      h('td', { class: 'num sup-total-col', text: formatEuros(totalCents) }),
    ])),
  ]));
}

/* ---------- Barras ---------- */

/** Ranking en barras horizontales y, debajo, el total de cada mes (se dibuja al ancho disponible). */
function bars(sel, sort) {
  const { rank, tone } = ranking(sel);
  const max = Math.max(...sel.rows.map((r) => r.totalCents));
  const monthly = h('div', { class: 'chart-box sup-monthly' });
  const node = h('div', { class: 'sup-bars' }, [
    h('ol', { class: 'sup-hbars' }, [...sel.rows].sort(SORTERS[sort]).map((r) => h('li', { class: tone(r.name) }, [
      h('span', { class: 'sup-rank', text: String(rank.get(r.name)) }),
      h('span', { class: 'sup-hbar-name', text: r.name }),
      h('span', { class: 'sup-hbar-track' }, shareBar(max ? r.totalCents / max : 0, 'is-big')),
      h('span', { class: 'sup-hbar-value' }, [h('strong', { text: formatEuros(r.totalCents) }), h('small', { text: pct.format(r.share) })]),
    ]))),
    h('h3', { class: 'sup-subtitle', text: 'Total de cada mes (proveedores marcados)' }),
    monthly,
  ]);
  const draw = () => {
    if (!monthly.isConnected) return;
    barChart(monthly, {
      title: 'Gasto en proveedores por mes',
      format: axisEuros,
      height: 220,
      bars: sel.months.map((m, i) => {
        const top = sel.rows.filter((r) => r.months[i]).sort((a, b) => b.months[i] - a.months[i]).slice(0, 3);
        return {
          label: monthShort(m),
          value: sel.monthTotals[i],
          tooltip: [monthShort(m), formatEuros(sel.monthTotals[i]), ...top.map((r) => `${r.name}: ${euros0.format(r.months[i] / 100)}`)],
        };
      }),
    });
  };
  return { node, draw };
}

/* ---------- Elegir proveedores ---------- */

async function chooseSuppliers(data, hidden) {
  const boxes = data.rows.map((r) => h('input', { type: 'checkbox', name: 'prov', value: keyOf(r.name), checked: !hidden.has(keyOf(r.name)) }));
  const setAll = (value) => boxes.forEach((b) => { b.checked = value; });
  const all = h('button', { type: 'button', class: 'btn-text', text: 'Marcar todos' });
  const none = h('button', { type: 'button', class: 'btn-text', text: 'Quitar todos' });
  all.addEventListener('click', () => setAll(true));
  none.addEventListener('click', () => setAll(false));
  const result = await openDialog({
    eyebrow: 'Gasto por proveedor',
    title: 'Proveedores que se muestran',
    lead: 'Marca los que quieras ver (por ejemplo, solo los de calzado). Los totales y porcentajes se calculan sobre los marcados.',
    allowReadOnly: true,
    submitLabel: 'Aplicar',
    content: [
      h('div', { class: 'sup-pick-actions' }, [all, none]),
      h('ul', { class: 'sup-pick' }, data.rows.map((r, i) => h('li', {}, h('label', {}, [
        boxes[i],
        h('span', { class: 'sup-pick-name', text: r.name }),
        h('span', { class: 'sup-pick-total', text: formatEuros(r.totalCents) }),
      ])))),
    ],
    onSubmit: () => {
      if (!boxes.some((b) => b.checked)) return { error: 'Marca al menos un proveedor.' };
      return { hidden: boxes.filter((b) => !b.checked).map((b) => b.value) };
    },
  });
  if (!result?.hidden) return null;
  // Se conservan los ocultos que no salen en este periodo.
  const visible = new Set(boxes.map((b) => b.value));
  return new Set([...[...hidden].filter((k) => !visible.has(k)), ...result.hidden]);
}

/* ---------- Bloque ---------- */

function segmented(label, options, current, attr) {
  return h('div', { class: 'segmented sup-seg', role: 'group', 'aria-label': label },
    options.map(([id, text]) => h('button', { type: 'button', 'aria-pressed': String(id === current), [attr]: id, text })));
}

/**
 * Bloque completo. Devuelve el nodo y `draw` para (re)dibujar el gráfico de
 * barras al ancho disponible (al montarlo y al cambiar el tamaño).
 */
export function supplierSpendBlock(data) {
  if (!data?.rows?.length) {
    return { node: h('p', { class: 'sup-empty', text: 'No hay facturas de proveedor con vencimiento en este periodo.' }), draw() {} };
  }
  const prefs = loadPrefs();
  const content = h('div', { class: 'sup-content' });
  const picker = h('button', { type: 'button', class: 'sup-picker', 'data-sup-pick': '' });
  const controls = h('div', { class: 'sup-controls' }, [
    segmented('Ver como', MODES, prefs.mode, 'data-sup-mode'),
    segmented('Ordenar proveedores', SORTS, prefs.sort, 'data-sup-sort'),
    picker,
  ]);
  let drawChart = () => {};

  const paint = () => {
    const sel = selection(data, prefs.hidden);
    const shown = sel.rows.length;
    picker.textContent = shown === data.rows.length ? `Proveedores: todos (${shown})` : `Proveedores: ${shown} de ${data.rows.length}`;
    picker.classList.toggle('is-filtered', shown !== data.rows.length);
    controls.querySelectorAll('[data-sup-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.supMode === prefs.mode)));
    controls.querySelectorAll('[data-sup-sort]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.supSort === prefs.sort)));
    if (!shown) {
      drawChart = () => {};
      content.replaceChildren(h('p', { class: 'sup-empty', text: 'No hay ningún proveedor marcado con gasto en este periodo.' }));
      return;
    }
    if (prefs.mode === 'barras') {
      const view = bars(sel, prefs.sort);
      drawChart = view.draw;
      content.replaceChildren(summary(sel), view.node);
      drawChart();
    } else {
      drawChart = () => {};
      content.replaceChildren(summary(sel), table(sel, prefs.sort));
    }
  };

  controls.addEventListener('click', async (e) => {
    const mode = e.target.closest('[data-sup-mode]')?.dataset.supMode;
    const sort = e.target.closest('[data-sup-sort]')?.dataset.supSort;
    if (mode && mode !== prefs.mode) prefs.mode = mode;
    else if (sort && sort !== prefs.sort) prefs.sort = sort;
    else if (e.target.closest('[data-sup-pick]')) {
      const hidden = await chooseSuppliers(data, prefs.hidden);
      if (!hidden) return;
      prefs.hidden = hidden;
    } else return;
    savePrefs(prefs);
    paint();
  });

  paint();
  return { node: h('div', { class: 'sup-block' }, [controls, content]), draw: () => drawChart() };
}
