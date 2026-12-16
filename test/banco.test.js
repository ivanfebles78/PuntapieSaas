import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { ADMIN_EMAIL, ADMIN_PASSWORD, TEST_DATABASE_URL, startTestServer, testConfig } from './helpers.js';
import {
  bancoConfigurado, crearClienteBanco, enmascararIban, ErrorBanco, firmarJwt, leerClavePrivada,
} from '../src/banco/cliente.js';
import { describirConexion } from '../src/banco/conexion.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const APP_ID = '11111111-2222-3333-4444-555555555555';
const BANCO = Object.freeze({
  appId: APP_ID, privateKey, url: 'https://api.enablebanking.test', aspsp: 'BBVA', pais: 'ES', psuType: 'business', diasPermiso: 180,
});
const IBAN = 'ES7600000000001234567890';
const DIA = 86400;

const b64 = (s) => Buffer.from(s, 'base64url').toString('utf8');

function verificarJwt(token) {
  const [h, c, firma] = token.split('.');
  const ok = createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(firma, 'base64url'));
  return { ok, header: JSON.parse(b64(h)), claims: JSON.parse(b64(c)) };
}

/** Enable Banking de mentira: responde como la API real y apunta cada llamada. */
function bancoFalso({ maxConsentimiento = 90 * DIA } = {}) {
  const llamadas = [];
  let sesiones = 0;
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const jwt = verificarJwt(String(init.headers?.Authorization ?? '').replace(/^Bearer /, ''));
    llamadas.push({ method: init.method ?? 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), body, jwt });
    if (!jwt.ok) return json(401, { message: 'Bad JWT', error: 'UNAUTHORIZED_ACCESS' });
    if (u.pathname === '/aspsps') {
      return json(200, { aspsps: [
        { name: 'Otro banco', country: 'ES', psu_types: ['personal'], maximum_consent_validity: 180 * DIA },
        { name: 'BBVA', country: 'ES', psu_types: ['business', 'personal'], maximum_consent_validity: maxConsentimiento },
      ] });
    }
    if (u.pathname === '/auth') {
      return json(200, { url: 'https://auth.enablebanking.test/ais/start?sessionid=abc', authorization_id: 'auth-1', psu_id_hash: 'x' });
    }
    if (u.pathname === '/sessions' && init.method === 'POST') {
      if (body.code !== 'buen-codigo') return json(400, { message: 'Wrong authorization code', error: 'WRONG_AUTHORIZATION_CODE' });
      sesiones += 1;
      return json(200, {
        session_id: `ses-${sesiones}`,
        accounts: [{ uid: 'acc-1', account_id: { iban: IBAN }, name: 'Cuenta negocios', currency: 'EUR', cash_account_type: 'CACC' }],
        aspsp: { name: 'BBVA', country: 'ES' },
        psu_type: 'business',
        access: { valid_until: new Date(Date.now() + 90 * DIA * 1000).toISOString() },
      });
    }
    if (u.pathname.startsWith('/sessions/') && init.method === 'DELETE') return json(200, { message: 'OK' });
    return json(404, { message: 'Not found', error: 'NOT_FOUND' });
  }
  return { fetchImpl, llamadas };
}

describe('cliente de Enable Banking', () => {
  test('firma el JWT con RS256, la app como kid y una hora de validez', () => {
    const ahora = new Date('2026-12-16T10:00:00Z');
    const { ok, header, claims } = verificarJwt(firmarJwt(BANCO, ahora));
    assert.ok(ok, 'la firma se verifica con la clave pública');
    assert.deepEqual(header, { typ: 'JWT', alg: 'RS256', kid: APP_ID });
    assert.equal(claims.iss, 'enablebanking.com');
    assert.equal(claims.aud, 'api.enablebanking.com');
    assert.equal(claims.iat, Math.floor(ahora / 1000));
    assert.equal(claims.exp - claims.iat, 3600);
  });

  test('la clave admite saltos de línea escritos como \\n (variable de entorno en una línea)', () => {
    assert.equal(leerClavePrivada(privateKey.replace(/\n/g, '\\n')), privateKey);
    assert.equal(leerClavePrivada('  '), '');
  });

  test('solo está configurado con identificador de app y clave', () => {
    assert.equal(bancoConfigurado({ banco: { ...BANCO, appId: '' } }), false);
    assert.equal(bancoConfigurado({ banco: { ...BANCO, privateKey: '' } }), false);
    assert.equal(bancoConfigurado({ banco: BANCO }), true);
  });

  test('el IBAN se enseña tapado salvo los últimos 4 dígitos', () => {
    assert.equal(enmascararIban(IBAN), 'ES76 •••• 7890');
    assert.equal(enmascararIban(null), null);
  });

  test('avisa cuando el permiso caduca en 14 días o menos', () => {
    const ahora = new Date('2026-12-16T10:00:00Z');
    const fila = (dias, status = 'activa') => ({
      status, aspsp: 'BBVA', valid_until: new Date(ahora.getTime() + dias * DIA * 1000), accounts: [], created_at: ahora,
    });
    assert.deepEqual([30, 14, 0.5].map((d) => describirConexion(fila(d), ahora).aviso), [false, true, true]);
    assert.equal(describirConexion(fila(14), ahora).dias_restantes, 14);
    assert.equal(describirConexion(fila(-1), ahora).estado, 'caducada');
    assert.equal(describirConexion(fila(-1), ahora).aviso, true);
    assert.equal(describirConexion(null, ahora), null);
  });
});

