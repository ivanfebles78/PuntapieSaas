import { api } from './api.js';
import { openDialog } from './dialogs.js';
import { h, stagger } from './dom.js';
import { icon } from './icons.js';

// Piezas de vacaciones que comparten Admin › Usuarios (gestión completa) y
// Admin › Vacaciones (solo consulta, la pantalla del Asesor).

/** «2026-08-03» → «03/08/2026». */
export function formatDate(iso) {
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

export const plural = (n, one, many) => `${n} ${Math.abs(n) === 1 ? one : many}`;

export function vacationBadge(member) {
  if (member.onVacationUntil) {
    return h('span', { class: 'status status-sun', text: `De vacaciones hasta el ${formatDate(member.onVacationUntil)}` });
  }
  if (member.nextVacation) {
    return h('span', { class: 'status status-soft', text: `Vacaciones desde el ${formatDate(member.nextVacation)}` });
  }
  return null;
}

/** Un periodo; con `removable` lleva el botón de borrar. */
export function vacationItem(vacation, { removable = true } = {}) {
  return h('li', { class: 'vac', 'data-vacation': String(vacation.id) }, [
    h('span', { class: 'vac-icon' }, icon('sun', 'ico ico-sm')),
    h('span', { class: 'vac-text' }, [
      h('span', { class: 'vac-range', text: `${formatDate(vacation.start)} → ${formatDate(vacation.end)}` }),
      h('span', { class: 'vac-meta', text: [`${vacation.days} ${vacation.days === 1 ? 'día' : 'días'}`, vacation.note].filter(Boolean).join(' · ') }),
    ]),
    removable
      ? h('button', { class: 'act act-danger', type: 'button', 'data-remove-vacation': String(vacation.id), 'aria-label': 'Borrar periodo', title: 'Borrar periodo' },
        [icon('close', 'ico ico-sm'), h('span', { class: 'act-label', text: 'Borrar' })])
      : null,
  ]);
}

function entitledDetail(summary) {
  if (!summary.contractStart) return 'Sin fecha de contrato: año completo';
  if (!summary.prorated) return 'Año completo';
  if (summary.entitled === 0) return `Su contrato empieza el ${formatDate(summary.contractStart)}`;
  return `Proporcional desde el ${formatDate(summary.contractStart)}`;
}

/** Saldo del año: corresponden, disfrutados, programados y lo que queda. */
export function renderSummary(container, summary) {
  const tile = (label, value, detail, extra = '') => h('div', { class: `vac-stat ${extra}` }, [
    h('span', { class: 'vac-stat-num', text: String(value) }),
    h('span', { class: 'vac-stat-label', text: label }),
    detail ? h('span', { class: 'vac-stat-detail', text: detail }) : null,
  ]);
  const left = summary.remaining;
  container.replaceChildren(
    h('p', { class: 'vac-heading', text: `Saldo ${summary.year} · días naturales` }),
    h('div', { class: 'vac-stats' }, [
      tile('Corresponden', summary.entitled, entitledDetail(summary)),
      tile('Disfrutados', summary.taken, 'Hasta hoy'),
      tile('Programados', summary.planned, 'A partir de mañana'),
      tile(left < 0 ? 'Se ha pasado' : 'Quedan', Math.abs(left),
        left < 0 ? plural(-left, 'día de más', 'días de más') : `Hasta el 31/12/${summary.year}`,
        left < 0 ? 'vac-stat-over' : 'vac-stat-left'),
    ]),
  );
}

export function renderPeriods(listEl, periods, options) {
  listEl.replaceChildren(...(periods.length
    ? periods.map((p) => vacationItem(p, options))
    : [h('li', { class: 'vac-empty', text: 'Todavía no tiene vacaciones registradas.' })]));
}

/* ---------- Admin › Vacaciones (solo consulta) ---------- */

function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || '·';
}

