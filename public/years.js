import { h } from './dom.js';

// Selector de año (Gastos, Caja diaria y Estadísticas): un botón por año.
// La lista llega con los datos, así que el año nuevo aparece solo.

export function yearPicker(label = 'Año') {
  return h('div', { class: 'segmented year-picker', role: 'group', 'aria-label': label, 'data-years': '', hidden: true });
}

/** Pinta los años y marca los elegidos. Conserva el foco del teclado. */
export function syncYearPicker(root, years, selected) {
  const box = root.querySelector('[data-years]');
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.year : null;
  const all = [...new Set([...years, ...selected])].sort((a, b) => a - b);
  box.hidden = all.length === 0;
  box.replaceChildren(...all.map((y) => h('button', {
    type: 'button', 'data-year': String(y), 'aria-pressed': String(selected.includes(y)), text: String(y),
  })));
  if (focused) box.querySelector(`[data-year="${focused}"]`)?.focus();
}

/** «2026», «2026 y 2027», «2026, 2027 y 2028». */
export function yearsLabel(years) {
  return years.length < 2 ? String(years[0] ?? '') : `${years.slice(0, -1).join(', ')} y ${years.at(-1)}`;
}

/** Añade o quita un año de la selección; siempre queda al menos uno. */
export function toggleYear(selected, year) {
  if (!selected.includes(year)) return [...selected, year].sort((a, b) => a - b);
  return selected.length > 1 ? selected.filter((y) => y !== year) : selected;
}
