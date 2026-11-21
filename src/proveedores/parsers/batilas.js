// BATILAS (pedidos@batilas.es). Pedido de cliente con una tabla de tallas:
//   Pedido F.Pedido Fecha Servicio (QUINCENA) Cantidad ... Ct.Pdte.
//   227082 25/08/2026 15 AL 31 ENERO 158 158
//   Modelo Pares Precio €/par 16 17 18 … 41            ← cabecera: X de cada talla
//   XW08/010 CANGREJERA AGUA 8 9,95  2 2 2 2           ← cada cantidad bajo su talla
//   ADORNO BARCO                                       ← 2.ª línea (color/variante)
//   … Total Pedido € 1.704,30€
// Al final de cada fila va la foto del producto (ver `foto` en la línea).
import { parseFecha, parseImporteEs, titulo } from './utils.js';

const MARCA = 'Batilas';
const X_MODELO_MAX = 70; // la columna «Modelo» empieza a la izquierda
const X_TOLERANCIA_TALLA = 9;
const X_FOTO_MIN = 650; // la foto va a la derecha de la tabla
const RE_MODELO = /^([A-Z]{1,3}\d+(?:\/\d+)+)\s+(.+)$/;
const RE_ENTERO = /^\d+$/;
const RE_PRECIO = /^\d+,\d{2}$/;
const MESES = {
  ENERO: 1, FEBRERO: 2, MARZO: 3, ABRIL: 4, MAYO: 5, JUNIO: 6, JULIO: 7, AGOSTO: 8, SEPTIEMBRE: 9, SETIEMBRE: 9, OCTUBRE: 10, NOVIEMBRE: 11, DICIEMBRE: 12,
};

