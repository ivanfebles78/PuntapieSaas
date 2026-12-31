import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_EMAIL, ADMIN_PASSWORD, TEST_DATABASE_URL, startTestServer } from './helpers.js';
import { availableYears, nowInShop, readYears, resolvePeriod } from '../src/services/stats-period.js';
import { computeStats, daysBetween } from '../src/services/stats.js';
import { salesExportData, salesStats, staffStats } from '../src/services/sales-stats.js';
import { yearIncome } from '../src/services/income.js';

const START = '2026-04-16';
const TARGETS = { dailyCents: 50000, weeklyCents: 300000, monthlyCents: 1200000 };

describe('elegir años', () => {
  test('hay un año por cada uno desde que la tienda es nuestra', () => {
    assert.deepEqual(availableYears('2026-12-31', START), [2026]);
    assert.deepEqual(availableYears('2028-01-01', START), [2026, 2027, 2028]);
  });

  test('uno o varios, ordenados y sin repetir; los que no existen se rechazan', () => {
    assert.deepEqual(readYears('2027,2026,2027', '2027-03-05', START), [2026, 2027]);
    for (const bad of ['2025', '2028', 'hola', '2026,', '', '2026;2027']) {
      assert.throws(() => readYears(bad, '2027-03-05', START), { code: 'INVALID_YEAR' }, bad);
    }
  });

  test('un año cerrado va hasta el 31/12; el año en curso, hasta hoy; el primero, desde el 16/04', () => {
    assert.deepEqual(resolvePeriod({ years: '2026' }, '2027-03-05', START).ranges, [{ from: START, to: '2026-12-31' }]);
    assert.deepEqual(resolvePeriod({ period: 'anio' }, '2027-03-05', START), { years: [2027], ranges: [{ from: '2027-01-01', to: '2027-03-05' }] });
    assert.deepEqual(resolvePeriod({ years: '2026,2028' }, '2028-02-01', START).ranges, [
      { from: START, to: '2026-12-31' }, { from: '2028-01-01', to: '2028-02-01' },
    ]);
    assert.deepEqual(resolvePeriod({ period: '3m' }, '2027-01-10', START), { years: null, ranges: [{ from: '2026-11-01', to: '2027-01-10' }] });
  });

  test('la semana partida por el cambio de año no cuenta como semana sin cumplir', () => {
    // Del lunes 28/12/2026 al domingo 03/01/2027: viendo solo 2026 está incompleta.
    const s = computeStats({ sales: [], targets: TARGETS, days: daysBetween('2026-12-21', '2026-12-31'), today: '2027-02-01' });
    assert.equal(s.goals.weeks.total, 1);
    assert.deepEqual(s.period, { from: '2026-12-21', to: '2026-12-31' });
  });

  test('el año nuevo empieza de cero: «Esta semana» no arrastra diciembre', () => {
    const sale = (day, cents) => ({ at: `${day}T11:00`, cents, method: 'tarjeta' });
    const s = computeStats({
      sales: [sale('2027-01-02', 2000)], currentSales: [sale('2026-12-29', 5000), sale('2027-01-02', 2000)],
      targets: TARGETS, days: daysBetween('2027-01-01', '2027-01-02'), today: '2027-01-02',
    });
    assert.equal(s.kpis.week.cents, 2000);
    assert.equal(s.kpis.month.cents, 2000);
    assert.equal(s.kpis.total.cents, 2000);
  });
});

