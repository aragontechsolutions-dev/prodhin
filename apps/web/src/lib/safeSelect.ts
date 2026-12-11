/**
 * Consulta con "relaciones opcionales": si una tabla/columna nueva todavía no
 * existe en la base (migración pendiente) o la caché de esquema de Supabase no
 * la ve, se reintenta SIN esa parte en vez de fallar toda la pantalla.
 *
 *   base:     columnas y relaciones obligatorias
 *   optional: { nombre_tabla: 'nombre_tabla(col1, col2)' }
 *   run:      arma y ejecuta la consulta con el select dado
 *
 * Devuelve los datos y la lista de partes que se omitieron (para avisar).
 */
export async function selectWithOptional<T>(
  base: string,
  optional: Record<string, string>,
  run: (select: string) => PromiseLike<{ data: T | null; error: { message?: string; code?: string } | null }>,
): Promise<{ data: T | null; skipped: string[] }> {
  const active: Record<string, string> = { ...optional };
  const skipped: string[] = [];
  for (let i = 0; i <= Object.keys(optional).length; i++) {
    const select = [base, ...Object.values(active)].join(',\n');
    const { data, error } = await run(select);
    if (!error) return { data, skipped };
    const msg = `${error.message ?? ''}`;
    const culprit = Object.keys(active).find((k) => msg.includes(k));
    if (!culprit) throw error;
    console.warn(`[safeSelect] se omite "${culprit}" (¿falta una migración?):`, msg);
    skipped.push(culprit);
    delete active[culprit];
  }
  throw new Error('No se pudo completar la consulta');
}
