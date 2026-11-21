// Extrae el texto de un PDF reconstruyendo las líneas por posición.
// pdf.js devuelve los fragmentos en orden de dibujado (no de lectura), así que
// agrupamos por coordenada Y y ordenamos por X. Esto da líneas legibles del tipo
// "Fecha Vto. e importe: 25/12/25 577,60 EUR" con las que los parsers trabajan.
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

const Y_TOLERANCE = 3;
// Fotos de producto: pequeñas (las grandes son logotipos o fondos) y con un límite por documento.
const MAX_IMAGE_SIDE = 600;
const MAX_IMAGES = 400;
const PAINT_IMAGE = new Set([OPS.paintImageXObject, OPS.paintJpegXObject]);

/**
 * @typedef {{ y: number, items: { x: number, s: string }[], text: string }} Line
 * @typedef {{ page: number, x: number, y: number, w: number, h: number, width: number, height: number, kind: number, data: Uint8ClampedArray }} PdfImage
 * @typedef {{ pages: Line[][], lines: Line[], text: string, images: PdfImage[] }} PdfText
 */

/**
 * @param {Uint8Array|Buffer} bytes
 * @returns {Promise<PdfText>}
 */
export async function extractPdfText(bytes) {
  const data = bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes);
  const task = getDocument({ data, useSystemFonts: true, isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  const pages = [];
  const images = [];
  try {
    for (let p = 1; p <= doc.numPages; p += 1) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      pages.push(groupIntoLines(content.items));
      if (images.length < MAX_IMAGES) images.push(...await pageImages(page, p));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  const lines = pages.flat();
  return { pages, lines, text: lines.map((l) => l.text).join('\n'), images: images.slice(0, MAX_IMAGES) };
}

const multiply = ([a, b, c, d, e, f], [a1, b1, c1, d1, e1, f1]) => [
  a * a1 + c * b1, b * a1 + d * b1, a * c1 + c * d1, b * c1 + d * d1, a * e1 + c * f1 + e, b * e1 + d * f1 + f,
];

/**
 * Imágenes de la página con su posición (en las mismas coordenadas que el
 * texto: y crece hacia arriba) y sus píxeles. Si una no se puede leer, se omite.
 */
async function pageImages(page, pageNumber) {
  let ops;
  try {
    ops = await page.getOperatorList();
  } catch {
    return [];
  }
  const found = [];
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = multiply(ctm, ops.argsArray[i]);
    else if (PAINT_IMAGE.has(fn)) found.push({ id: ops.argsArray[i][0], x: ctm[4], y: ctm[5], w: Math.abs(ctm[0]), h: Math.abs(ctm[3]) });
  }
  const result = [];
  for (const f of found) {
    const store = String(f.id).startsWith('g_') ? page.commonObjs : page.objs;
    const img = await Promise.race([
      new Promise((resolve) => { store.get(f.id, resolve); }),
      new Promise((resolve) => { setTimeout(resolve, 2000, null).unref?.(); }),
    ]).catch(() => null);
    if (!img?.data || !img.width || !img.height || img.width > MAX_IMAGE_SIDE || img.height > MAX_IMAGE_SIDE) continue;
    result.push({ page: pageNumber, x: f.x, y: f.y, w: f.w, h: f.h, width: img.width, height: img.height, kind: img.kind, data: img.data });
  }
  return result;
}

/** @param {any[]} items */
function groupIntoLines(items) {
  /** @type {Map<number, {x:number,s:string}[]>} */
  const rows = new Map();
  for (const it of items) {
    if (typeof it.str !== 'string' || !it.str.trim()) continue;
    const y = it.transform[5];
    let key;
    for (const k of rows.keys()) {
      if (Math.abs(k - y) <= Y_TOLERANCE) { key = k; break; }
    }
    if (key === undefined) { key = y; rows.set(key, []); }
    rows.get(key).push({ x: it.transform[4], s: it.str });
  }
  return [...rows.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([y, its]) => {
      const sorted = [...its].sort((a, b) => a.x - b.x);
      return { y, items: sorted, text: sorted.map((i) => i.s.trim()).join(' ').replace(/\s+/g, ' ') };
    });
}
