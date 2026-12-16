// Conexión con el banco guardada en la base de datos: la sesión de Enable
// Banking, hasta cuándo vale el permiso y las cuentas autorizadas. Y el
// «state» de un solo uso que protege la vuelta desde el banco.
import { randomBytes } from 'node:crypto';
import { enmascararIban } from './cliente.js';

const DIA_MS = 86400000;
export const DIAS_AVISO = 14;
const STATE_MINUTOS = 30;

export async function crearState(db, userId) {
  const state = randomBytes(32).toString('base64url');
  // Solo vale el último «state» de cada usuario (y se limpian los viejos de todos).
  await db.query("DELETE FROM bank_auth_states WHERE user_id = $1 OR created_at < NOW() - INTERVAL '1 day'", [userId]);
  await db.query('INSERT INTO bank_auth_states (state, user_id) VALUES ($1, $2)', [state, userId]);
  return state;
}

/** Gasta el «state»: vale una vez, para quien lo pidió y durante 30 minutos. */
export async function consumirState(db, state, userId) {
  if (typeof state !== 'string' || !state) return false;
  const r = await db.query(
    `DELETE FROM bank_auth_states WHERE state = $1 RETURNING user_id,
            created_at > NOW() - make_interval(mins => $2) AS vigente`,
    [state, STATE_MINUTOS],
  );
  const fila = r.rows[0];
  return Boolean(fila && fila.vigente && fila.user_id === userId);
}

export async function conexionActiva(db) {
  return (await db.query(
    `SELECT c.*, u.name AS conectada_por FROM bank_connections c LEFT JOIN users u ON u.id = c.created_by
      WHERE c.status = 'activa' ORDER BY c.created_at DESC LIMIT 1`,
  )).rows[0] ?? null;
}

/** Guarda la sesión nueva y da por cerradas las anteriores (que se cierran también en el banco). */
export async function guardarConexion(pool, sesion, userId) {
  const cuentas = (sesion.accounts ?? []).map((a) => ({
    uid: a.uid ?? null, iban: a.account_id?.iban ?? null, nombre: a.name ?? a.product ?? null, moneda: a.currency ?? null,
  }));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const anteriores = (await client.query(
      "UPDATE bank_connections SET status = 'cerrada', closed_at = NOW() WHERE status = 'activa' RETURNING session_id",
    )).rows.map((r) => r.session_id);
    await client.query(
      `INSERT INTO bank_connections (session_id, aspsp, valid_until, accounts, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [sesion.session_id, sesion.aspsp?.name ?? '', sesion.access?.valid_until, JSON.stringify(cuentas), userId],
    );
    await client.query('COMMIT');
    return anteriores;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function cerrarConexion(db, sessionId) {
  await db.query("UPDATE bank_connections SET status = 'cerrada', closed_at = NOW() WHERE session_id = $1", [sessionId]);
}

/** Lo que ve la pantalla: estado, días que quedan, aviso de renovación y cuentas tapadas. */
export function describirConexion(fila, ahora = new Date()) {
  if (!fila) return null;
  const hasta = new Date(fila.valid_until);
  const restanteMs = hasta - ahora;
  const caducada = restanteMs <= 0;
  const dias = Math.max(0, Math.ceil(restanteMs / DIA_MS));
  return {
    estado: caducada ? 'caducada' : fila.status,
    banco: fila.aspsp,
    valido_hasta: hasta.toISOString(),
    dias_restantes: dias,
    aviso: caducada || restanteMs <= DIAS_AVISO * DIA_MS,
    cuentas: (fila.accounts ?? []).map((c) => ({ iban: enmascararIban(c.iban), nombre: c.nombre, moneda: c.moneda })),
    conectada_por: fila.conectada_por ?? null,
    desde: fila.created_at ? new Date(fila.created_at).toISOString() : null,
  };
}
