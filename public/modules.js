// Mapa de módulos y submódulos. `roles` limita quién lo ve; sin `roles`, lo ve
// cualquier usuario con sesión. La API aplica los mismos permisos (el Asesor,
// además, solo puede abrir lo de src/auth/role-access.js).
const STAFF = Object.freeze(['admin', 'empleado']);
export const MODULES = Object.freeze([
  {
    slug: 'ventas',
    name: 'Ventas',
    icon: 'shop',
    tone: 'ventas',
    summary: 'Lo que vendemos en la tienda y en la web.',
    submodules: [
      // Hasta que esté el TPV, las ventas se apuntan por día y turno.
      { slug: 'caja', name: 'Caja diaria', icon: 'coin', summary: 'Solo para días sin TPV: ventas por turno y método, a mano o importadas de la app antigua.', to: 'caja' },
      // Pantalla completa para la caja: solo quien vende (el Asesor no la ve).
      { slug: 'tpv', name: 'TPV', icon: 'cardPos', summary: 'Caja de la tienda: cobros, cambios, clientes y cierres de caja.', to: 'tpv', roles: ['admin', 'empleado'] },
      { slug: 'web', name: 'Web', icon: 'global', summary: 'Pedidos y ventas de la tienda online.', roles: STAFF },
    ],
  },
  {
    slug: 'gastos',
    name: 'Gastos',
    icon: 'wallet',
    tone: 'gastos',
    summary: 'Todo lo que sale, en una sola tabla con su tipo de gasto.',
    // Sin submenús: una sola tabla; cada gasto lleva su tipo (con su color).
    view: 'gastos',
    countLabel: 'Una sola tabla',
    submodules: [],
    chips: [
      { name: 'Recurrentes', icon: 'repeat', className: 'cat-chip cat-recurrente' },
      { name: 'Esporádicos', icon: 'flash', className: 'cat-chip cat-esporadico' },
      { name: 'Proveedores', icon: 'truck', className: 'cat-chip cat-proveedor' },
    ],
  },
  {
    slug: 'stock',
    name: 'Stock',
    icon: 'box',
    tone: 'stock',
    summary: 'Inventario y entrada de mercancía leyendo pedidos y facturas en PDF.',
    submodules: [
      { slug: 'inventario', name: 'Inventario', icon: 'archive', summary: 'Existencias por marca, modelo, talla y color, con su código de barras.', to: 'inventario' },
      { slug: 'recepcion', name: 'Recepción', icon: 'truck', summary: 'Mercancía en camino: imprime las etiquetas, marca lo que falte y pásalo a stock.', to: 'recepcion', roles: STAFF },
      {
        slug: 'importar',
        name: 'Importar pedido o factura',
        icon: 'docDown',
        summary: 'Sube el PDF: se registra el documento con sus vencimientos y sus productos quedan pendientes de recibir.',
        to: 'recepcion',
        query: 'accion=importar',
        roles: STAFF,
      },
    ],
  },
  {
    slug: 'estadisticas',
    name: 'Estadísticas',
    icon: 'chart',
    tone: 'estadisticas',
    roles: STAFF,
    summary: 'Ventas, objetivos, métodos de pago, clientes y horas fuertes.',
    // Sin submenús: un solo panel.
    view: 'estadisticas',
    countLabel: 'Un solo panel',
    submodules: [],
    chips: [
      { name: 'Ventas y objetivo', icon: 'chart' },
      { name: 'Métodos de pago', icon: 'coin' },
      { name: 'Clientes', icon: 'people' },
      { name: 'Horas y turnos', icon: 'clock' },
    ],
  },
  {
    slug: 'admin',
    name: 'Admin',
    icon: 'shield',
    tone: 'admin',
    roles: ['admin', 'asesor'],
    badge: 'Administración',
    summaryByRole: { asesor: 'Las vacaciones de cada persona del equipo: saldo del año y periodos (solo consulta).' },
    summary: 'Equipo, turnos, accesos, vacaciones, catálogo de productos, log de acciones, asistente de correo y sistema antiguo.',
    // `to` enlaza con una pantalla ya construida. Cada persona se gestiona
    // desde Usuarios: altas, bajas, roles, contraseñas, turno y vacaciones.
    submodules: [
      {
        slug: 'usuarios',
        name: 'Usuarios',
        icon: 'people',
        summary: 'Altas, bajas, roles y contraseñas; el turno de cada persona, sus vacaciones y horas bonificadas.',
        to: 'usuarios',
      },
      {
        slug: 'aperturas',
        name: 'Aperturas extra',
        icon: 'calendar',
        summary: 'Sábados por la tarde y domingos que abrimos de forma puntual, y quién los trabaja (+7 h de descanso).',
        to: 'aperturas',
      },
      {
        slug: 'catalogo',
        name: 'Catálogo',
        icon: 'box',
        summary: 'Tipos de producto y sus tallas, subtipos y fabricantes: lo que se ofrece al dar de alta un producto.',
        to: 'catalogo',
      },
      {
        slug: 'log',
        name: 'Log de acciones',
        icon: 'shield',
        summary: 'Todo lo que se hace en la aplicación: quién, cuándo, qué campo y su valor antes y después.',
        to: 'log',
      },
      {
        slug: 'asistente',
        name: 'Asistente de correo',
        icon: 'sms',
        summary: 'Lo que hizo solo con el correo: facturas y gastos que registró, correos que marcó como leídos y qué quedó por revisar.',
        to: 'asistente',
      },
      {
        slug: 'antiguo',
        name: 'Sistema antiguo',
        icon: 'repeat',
        summary: 'Lo que se apunta en gestiondegastos llega solo cada día: caja, gastos y sus PDF. Aquí se decide lo que cambió o no está claro.',
        to: 'antiguo',
      },
      {
        slug: 'banco',
        name: 'Banco',
        icon: 'wallet',
        summary: 'Conexión de solo lectura con la cuenta de BBVA: permiso, cuentas y cuándo hay que renovarlo.',
        to: 'banco',
      },
      {
        slug: 'vacaciones',
        name: 'Vacaciones',
        icon: 'sun',
        summary: 'Saldo del año y periodos de vacaciones de cada persona del equipo (solo consulta).',
        to: 'vacaciones',
        roles: ['asesor'],
      },
      // Todo lo demás de Admin es solo del Administrador.
    ].map((sub) => (sub.roles ? sub : { ...sub, roles: ['admin'] })),
  },
]);

export const ROLE_LABELS = Object.freeze({ admin: 'Administrador', asesor: 'Asesor', empleado: 'Empleado' });

/** El Asesor solo consulta (y solo las secciones que tiene abiertas). */
export const isReadOnly = (user) => user?.role === 'asesor';

const allowed = (item, role) => !item.roles || item.roles.includes(role);

/** Módulos que ve un rol, con solo los submódulos que puede abrir. */
export function modulesForRole(role) {
  return MODULES.filter((module) => allowed(module, role))
    .map((module) => ({
      ...module,
      summary: module.summaryByRole?.[role] ?? module.summary,
      submodules: module.submodules.filter((sub) => allowed(sub, role)),
    }));
}
