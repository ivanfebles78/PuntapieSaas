import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_EMAIL, ADMIN_PASSWORD, TEST_DATABASE_URL, startTestServer } from './helpers.js';

describe('rol Asesor: caja diaria, gastos, inventario y vacaciones, sin cambiar nada', { skip: !TEST_DATABASE_URL && 'Falta TEST_DATABASE_URL' }, () => {
  let ctx;
  let admin;
  let asesor;
  let raquelId;

  before(async () => {
    ctx = await startTestServer();
    admin = await ctx.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    raquelId = (await admin('GET', '/api/admin/users')).data.find((u) => u.username === 'rperez').id;
    const changed = await admin('PATCH', `/api/admin/users/${raquelId}`, { role: 'asesor' });
    assert.equal(changed.data.role, 'asesor');
    asesor = await ctx.loginAs('rperez', 'Test1234');
    // Cambiar su propia contraseña sí puede: es su cuenta, no datos de la tienda.
    const own = await asesor('POST', '/api/auth/change-password', { newPassword: 'Asesor2026x', confirmPassword: 'Asesor2026x' });
    assert.equal(own.status, 200);
  });
  after(async () => {
    await ctx?.stop();
  });

  test('puede consultar caja diaria, gastos, inventario y vacaciones', async () => {
    for (const path of ['/api/ventas/dia/2026-10-22', '/api/ventas/dias?desde=2026-10-01&hasta=2026-10-22', '/api/ventas/ingresos',
      '/api/gastos?mes=2026-10', '/api/proveedores/documentos', '/api/stock/inventario', '/api/stock/tipos',
      '/api/admin/users', `/api/admin/users/${raquelId}/vacations`]) {
      assert.equal((await asesor('GET', path)).status, 200, path);
    }
  });

  test('del equipo solo ve lo necesario para las vacaciones', async () => {
    const team = (await asesor('GET', '/api/admin/users')).data;
    assert.ok(team.length > 0);
    for (const member of team) {
      assert.deepEqual(Object.keys(member).sort(), ['id', 'name', 'nextVacation', 'onVacationUntil', 'role', 'status']);
    }
  });

  test('no entra en nada más', async () => {
    for (const path of ['/api/admin/log', '/api/admin/aperturas', '/api/admin/roles', `/api/admin/users/${raquelId}/turno`,
      `/api/admin/users/${raquelId}/horas`, '/api/estadisticas?periodo=3m', '/api/estadisticas/empleados?periodo=3m',
      '/api/stock/entradas', '/api/stock/catalogo', '/api/tpv/hoy', '/api/reservas', '/api/garantias',
      '/api/correo/pendientes', '/api/antiguo/estado']) {
      const res = await asesor('GET', path);
      assert.equal(res.status, 403, path);
      assert.equal(res.code, 'FORBIDDEN', path);
    }
  });

  test('cualquier cambio se rechaza con 403', async () => {
    const attempts = [
      ['POST', '/api/admin/users', { name: 'X', email: 'x@x.es', role: 'empleado' }],
      ['PATCH', `/api/admin/users/${raquelId}`, { name: 'Otra' }],
      ['POST', `/api/admin/users/${raquelId}/vacations`, { start: '2026-08-01', end: '2026-08-02' }],
      ['POST', '/api/gastos', { name: 'Luz', category: 'recurrente', kind: 'fijo', amount: '10', startMonth: '2026-10' }],
      ['PUT', '/api/ventas/dia/2026-10-22', {}],
    ];
    for (const [method, path, body] of attempts) {
      const res = await asesor(method, path, body);
      assert.equal(res.status, 403, `${method} ${path}`);
      assert.equal(res.code, 'READ_ONLY');
    }
  });

  test('el Administrador sigue viendo el equipo completo', async () => {
    const team = (await admin('GET', '/api/admin/users')).data;
    assert.ok(team.some((m) => 'email' in m && 'username' in m));
  });

  test('el cambio de rol queda en el log', async () => {
    const log = await admin('GET', '/api/admin/log?area=usuarios');
    const row = log.data.items.find((i) => i.field === 'Rol');
    assert.equal(row.oldValue, 'Empleado');
    assert.equal(row.newValue, 'Asesor');
  });
});
