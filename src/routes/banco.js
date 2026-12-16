import { Router } from 'express';
import { HttpError, httpErrorHandler } from '../http-error.js';
import { bancoConfigurado, crearClienteBanco, ErrorBanco } from '../banco/cliente.js';
import {
  cerrarConexion, conexionActiva, consumirState, crearState, describirConexion, guardarConexion,
} from '../banco/conexion.js';
import { auditFrom } from '../services/audit.js';

// Admin › Banco: conectar la cuenta de BBVA por PSD2 (Enable Banking), ver
// hasta cuándo vale el permiso y desconectarla. Solo el Administrador.
//
// Flujo: «Conectar» → la API devuelve la dirección de BBVA → el Administrador
// entra allí con su clave y confirma en el móvil → BBVA vuelve a
// /app/admin/banco?code=…&state=… → la pantalla lo manda a POST /vuelta.

const handle = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const MAX_CODIGO = 512;
const MOTIVOS_RECHAZO = Object.freeze({
  access_denied: 'Se canceló en el banco o no se dio permiso: la cuenta no se ha conectado.',
});
const RECHAZO_GENERICO = 'El banco no dio permiso: la cuenta no se ha conectado. Prueba otra vez.';
/** Para el log: el final de la sesión basta para identificarla. */
const corto = (sessionId) => `…${String(sessionId).slice(-6)}`;

export function bancoRouter({ pool, config, log = console, fetchImpl = fetch }) {
  const router = Router();
  const audit = auditFrom(pool, log);
  const cliente = () => crearClienteBanco(config.banco, fetchImpl);
  const redirectUrl = `${config.appUrl}/app/admin/banco`;

  const estado = async () => ({
    configurado: bancoConfigurado(config),
    banco: config.banco.aspsp,
    redirect_url: redirectUrl,
    conexion: describirConexion(await conexionActiva(pool)),
  });

  const exigirConfiguracion = () => {
    if (!bancoConfigurado(config)) {
      throw new HttpError(409, 'Falta configurar Enable Banking (ENABLE_BANKING_APP_ID y ENABLE_BANKING_PRIVATE_KEY en Railway).', 'NOT_CONFIGURED');
    }
  };

  /** Cierra en el banco una sesión vieja; si falla, se apunta y se sigue (en la app ya está cerrada). */
  const cerrarEnBanco = async (sessionId) => {
    try {
      await cliente().cerrarSesion(sessionId);
    } catch (error) {
      log.warn?.(`[banco] No se pudo cerrar la sesión ${corto(sessionId)} en el banco:`, error.detalle ?? error.message);
    }
  };

  router.get('/estado', handle(async (_req, res) => {
    res.json({ ok: true, data: await estado() });
  }));

  router.post('/conectar', handle(async (req, res) => {
    exigirConfiguracion();
    const api = cliente();
    const validoHasta = await api.validoHasta();
    const state = await crearState(pool, req.user.id);
    const url = await api.iniciarAutorizacion({ state, redirectUrl, validoHasta });
    res.json({ ok: true, data: { url } });
  }));

  router.post('/vuelta', handle(async (req, res) => {
    exigirConfiguracion();
    const { code, state, error } = req.body ?? {};
    if (!(await consumirState(pool, state, req.user.id))) {
      throw new HttpError(400, 'Esta vuelta del banco no es válida o ha caducado. Pulsa «Conectar BBVA» otra vez.', 'INVALID_STATE');
    }
    if (error) {
      throw new HttpError(400, MOTIVOS_RECHAZO[error] ?? RECHAZO_GENERICO, 'BANK_DENIED');
    }
    if (typeof code !== 'string' || !code || code.length > MAX_CODIGO) throw new HttpError(400, 'Falta el código del banco.', 'INVALID_CODE');
    const sesion = await cliente().crearSesion(code);
    if (!sesion?.session_id || !sesion.access?.valid_until) throw new ErrorBanco('El banco no ha devuelto una sesión válida.');
    const anteriores = await guardarConexion(pool, sesion, req.user.id);
    await Promise.all(anteriores.map(cerrarEnBanco));
    const data = await estado();
    const c = data.conexion;
    await audit(req, {
      area: 'banco', action: 'conectar', target: `Cuenta de ${c?.banco ?? config.banco.aspsp}`, changes: [
        { field: 'Permiso hasta', from: null, to: c?.valido_hasta?.slice(0, 10) ?? '—' },
        { field: 'Cuentas', from: null, to: c?.cuentas.map((x) => x.iban).join(', ') || '—' },
      ],
    });
    res.json({ ok: true, data });
  }));

  router.post('/desconectar', handle(async (req, res) => {
    const actual = await conexionActiva(pool);
    if (actual) {
      await cerrarConexion(pool, actual.session_id);
      await cerrarEnBanco(actual.session_id);
      await audit(req, { area: 'banco', action: 'desconectar', target: `Cuenta de ${actual.aspsp}` });
    }
    res.json({ ok: true, data: await estado() });
  }));

  router.use((error, _req, _res, next) => {
    if (error instanceof ErrorBanco) {
      log.error('[banco]', error.message, error.detalle ?? '');
      return next(new HttpError(error.status, error.message, error.code));
    }
    return next(error);
  });
  router.use(httpErrorHandler);
  return router;
}
