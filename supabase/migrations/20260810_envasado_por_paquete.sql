-- ============================================================
-- PRODHIN — Venta parcial de envasados (por paquete) para supermercados
-- Ejecutar en el SQL Editor de Supabase (después de 20260809).
--
-- Los envasados ahora se pueden vender por PAQUETE (menos de lo que trae una
-- caja plástica). El stock de envasados pasa a contarse en paquetes
-- (1 caja = packages_per_box paquetes). Los sueltos siguen igual (en cp).
--
--  * delivery_items.packages: paquetes realmente entregados (envasado).
--    NULL = línea "caja completa" (= cajas_plasticas × packages_per_box) o suelto.
--  * cajas_plasticas sigue siendo las CAJAS físicas dejadas (para el saldo de
--    cajas en el local).
--  * La vista truck_stock_current ahora devuelve el stock en la unidad base:
--    paquetes para envasado, cajas plásticas para suelto (+ columna is_packaged).
-- ============================================================

ALTER TABLE public.delivery_items
  ADD COLUMN IF NOT EXISTS packages integer
    CHECK (packages IS NULL OR packages >= 0);

-- ── Vista de stock: por paquete en envasados, por cp en sueltos ─────
CREATE OR REPLACE VIEW public.truck_stock_current
WITH (security_invoker = true) AS
WITH et AS (
  SELECT id, is_packaged, COALESCE(packages_per_box, 1) AS ppb FROM public.egg_types
),
last_count AS (
  SELECT DISTINCT ON (driver_id, egg_type_id)
    driver_id, egg_type_id, cajas_plasticas AS base_cp, counted_at
  FROM public.truck_counts
  ORDER BY driver_id, egg_type_id, counted_at DESC
),
loads_since AS (
  SELECT tl.driver_id, tl.egg_type_id,
    SUM(CASE WHEN et.is_packaged THEN tl.cajas_plasticas * et.ppb ELSE tl.cajas_plasticas END)::int AS loaded_base
  FROM public.truck_loads tl
  JOIN et ON et.id = tl.egg_type_id
  LEFT JOIN last_count lc ON lc.driver_id = tl.driver_id AND lc.egg_type_id = tl.egg_type_id
  WHERE lc.counted_at IS NULL OR tl.created_at > lc.counted_at
  GROUP BY tl.driver_id, tl.egg_type_id
),
deliv_since AS (
  SELECT d.driver_id, di.egg_type_id,
    SUM(CASE WHEN et.is_packaged
             THEN COALESCE(di.packages, di.cajas_plasticas * et.ppb)
             ELSE di.cajas_plasticas END)::int AS delivered_base
  FROM public.deliveries d
  JOIN public.delivery_items di ON di.delivery_id = d.id
  JOIN et ON et.id = di.egg_type_id
  LEFT JOIN last_count lc ON lc.driver_id = d.driver_id AND lc.egg_type_id = di.egg_type_id
  WHERE d.status = 'entregado'
    AND (lc.counted_at IS NULL OR d.delivered_at > lc.counted_at)
  GROUP BY d.driver_id, di.egg_type_id
),
keys AS (
  SELECT driver_id, egg_type_id FROM last_count
  UNION SELECT driver_id, egg_type_id FROM loads_since
  UNION SELECT driver_id, egg_type_id FROM deliv_since
)
SELECT
  k.driver_id,
  k.egg_type_id,
  GREATEST(0,
    COALESCE(CASE WHEN et.is_packaged THEN lc.base_cp * et.ppb ELSE lc.base_cp END, 0)
    + COALESCE(ls.loaded_base, 0)
    - COALESCE(ds.delivered_base, 0)
  ) AS cajas_plasticas,       -- stock en unidad base (paquetes si envasado, cp si suelto)
  et.is_packaged
FROM keys k
JOIN et ON et.id = k.egg_type_id
LEFT JOIN last_count  lc ON lc.driver_id = k.driver_id AND lc.egg_type_id = k.egg_type_id
LEFT JOIN loads_since ls ON ls.driver_id = k.driver_id AND ls.egg_type_id = k.egg_type_id
LEFT JOIN deliv_since ds ON ds.driver_id = k.driver_id AND ds.egg_type_id = k.egg_type_id;
