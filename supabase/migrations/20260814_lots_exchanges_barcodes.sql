-- ============================================================
-- 1) Existencia en el local POR FECHA DE VENCIMIENTO
--    Un mismo producto puede tener varios lotes en el local
--    (ej. 10 paq de Súper Huevo x6: 6 vencen 15/12, 2 el 28/12 y 2 el 01/01).
--    Cada fila es un lote: (producto, fecha, cantidad). El total por producto
--    es la suma de sus filas.
-- 2) Cambio "pelo a pelo": se cambian N paquetes en buen estado pero por
--    vencer por N paquetes del mismo tipo con fecha más lejana. NO es una
--    devolución: no se cobra, y el stock del camión no cambia en cantidad
--    (salen N frescos y entran N con fecha próxima).
-- 3) Códigos de barra de los envasados (EAN-13 / EAN-8 / UPC) para escanear
--    al entregar, devolver, cambiar o contar existencia.
-- ============================================================

-- ── 1) Lotes en el conteo de existencia ────────────────────
ALTER TABLE public.delivery_shelf_counts
  ADD COLUMN IF NOT EXISTS expiry_date date;

-- Antes había UNIQUE (delivery_id, egg_type_id): ahora puede haber varias
-- filas por producto (una por fecha). Se borra cualquier UNIQUE de la tabla.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.delivery_shelf_counts'::regclass AND contype = 'u'
  LOOP
    EXECUTE format('ALTER TABLE public.delivery_shelf_counts DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

-- ── 2) Cambios pelo a pelo ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.delivery_exchanges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id     uuid NOT NULL REFERENCES public.deliveries(id) ON DELETE CASCADE,
  egg_type_id     uuid NOT NULL REFERENCES public.egg_types(id),
  qty             integer NOT NULL CHECK (qty > 0),   -- paquetes cambiados
  old_expiry_date date,                               -- vencimiento de lo que se retira
  new_expiry_date date,                               -- vencimiento de lo que se deja
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_delivery_exchanges_delivery ON public.delivery_exchanges (delivery_id);

ALTER TABLE public.delivery_exchanges ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "delivery_exchanges: admin acceso total" ON public.delivery_exchanges;
CREATE POLICY "delivery_exchanges: admin acceso total" ON public.delivery_exchanges FOR ALL
  TO authenticated USING (public.get_my_role() = 'admin') WITH CHECK (public.get_my_role() = 'admin');

DROP POLICY IF EXISTS "delivery_exchanges: chofer ve accesibles" ON public.delivery_exchanges;
CREATE POLICY "delivery_exchanges: chofer ve accesibles" ON public.delivery_exchanges FOR SELECT
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_exchanges.delivery_id
      AND (d.driver_id = public.get_my_id() OR public.driver_can_access_customer(d.customer_id))));

DROP POLICY IF EXISTS "delivery_exchanges: chofer inserta propias" ON public.delivery_exchanges;
CREATE POLICY "delivery_exchanges: chofer inserta propias" ON public.delivery_exchanges FOR INSERT
  TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_exchanges.delivery_id AND d.driver_id = public.get_my_id()));

DROP POLICY IF EXISTS "delivery_exchanges: chofer borra propias" ON public.delivery_exchanges;
CREATE POLICY "delivery_exchanges: chofer borra propias" ON public.delivery_exchanges FOR DELETE
  TO authenticated USING (EXISTS (
    SELECT 1 FROM public.deliveries d WHERE d.id = delivery_exchanges.delivery_id AND d.driver_id = public.get_my_id()));

DROP TRIGGER IF EXISTS audit_delivery_exchanges ON public.delivery_exchanges;
CREATE TRIGGER audit_delivery_exchanges
  AFTER INSERT OR UPDATE OR DELETE ON public.delivery_exchanges
  FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.delivery_exchanges TO authenticated;
GRANT ALL ON public.delivery_exchanges TO service_role;

-- ── 3) Códigos de barra por categoría ──────────────────────
-- Una categoría puede tener varios códigos (distintas presentaciones/marcas
-- impresas). El código es único: identifica a una sola categoría.
CREATE TABLE IF NOT EXISTS public.egg_type_barcodes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  egg_type_id uuid NOT NULL REFERENCES public.egg_types(id) ON DELETE CASCADE,
  code        text NOT NULL UNIQUE CHECK (code ~ '^[0-9A-Za-z\-]{4,64}$'),
  created_by  uuid DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_egg_type_barcodes_type ON public.egg_type_barcodes (egg_type_id);

ALTER TABLE public.egg_type_barcodes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "egg_type_barcodes: admin acceso total" ON public.egg_type_barcodes;
CREATE POLICY "egg_type_barcodes: admin acceso total" ON public.egg_type_barcodes FOR ALL
  TO authenticated USING (public.get_my_role() = 'admin') WITH CHECK (public.get_my_role() = 'admin');

DROP POLICY IF EXISTS "egg_type_barcodes: todos leen" ON public.egg_type_barcodes;
CREATE POLICY "egg_type_barcodes: todos leen" ON public.egg_type_barcodes FOR SELECT
  TO authenticated USING (true);

-- El chofer puede vincular un código NUEVO la primera vez que lo escanea
-- (no puede modificar ni borrar; eso lo corrige el admin en Categorías).
DROP POLICY IF EXISTS "egg_type_barcodes: chofer vincula" ON public.egg_type_barcodes;
CREATE POLICY "egg_type_barcodes: chofer vincula" ON public.egg_type_barcodes FOR INSERT
  TO authenticated WITH CHECK (public.get_my_role() = 'chofer' AND created_by = public.get_my_id());

DROP TRIGGER IF EXISTS audit_egg_type_barcodes ON public.egg_type_barcodes;
CREATE TRIGGER audit_egg_type_barcodes
  AFTER INSERT OR UPDATE OR DELETE ON public.egg_type_barcodes
  FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();

GRANT SELECT, INSERT, UPDATE, DELETE ON public.egg_type_barcodes TO authenticated;
GRANT ALL ON public.egg_type_barcodes TO service_role;
