DELETE FROM delivery_suppliers
WHERE lower(btrim(name)) IN (
  lower('Суздальский Молочный Завод'),
  lower('Галическое по Птицеводству'),
  lower('Молпром'),
  lower('Караваево')
);

INSERT INTO delivery_suppliers (id, shop_id, name, window_start_minutes, window_end_minutes, weekdays, schedule_starts_on)
SELECT 'dsup_meat_gourmet_' || shop.id, shop.id, 'Мясной Гурман', 0, 600, '{0,1,2,3,4,5,6}'::smallint[],
  (NOW() AT TIME ZONE 'Europe/Moscow')::date + 1
FROM shops AS shop
WHERE NOT EXISTS (
  SELECT 1
  FROM delivery_suppliers AS supplier
  WHERE supplier.shop_id = shop.id
    AND lower(btrim(supplier.name)) = lower('Мясной Гурман')
)
ON CONFLICT (id) DO NOTHING;

WITH deadlines (name, window_end_minutes) AS (
  VALUES
    ('Мясной Гурман', 600),
    ('Галический Хлебокомбинат', 660)
)
UPDATE delivery_suppliers AS supplier
SET
  window_start_minutes = CASE
    WHEN cardinality(supplier.weekdays) = 0 THEN 0
    ELSE LEAST(supplier.window_start_minutes, deadlines.window_end_minutes - 60)
  END,
  window_end_minutes = deadlines.window_end_minutes,
  weekdays = CASE WHEN cardinality(supplier.weekdays) = 0 THEN '{0,1,2,3,4,5,6}'::smallint[] ELSE supplier.weekdays END,
  schedule_starts_on = CASE
    WHEN cardinality(supplier.weekdays) = 0 THEN (NOW() AT TIME ZONE 'Europe/Moscow')::date + 1
    ELSE supplier.schedule_starts_on
  END,
  updated_at = NOW()
FROM deadlines
WHERE lower(btrim(supplier.name)) = lower(deadlines.name);
