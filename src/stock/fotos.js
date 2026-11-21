import zlib from 'node:zlib';

// Fotos de producto sacadas de los PDF de los proveedores (p. ej. Batilas pone
// una por fila del pedido). Se guardan por marca + referencia + color, así
// valen para todas las tallas y para pedidos siguientes del mismo producto.

const MAX_SIDE = 240; // miniatura: más grande no aporta nada en la lista
const KIND_RGB = 2;
const KIND_RGBA = 3;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Clave de la foto: «marca|referencia|color» en minúsculas. */
export const claveFoto = ({ marca, referencia, color }) => `${norm(marca)}|${norm(referencia)}|${norm(color)}`;

/** La misma clave calculada en SQL a partir de las columnas de inventory_items (alias a). */
export const CLAVE_FOTO_SQL = `lower(regexp_replace(btrim(a.brand), '\\s+', ' ', 'g')) || '|' || lower(regexp_replace(btrim(a.reference), '\\s+', ' ', 'g')) || '|' || lower(regexp_replace(btrim(a.color), '\\s+', ' ', 'g'))`;

/* ---------- PNG ---------- */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/**
 * Píxeles de pdf.js (RGB o RGBA, 8 bits) → PNG RGBA, reducido si es grande.
 * Devuelve null si el formato no es uno de esos.
 */
export function pngDeImagen({ width, height, kind, data }) {
  const canales = kind === KIND_RGBA ? 4 : kind === KIND_RGB ? 3 : 0;
  if (!canales || !data || data.length < width * height * canales) return null;
  const escala = Math.min(1, MAX_SIDE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * escala));
  const h = Math.max(1, Math.round(height * escala));
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const sy = Math.min(height - 1, Math.floor(y / escala));
    raw[y * (w * 4 + 1)] = 0; // sin filtro
    for (let x = 0; x < w; x += 1) {
      const sx = Math.min(width - 1, Math.floor(x / escala));
      const src = (sy * width + sx) * canales;
      const dst = y * (w * 4 + 1) + 1 + x * 4;
      raw[dst] = data[src];
      raw[dst + 1] = data[src + 1];
      raw[dst + 2] = data[src + 2];
      raw[dst + 3] = canales === 4 ? data[src + 3] : 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 6; // RGBA
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/* ---------- Guardar y leer ---------- */

/**
 * Guarda las fotos que traen las líneas leídas de un PDF (`foto` = imagen de
 * pdf.js) y las cambia por `foto_clave`, que es lo que viaja al navegador.
 * La foto nueva sustituye a la anterior del mismo producto.
 */
export async function guardarFotosDeLineas(db, lineas = []) {
  const pngs = new Map();
  const guardadas = new Set();
  const resultado = [];
  for (const { foto, ...linea } of lineas) {
    if (!foto) {
      resultado.push(linea);
      continue;
    }
    if (!pngs.has(foto)) pngs.set(foto, pngDeImagen(foto));
    const png = pngs.get(foto);
    if (!png) {
      resultado.push(linea);
      continue;
    }
    const clave = claveFoto(linea);
    if (!guardadas.has(clave)) {
      await db.query(
        `INSERT INTO product_photos (key, mime, data) VALUES ($1, 'image/png', $2)
         ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, mime = EXCLUDED.mime, updated_at = NOW()`,
        [clave, png],
      );
      guardadas.add(clave);
    }
    resultado.push({ ...linea, foto_clave: clave });
  }
  return resultado;
}

/** Si en la revisión se cambió la marca, la referencia o el color, la foto pasa a la clave nueva. */
export async function copiarFoto(db, desde, hasta) {
  if (!desde || !hasta || desde === hasta) return;
  await db.query(
    `INSERT INTO product_photos (key, mime, data) SELECT $2, mime, data FROM product_photos WHERE key = $1
     ON CONFLICT (key) DO NOTHING`,
    [desde, hasta],
  );
}

export async function leerFoto(db, clave) {
  return (await db.query('SELECT mime, data FROM product_photos WHERE key = $1', [String(clave ?? '').slice(0, 400)])).rows[0] ?? null;
}
