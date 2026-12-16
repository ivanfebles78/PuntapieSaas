// Cliente de Enable Banking (acceso PSD2 de solo lectura a la cuenta de BBVA).
// Cada petición va firmada con un JWT RS256 hecho con la clave privada de la
// aplicación registrada en Enable Banking; la clave nunca sale del servidor.
// Docs: https://enablebanking.com/docs/api/reference/
import { createSign } from 'node:crypto';

const JWT_SEGUNDOS = 3600; // la API admite hasta 24 h; una hora basta
const MARGEN_PERMISO_S = 60; // pedimos un poco menos del máximo del banco
const TIEMPO_MAX_MS = 30_000;

export class ErrorBanco extends Error {
  constructor(message, { status = 502, code = 'BANK_ERROR', detalle = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.detalle = detalle;
  }
}

/** La clave suele guardarse en una sola línea con «\n» escritos: se devuelven los saltos reales. */
export function leerClavePrivada(valor) {
  const texto = String(valor ?? '').replace(/\\n/g, '\n').trim();
  return texto ? `${texto}\n` : '';
}

export const bancoConfigurado = (config) => Boolean(config.banco?.appId && config.banco?.privateKey);

/** «ES7600000000001234567890» → «ES76 •••• 7890». */
export function enmascararIban(iban) {
  if (!iban) return null;
  const limpio = String(iban).replace(/\s+/g, '');
  return `${limpio.slice(0, 4)} •••• ${limpio.slice(-4)}`;
}

const base64url = (valor) => Buffer.from(typeof valor === 'string' ? valor : JSON.stringify(valor)).toString('base64url');

/** JWT para la cabecera Authorization: kid = id de la aplicación, firmado con su clave privada. */
export function firmarJwt(banco, ahora = new Date()) {
  const iat = Math.floor(ahora.getTime() / 1000);
  const cuerpo = `${base64url({ typ: 'JWT', alg: 'RS256', kid: banco.appId })}.${base64url({
    iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + JWT_SEGUNDOS,
  })}`;
  const firma = createSign('RSA-SHA256').update(cuerpo).sign(banco.privateKey).toString('base64url');
  return `${cuerpo}.${firma}`;
}

async function leerRespuesta(res) {
  const texto = await res.text();
  try {
    return texto ? JSON.parse(texto) : null;
  } catch {
    return { message: texto.slice(0, 200) };
  }
}

/**
 * Cliente con las llamadas que usa la app. `fetchImpl` se inyecta en las
 * pruebas para no salir a internet.
 */
export function crearClienteBanco(banco, fetchImpl = fetch) {
  async function pedir(method, ruta, body) {
    let jwt;
    try {
      jwt = firmarJwt(banco);
    } catch (error) {
      throw new ErrorBanco('La clave privada de Enable Banking no es válida: revisa ENABLE_BANKING_PRIVATE_KEY.', { detalle: error.message });
    }
    let res;
    try {
      res = await fetchImpl(`${banco.url}${ruta}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIEMPO_MAX_MS),
      });
    } catch (error) {
      throw new ErrorBanco('No se pudo contactar con Enable Banking. Prueba otra vez en unos minutos.', { detalle: error.message });
    }
    const datos = await leerRespuesta(res);
    if (!res.ok) {
      const motivo = [datos?.error, datos?.message].filter(Boolean).join(': ') || `HTTP ${res.status}`;
      // El detalle de Enable Banking solo va al log del servidor, no a la pantalla.
      throw new ErrorBanco('El banco no ha aceptado la petición. Prueba otra vez y, si sigue, revisa el log del servidor.', { detalle: `${method} ${ruta.split('?')[0]} → ${motivo}` });
    }
    return datos;
  }

  return {
    /** Datos del banco (nombre exacto, tipos de usuario y días máximos de permiso). */
    async datosDelBanco() {
      const q = new URLSearchParams({ country: banco.pais, psu_type: banco.psuType });
      const { aspsps = [] } = await pedir('GET', `/aspsps?${q}`);
      const encontrado = aspsps.find((a) => a.name === banco.aspsp && a.country === banco.pais);
      if (!encontrado) {
        throw new ErrorBanco(`Enable Banking no ofrece «${banco.aspsp}» (${banco.pais}) para ${banco.psuType === 'business' ? 'empresas' : 'particulares'}.`, { code: 'BANK_NOT_FOUND' });
      }
      return encontrado;
    },

    /** Hasta cuándo pedir permiso: lo que queremos, sin pasar del máximo del banco. */
    async validoHasta(ahora = new Date()) {
      const datos = await this.datosDelBanco();
      const queremos = banco.diasPermiso * 86400;
      const segundos = Math.min(queremos, (datos.maximum_consent_validity ?? queremos)) - MARGEN_PERMISO_S;
      return new Date(ahora.getTime() + segundos * 1000);
    },

    /** Empieza la autorización: devuelve la dirección del banco a la que hay que ir. */
    async iniciarAutorizacion({ state, redirectUrl, validoHasta }) {
      const r = await pedir('POST', '/auth', {
        access: { valid_until: validoHasta.toISOString() },
        aspsp: { name: banco.aspsp, country: banco.pais },
        state,
        redirect_url: redirectUrl,
        psu_type: banco.psuType,
        language: 'es',
      });
      // Solo se manda al navegador a una dirección https (nunca javascript: ni similares).
      let url;
      try {
        url = new URL(r?.url);
      } catch {
        url = null;
      }
      if (url?.protocol !== 'https:') throw new ErrorBanco('Enable Banking no ha devuelto una dirección válida del banco.', { detalle: String(r?.url ?? '').slice(0, 100) });
      return url.href;
    },

    /** Cambia el código de la vuelta por una sesión con las cuentas autorizadas. */
    crearSesion: (code) => pedir('POST', '/sessions', { code }),

    cerrarSesion: (sessionId) => pedir('DELETE', `/sessions/${encodeURIComponent(sessionId)}`),
  };
}