/** «15 AL 31 ENERO» con pedido del 25/08/2026 → 2027-01-15 (si el mes ya pasó, año siguiente). */
export function servicioAFecha(texto, fechaPedido) {
  const m = String(texto ?? '').toUpperCase().match(/(\d{1,2})\s+AL\s+\d{1,2}\s+([A-ZÁÉÍÓÚ]+)/);
  if (!m || !MESES[m[2]] || !fechaPedido) return null;
  const mes = MESES[m[2]];
  const [anioPedido, mesPedido] = fechaPedido.split('-').map(Number);
  const anio = mes < mesPedido ? anioPedido + 1 : anioPedido;
  return `${anio}-${String(mes).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/** X de cada talla en la cabecera «Modelo Pares Precio €/par 16 17 …». */
function columnasTallas(line) {
  return line.items.filter((i) => RE_ENTERO.test(i.s.trim())).map((i) => ({ x: i.x, talla: Number(i.s.trim()) }));
}

/** «CANGREJERA AGUA» + «ADORNO BARCO»; sin 2.ª línea, el color es la última palabra. */
function modeloYColor(descripcion, segunda) {
  if (segunda) return { modelo: titulo(descripcion), color: titulo(segunda) };
  const palabras = descripcion.split(/\s+/);
  if (palabras.length < 2) return { modelo: titulo(descripcion), color: '' };
  return { modelo: titulo(palabras.slice(0, -1).join(' ')), color: titulo(palabras.at(-1)) };
}

/** La foto de la fila: la imagen de la derecha cuya altura cubre la línea del modelo. */
function fotoDeFila(imagenes, y) {
  return imagenes.find((im) => im.x >= X_FOTO_MIN && y >= im.y - 2 && y <= im.y + im.h + 2) ?? null;
}

/** Filas de producto de una página: una línea por talla con su cantidad y coste. */
function lineasDePagina(lines, imagenes, avisos) {
  const cabecera = lines.find((l) => /\bModelo\b/.test(l.text) && /Precio/.test(l.text));
  if (!cabecera) return [];
  const columnas = columnasTallas(cabecera);
  const tallaEn = (x) => columnas.find((c) => Math.abs(c.x - x) <= X_TOLERANCIA_TALLA)?.talla ?? null;
  const resultado = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (l.y >= cabecera.y || !l.items.length || l.items[0].x > X_MODELO_MAX) continue;
    const m = l.items[0].s.trim().match(RE_MODELO);
    const precioIdx = l.items.findIndex((it) => RE_PRECIO.test(it.s.trim()));
    if (!m || precioIdx < 2) continue;
    const pares = Number(l.items[precioIdx - 1].s.trim());
    const coste = parseImporteEs(l.items[precioIdx].s.trim());
    // 2.ª línea: solo texto a la izquierda, antes de la fila siguiente.
    const sig = lines[i + 1];
    const segunda = sig && sig.items.length === 1 && sig.items[0].x <= X_MODELO_MAX && !RE_MODELO.test(sig.items[0].s.trim())
      && !/Cantidad|Importe/.test(sig.text) ? sig.items[0].s.trim() : '';
    const { modelo, color } = modeloYColor(m[2].trim(), segunda);
    const foto = fotoDeFila(imagenes, l.y);
    let leidos = 0;
    for (const it of l.items.slice(precioIdx + 1)) {
      const talla = tallaEn(it.x);
      const cantidad = Number(it.s.trim());
      if (talla === null || !RE_ENTERO.test(it.s.trim()) || !cantidad) continue;
      resultado.push({ marca: MARCA, referencia: m[1], modelo, color, talla, cantidad, coste_cent: coste, pvp_cent: null, ...(foto ? { foto } : {}) });
      leidos += cantidad;
    }
    if (leidos !== pares) avisos.push(`${m[1]} ${modelo} ${color}: se han leído ${leidos} pares por tallas y la fila indica ${pares}.`);
  }
  return resultado;
}

export const batilas = {
  id: 'batilas',
  nombre: 'Batilas',
  detect: (text) => /batilas\.es/i.test(text) || (/Precio €\/par/.test(text) && /Ct\.Pdte\./.test(text)),
  parse({ pages, images = [] }) {
    const avisos = [];
    const lines = pages.flat();
    // Los valores van en la primera línea con fecha tras la cabecera (entre medias puede ir la dirección).
    const cabIdx = lines.findIndex((l) => /^Pedido F\.Pedido/.test(l.text));
    const cab = cabIdx >= 0 ? lines.slice(cabIdx + 1, cabIdx + 5).find((l) => /\b\d{2}\/\d{2}\/\d{4}\b/.test(l.text)) : null;
    const valores = cab ? cab.items.map((i) => i.s.trim()) : [];
    const numero = valores.find((v) => /^\d{4,}$/.test(v)) ?? null;
    const fecha = parseFecha(valores.find((v) => /^\d{2}\/\d{2}\/\d{4}$/.test(v)) ?? '');
    const servicio = valores.find((v) => /\bAL\b/i.test(v)) ?? null;
    const totalItem = lines.flatMap((l) => l.items).find((i) => /^[\d.]+,\d{2}\s*€$/.test(i.s.trim()));
    const lineas = pages.flatMap((p, n) => lineasDePagina(p, images.filter((im) => im.page === n + 1), avisos));
    const cantidad = Number(valores.find((v, i) => i > 2 && RE_ENTERO.test(v)) ?? NaN);
    const leidos = lineas.reduce((s, x) => s + x.cantidad, 0);
    if (Number.isFinite(cantidad) && cantidad !== leidos) avisos.push(`Se han leído ${leidos} pares y el pedido indica ${cantidad}: revisa los productos.`);
    return {
      tipo: 'pedido',
      proveedor: { nombre: 'BATILAS', cif: null },
      numero,
      fecha,
      total_cent: totalItem ? parseImporteEs(totalItem.s.replace('€', '').trim()) : null,
      vencimientos: [],
      pedidos: [],
      albaranes: [],
      fecha_entrega: servicioAFecha(servicio, fecha),
      forma_pago: null,
      lineas,
      avisos,
    };
  },
};