describe('cliente de Enable Banking: lo que llega del banco', () => {
  const responde = (body, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  test('solo acepta una dirección https para mandar al navegador', async () => {
    for (const url of ['javascript:alert(1)', 'http://banco.test/x', 'no es url']) {
      const api = crearClienteBanco(BANCO, responde({ url }));
      await assert.rejects(api.iniciarAutorizacion({ state: 's', redirectUrl: 'https://a.test', validoHasta: new Date() }), ErrorBanco, url);
    }
    const ok = crearClienteBanco(BANCO, responde({ url: 'https://auth.banco.test/x' }));
    assert.equal(await ok.iniciarAutorizacion({ state: 's', redirectUrl: 'https://a.test', validoHasta: new Date() }), 'https://auth.banco.test/x');
  });

  test('el detalle de Enable Banking no va en el mensaje (solo en el log)', async () => {
    const api = crearClienteBanco(BANCO, responde({ error: 'UNAUTHORIZED_ACCESS', message: 'kid 1111 not found' }, 401));
    const error = await api.crearSesion('x').catch((e) => e);
    assert.ok(error instanceof ErrorBanco);
    assert.doesNotMatch(error.message, /kid|UNAUTHORIZED/);
    assert.match(error.detalle, /UNAUTHORIZED_ACCESS/);
  });

  test('una clave privada estropeada da un error claro', async () => {
    const api = crearClienteBanco({ ...BANCO, privateKey: '-----BEGIN PRIVATE KEY-----\nroto\n-----END PRIVATE KEY-----\n' }, responde({}));
    const error = await api.crearSesion('x').catch((e) => e);
    assert.ok(error instanceof ErrorBanco);
    assert.match(error.message, /ENABLE_BANKING_PRIVATE_KEY/);
  });
});

describe('API /api/banco', { skip: !TEST_DATABASE_URL && 'Falta TEST_DATABASE_URL' }, () => {
  let ctx;
  let admin;
  let banco;

  before(async () => {
    banco = bancoFalso();
    ctx = await startTestServer({ config: { banco: BANCO }, bancoFetch: (...a) => banco.fetchImpl(...a) });
    admin = await ctx.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
  });
  beforeEach(() => {
    banco.llamadas.length = 0;
  });
  after(async () => {
    await ctx?.stop();
  });

  const conectar = async () => {
    const r = await admin('POST', '/api/banco/conectar');
    assert.equal(r.status, 200, r.error);
    return banco.llamadas.find((l) => l.path === '/auth').body.state;
  };

  test('sin conexión: estado vacío y dirección de vuelta para dar de alta en Enable Banking', async () => {
    const r = await admin('GET', '/api/banco/estado');
    assert.equal(r.status, 200);
    assert.equal(r.data.configurado, true);
    assert.equal(r.data.banco, 'BBVA');
    assert.equal(r.data.conexion, null);
    assert.equal(r.data.redirect_url, `${testConfig.appUrl}/app/admin/banco`);
  });

  test('«Conectar» pide permiso a BBVA como empresa y por lo que deja el banco', async () => {
    const r = await admin('POST', '/api/banco/conectar');
    assert.equal(r.status, 200);
    assert.equal(r.data.url, 'https://auth.enablebanking.test/ais/start?sessionid=abc');
    const aspsps = banco.llamadas.find((l) => l.path === '/aspsps');
    assert.deepEqual(aspsps.query, { country: 'ES', psu_type: 'business' });
    const auth = banco.llamadas.find((l) => l.path === '/auth').body;
    assert.deepEqual(auth.aspsp, { name: 'BBVA', country: 'ES' });
    assert.equal(auth.psu_type, 'business');
    assert.equal(auth.redirect_url, `${testConfig.appUrl}/app/admin/banco`);
    assert.match(auth.state, /^[A-Za-z0-9_-]{32,}$/);
    // BBVA deja 90 días aunque pidamos 180.
    const dias = (Date.parse(auth.access.valid_until) - Date.now()) / (DIA * 1000);
    assert.ok(dias > 89 && dias <= 90, `pide ${dias} días`);
  });

  test('a la vuelta, un «state» que no es el nuestro se rechaza', async () => {
    await conectar();
    const r = await admin('POST', '/api/banco/vuelta', { code: 'buen-codigo', state: 'inventado' });
    assert.equal(r.status, 400);
    assert.equal(r.code, 'INVALID_STATE');
    assert.ok(!banco.llamadas.some((l) => l.path === '/sessions'), 'ni se llama al banco');
  });

  test('si se cancela en el banco, se avisa y el «state» ya no sirve', async () => {
    const state = await conectar();
    const r = await admin('POST', '/api/banco/vuelta', { state, error: 'access_denied', error_description: 'Cancelled by user' });
    assert.equal(r.status, 400);
    assert.equal(r.code, 'BANK_DENIED');
    assert.match(r.error, /cancel/i);
    assert.doesNotMatch(r.error, /Cancelled by user/);
    assert.equal((await admin('POST', '/api/banco/vuelta', { code: 'buen-codigo', state })).code, 'INVALID_STATE');
  });

  test('al pulsar «Conectar» otra vez, el «state» anterior deja de valer', async () => {
    const viejo = await conectar();
    banco.llamadas.length = 0;
    await conectar();
    assert.equal((await admin('POST', '/api/banco/vuelta', { code: 'buen-codigo', state: viejo })).code, 'INVALID_STATE');
  });

  test('un código que el banco no acepta da un error claro', async () => {
    const state = await conectar();
    const r = await admin('POST', '/api/banco/vuelta', { code: 'malo', state });
    assert.equal(r.status, 502);
    assert.equal(r.code, 'BANK_ERROR');
  });

  test('con todo bien queda conectado, con la cuenta tapada y los días que quedan', async () => {
    const state = await conectar();
    const r = await admin('POST', '/api/banco/vuelta', { code: 'buen-codigo', state });
    assert.equal(r.status, 200, r.error);
    const { conexion } = r.data;
    assert.equal(conexion.estado, 'activa');
    assert.equal(conexion.banco, 'BBVA');
    assert.deepEqual(conexion.cuentas, [{ iban: 'ES76 •••• 7890', nombre: 'Cuenta negocios', moneda: 'EUR' }]);
    assert.ok(conexion.dias_restantes >= 89 && conexion.dias_restantes <= 90);
    assert.equal(conexion.aviso, false);
    assert.equal(conexion.conectada_por, 'Iván');
    assert.equal((await admin('GET', '/api/banco/estado')).data.conexion.estado, 'activa');
    // El «state» es de un solo uso.
    assert.equal((await admin('POST', '/api/banco/vuelta', { code: 'buen-codigo', state })).code, 'INVALID_STATE');
    // Lo que se guarda no lleva el IBAN completo fuera de la base de datos.
    assert.ok(!JSON.stringify(r).includes(IBAN));
  });

  test('reconectar cierra la conexión anterior en el banco', async () => {
    const state = await conectar();
    assert.equal((await admin('POST', '/api/banco/vuelta', { code: 'buen-codigo', state })).status, 200);
    assert.ok(banco.llamadas.some((l) => l.method === 'DELETE' && l.path === '/sessions/ses-1'));
    const activas = (await ctx.pool.query("SELECT count(*)::int AS n FROM bank_connections WHERE status = 'activa'")).rows[0].n;
    assert.equal(activas, 1);
  });

  test('«Desconectar» cierra el permiso en el banco y queda en el log', async () => {
    const r = await admin('POST', '/api/banco/desconectar');
    assert.equal(r.status, 200);
    assert.equal(r.data.conexion, null);
    assert.ok(banco.llamadas.some((l) => l.method === 'DELETE' && l.path === '/sessions/ses-2'));
    const log = await admin('GET', '/api/admin/log?area=banco');
    assert.deepEqual(new Set(log.data.items.map((i) => i.action)), new Set(['conectar', 'desconectar']));
  });

  test('solo el Administrador entra', async () => {
    const users = (await admin('GET', '/api/admin/users')).data;
    await admin('PATCH', `/api/admin/users/${users.find((u) => u.username === 'rperez').id}`, { role: 'asesor' });
    for (const [user, clave, nueva] of [['epena', 'Test1234', 'Elena2026x'], ['rperez', 'Test1234', 'Asesor2026x']]) {
      const quien = await ctx.loginAs(user, clave);
      await quien('POST', '/api/auth/change-password', { newPassword: nueva, confirmPassword: nueva });
      assert.equal((await quien('GET', '/api/banco/estado')).status, 403, user);
      assert.equal((await quien('POST', '/api/banco/conectar')).status, 403, user);
    }
  });
});

describe('API /api/banco sin configurar', { skip: !TEST_DATABASE_URL && 'Falta TEST_DATABASE_URL' }, () => {
  test('lo dice y no deja conectar', async () => {
    const ctx = await startTestServer({ config: { banco: { ...BANCO, appId: '', privateKey: '' } } });
    try {
      const admin = await ctx.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
      assert.equal((await admin('GET', '/api/banco/estado')).data.configurado, false);
      const r = await admin('POST', '/api/banco/conectar');
      assert.equal(r.status, 409);
      assert.equal(r.code, 'NOT_CONFIGURED');
    } finally {
      await ctx.stop();
    }
  });
});
