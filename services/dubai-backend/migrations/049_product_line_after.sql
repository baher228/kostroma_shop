-- NULL keeps automatic subcategory boundaries. An explicit false hides them.
ALTER TABLE stock_products ADD COLUMN IF NOT EXISTS line_after BOOLEAN;

UPDATE stock_products
SET line_after = TRUE
WHERE line_after IS NULL AND (
  (business_category = 'Курица' AND id IN (
    'prod_chicken_egg_c1',
    'prod_chicken_mince',
    'prod_chicken_sausage_rublenaya_smoked'
  ))
  OR (category = 'Хлеб' AND name IN (
    'Батон Зерновой 0.350 нарезка',
    'Хлеб Тостовый 0.430 нарезка',
    'Хлеб Тостовый Бородинский 0.430 нарезка',
    'Багет простой 0.250'
  ))
);