async function showVacations(member) {
  const summary = h('section', { class: 'vac-summary', 'aria-live': 'polite' });
  const list = h('ul', { class: 'vac-list', 'aria-live': 'polite' }, h('li', { class: 'vac-empty', text: 'Cargando…' }));
  const dialog = openDialog({
    eyebrow: 'Vacaciones',
    title: `Vacaciones de ${member.name}`,
    lead: '30 días naturales al año, con el primero y el último de cada periodo incluidos.',
    content: h('div', { class: 'vac-panel' }, [summary, h('p', { class: 'vac-heading', text: 'Periodos' }), list]),
    submitLabel: 'Cerrar',
    cancelLabel: null,
    allowReadOnly: true,
    onSubmit: async () => true,
  });
  const res = await api('GET', `/api/admin/users/${member.id}/vacations`);
  if (!res.ok) {
    list.replaceChildren(h('li', { class: 'vac-empty', text: res.error }));
  } else {
    renderSummary(summary, res.data.summary);
    renderPeriods(list, res.data.periods, { removable: false });
  }
  await dialog;
}

function memberRow(member, index) {
  const row = h('li', { class: `member member-${member.status} member-vac`, 'data-id': String(member.id) }, [
    h('span', { class: `avatar avatar-${member.role}`, 'aria-hidden': 'true', text: initials(member.name) }),
    h('span', { class: 'member-id' }, [h('span', { class: 'member-name' }, h('span', { text: member.name }))]),
    h('span', { class: 'member-status' }, [vacationBadge(member) ?? h('span', { class: 'status status-soft', text: 'Sin vacaciones a la vista' })]),
    h('span', { class: 'member-actions' }, h('button', {
      class: 'act', type: 'button', 'data-view-vacations': String(member.id), title: 'Ver vacaciones', 'aria-label': `Ver vacaciones de ${member.name}`,
    }, [icon('sun', 'ico ico-sm'), h('span', { class: 'act-label', text: 'Ver vacaciones' })])),
  ]);
  row.style.setProperty('--i', String(index));
  return row;
}

/** Pinta Admin › Vacaciones: el equipo y, por persona, su saldo y periodos. */
export function renderVacationsView({ main, backHref }) {
  const list = h('ul', { class: 'member-list', 'aria-label': 'Equipo', 'aria-live': 'polite' },
    h('li', { class: 'member-empty' }, h('p', { text: 'Cargando el equipo…' })));
  const root = h('div', { class: 'users' }, [
    h('header', { class: 'module-head tone-admin users-head' }, [
      stagger(h('a', { class: 'back', href: backHref, 'data-nav': '' }, [
        h('span', { class: 'bubble bubble-ghost' }, icon('arrowLeft', 'ico ico-sm')),
        h('span', { text: 'Admin' }),
      ]), 0),
      h('div', {}, [
        stagger(h('p', { class: 'eyebrow-pill', text: 'Admin · Equipo' }), 1),
        stagger(h('h1', { class: 'module-title', tabindex: '-1', text: 'Vacaciones' }), 1),
        stagger(h('p', { class: 'module-summary', text: 'Saldo del año y periodos de cada persona. Solo consulta.' }), 2),
      ]),
    ]),
    stagger(h('section', { class: 'bezel users-panel' }, h('div', { class: 'bezel-core users-core' }, list)), 3),
  ]);
  let members = [];
  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-view-vacations]');
    const member = button && members.find((m) => m.id === Number(button.dataset.viewVacations));
    if (member) showVacations(member);
  });
  main.replaceChildren(root);
  document.title = 'Vacaciones · Puntapié';

  api('GET', '/api/admin/users').then((res) => {
    if (!res.ok) return void list.replaceChildren(h('li', { class: 'member-empty' }, h('p', { text: res.error })));
    members = res.data.filter((m) => m.status !== 'baja');
    list.replaceChildren(...(members.length
      ? members.map(memberRow)
      : [h('li', { class: 'member-empty' }, h('p', { text: 'Todavía no hay nadie en el equipo.' }))]));
    return undefined;
  });
  return root.querySelector('h1');
}
