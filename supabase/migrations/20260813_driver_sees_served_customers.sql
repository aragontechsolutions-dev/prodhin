-- ============================================================
-- El chofer puede ver (solo lectura) los clientes a los que les registró
-- entregas, aunque ya no los tenga asignados.
--
-- Caso: un chofer sale de licencia, su cliente se reasigna temporalmente a
-- otro chofer, que le entrega; luego vuelve a su chofer habitual. Sin esto,
-- en "Mis entregas" del chofer que cubrió el cliente aparecía como
-- "Cliente eliminado", porque la RLS de customers solo dejaba leer los
-- clientes asignados HOY.
--
-- No cambia qué clientes aparecen en el mapa: la app los busca por los IDs
-- de driver_customers / delegaciones, no por todo lo que la RLS permite leer.
-- ============================================================

-- SECURITY DEFINER para no evaluar la RLS de deliveries dentro de la de
-- customers (evita recursión entre políticas).
CREATE OR REPLACE FUNCTION public.driver_has_served_customer(cust UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.deliveries d
    WHERE d.customer_id = cust AND d.driver_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.driver_has_served_customer(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.driver_has_served_customer(UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS "customers: chofer ve clientes atendidos" ON public.customers;
CREATE POLICY "customers: chofer ve clientes atendidos"
  ON public.customers FOR SELECT
  USING (
    public.get_my_role() = 'chofer'
    AND public.driver_has_served_customer(id)
  );

-- Acelera la búsqueda de la función.
CREATE INDEX IF NOT EXISTS idx_deliveries_driver_customer
  ON public.deliveries (driver_id, customer_id);