describe('contabilidad separada por años', { skip: !TEST_DATABASE_URL && 'Falta TEST_DATABASE_URL' }, () => {
  const NOW = new Date('2027-02-10T12:00:00Z');
  let ctx;
  let admin;

  before(async () => {
    ctx = await startTestServer();
    admin = await ctx.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    const day = (d, cents, method = 'tarjeta') => ctx.pool.query(
      `WITH d AS (INSERT INTO sales_days (day, status) VALUES ($1, 'abierto') ON CONFLICT DO NOTHING)
       INSERT INTO daily_sales (day, shift, method, amount_cents, customers) VALUES ($1, 'manana', $2, $3, 2)`, [d, method, cents]);
    await day('2026-04-10', 99900); // del dueño anterior
    await day('2026-12-30', 10000);
    await day('2026-12-30', 700, 'vales');
    await day('2027-01-04', 30000);
    await ctx.pool.query("INSERT INTO sales_days (day, status) VALUES ('2026-12-25', 'festivo')");
    // Una venta del TPV en Nochevieja a las 23:30 (hora de Canarias): es de 2026.
    await ctx.pool.query("INSERT INTO sales (sold_at, total_cents, payment_method) VALUES ('2026-12-31T23:30:00Z', 2500, 'efectivo')");
    for (const [name, date, amount] of [['Rótulo', '2026-12-15', '40'], ['Estantería', '2027-01-20', '90']]) {
      assert.equal((await admin('POST', '/api/gastos', { name, category: 'esporadico', amount, date })).status, 201);
    }
  });
  after(async () => {
    await ctx?.stop();
  });

  test('Estadísticas de un año cerrado: solo ese año', async () => {
    const s = await salesStats(ctx.pool, { years: '2026', now: NOW });
    assert.deepEqual(s.selectedYears, [2026]);
    assert.deepEqual(s.years, [2026, 2027]);
    assert.deepEqual(s.period, { from: START, to: '2026-12-31' });
    assert.equal(s.kpis.total.cents, 12500);
    assert.equal(s.includesToday, false);
    assert.equal(s.monthly.at(-1).month, '2026-12');
    assert.equal(s.monthly.at(-1).expensesCents, 4000);
    assert.equal(s.monthly.at(-1).complete, true);
    // Año cerrado: lo que tocaba llevar es el objetivo entero.
    assert.equal(s.year.year, 2026);
    assert.equal(s.year.closed, true);
    assert.equal(s.year.expectedCents, s.year.targetCents);
    assert.equal(s.year.targetCents, 9 * 1200000);
  });

  test('por defecto, el año en curso; el anterior no se mezcla', async () => {
    const s = await salesStats(ctx.pool, { now: NOW });
    assert.deepEqual(s.selectedYears, [2027]);
    assert.equal(s.kpis.total.cents, 30000);
    assert.equal(s.year.closed, false);
    assert.equal(s.includesToday, true);
  });

  test('varios años a la vez: el total de todos y cada uno por separado', async () => {
    const s = await salesStats(ctx.pool, { years: '2026,2027', now: NOW });
    assert.equal(s.kpis.total.cents, 42500);
    assert.equal(s.year, null);
    assert.deepEqual(s.yearTotals.map((y) => [y.year, y.cents, y.expensesCents, y.profitCents, y.tickets]),
      [[2026, 12500, 4000, 8500, 3], [2027, 30000, 9000, 21000, 2]]);
    const { ranges, sales } = await salesExportData(ctx.pool, { years: '2026,2027', now: NOW });
    assert.equal(ranges.length, 2);
    assert.equal(sales.length, 4);
    assert.equal((await staffStats(ctx.pool, { years: '2026', now: NOW })).to, '2026-12-31');
  });

  test('la simulación llena el año cerrado hasta el 31/12', async () => {
    const s = await salesStats(ctx.pool, { years: '2026', simulate: true, now: NOW });
    assert.ok(s.monthly.every((m) => m.salesCents > 0));
  });

  test('Ingresos por año: mismos totales que Estadísticas, por mes y por día', async () => {
    const y = await yearIncome(ctx.pool, '2026', { now: NOW });
    assert.deepEqual(y.years, [2026, 2027]);
    assert.equal(y.totalCents, 12500);
    assert.equal(y.vouchersCents, 700);
    assert.equal(y.months[0].month, '2026-04');
    assert.equal(y.months.length, 9);
    assert.deepEqual(y.months.at(-1), { month: '2026-12', cents: 12500, customers: 3, days: 2 });
    assert.deepEqual(y.days.map((d) => [d.day, d.cents, d.status]), [['2026-12-31', 2500, 'abierto'], ['2026-12-30', 10000, 'abierto'], ['2026-12-25', 0, 'festivo']]);
    assert.equal((await yearIncome(ctx.pool, undefined, { now: NOW })).totalCents, 30000);
  });

  test('el 2 de enero las ventas del año nuevo están a cero', async () => {
    const s = await salesStats(ctx.pool, { now: new Date('2027-01-02T12:00:00Z') });
    assert.deepEqual([s.kpis.week.cents, s.kpis.month.cents, s.year.cents, s.kpis.total.cents], [0, 0, 0, 0]);
    assert.equal((await yearIncome(ctx.pool, undefined, { now: new Date('2027-01-02T12:00:00Z') })).totalCents, 0);
  });

  test('rutas: años no válidos se rechazan y Gastos dice qué años tiene', async () => {
    const current = Number(nowInShop().day.slice(0, 4));
    assert.equal((await admin('GET', `/api/estadisticas?anios=${current}`)).status, 200);
    assert.equal((await admin('GET', '/api/estadisticas?anios=2019')).code, 'INVALID_YEAR');
    assert.equal((await admin('GET', '/api/ventas/ingresos?anio=2019')).code, 'INVALID_YEAR');
    assert.equal((await admin('GET', `/api/ventas/ingresos?anio=${current}`)).data.year, current);
    const zip = await admin.raw('GET', `/api/estadisticas/exportar?anios=${current}&simular=1`);
    assert.equal(zip.status, 200);
    await zip.arrayBuffer();
    const gastos = (await admin('GET', '/api/gastos?desde=2026-01&hasta=2026-12')).data;
    assert.deepEqual(gastos.items.map((i) => i.name), ['Rótulo']);
    assert.ok(gastos.years.includes(2026) && gastos.years.includes(2027));
    assert.deepEqual((await admin('GET', '/api/gastos?desde=2027-01&hasta=2027-12')).data.items.map((i) => i.name), ['Estantería']);
  });

  test('nada de antes de que la tienda fuera nuestra', async () => {
    await ctx.pool.query("INSERT INTO recurring_expenses (name, kind, category, start_month) VALUES ('Seguro antiguo', 'variable', 'recurrente', '2025-01-01')");
    await ctx.pool.query("INSERT INTO recurring_expenses (name, kind, category, start_month, end_month, expense_date) VALUES ('Compra antigua', 'unico', 'esporadico', '2026-04-01', '2026-04-01', '2026-04-03')");
    const factura = (numero, fecha, vence) => admin('POST', '/api/proveedores/documentos', {
      tipo: 'factura', proveedor: { nombre: 'Proveedor Ejemplo', cif: 'B90000009' }, numero, fecha, total_cent: 1000, vencimientos: [{ fecha: vence, importe_cent: 1000 }],
    });
    assert.equal((await factura('VIEJA-1', '2025-09-01', '2025-10-01')).status, 201);
    assert.equal((await factura('NUEVA-1', '2026-03-20', '2026-05-20')).status, 201);

    const old = (await admin('GET', '/api/gastos?desde=2025-01&hasta=2025-12')).data;
    assert.equal(old.items.length, 0);
    assert.ok(!old.years.includes(2025), String(old.years));
    assert.equal(old.firstMonth, '2026-04');
    const y2026 = (await admin('GET', '/api/gastos?desde=2026-01&hasta=2026-12')).data;
    assert.equal(y2026.items.filter((i) => i.name === 'Seguro antiguo').length, 9, 'de abril a diciembre');
    assert.ok(!y2026.items.some((i) => i.name === 'Compra antigua'));

    const numeros = async (q = '') => (await admin('GET', `/api/proveedores/documentos?tipo=factura${q}`)).data.map((d) => d.numero);
    assert.deepEqual(await numeros(), ['NUEVA-1']);
    assert.deepEqual(await numeros('&q=VIEJA'), ['VIEJA-1'], 'buscándola por su número sí aparece');
    assert.equal((await admin('GET', '/api/proveedores/resumen')).data.facturas, 1);
    assert.equal((await admin('GET', '/api/proveedores/lista')).data.find((p) => p.nombre === 'Proveedor Ejemplo').pendiente_cent, 1000);

    const typo = await admin('POST', '/api/gastos', { name: 'X', category: 'esporadico', amount: '5', date: '2025-12-30' });
    assert.equal(typo.code, 'BEFORE_START');
  });
});
