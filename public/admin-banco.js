import { api } from './api.js';
import { openDialog } from './dialogs.js';
import { h, stagger } from './dom.js';
import { icon } from './icons.js';
import { showToast } from './toast.js';

// Admin › Banco: conexión de solo lectura con la cuenta de BBVA (PSD2 a través
// de Enable Banking). Desde aquí se conecta, se renueva el permiso y se
// desconecta. El banco vuelve a esta misma pantalla con ?code=…&state=….

const BASE_PATH = '/app/admin/banco';
const VUELTA = Object.freeze(['code', 'state', 'error', 'error_description']);
const fecha = new Intl.DateTimeFormat('es-ES', { timeZone: 'Atlantic/Canary', day: '2-digit', month: '2-digit', year: 'numeric' });
const fechaEs = (iso) => (iso ? fecha.format(new Date(iso)) : '—');
const dias = (n) => `${n} ${n === 1 ? 'día' : 'días'}`;

const state = { estado: null, els: null, ocupado: false };

function header(backHref) {
  return h('header', { class: 'module-head tone-admin users-head' }, [
    stagger(h('a', { class: 'back', href: backHref, 'data-nav': '' }, [
      h('span', { class: 'bubble bubble-ghost' }, icon('arrowLeft', 'ico ico-sm')),
      h('span', { text: 'Admin' }),
    ]), 0),
    h('div', { class: 'users-title-row' }, h('div', {}, [
      stagger(h('p', { class: 'eyebrow-pill', text: 'Admin · PSD2' }), 1),
      stagger(h('h1', { class: 'module-title', tabindex: '-1', text: 'Banco' }), 1),
      stagger(h('p', {
        class: 'module-summary',
        text: 'Conexión de solo lectura con la cuenta de la empresa: la app ve los movimientos para cuadrarlos con los pagos pendientes. No puede mover dinero.',
      }), 2),
    ])),
  ]);
}

function boton(accion, texto, nombreIcono, extra = '') {
  return h('button', {
    class: `btn-chip${extra}`, type: 'button', 'data-banco': accion, disabled: state.ocupado, 'aria-busy': state.ocupado ? 'true' : null,
  }, [icon(nombreIcono, 'ico ico-sm'), h('span', { text: texto })]);
}

/** Pasos para dar de alta la app en Enable Banking (lo hace el Administrador una vez). */
function sinConfigurar(e) {
  const copiar = h('button', { class: 'btn-text', type: 'button', 'data-copiar': e.redirect_url, text: 'Copiar' });
  return h('section', { class: 'stat-card bank-card' }, [
    h('p', { class: 'bank-state is-off', text: 'Falta configurar Enable Banking' }),
    h('ol', { class: 'bank-steps' }, [
      h('li', { text: 'Date de alta en enablebanking.com y crea una aplicación de producción.' }),
      h('li', {}, [
        h('span', { text: 'Como dirección de vuelta (redirect URL) pon: ' }),
        h('code', { class: 'bank-url', text: e.redirect_url }), ' ', copiar,
      ]),
      h('li', { text: `En su panel, «Activate by linking accounts»: entra en ${e.banco} como empresa y confirma en la app del banco.` }),
      h('li', { text: 'En Railway añade ENABLE_BANKING_APP_ID (el id de la aplicación) y ENABLE_BANKING_PRIVATE_KEY (su clave privada).' }),
    ]),
  ]);
}

function sinConexion(e) {
  return h('section', { class: 'stat-card bank-card' }, [
    h('div', {}, [
      h('p', { class: 'bank-state is-off', text: 'Sin conectar' }),
      h('p', { class: 'bank-note', text: `Al pulsar irás a la web de ${e.banco}: entra con la clave de la empresa y confirma en el móvil. Después vuelves aquí solo.` }),
    ]),
    boton('conectar', `Conectar ${e.banco}`, 'key'),
  ]);
}

function conectado(e) {
  const c = e.conexion;
  const tono = c.estado === 'caducada' ? 'is-bad' : c.aviso ? 'is-warn' : 'is-ok';
  const titulo = c.estado === 'caducada'
    ? 'Permiso caducado: hay que renovarlo'
    : c.aviso ? `Conectado · el permiso caduca en ${dias(c.dias_restantes)}` : 'Conectado';
  return h('section', { class: `stat-card bank-card ${tono}` }, [
    h('div', {}, [
      h('p', { class: `bank-state ${tono}`, text: titulo }),
      h('p', { class: 'bank-note', text: `Permiso hasta el ${fechaEs(c.valido_hasta)}${c.estado === 'caducada' ? '' : ` (quedan ${dias(c.dias_restantes)})`}. `
        + `Conectado por ${c.conectada_por ?? '—'} el ${fechaEs(c.desde)}.` }),
      h('ul', { class: 'bank-accounts' }, c.cuentas.length
        ? c.cuentas.map((cuenta) => h('li', {}, [icon('wallet', 'ico ico-xs'), h('span', { text: [cuenta.nombre, cuenta.iban, cuenta.moneda].filter(Boolean).join(' · ') })]))
        : [h('li', { text: 'El banco no ha devuelto ninguna cuenta.' })]),
    ]),
    h('div', { class: 'bank-actions' }, [
      boton('conectar', c.aviso ? 'Renovar permiso' : 'Volver a autorizar', 'repeat', c.aviso ? '' : ' btn-chip-ghost'),
      h('button', { class: 'btn-text bank-off', type: 'button', 'data-banco': 'desconectar', disabled: state.ocupado, text: 'Desconectar' }),
    ]),
  ]);
}

