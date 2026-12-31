// Lo que puede abrir cada rol limitado, ruta a ruta. Un rol que no aparece
// aquí no tiene esta restricción (la de cada router sigue aplicando).
//
// Asesor (la gestoría): solo consulta Ventas › Caja diaria, Gastos (con sus
// facturas de proveedor), Stock › Inventario y las vacaciones del equipo.
// Nada de estadísticas, TPV, recepción, catálogo, log, aperturas ni correo.
const ASESOR_GET = Object.freeze([
  /^\/api\/ventas\/(dias|ingresos|dia\/[^/]+)$/,
  /^\/api\/gastos(\/.*)?$/,
  /^\/api\/proveedores(\/.*)?$/,
  /^\/api\/stock\/(inventario|tipos|marcas|fotos|sugerencias)$/,
  /^\/api\/admin\/users$/,
  /^\/api\/admin\/users\/\d+\/vacations$/,
]);

export const ROLE_ALLOWLIST = Object.freeze({ asesor: ASESOR_GET });

const READ_METHODS = new Set(['GET', 'HEAD']);

/** Corta en el servidor lo que un rol limitado no debe ver (no solo se esconde en pantalla). */
export function limitToAllowlist(allowlist = ROLE_ALLOWLIST) {
  return (req, res, next) => {
    const patterns = req.user && allowlist[req.user.role];
    if (!patterns) return next();
    const path = req.originalUrl.split('?')[0].replace(/\/+$/, '');
    if (READ_METHODS.has(req.method) && patterns.some((p) => p.test(path))) return next();
    return res.status(403).json({ ok: false, error: 'No tienes permiso para esta sección.', code: 'FORBIDDEN' });
  };
}

/** Para el Asesor, la lista del equipo lleva solo lo necesario para ver vacaciones. */
export const vacationView = (member) => ({
  id: member.id,
  name: member.name,
  role: member.role,
  status: member.status,
  onVacationUntil: member.onVacationUntil ?? null,
  nextVacation: member.nextVacation ?? null,
});
