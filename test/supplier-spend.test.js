import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSupplierSpend } from '../src/services/supplier-spend.js';
import { simulateSupplierItems } from '../src/services/stats-sim.js';

const MONTHS = ['2026-09', '2026-10', '2026-11'];
const factura = (supplier, month, amountCents, docId) => ({ category: 'proveedor', supplier, month, amountCents, docId });

test('suma por proveedor y mes, de más a menos gasto', () => {
  const r = computeSupplierSpend([
    factura('Lejan Calzados', '2026-09', 30000, 1),
    factura('Lejan Calzados', '2026-10', 30000, 1), // segundo vencimiento de la misma factura
    factura('Garvalín', '2026-10', 90000, 2),
    factura('Pablosky', '2026-11', 10000, 3),
    factura('Pablosky', '2026-11', 5000, 4),
  ], MONTHS);
  assert.deepEqual(r.rows.map((x) => [x.name, x.totalCents, x.invoices]), [['Garvalín', 90000, 1], ['Lejan Calzados', 60000, 1], ['Pablosky', 15000, 2]]);
  assert.deepEqual(r.rows[1].months, [30000, 30000, 0]);
  assert.equal(r.rows[1].activeMonths, 2);
  assert.deepEqual(r.monthTotals, [30000, 120000, 15000]);
  assert.equal(r.totalCents, 165000);
  assert.ok(Math.abs(r.rows.reduce((t, x) => t + x.share, 0) - 1) < 1e-9);
});

test('solo cuenta proveedores del periodo y junta nombres que solo cambian en mayúsculas', () => {
  const r = computeSupplierSpend([
    factura('BATILAS', '2026-10', 10000, 1),
    factura('Batilas', '2026-11', 5000, 2),
    { category: 'proveedor', name: 'Gamarq · Fra. 77', month: '2026-11', amountCents: 2000, id: 'x' }, // fila antigua sin proveedor
    { category: 'recurrente', name: 'Alquiler', month: '2026-11', amountCents: 150000 },
    factura('Fuera de periodo', '2026-05', 99999, 9),
    factura('Sin importe', '2026-11', 0, 10),
  ], MONTHS);
  assert.deepEqual(r.rows.map((x) => [x.name, x.totalCents]), [['BATILAS', 15000], ['Gamarq', 2000]]);
  assert.equal(r.totalCents, 17000);
});

test('sin gastos de proveedor la lista va vacía', () => {
  assert.deepEqual(computeSupplierSpend([], MONTHS), { months: MONTHS, rows: [], monthTotals: [0, 0, 0], totalCents: 0 });
});

test('la simulación es estable y usa el mismo formato', () => {
  const a = simulateSupplierItems(MONTHS);
  assert.deepEqual(a, simulateSupplierItems(MONTHS));
  assert.ok(a.length > 0 && a.every((i) => i.category === 'proveedor' && MONTHS.includes(i.month) && i.amountCents > 0));
  assert.ok(computeSupplierSpend(a, MONTHS).rows.length >= 3);
});
