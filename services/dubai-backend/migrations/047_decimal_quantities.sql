ALTER TABLE stock_values ALTER COLUMN value TYPE NUMERIC(7, 3);
ALTER TABLE inventory_values ALTER COLUMN value TYPE NUMERIC(7, 3);
ALTER TABLE markdown_values ALTER COLUMN value TYPE NUMERIC(7, 3);

ALTER TABLE order_sheet_values ALTER COLUMN packs TYPE NUMERIC(13, 3);
ALTER TABLE seller_orders
  ALTER COLUMN stock_on_hand TYPE NUMERIC(13, 3),
  ALTER COLUMN requested_packs TYPE NUMERIC(13, 3),
  ALTER COLUMN requested_units TYPE NUMERIC(13, 3);
