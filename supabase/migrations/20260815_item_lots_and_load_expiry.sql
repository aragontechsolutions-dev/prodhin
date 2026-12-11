-- ============================================================
-- 1) Varias fechas de vencimiento por producto en UNA entrega.
--    La línea de delivery_items (cantidad, precio, total) no cambia; acá se
--    guarda el desglose por fecha cuando lo entregado tiene más de una
--    (ej. 30 paq vencen 15/12 y 18 paq vencen 20/12).
--    delivery_items.expiry_date sigue guardando la fecha más próxima.
-- 2) Vencimiento en la carga del camión (opcional): el admin indica la fecha
--    de lo que carga y la app la sugiere al entregar.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.delivery_item_lots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  egg_type_id uuid NOT NULL REFERENCES public.egg_types(id),
  qty         integer NOT NULL CHECK (qty > 0),   -- paquetes con esa fecha
  expiry_date date,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_delivery_item_lots_delivery ON public.delivery_item_lots (delivery_id);

ALTER TABLE public.delivery_item_lots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "delivery_item_lots: admin acceso total" ON public.delivery_item_lots;
CREATE POLICY "delivery_item_lots: admin acceso total" ON public.delivery_item_lots FOR ALL
  TO authenticated USING (public.get_my_role() = 'admin') WITH CHECK (public.get_my_role() = 'admin');

DROP POLICY IF EXISTS "delivery_item_lots: chofer ve accesibles" ON public.delivery_item_lots;
CREATE POLICY "delivery_item_lots: chofer ve accesibles" ON public.delivery_item_lots FOR SELECT
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_item_lots.delivery_id
      AND (d.driver_id = public.get_my_id() OR public.driver_can_access_customer(d.customer_id))));

DROP POLICY IF EXISTS "delivery_item_lots: chofer inserta propias" ON public.delivery_item_lots;
CREATE POLICY "delivery_item_lots: chofer inserta propias" ON public.delivery_item_lots FOR INSERT
  TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_item_lots.delivery_id AND d.driver_id = public.get_my_id()));

DROP POLICY IF EXISTS "delivery_item_lots: chofer borra propias" ON public.delivery_item_lots;
CREATE POLICY "delivery_item_lots: chofer borra propias" ON public.delivery_item_lots FOR DELETE
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_item_lots.delivery_id AND d.driver_id = public.get_my_id()));

DROP TRIGGER IF EXISTS audit_delivery_item_lots ON public.delivery_item_lots;
CREATE TRIGGER audit_delivery_item_lots
  AFTER INSERT OR UPDATE OR DELETE ON public.delivery_item_lots
  FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.delivery_item_lots TO authenticated;
GRANT ALL ON public.delivery_item_lots TO service_role;

-- ── Vencimiento en la carga del camión ─────────────────────
ALTER TABLE public.truck_loads
  ADD COLUMN IF NOT EXISTS expiry_date date;
