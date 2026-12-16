import express from 'express';
import { fileURLToPath } from 'node:url';
import { attachUser, forbidReadOnlyWrites, requireAuth, requirePasswordChanged, requireRole } from './auth/middleware.js';
import { READ_ONLY_ROLES } from './roles.js';
import { limitToAllowlist } from './auth/role-access.js';
import { adminRouter } from './routes/admin.js';
import { antiguoRouter } from './routes/antiguo.js';
import { bancoRouter } from './routes/banco.js';
import { authRouter } from './routes/auth.js';
import { correoRouter } from './routes/correo.js';
import { estadisticasRouter } from './routes/estadisticas.js';
import { garantiasRouter } from './routes/garantias.js';
import { reservasRouter } from './routes/reservas.js';
import { gastosRouter } from './routes/gastos.js';
import { proveedoresRouter } from './routes/proveedores.js';
import { stockRouter } from './routes/stock.js';
import { tpvRouter } from './routes/tpv.js';
import { ventasRouter } from './routes/ventas.js';
import { createMailer } from './services/mail.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const JSON_LIMIT = '64kb';
const ALTA_STOCK = '/api/stock/alta/';
const IMAGE_MAX_AGE = '30d';

export function createApp({ pool, config, log = console, mailer = createMailer(config, log), bancoFetch = fetch }) {
  const app = express();
  app.disable('x-powered-by');
  // Railway pone un proxy TLS delante: necesario para cookies "secure" y rate limit por IP.
  app.set('trust proxy', 1);

  // El alta de inventario manda hasta 2000 filas: su JSON lo lee la ruta, ya con sesión y con más margen.
  const json = express.json({ limit: JSON_LIMIT });
  app.use((req, res, next) => (req.path.startsWith(ALTA_STOCK) ? next() : json(req, res, next)));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    if (config.isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, data: { status: 'ok' } });
    } catch (error) {
      log.error('[health] Base de datos no disponible:', error.message);
      res.status(503).json({ ok: false, error: 'Base de datos no disponible.' });
    }
  });

  app.use('/api', attachUser(pool, config.cookieName));
  app.use('/api/auth', authRouter({ pool, config, mailer, log }));
  // A partir de aquí, todo exige haber cambiado la contraseña inicial, y el
  // Asesor solo puede leer.
  // El Asesor, además, solo abre Caja diaria, Gastos, Inventario y vacaciones.
  const guard = [requireAuth, requirePasswordChanged, forbidReadOnlyWrites(READ_ONLY_ROLES), limitToAllowlist()];
  app.use('/api/admin', ...guard, adminRouter({ pool, config, mailer, log }));
  // Gastos y Estadísticas: los ven los tres roles; cambian Administrador y Empleado.
  app.use('/api/gastos', ...guard, requireRole('admin', 'asesor', 'empleado'), gastosRouter({ pool, log }));
  app.use('/api/estadisticas', ...guard, requireRole('admin', 'asesor', 'empleado'), estadisticasRouter({ pool, log }));
  // Pagos a proveedores (facturas, pedidos, previsión): mismos permisos que Gastos.
  // Caja diaria (ventas por día, turno y método) hasta que esté el TPV.
  app.use('/api/ventas', ...guard, requireRole('admin', 'asesor', 'empleado'), ventasRouter({ pool, log }));
  app.use('/api/proveedores', ...guard, requireRole('admin', 'asesor', 'empleado'), proveedoresRouter({ pool, config, log }));
  // Stock (inventario, recepción y etiquetas): lo ven los tres roles; recibe mercancía también el Empleado.
  app.use('/api/stock', ...guard, requireRole('admin', 'asesor', 'empleado'), stockRouter({ pool, config, log }));
  // TPV: venta en la caja. Lo usan quienes venden (el Asesor solo podría consultar tickets).
  app.use('/api/tpv', ...guard, requireRole('admin', 'asesor', 'empleado'), tpvRouter({ pool, config, log }));
  // Garantías: productos devueltos como defectuosos (cuarentena, reclamación al proveedor y resolución).
  app.use('/api/garantias', ...guard, requireRole('admin', 'asesor', 'empleado'), garantiasRouter({ pool, log }));
  // Reservas: productos apartados sin pagar (restan de lo disponible para vender hasta que vencen).
  app.use('/api/reservas', ...guard, requireRole('admin', 'asesor', 'empleado'), reservasRouter({ pool, config, log }));
  // Correo: revisión diaria del buzón (facturas, pedidos y gastos) y lo que queda para revisar.
  app.use('/api/correo', ...guard, requireRole('admin', 'asesor', 'empleado'), correoRouter({ pool, config, log }));

  // Sistema antiguo (gestiondegastos): sincronización de ventas y gastos mientras se siga usando.
  app.use('/api/antiguo', ...guard, requireRole('admin', 'asesor'), antiguoRouter({ pool, config, log }));
  // Banco (PSD2 vía Enable Banking): conectar la cuenta y ver el permiso. Solo el Administrador.
  app.use('/api/banco', ...guard, requireRole('admin'), bancoRouter({ pool, config, log, fetchImpl: bancoFetch }));

  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: 'Ruta no encontrada.' });
  });

  app.use('/img', express.static(`${PUBLIC_DIR}/img`, { maxAge: IMAGE_MAX_AGE }));
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', etag: true, maxAge: 0 }));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile('index.html', { root: PUBLIC_DIR });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, _req, res, _next) => {
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ ok: false, error: 'JSON no válido.' });
    }
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ ok: false, error: 'Es demasiado grande para enviarlo de una vez.', code: 'TOO_BIG' });
    }
    log.error('[error]', error);
    return res.status(500).json({ ok: false, error: 'Error interno del servidor.' });
  });

  return app;
}
