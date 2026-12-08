-- ============================================================
-- PRODHIN — Vencimiento de lo entregado + existencia en el local
-- Ejecutar en el SQL Editor de Supabase (después de 20260811).
--
--  * delivery_items.expiry_date: fecha de vencimiento de los paquetes
--    entregados (envasados).
--  * delivery_shelf_counts: en cada visita el chofer cuenta cuánto le queda al
--    cliente de cada producto (en unidad base: paquetes si es envasado). Con
--    eso se calcula cuánto vendió entre visitas, la rotación y el riesgo de
--    vencimiento. Se puede registrar aunque esa visita no tenga venta (p. ej.
--    "No quiso" porque todavía tenía producto).
-- ============================================================

ALTER TABLE public.delivery_items
  ADD COLUMN IF NOT EXISTS expiry_date date;

CREATE TABLE IF NOT EXISTS public.delivery_shelf_counts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  egg_type_id uuid NOT NULL REFERENCES public.egg_types(id),
  remaining   integer NOT NULL CHECK (remaining >= 0),   -- lo que le quedaba al cliente al llegar
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (delivery_id, egg_type_id)
);
CREATE INDEX IF NOT EXISTS idx_shelf_counts_delivery ON public.delivery_shelf_counts (delivery_id);

ALTER TABLE public.delivery_shelf_counts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "shelf_counts: admin acceso total" ON public.delivery_shelf_counts;
CREATE POLICY "shelf_counts: admin acceso total" ON public.delivery_shelf_counts FOR ALL
  TO authenticated USING (public.get_my_role() = 'admin') WITH CHECK (public.get_my_role() = 'admin');

DROP POLICY IF EXISTS "shelf_counts: chofer ve accesibles" ON public.delivery_shelf_counts;
CREATE POLICY "shelf_counts: chofer ve accesibles" ON public.delivery_shelf_counts FOR SELECT
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_shelf_counts.delivery_id
      AND (d.driver_id = public.get_my_id() OR public.driver_can_access_customer(d.customer_id))));

DROP POLICY IF EXISTS "shelf_counts: chofer inserta propias" ON public.delivery_shelf_counts;
CREATE POLICY "shelf_counts: chofer inserta propias" ON public.delivery_shelf_counts FOR INSERT
  TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_shelf_counts.delivery_id AND d.driver_id = public.get_my_id()));

DROP POLICY IF EXISTS "shelf_counts: chofer borra propias" ON public.delivery_shelf_counts;
CREATE POLICY "shelf_counts: chofer borra propias" ON public.delivery_shelf_counts FOR DELETE
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_shelf_counts.delivery_id AND d.driver_id = public.get_my_id()));

DROP TRIGGER IF EXISTS audit_delivery_shelf_counts ON public.delivery_shelf_counts;
CREATE TRIGGER audit_delivery_shelf_counts
  AFTER INSERT OR UPDATE OR DELETE ON public.delivery_shelf_counts
  FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.delivery_shelf_counts TO authenticated;
GRANT ALL ON public.delivery_shelf_counts TO service_role;
