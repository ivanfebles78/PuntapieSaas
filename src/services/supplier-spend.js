// Gasto por proveedor: las facturas de proveedor de la tabla de Gastos (cada
// vencimiento en su mes, como en la gráfica de gastos), sumadas por proveedor
// y mes, de más a menos gasto.

const SUFIJO_FACTURA = /\s*·\s*Fra\..*$/;

/** Nombre del proveedor de una fila de gastos (las antiguas solo traen «Nombre · Fra. 123»). */
const proveedorDe = (item) => (item.supplier ?? String(item.name ?? '').replace(SUFIJO_FACTURA, '')).trim() || 'Sin nombre';

/**
 * @param {{category: string, month: string, amountCents: number, supplier?: string, name?: string, docId?: number}[]} items
 * @param {string[]} months  meses del periodo («2026-11»), en orden
 */
export function computeSupplierSpend(items, months) {
  const indice = new Map(months.map((m, i) => [m, i]));
  const porNombre = new Map();
  for (const item of items) {
    if (item.category !== 'proveedor' || !indice.has(item.month) || !item.amountCents) continue;
    const nombre = proveedorDe(item);
    const clave = nombre.toLocaleLowerCase('es');
    const fila = porNombre.get(clave) ?? { name: nombre, months: months.map(() => 0), docs: new Set() };
    fila.months[indice.get(item.month)] += item.amountCents;
    fila.docs.add(item.docId ?? item.id);
    porNombre.set(clave, fila);
  }
  const totalCents = [...porNombre.values()].reduce((t, f) => t + f.months.reduce((a, b) => a + b, 0), 0);
  const rows = [...porNombre.values()]
    .map((f) => {
      const total = f.months.reduce((a, b) => a + b, 0);
      return {
        name: f.name,
        months: f.months,
        totalCents: total,
        invoices: f.docs.size,
        activeMonths: f.months.filter(Boolean).length,
        share: totalCents ? total / totalCents : 0,
      };
    })
    .sort((a, b) => b.totalCents - a.totalCents || a.name.localeCompare(b.name, 'es'));
  return {
    months,
    rows,
    monthTotals: months.map((_, i) => rows.reduce((t, r) => t + r.months[i], 0)),
    totalCents,
  };
}
