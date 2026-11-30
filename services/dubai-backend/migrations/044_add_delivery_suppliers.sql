ALTER TABLE delivery_suppliers ADD COLUMN IF NOT EXISTS schedule_starts_on DATE;

WITH new_suppliers (key, name) AS (
  VALUES
    ('suzdal_dairy', 'Суздальский Молочный Завод'),
    ('galich_bakery', 'Галический Хлебокомбинат'),
    ('galich_poultry', 'Галическое по Птицеводству'),
    ('molprom', 'Молпром'),
    ('karavaevo', 'Караваево')
)
INSERT INTO delivery_suppliers (id, shop_id, name, window_start_minutes, window_end_minutes, weekdays)
-- Empty weekdays indicate an unscheduled supplier. The window is only a default for future scheduling.
SELECT 'dsup_' || new_suppliers.key || '_' || shop.id, shop.id, new_suppliers.name, 420, 480, '{}'::smallint[]
FROM shops AS shop
CROSS JOIN new_suppliers
WHERE NOT EXISTS (
  SELECT 1
  FROM delivery_suppliers AS supplier
  WHERE supplier.shop_id = shop.id
    AND lower(btrim(supplier.name)) = lower(new_suppliers.name)
)
ON CONFLICT (id) DO NOTHING;
