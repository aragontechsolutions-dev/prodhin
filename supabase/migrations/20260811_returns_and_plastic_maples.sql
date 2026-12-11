-- ============================================================
-- PRODHIN — Recuento por paquete, devoluciones de envasado y maples plásticos
-- Ejecutar en el SQL Editor de Supabase (después de 20260810).
-- ============================================================

-- ── 1) Recuento de envasados por paquete ────────────────────
ALTER TABLE public.truck_counts
  ADD COLUMN IF NOT EXISTS packages integer
    CHECK (packages IS NULL OR packages >= 0);  -- recuento en paquetes (envasado)

-- ── 2) Flag de categoría: maples plásticos retornables ──────
ALTER TABLE public.egg_types
  ADD COLUMN IF NOT EXISTS uses_plastic_maples boolean NOT NULL DEFAULT false;

-- ── 3) Maples plásticos recogidos en la visita ──────────────
ALTER TABLE public.deliveries
  ADD COLUMN IF NOT EXISTS maples_recogidas integer NOT NULL DEFAULT 0
    CHECK (maples_recogidas >= 0);

-- ── 4) Devoluciones de envasado registradas en la entrega ───
CREATE TABLE IF NOT EXISTS public.delivery_returns (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  egg_type_id uuid NOT NULL REFERENCES public.egg_types(id),
  qty         integer NOT NULL CHECK (qty > 0),      -- paquetes devueltos
  expiry_date date,                                   -- fecha de vencimiento del envase
  reason      text NOT NULL CHECK (reason IN ('vencimiento', 'merma')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_delivery_returns_delivery ON public.delivery_returns (delivery_id);

ALTER TABLE public.delivery_returns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "delivery_returns: admin acceso total" ON public.delivery_returns;
CREATE POLICY "delivery_returns: admin acceso total" ON public.delivery_returns FOR ALL
  TO authenticated USING (public.get_my_role() = 'admin') WITH CHECK (public.get_my_role() = 'admin');

DROP POLICY IF EXISTS "delivery_returns: chofer ve propias" ON public.delivery_returns;
CREATE POLICY "delivery_returns: chofer ve propias" ON public.delivery_returns FOR SELECT
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_returns.delivery_id
      AND (d.driver_id = public.get_my_id() OR public.driver_can_access_customer(d.customer_id))));

DROP POLICY IF EXISTS "delivery_returns: chofer gestiona propias" ON public.delivery_returns;
CREATE POLICY "delivery_returns: chofer gestiona propias" ON public.delivery_returns FOR INSERT
  TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_returns.delivery_id AND d.driver_id = public.get_my_id()));

DROP POLICY IF EXISTS "delivery_returns: chofer borra propias" ON public.delivery_returns;
CREATE POLICY "delivery_returns: chofer borra propias" ON public.delivery_returns FOR DELETE
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_returns.delivery_id AND d.driver_id = public.get_my_id()));

DROP TRIGGER IF EXISTS audit_delivery_returns ON public.delivery_returns;
CREATE TRIGGER audit_delivery_returns
  AFTER INSERT OR UPDATE OR DELETE ON public.delivery_returns
  FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.delivery_returns TO authenticated;
GRANT ALL ON public.delivery_returns TO service_role;

-- ── 5) Balance de maples plásticos por cliente ──────────────
-- maples en el local = (cp entregadas × maples/caja de categorías con maples
--   plásticos) − maples plásticos recogidos.
CREATE OR REPLACE VIEW public.customer_maple_balance
WITH (security_invoker = true) AS
WITH entregados AS (
  SELECT d.customer_id,
         SUM(di.cajas_plasticas * COALESCE(et.maples_per_box, 0))::int AS maples
  FROM public.deliveries d
  JOIN public.delivery_items di ON di.delivery_id = d.id
  JOIN public.egg_types et ON et.id = di.egg_type_id
  WHERE d.status = 'entregado' AND et.uses_plastic_maples
  GROUP BY d.customer_id
),
recogidos AS (
  SELECT customer_id, SUM(maples_recogidas)::int AS maples
  FROM public.deliveries
  WHERE status = 'entregado'
  GROUP BY customer_id
)
SELECT c.id AS customer_id,
       (COALESCE(e.maples, 0) - COALESCE(r.maples, 0)) AS maples_en_local
FROM public.customers c
LEFT JOIN entregados e ON e.customer_id = c.id
LEFT JOIN recogidos r ON r.customer_id = c.id;

GRANT SELECT ON public.customer_maple_balance TO authenticated;

-- ── 6) Vista de stock: usar packages del recuento si está ───
CREATE OR REPLACE VIEW public.truck_stock_current
WITH (security_invoker = true) AS
WITH et AS (
  SELECT id, is_packaged, COALESCE(packages_per_box, 1) AS ppb FROM public.egg_types
),
last_count AS (
  SELECT DISTINCT ON (driver_id, egg_type_id)
    driver_id, egg_type_id, cajas_plasticas AS base_cp, packages AS base_pkg, counted_at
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
    COALESCE(
      CASE WHEN et.is_packaged THEN COALESCE(lc.base_pkg, lc.base_cp * et.ppb) ELSE lc.base_cp END, 0)
    + COALESCE(ls.loaded_base, 0)
    - COALESCE(ds.delivered_base, 0)
  ) AS cajas_plasticas,
  et.is_packaged
FROM keys k
JOIN et ON et.id = k.egg_type_id
LEFT JOIN last_count  lc ON lc.driver_id = k.driver_id AND lc.egg_type_id = k.egg_type_id
LEFT JOIN loads_since ls ON ls.driver_id = k.driver_id AND ls.egg_type_id = k.egg_type_id
LEFT JOIN deliv_since ds ON ds.driver_id = k.driver_id AND ds.egg_type_id = k.egg_type_id;
