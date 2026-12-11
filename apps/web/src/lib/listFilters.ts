/** Fecha local "YYYY-MM-DD" de un ISO (o null). */
export function localDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Filtro de fecha de las listas:
 *  - sin fechas → todo
 *  - solo "desde" → ese día puntual
 *  - "desde" y "hasta" → el rango (inclusive)
 *  - solo "hasta" → hasta ese día
 */
export function inDateFilter(iso: string | null | undefined, from: string, to: string): boolean {
  if (!from && !to) return true;
  const day = localDay(iso);
  if (!day) return false;
  if (from && !to) return day === from;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

/** Búsqueda sin distinguir mayúsculas ni tildes en uno o más campos. */
export function matchesSearch(q: string, ...fields: (string | number | null | undefined)[]): boolean {
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const needle = norm(q.trim());
  if (!needle) return true;
  return fields.some((f) => f != null && norm(String(f)).includes(needle));
}

/** Orden: lo más reciente primero (sin fecha al final). */
export function byNewest<T>(getIso: (x: T) => string | null | undefined) {
  return (a: T, b: T) => (getIso(b) ?? '').localeCompare(getIso(a) ?? '');
}