function pintar() {
  const e = state.estado;
  let tarjeta;
  if (!e) tarjeta = h('section', { class: 'stat-card bank-card' }, h('p', { class: 'bank-note', text: 'Cargando…' }));
  else if (!e.configurado) tarjeta = sinConfigurar(e);
  else if (!e.conexion) tarjeta = sinConexion(e);
  else tarjeta = conectado(e);
  state.els.body.replaceChildren(tarjeta);
}

async function cargar() {
  const r = await api('GET', '/api/banco/estado');
  if (!r.ok) {
    state.els.body.replaceChildren(h('section', { class: 'stat-card bank-card' }, h('p', { class: 'bank-note', text: r.error })));
    return;
  }
  state.estado = r.data;
  pintar();
}

async function conectar() {
  state.ocupado = true;
  pintar();
  const r = await api('POST', '/api/banco/conectar');
  if (!r.ok) {
    state.ocupado = false;
    pintar();
    showToast(r.error, { tone: 'error' });
    return;
  }
  // A la web del banco; vuelve a esta pantalla con el código.
  window.location.assign(r.data.url);
}

async function desconectar() {
  const hecho = await openDialog({
    eyebrow: 'Banco',
    title: `¿Desconectar ${state.estado.banco}?`,
    lead: 'La app dejará de ver los movimientos de la cuenta y se retirará el permiso en el banco. Podrás volver a conectarla cuando quieras.',
    submitLabel: 'Desconectar',
    tone: 'danger',
    onSubmit: async () => {
      const r = await api('POST', '/api/banco/desconectar');
      return r.ok ? r.data : { error: r.error };
    },
  });
  if (!hecho) return;
  state.estado = hecho;
  pintar();
  showToast('Cuenta desconectada.');
}

/** Vuelta desde el banco: se manda el código al servidor y se limpia la dirección. */
async function terminarVuelta(params) {
  const datos = Object.fromEntries(VUELTA.map((k) => [k, params.get(k)]).filter(([, v]) => v));
  history.replaceState(history.state, '', BASE_PATH);
  state.els.body.replaceChildren(h('section', { class: 'stat-card bank-card' }, h('p', { class: 'bank-note', text: 'Terminando la conexión con el banco…' })));
  const r = await api('POST', '/api/banco/vuelta', datos);
  if (r.ok) {
    state.estado = r.data;
    pintar();
    showToast(`Cuenta de ${r.data.banco} conectada.`);
  } else {
    showToast(r.error, { tone: 'error' });
    await cargar();
  }
}

/** Pinta Admin › Banco. Si llega desde el banco (?code / ?error), termina la conexión. */
export function renderBanco({ main, params, backHref }) {
  const body = h('div', { class: 'bank-body', 'aria-live': 'polite' });
  const root = h('div', { class: 'users bank' }, [header(backHref), stagger(body, 3)]);
  state.els = { root, body };
  state.estado = null;
  state.ocupado = false;
  root.addEventListener('click', (event) => {
    const accion = event.target.closest('[data-banco]')?.dataset.banco;
    if (accion === 'conectar') conectar();
    if (accion === 'desconectar') desconectar();
    const copiar = event.target.closest('[data-copiar]');
    if (copiar) {
      navigator.clipboard?.writeText(copiar.dataset.copiar)
        .then(() => showToast('Dirección copiada.'))
        .catch(() => showToast('No se pudo copiar: selecciónala a mano.', { tone: 'error' }));
    }
  });
  main.replaceChildren(root);
  document.title = 'Banco · Puntapié';
  if (params.has('code') || params.has('error')) terminarVuelta(params);
  else {
    pintar();
    cargar();
  }
  return root.querySelector('h1');
}

/** Para la portada del Administrador: aviso si el permiso del banco caduca pronto o ya caducó. */
export async function avisoBanco() {
  const r = await api('GET', '/api/banco/estado');
  const c = r.ok ? r.data.conexion : null;
  if (!c?.aviso) return null;
  const texto = c.estado === 'caducada'
    ? `El permiso de ${r.data.banco} ha caducado: la app ya no ve los movimientos.`
    : `El permiso de ${r.data.banco} caduca en ${dias(c.dias_restantes)}.`;
  return h('a', { class: `bank-banner${c.estado === 'caducada' ? ' is-bad' : ''}`, href: BASE_PATH, 'data-nav': '' }, [
    icon('key', 'ico ico-sm'), h('span', { text: texto }), h('strong', { text: 'Renovar' }),
  ]);
}
