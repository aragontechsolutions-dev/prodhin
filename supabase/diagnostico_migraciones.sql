-- ============================================================
-- Diagnóstico: ¿están corridas las migraciones nuevas?
-- Pegalo en Supabase → SQL Editor y ejecutalo. Todo es solo lectura,
-- salvo la última línea (recarga la caché de esquema de la API).
-- ============================================================

-- 1) Tablas nuevas: cada fila debe decir "OK"
SELECT t.tabla,
       CASE WHEN to_regclass('public.' || t.tabla) IS NULL THEN 'FALTA → correr ' || t.migracion ELSE 'OK' END AS estado
FROM (VALUES
  ('delivery_returns',      '20260811_returns_and_plastic_maples.sql'),
  ('delivery_shelf_counts', '20260812_expiry_and_shelf_counts.sql'),
  ('delivery_exchanges',    '20260814_lots_exchanges_barcodes.sql'),
  ('egg_type_barcodes',     '20260814_lots_exchanges_barcodes.sql'),
  ('delivery_item_lots',    '20260815_item_lots_and_load_expiry.sql')
) AS t(tabla, migracion);

-- 2) Columnas nuevas: cada fila debe decir "OK"
SELECT c.tabla || '.' || c.columna AS campo,
       CASE WHEN EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = c.tabla AND column_name = c.columna
       ) THEN 'OK' ELSE 'FALTA → correr ' || c.migracion END AS estado
FROM (VALUES
  ('delivery_items',        'expiry_date', '20260812_expiry_and_shelf_counts.sql'),
  ('delivery_shelf_counts', 'expiry_date', '20260814_lots_exchanges_barcodes.sql'),
  ('truck_loads',           'expiry_date', '20260815_item_lots_and_load_expiry.sql')
) AS c(tabla, columna, migracion);

-- 3) Recargar la caché de esquema de la API (por si una tabla existe pero la API no la ve)
NOTIFY pgrst, 'reload schema';

-- 4) Códigos de barra vinculados (da error si la tabla todavía no existe)
SELECT et.name AS categoria, b.code, p.full_name AS vinculado_por, b.created_at
FROM public.egg_type_barcodes b
JOIN public.egg_types et ON et.id = b.egg_type_id
LEFT JOIN public.profiles p ON p.id = b.created_by
ORDER BY b.created_at DESC;

