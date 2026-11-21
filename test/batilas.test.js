import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN_EMAIL, ADMIN_PASSWORD, TEST_DATABASE_URL, startTestServer } from './helpers.js';
import { parseDocumento } from '../src/proveedores/parsers/index.js';
import { servicioAFecha } from '../src/proveedores/parsers/batilas.js';
import { claveFoto, guardarFotosDeLineas, pngDeImagen } from '../src/stock/fotos.js';

// Pedido de Batilas (inventado, con la misma maquetación que los reales):
// tallas en columnas por posición X y una foto a la derecha de cada fila.
const it = (x, s) => ({ x, s });
const linea = (y, items) => ({ y, items, text: items.map((i) => i.s).join(' ') });
const TALLAS = [16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
const X_TALLA = (t) => 279 + (t - 16) * 18.65;
const foto = (y, rgb) => ({
  page: 1, x: 763, y, w: 46, h: 54, width: 2, height: 2, kind: 2, data: new Uint8ClampedArray([...rgb, ...rgb, ...rgb, ...rgb]),
});

function pedido({ fotos = true } = {}) {
  const page = [
    linea(563, [it(760, 'Página: 1')]),
    linea(463, [it(49, 'Pedido'), it(108, 'F.Pedido'), it(167, 'Fecha Servicio (QUINCENA)'), it(329, 'Cantidad'), it(493, 'Ct.Pdte.'), it(553, '38300 - LA OROTAVA')]),
    linea(452, [it(553, 'ESPAÑA')]),
    linea(440, [it(47, '999001'), it(105, '25/08/2026'), it(204, '15 AL 31 ENERO'), it(341, '18'), it(503, '18')]),
    linea(401, [it(98, 'Modelo'), it(199, 'Pares'), it(230, 'Precio €/par'), ...TALLAS.map((t) => it(X_TALLA(t), String(t)))]),
    // 8 pares: 2 de la 23 a la 26; segunda línea = variante.
    linea(386, [it(32, 'XW08/010 CANGREJERA AGUA'), it(211, '8'), it(254, '9,95'), ...[23, 24, 25, 26].map((t) => it(X_TALLA(t), '2'))]),
    linea(376, [it(32, 'ADORNO BARCO')]),
    // Sin segunda línea: el color es la última palabra.
    linea(329, [it(32, 'XW08/008 CANGREJERA AGUA ROSA'), it(209, '10'), it(254, '9,20'), ...[23, 24, 25, 26, 27, 28, 29, 30, 31, 32].map((t) => it(X_TALLA(t), '1'))]),
    linea(275, [it(610, '% R.E.'), it(738, '1.704,30€')]),
    linea(185, [it(33, '* ... por email a pedidos@batilas.es')]),
  ];
  return {
    pages: [page], lines: page, text: page.map((l) => l.text).join('\n'),
    images: fotos ? [foto(341, [200, 10, 10]), foto(283, [10, 10, 200])] : [],
  };
}

test('Batilas: cabecera, tallas por columna, coste y foto de cada fila', () => {
  const d = parseDocumento(pedido());
  assert.equal(d.parser, 'batilas');
  assert.equal(d.tipo, 'pedido');
  assert.equal(d.numero, '999001');
  assert.equal(d.fecha, '2026-08-25');
  assert.equal(d.fecha_entrega, '2027-01-15', 'enero tras un pedido de agosto: año siguiente');
  assert.equal(d.total_cent, 170430);
  assert.deepEqual(d.avisos, []);
  const barco = d.lineas.filter((l) => l.color === 'Adorno Barco');
  assert.deepEqual(barco.map((l) => [l.talla, l.cantidad]), [[23, 2], [24, 2], [25, 2], [26, 2]]);
  assert.ok(barco.every((l) => l.referencia === 'XW08/010' && l.modelo === 'Cangrejera Agua' && l.coste_cent === 995 && l.marca === 'Batilas'));
  const rosa = d.lineas.filter((l) => l.color === 'Rosa');
  assert.equal(rosa.length, 10);
  assert.equal(rosa[0].modelo, 'Cangrejera Agua');
  assert.equal(rosa[0].coste_cent, 920);
  assert.deepEqual([...barco[0].foto.data.slice(0, 3)], [200, 10, 10], 'la foto de su fila');
  assert.deepEqual([...rosa[0].foto.data.slice(0, 3)], [10, 10, 200]);
});

test('Batilas: avisa si los pares por talla no cuadran con la fila o con el pedido', () => {
  const p = pedido({ fotos: false });
  p.pages[0][5].items.pop(); // se pierde la talla 26 de la primera fila
  const d = parseDocumento(p);
  assert.ok(d.avisos.some((a) => /XW08\/010.*6 pares.*indica 8/.test(a)));
  assert.ok(d.avisos.some((a) => /16 pares y el pedido indica 18/.test(a)));
  assert.ok(d.lineas.every((l) => !l.foto));
});

test('fecha de servicio en quincenas', () => {
  assert.equal(servicioAFecha('1 AL 15 OCTUBRE', '2026-02-04'), '2026-10-01');
  assert.equal(servicioAFecha('15 AL 31 ENERO', '2026-08-25'), '2027-01-15');
  assert.equal(servicioAFecha('sin fecha', '2026-08-25'), null);
});

test('foto: píxeles RGB de pdf.js → PNG', () => {
  const png = pngDeImagen({ width: 2, height: 1, kind: 2, data: new Uint8ClampedArray([255, 0, 0, 0, 255, 0]) });
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 2, 'ancho');
  assert.equal(png.readUInt32BE(20), 1, 'alto');
  assert.equal(pngDeImagen({ width: 2, height: 1, kind: 1, data: new Uint8ClampedArray(2) }), null, 'formato no soportado');
  assert.equal(claveFoto({ marca: ' Batilas ', referencia: 'XW08/010', color: 'Adorno  Barco' }), 'batilas|xw08/010|adorno barco');
});

describe('fotos de producto en Stock', { skip: !TEST_DATABASE_URL && 'Falta TEST_DATABASE_URL' }, () => {
  let ctx;
  let admin;
  before(async () => {
    ctx = await startTestServer();
    admin = await ctx.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
  });
  after(async () => {
    await ctx?.stop();
  });

  test('la foto del PDF llega al inventario, aunque se cambie el color en la revisión', async () => {
    const leidas = await guardarFotosDeLineas(ctx.pool, parseDocumento(pedido()).lineas);
    assert.ok(leidas.every((l) => !l.foto && l.foto_clave), 'las líneas solo llevan la clave');
    // En la revisión se cambia «Adorno Barco» por «Barco»: la foto pasa al color nuevo.
    const lineas = leidas.map((l) => (l.color === 'Adorno Barco' ? { ...l, color: 'Barco' } : l));
    const res = await admin('POST', '/api/proveedores/documentos', {
      tipo: 'pedido', proveedor: { nombre: 'BATILAS', cif: null }, numero: '999001', fecha: '2026-08-25', total_cent: 170430,
      marca: 'Batilas', lineas,
    });
    assert.equal(res.status, 201, res.error);
    const arts = (await admin('GET', '/api/stock/inventario?q=XW08')).data.articulos;
    assert.equal(arts.length, 14);
    assert.ok(arts.every((a) => a.foto), 'todas las tallas con foto');
    const barco = arts.find((a) => a.color === 'Barco');
    const img = await admin.raw('GET', barco.foto);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal((await ctx.client()('GET', barco.foto)).status, 401);
    assert.equal((await admin.raw('GET', '/api/stock/fotos?clave=nada')).status, 404);
  });
});
