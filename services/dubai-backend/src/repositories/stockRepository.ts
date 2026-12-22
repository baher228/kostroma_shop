import { opsDb, withOpsTransaction } from '../db/opsDb';
import { DEFAULT_BUSINESS_CATEGORY, DEFAULT_PRODUCT_CATEGORY, BUSINESS_CATEGORIES } from '../domain/types';
import type { BusinessCategory, InventorySubmission, OpsTokenClaims, ProductCategory, Shop, StockProduct, StockTable, StockTableRow } from '../domain/types';

type ShopDbRow = {
  id: string;
  name: string;
  machine_number: number;
};

type ProductDbRow = {
  manual_position: number | null;
  line_after: boolean | null;
  is_active: boolean;
  id: string;
  name: string;
  business_category: BusinessCategory | null;
  category: ProductCategory | null;
  pack_type: string | null;
  units_in_pack: number | null;
  pack_weight_kg: number | string | null;
  order_quantum: number | string | null;
  shelf_life_days: number | null;
  unit_price_rub_vat: number | string | null;
  min_stock_units: number | null;
  max_stock_units: number | null;
  inventory_price_rub?: number | string | null;
  markdown_price_rub?: number | string | null;
};

type ValueDbRow = {
  product_id: string;
  day_date: string;
  value: number | string;
};

type DashboardOverrideDbRow = {
  product_id: string;
  week_start: string;
  cell_key: string;
  value: string;
};

type SubcategoryDbRow = {
  name: string;
};

type InventorySubmissionDbRow = {
  id: string | number;
  day_date: string;
  submitted_at: Date | string;
  snapshot: InventorySubmission['items'];
};

type DateRange = {
  from: string;
  to: string;
};

type CreateProductInput = {
  name: string;
  businessCategory?: BusinessCategory;
  category?: ProductCategory;
  packType: string;
  unitsInPack: number;
  packWeightKg: number;
  orderQuantum?: number | null;
  shelfLifeDays: number;
  unitPriceRubVat: number;
  minStockUnits: number;
  maxStockUnits: number;
};

const toDateKey = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const parseDateKey = (raw: string): Date => {
  const [year, month, day] = raw.split('-').map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
};

const buildDateRange = (from: string, to: string): string[] => {
  const start = parseDateKey(from);
  const finish = parseDateKey(to);
  const dates: string[] = [];
  for (let current = new Date(start); current <= finish; current.setDate(current.getDate() + 1)) {
    dates.push(toDateKey(current));
  }
  return dates;
};

const startOfWeekMonday = (date: Date): Date => {
  const current = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = current.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  current.setDate(current.getDate() + diff);
  return current;
};

const currentWeekRange = (): DateRange => {
  const start = startOfWeekMonday(new Date());
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  return { from: toDateKey(start), to: toDateKey(end) };
};

const currentYearRange = (): DateRange => {
  const now = new Date();
  const start = new Date(now.getFullYear(), 0, 1);
  const end = new Date(now.getFullYear(), 11, 31);
  return { from: toDateKey(start), to: toDateKey(end) };
};

const normalizeImportedDashboardRange = (from: string, to: string): DateRange | null => {
  if (from === '2026-05-04' && to === '2026-05-17') {
    return { from: '2026-04-28', to: '2026-05-11' };
  }
  return null;
};

const clampRangeSpan = (from: string, to: string): DateRange => {
  const start = parseDateKey(from);
  const end = parseDateKey(to);
  if (Number.isNaN(start.valueOf()) || Number.isNaN(end.valueOf()) || start > end) {
    return currentWeekRange();
  }
  const diffDays = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
  if (diffDays > 370) {
    const maxEnd = new Date(start);
    maxEnd.setDate(maxEnd.getDate() + 369);
    return { from: toDateKey(start), to: toDateKey(maxEnd) };
  }
  return { from: toDateKey(start), to: toDateKey(end) };
};

const mapShop = (row: ShopDbRow): Shop => ({
  id: row.id,
  name: row.name,
  machineNumber: row.machine_number,
});

const toNullableNumber = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

const mapProduct = (row: ProductDbRow): StockProduct => ({
  id: row.id,
  name: row.name,
  businessCategory: row.business_category && BUSINESS_CATEGORIES.includes(row.business_category) ? row.business_category : DEFAULT_BUSINESS_CATEGORY,
  category: row.category?.trim() || DEFAULT_PRODUCT_CATEGORY,
  packType: row.pack_type,
  unitsInPack: row.units_in_pack,
  packWeightKg: toNullableNumber(row.pack_weight_kg),
  orderQuantum: toNullableNumber(row.order_quantum ?? null),
  shelfLifeDays: row.shelf_life_days,
  unitPriceRubVat: toNullableNumber(row.unit_price_rub_vat),
  minStockUnits: row.min_stock_units,
  maxStockUnits: row.max_stock_units,
});

export const listShops = async (): Promise<Shop[]> => {
  const result = await opsDb.query<ShopDbRow>(
    `
      SELECT id, name, machine_number
      FROM shops
      ORDER BY machine_number ASC, created_at ASC, name ASC;
    `,
  );
  return result.rows.map(mapShop);
};

export const getShopById = async (shopId: string): Promise<Shop | null> => {
  const result = await opsDb.query<ShopDbRow>(
    `
      SELECT id, name, machine_number
      FROM shops
      WHERE id = $1
      LIMIT 1;
    `,
    [shopId],
  );
  return result.rows[0] ? mapShop(result.rows[0]) : null;
};

export const createShop = async (name: string, machineNumber: number): Promise<Shop> => {
  const id = `shop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const result = await opsDb.query<ShopDbRow>(
    `
      INSERT INTO shops (id, name, machine_number, created_at)
      VALUES ($1, $2, $3, NOW())
      RETURNING id, name, machine_number;
    `,
    [id, name.trim(), machineNumber],
  );
  return mapShop(result.rows[0]);
};

export const updateShopMachine = async (shopId: string, machineNumber: number): Promise<Shop | null> => {
  const result = await opsDb.query<ShopDbRow>(
    `
      UPDATE shops
      SET machine_number = $2
      WHERE id = $1
      RETURNING id, name, machine_number;
    `,
    [shopId, machineNumber],
  );
  return result.rows[0] ? mapShop(result.rows[0]) : null;
};

export const updateShop = async (
  shopId: string,
  patch: { name?: string; machineNumber?: number },
): Promise<Shop | null> => {
  const updates: string[] = [];
  const params: unknown[] = [];
  let index = 1;

  if (Object.prototype.hasOwnProperty.call(patch, 'name')) {
    updates.push(`name = $${index++}`);
    params.push(patch.name?.trim());
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'machineNumber')) {
    updates.push(`machine_number = $${index++}`);
    params.push(patch.machineNumber);
  }

  if (!updates.length) {
    return getShopById(shopId);
  }

  params.push(shopId);
  const result = await opsDb.query<ShopDbRow>(
    `
      UPDATE shops
      SET ${updates.join(', ')}
      WHERE id = $${index}
      RETURNING id, name, machine_number;
    `,
    params,
  );
  return result.rows[0] ? mapShop(result.rows[0]) : null;
};

export const deleteShop = async (shopId: string): Promise<boolean> => {
  const result = await opsDb.query(
    `
      DELETE FROM shops
      WHERE id = $1;
    `,
    [shopId],
  );
  return (result.rowCount ?? 0) > 0;
};

const ensureSubcategory = async (businessCategory: BusinessCategory, name: string): Promise<void> => {
  const trimmed = name.trim();
  if (!trimmed) {
    return;
  }
  await opsDb.query(
    `
      INSERT INTO stock_product_subcategories (business_category, name)
      VALUES ($1, $2)
      ON CONFLICT DO NOTHING;
    `,
    [businessCategory, trimmed],
  );
};

export const listProductSubcategories = async (): Promise<Record<BusinessCategory, ProductCategory[]>> => {
  const result = await opsDb.query<{ business_category: BusinessCategory; name: string }>(
    `
      SELECT business_category, name
      FROM stock_product_subcategories
      ORDER BY business_category ASC, created_at ASC, name ASC;
    `,
  );
  return BUSINESS_CATEGORIES.reduce(
    (acc, businessCategory: BusinessCategory) => {
      acc[businessCategory] = result.rows
        .filter((row: { business_category: BusinessCategory; name: string }) => row.business_category === businessCategory)
        .map((row: { business_category: BusinessCategory; name: string }) => row.name);
      return acc;
    },
    {} as Record<BusinessCategory, ProductCategory[]>,
  );
};

export const createProductSubcategory = async (
  businessCategory: BusinessCategory,
  name: string,
): Promise<Record<BusinessCategory, ProductCategory[]>> => {
  await ensureSubcategory(businessCategory, name);
  return listProductSubcategories();
};

export const deleteProductSubcategory = async (businessCategory: BusinessCategory, name: string): Promise<boolean> => {
  const result = await opsDb.query(
    `
      DELETE FROM stock_product_subcategories
      WHERE business_category = $1
        AND name = $2
        AND NOT EXISTS (
          SELECT 1
          FROM stock_products
          WHERE business_category = $1
            AND category = $2
            AND is_active = TRUE
          LIMIT 1
        );
    `,
    [businessCategory, name],
  );
  return (result.rowCount ?? 0) > 0;
};

export const listProducts = async (): Promise<StockProduct[]> => {
  const result = await opsDb.query<ProductDbRow>(
    `
      SELECT id, name, business_category, category, pack_type, units_in_pack, pack_weight_kg, order_quantum, shelf_life_days, unit_price_rub_vat, min_stock_units, max_stock_units
      FROM stock_products
      WHERE is_active = TRUE
      ORDER BY business_category ASC, manual_position ASC NULLS LAST, display_order ASC NULLS LAST, created_at ASC, name ASC;
    `,
  );
  return result.rows.map(mapProduct);
};

export class ProductListConflict extends Error {}

type Placement = { orderedIds: string[]; beforeId: string | null };
type PositionRow = { id: string; manual_position: number | null };

export const saveWithPlacement = async <T extends StockProduct | null>(
  placement: Placement | undefined,
  operation: 'create' | 'move',
  save: () => Promise<T>,
): Promise<T> => {
  if (!placement) return save();
  return withOpsTransaction(async () => {
    // Serialize list edits before the insert/update, including the first insertion into an empty list.
    await opsDb.query('LOCK TABLE stock_products IN SHARE ROW EXCLUSIVE MODE');
    const product = await save();
    if (!product) return product;
    const { rows }: { rows: PositionRow[] } = await opsDb.query<PositionRow>(
      `SELECT id, manual_position FROM stock_products
       WHERE business_category = $1 AND is_active
       ORDER BY manual_position NULLS LAST, display_order NULLS LAST, created_at, name`,
      [product.businessCategory],
    );
    const { orderedIds, beforeId } = placement;
    const snapshot = operation === 'create' ? rows.filter(row => row.id !== product.id) : rows;
    const active = new Set(snapshot.map(row => row.id));
    if (!rows.some(row => row.id === product.id) || orderedIds.length !== active.size ||
        new Set(orderedIds).size !== active.size || orderedIds.some(id => !active.has(id))) {
      throw new ProductListConflict();
    }

    // Before the first move the clients apply their shared category and product ranks.
    // Once positioned, reject a stale snapshot even when only the order changed.
    const positioned = snapshot.filter(row => row.manual_position !== null);
    if (positioned.some((row, index) => orderedIds[index] !== row.id)) {
      throw new ProductListConflict();
    }
    const ids = orderedIds.filter(id => id !== product.id);
    const index = beforeId === null ? ids.length : ids.indexOf(beforeId);
    if (index < 0) throw new ProductListConflict();
    ids.splice(index, 0, product.id);
    await opsDb.query(
      `UPDATE stock_products AS product SET manual_position = list.position::int
       FROM unnest($1::text[]) WITH ORDINALITY AS list(id, position)
       WHERE product.id = list.id AND product.manual_position IS DISTINCT FROM list.position`,
      [ids],
    );
    return product;
  });
};

export const createProduct = async (input: CreateProductInput): Promise<StockProduct> => {
  const id = `prod_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const resolvedBusinessCategory =
    input.businessCategory && BUSINESS_CATEGORIES.includes(input.businessCategory) ? input.businessCategory : DEFAULT_BUSINESS_CATEGORY;
  const resolvedCategory = input.category?.trim() || DEFAULT_PRODUCT_CATEGORY;
  await ensureSubcategory(resolvedBusinessCategory, resolvedCategory);
  const result = await opsDb.query<ProductDbRow>(
    `
      INSERT INTO stock_products (
        id,
        name,
        business_category,
        category,
        pack_type,
        units_in_pack,
        pack_weight_kg,
        shelf_life_days,
        unit_price_rub_vat,
        min_stock_units,
        max_stock_units,
        order_quantum,
        created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
      RETURNING id, name, business_category, category, pack_type, units_in_pack, pack_weight_kg, order_quantum, shelf_life_days, unit_price_rub_vat, min_stock_units, max_stock_units;
    `,
    [
      id,
      input.name.trim(),
      resolvedBusinessCategory,
      resolvedCategory,
      input.packType.trim(),
      input.unitsInPack,
      input.packWeightKg,
      input.shelfLifeDays,
      input.unitPriceRubVat,
      input.minStockUnits,
      input.maxStockUnits,
      input.orderQuantum ?? null,
    ],
  );
  return mapProduct(result.rows[0]);
};

export const updateProductMeta = async (
  productId: string,
  patch: { unitsInPack?: number | null; minStockUnits?: number | null; maxStockUnits?: number | null; inventoryPrice?: number | null; markdownPrice?: number | null },
): Promise<StockProduct | null> => {
  const updates: string[] = [];
  const params: unknown[] = [];
  let index = 1;

  if (Object.prototype.hasOwnProperty.call(patch, 'unitsInPack')) {
    updates.push(`units_in_pack = $${index++}`);
    params.push(patch.unitsInPack ?? null);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'minStockUnits')) {
    updates.push(`min_stock_units = $${index++}`);
    params.push(patch.minStockUnits ?? null);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'maxStockUnits')) {
    updates.push(`max_stock_units = $${index++}`);
    params.push(patch.maxStockUnits ?? null);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'inventoryPrice')) {
    updates.push(`inventory_price_rub = $${index++}`);
    params.push(patch.inventoryPrice ?? null);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'markdownPrice')) {
    updates.push(`markdown_price_rub = $${index++}`);
    params.push(patch.markdownPrice ?? null);
  }

  if (!updates.length) {
    const current = await opsDb.query<ProductDbRow>(
      `
        SELECT id, name, business_category, category, pack_type, units_in_pack, pack_weight_kg, order_quantum, shelf_life_days, unit_price_rub_vat, min_stock_units, max_stock_units
        FROM stock_products
        WHERE id = $1
        LIMIT 1;
      `,
      [productId],
    );
    return current.rows[0] ? mapProduct(current.rows[0]) : null;
  }

  params.push(productId);
  const result = await opsDb.query<ProductDbRow>(
    `
      UPDATE stock_products
      SET ${updates.join(', ')}
      WHERE id = $${index}
      RETURNING id, name, business_category, category, pack_type, units_in_pack, pack_weight_kg, order_quantum, shelf_life_days, unit_price_rub_vat, min_stock_units, max_stock_units;
    `,
    params,
  );

  return result.rows[0] ? mapProduct(result.rows[0]) : null;
};

export const updateProduct = async (
  productId: string,
  patch: Partial<CreateProductInput> & { lineAfter?: boolean },
): Promise<StockProduct | null> => {
  const updates: string[] = [];
  const params: unknown[] = [];
  let index = 1;

  const addUpdate = (column: string, value: unknown) => {
    updates.push(`${column} = $${index++}`);
    params.push(value);
  };

  if (patch.lineAfter !== undefined) {
    addUpdate('line_after', patch.lineAfter);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'name')) {
    addUpdate('name', patch.name?.trim());
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'businessCategory')) {
    updates.push(`manual_position = CASE WHEN business_category = $${index} THEN manual_position END`);
    addUpdate('business_category', patch.businessCategory);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'category')) {
    addUpdate('category', patch.category?.trim());
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'packType')) {
    addUpdate('pack_type', patch.packType?.trim());
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'unitsInPack')) {
    addUpdate('units_in_pack', patch.unitsInPack);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'packWeightKg')) {
    addUpdate('pack_weight_kg', patch.packWeightKg);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'orderQuantum')) {
    addUpdate('order_quantum', patch.orderQuantum);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'shelfLifeDays')) {
    addUpdate('shelf_life_days', patch.shelfLifeDays);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'unitPriceRubVat')) {
    addUpdate('unit_price_rub_vat', patch.unitPriceRubVat);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'minStockUnits')) {
    addUpdate('min_stock_units', patch.minStockUnits);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'maxStockUnits')) {
    addUpdate('max_stock_units', patch.maxStockUnits);
  }

  if (!updates.length) {
    const current = await opsDb.query<ProductDbRow>(
      `
        SELECT id, name, business_category, category, pack_type, units_in_pack, pack_weight_kg, order_quantum, shelf_life_days, unit_price_rub_vat, min_stock_units, max_stock_units
        FROM stock_products
        WHERE id = $1
        LIMIT 1;
      `,
      [productId],
    );
    return current.rows[0] ? mapProduct(current.rows[0]) : null;
  }

  const nextBusinessCategory = patch.businessCategory ?? null;
  const nextCategory = patch.category?.trim() ?? null;
  if (nextBusinessCategory && nextCategory) {
    await ensureSubcategory(nextBusinessCategory, nextCategory);
  }

  params.push(productId);
  const result = await opsDb.query<ProductDbRow>(
    `
      UPDATE stock_products
      SET ${updates.join(', ')}
      WHERE id = $${index}
      RETURNING id, name, business_category, category, pack_type, units_in_pack, pack_weight_kg, order_quantum, shelf_life_days, unit_price_rub_vat, min_stock_units, max_stock_units;
    `,
    params,
  );
  return result.rows[0] ? mapProduct(result.rows[0]) : null;
};

export const deleteProduct = async (productId: string): Promise<boolean> => {
  const result = await opsDb.query(
    `
      DELETE FROM stock_products
      WHERE id = $1;
    `,
    [productId],
  );
  return (result.rowCount ?? 0) > 0;
};

const resolveRequestedRange = (
  viewer: OpsTokenClaims,
  params: { from?: string; to?: string; range?: 'week' | 'year'; kind?: StockValueKind },
): DateRange => {
  if (viewer.role === 'worker' && !(isCountKind(params.kind) && params.from && params.to)) {
    return currentWeekRange();
  }
  if (params.from && params.to) {
    const normalizedImportRange = normalizeImportedDashboardRange(params.from, params.to);
    if (normalizedImportRange) {
      return normalizedImportRange;
    }
    return clampRangeSpan(params.from, params.to);
  }
  if (params.range === 'week') {
    return currentWeekRange();
  }
  return currentYearRange();
};

const resolveRequestedShop = async (viewer: OpsTokenClaims, requestedShopId?: string): Promise<Shop | null> => {
  if (viewer.role === 'worker') {
    const allowedShopId = viewer.shopIds[0];
    if (!allowedShopId) {
      return null;
    }
    return getShopById(allowedShopId);
  }

  if (requestedShopId) {
    const requested = await getShopById(requestedShopId);
    if (requested) {
      return requested;
    }
  }

  const shops = await listShops();
  return shops[0] ?? null;
};

export type StockValueKind = 'stock' | 'inventory' | 'markdown';
export type CountValueKind = Exclude<StockValueKind, 'stock'>;

export const isCountKind = (kind: StockValueKind | undefined): kind is CountValueKind =>
  kind === 'inventory' || kind === 'markdown';

const priceColumnFor = (kind: CountValueKind): string =>
  kind === 'markdown' ? 'markdown_price_rub' : 'inventory_price_rub';

const valuesTableFor = (kind: StockValueKind | undefined): string =>
  kind === 'inventory' ? 'inventory_values' : kind === 'markdown' ? 'markdown_values' : 'stock_values';

// Page by actual count dates so gaps in the archive never produce empty pages.
const inventoryPeriods = async (shopId: string, category: BusinessCategory, kind: CountValueKind) => {
  const result = await opsDb.query<DateRange>(
    `
      WITH count_dates AS (
        SELECT day_date FROM inventory_submissions
        WHERE shop_id = $1 AND business_category = $2 AND kind = $3
        UNION
        SELECT day_date FROM inventory_counts
        WHERE shop_id = $1 AND business_category = $2 AND kind = $3
        UNION
        SELECT v.day_date FROM ${valuesTableFor(kind)} v
        JOIN stock_products p ON p.id = v.product_id
        WHERE v.shop_id = $1 AND p.business_category = $2
      ), numbered AS (
        SELECT day_date, (ROW_NUMBER() OVER (ORDER BY day_date DESC) - 1) / 30 AS page
        FROM count_dates
      )
      SELECT MIN(day_date)::text AS "from", MAX(day_date)::text AS "to"
      FROM numbered GROUP BY page ORDER BY page;
    `,
    [shopId, category, kind],
  );
  return result.rows;
};

export const getStockTable = async (
  viewer: OpsTokenClaims,
  params: { shopId?: string; businessCategory?: BusinessCategory; from?: string; to?: string; range?: 'week' | 'year'; kind?: StockValueKind; historyPage?: number },
): Promise<StockTable | null> => {
  const valuesTable = valuesTableFor(params.kind);
  const businessCategory =
    params.businessCategory && BUSINESS_CATEGORIES.includes(params.businessCategory) ? params.businessCategory : DEFAULT_BUSINESS_CATEGORY;
  const shop = await resolveRequestedShop(viewer, params.shopId);
  if (!shop) {
    return null;
  }

  const isInventory = isCountKind(params.kind);
  const countKind = isCountKind(params.kind) ? params.kind : 'inventory';
  const periods = viewer.role === 'manager' && isInventory && params.historyPage !== undefined
    ? await inventoryPeriods(shop.id, businessCategory, countKind)
    : undefined;
  const range = periods?.[params.historyPage ?? 0] ?? periods?.[0] ?? resolveRequestedRange(viewer, params);
  const [productsResult, valuesResult, dashboardOverridesResult, subcategoriesResult] = await Promise.all([
    opsDb.query<ProductDbRow>(
      `
        SELECT id, name, business_category, category, pack_type, units_in_pack, pack_weight_kg, order_quantum, shelf_life_days, unit_price_rub_vat
               , min_stock_units, max_stock_units, inventory_price_rub, markdown_price_rub, manual_position, line_after, is_active
        FROM stock_products
        WHERE business_category = $1
          AND (
            is_active = TRUE
            OR (
              EXISTS (
                SELECT 1
                FROM ${valuesTable} historical_values
                WHERE historical_values.product_id = stock_products.id
                  AND historical_values.shop_id = $2
                  AND historical_values.day_date >= $3::date
                  AND historical_values.day_date <= $4::date
              )
            )
            OR (
              $5::boolean
              AND EXISTS (
                SELECT 1
                FROM order_sheet_values historical_orders
                WHERE historical_orders.product_id = stock_products.id
                  AND historical_orders.shop_id = $2
                  AND historical_orders.order_date >= $3::date
                  AND historical_orders.order_date <= ($4::date + CASE WHEN $1 = 'Деликатесы' THEN 1 ELSE 0 END)
              )
            )
          )
        ORDER BY is_active DESC, manual_position ASC NULLS LAST, display_order ASC NULLS LAST, created_at ASC, name ASC;
      `,
      [businessCategory, shop.id, range.from, range.to, !isInventory],
    ),
    opsDb.query<ValueDbRow>(
      `
        SELECT product_id, day_date::text AS day_date, value
        FROM ${valuesTable}
        WHERE shop_id = $1
          AND day_date >= $2::date
          AND day_date <= $3::date
        ORDER BY day_date ASC;
      `,
      [shop.id, range.from, range.to],
    ),
    isInventory ? Promise.resolve({ rows: [] as DashboardOverrideDbRow[] }) : opsDb.query<DashboardOverrideDbRow>(
      `
        SELECT product_id, week_start::text AS week_start, cell_key, value
        FROM dashboard_overrides
        WHERE shop_id = $1
          AND week_start >= $2::date
          AND week_start <= $3::date
        ORDER BY week_start ASC, cell_key ASC;
      `,
      [shop.id, range.from, range.to],
    ),
    opsDb.query<SubcategoryDbRow>(
      `
        SELECT name
        FROM stock_product_subcategories
        WHERE business_category = $1
        ORDER BY created_at ASC, name ASC;
      `,
      [businessCategory],
    ),
  ]);

  const productIds = new Set(productsResult.rows.map((product: ProductDbRow) => product.id));
  const inventoryCounts: Record<string, string> = {};
  if (isInventory) {
    const countsResult = await opsDb.query<{ day_date: string; counted_at: Date }>(
      `
        SELECT day_date::text AS day_date, counted_at
        FROM inventory_counts
        WHERE shop_id = $1
          AND business_category = $2
          AND day_date >= $3::date
          AND day_date <= $4::date
          AND kind = $5;
      `,
      [shop.id, businessCategory, range.from, range.to, countKind],
    );
    for (const item of countsResult.rows) {
      inventoryCounts[item.day_date] = new Date(item.counted_at).toISOString();
    }
  }
  const inventorySubmissions: NonNullable<StockTable['inventorySubmissions']> = {};
  const inventoryHistory = periods ? { periods, submissions: [] as InventorySubmission[] } : undefined;
  if (inventoryHistory) {
    const result = await opsDb.query<InventorySubmissionDbRow>(
      `
        SELECT id, day_date::text AS day_date, submitted_at, snapshot
        FROM inventory_submissions
        WHERE shop_id = $1 AND business_category = $2 AND kind = $3
          AND day_date BETWEEN $4::date AND $5::date
        ORDER BY day_date DESC, submitted_at DESC, id DESC;
      `,
      [shop.id, businessCategory, countKind, range.from, range.to],
    );
    inventoryHistory.submissions = result.rows.map(mapInventorySubmission);
  } else if (isInventory) {
    const submissionsResult = await opsDb.query<Pick<InventorySubmissionDbRow, 'day_date' | 'submitted_at'> & { snapshot: InventorySubmission['items'] | null }>(
      `
        SELECT DISTINCT ON (day_date)
          day_date::text AS day_date,
          submitted_at,
          ${viewer.role === 'manager' ? 'snapshot' : 'NULL::jsonb AS snapshot'}
        FROM inventory_submissions
        WHERE shop_id = $1
          AND business_category = $2
          AND day_date >= $3::date
          AND day_date <= $4::date
          AND kind = $5
        ORDER BY day_date ASC, submitted_at DESC, id DESC;
      `,
      [shop.id, businessCategory, range.from, range.to, countKind],
    );
    for (const item of submissionsResult.rows) {
      inventorySubmissions[item.day_date] = {
        submittedAt: new Date(item.submitted_at).toISOString(),
        ...(item.snapshot ? { items: item.snapshot } : {}),
      };
    }
  }
  const dates = isInventory && viewer.role === 'manager' && (inventoryHistory || !(params.from && params.to && params.from === params.to))
    ? [...new Set([
        ...Object.keys(inventoryCounts),
        ...Object.keys(inventorySubmissions),
        ...(inventoryHistory?.submissions.map((submission) => submission.dayDate) ?? []),
        ...valuesResult.rows.filter((item: ValueDbRow) => productIds.has(item.product_id)).map((item: ValueDbRow) => item.day_date),
      ])].sort()
    : buildDateRange(range.from, range.to);
  const byProductAndDate = new Map<string, string>();
  for (const item of valuesResult.rows) {
    byProductAndDate.set(`${item.product_id}:${item.day_date}`, String(Number(item.value)));
  }
  const dashboardOverridesByProduct = new Map<string, Record<string, string>>();
  for (const item of dashboardOverridesResult.rows) {
    const current = dashboardOverridesByProduct.get(item.product_id) ?? {};
    current[`${item.week_start}:${item.cell_key}`] = item.value;
    dashboardOverridesByProduct.set(item.product_id, current);
  }

  const rows: StockTableRow[] = productsResult.rows.map((product: ProductDbRow) => {
    const values: Record<string, string> = {};
    for (const date of dates) {
      values[date] = byProductAndDate.get(`${product.id}:${date}`) ?? '';
    }
    return {
      productId: product.id,
      manualPosition: product.manual_position,
      lineAfter: product.line_after,
      isActive: product.is_active,
      name: product.name,
      businessCategory: product.business_category && BUSINESS_CATEGORIES.includes(product.business_category) ? product.business_category : businessCategory,
      category: product.category?.trim() || DEFAULT_PRODUCT_CATEGORY,
      packType: product.pack_type,
      unitsInPack: product.units_in_pack,
      packWeightKg: toNullableNumber(product.pack_weight_kg),
      orderQuantum: toNullableNumber(product.order_quantum ?? null),
      shelfLifeDays: product.shelf_life_days,
      unitPriceRubVat: toNullableNumber(product.unit_price_rub_vat),
      minStockUnits: product.min_stock_units,
      maxStockUnits: product.max_stock_units,
      ...(isInventory
        ? {
            inventoryPrice: toNullableNumber(
              (params.kind === 'markdown' ? product.markdown_price_rub : product.inventory_price_rub) ?? null,
            ),
          }
        : {}),
      values,
      dashboardOverrides: dashboardOverridesByProduct.get(product.id),
    };
  });

  return {
    shop,
    businessCategory,
    subcategories: subcategoriesResult.rows.map((row: SubcategoryDbRow) => row.name),
    from: range.from,
    to: range.to,
    dates,
    rows,
    ...(isInventory ? { inventoryCounts } : {}),
    ...(isInventory ? { inventorySubmissions } : {}),
    ...(inventoryHistory ? { inventoryHistory } : {}),
  };
};

const mapInventorySubmission = (row: InventorySubmissionDbRow): InventorySubmission => ({
  id: String(row.id),
  dayDate: row.day_date,
  submittedAt: new Date(row.submitted_at).toISOString(),
  items: row.snapshot,
});

export const createInventorySubmission = async (
  viewer: OpsTokenClaims,
  params: { shopId?: string; businessCategory: BusinessCategory; dayDate: string; kind?: CountValueKind },
): Promise<InventorySubmission | null> => {
  const kind = params.kind ?? 'inventory';
  if (viewer.role === 'worker' && params.shopId && !viewer.shopIds.includes(params.shopId)) {
    return null;
  }
  const shop = viewer.role === 'manager' && params.shopId
    ? await getShopById(params.shopId)
    : await resolveRequestedShop(viewer, params.shopId);
  if (!shop || (viewer.role === 'worker' && !viewer.shopIds.includes(shop.id))) {
    return null;
  }

  const result = await opsDb.query<InventorySubmissionDbRow>(
    `
      INSERT INTO inventory_submissions (shop_id, business_category, day_date, kind, snapshot)
      SELECT
        $1,
        $2,
        $3::date,
        $4,
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'productId', products.id,
              'name', products.name,
              'inventoryPrice', products.${priceColumnFor(kind)},
              'quantity', inventory_value.value
            )
            ORDER BY products.manual_position ASC NULLS LAST, products.display_order ASC NULLS LAST, products.created_at ASC, products.name ASC
          ),
          '[]'::jsonb
        )
      FROM stock_products products
      LEFT JOIN ${valuesTableFor(kind)} inventory_value
        ON inventory_value.shop_id = $1
        AND inventory_value.product_id = products.id
        AND inventory_value.day_date = $3::date
      WHERE products.business_category = $2
        AND (products.is_active = TRUE OR inventory_value.product_id IS NOT NULL)
      RETURNING id::text AS id, day_date::text AS day_date, submitted_at, snapshot;
    `,
    [shop.id, params.businessCategory, params.dayDate, kind],
  );
  const row = result.rows[0];
  return row ? mapInventorySubmission(row) : null;
};

export const getPreviousInventorySubmission = async (
  viewer: OpsTokenClaims,
  params: { shopId?: string; businessCategory: BusinessCategory; beforeDate: string; kind?: CountValueKind },
): Promise<InventorySubmission | null> => {
  const kind = params.kind ?? 'inventory';
  if (viewer.role === 'worker' && params.shopId && !viewer.shopIds.includes(params.shopId)) {
    return null;
  }
  const shop = viewer.role === 'manager' && params.shopId
    ? await getShopById(params.shopId)
    : await resolveRequestedShop(viewer, params.shopId);
  if (!shop || (viewer.role === 'worker' && !viewer.shopIds.includes(shop.id))) {
    return null;
  }

  const result = await opsDb.query<InventorySubmissionDbRow>(
    `
      SELECT id::text AS id, day_date::text AS day_date, submitted_at, snapshot
      FROM inventory_submissions
      WHERE shop_id = $1
        AND business_category = $2
        AND day_date < $3::date
        AND kind = $4
      ORDER BY day_date DESC, submitted_at DESC, id DESC
      LIMIT 1;
    `,
    [shop.id, params.businessCategory, params.beforeDate, kind],
  );
  const row = result.rows[0];
  return row ? mapInventorySubmission(row) : null;
};

export const upsertStockValue = async (
  viewer: OpsTokenClaims,
  params: { shopId?: string; productId: string; date: string; value: string; kind?: StockValueKind; countedAt?: string },
): Promise<boolean> => {
  const isInventory = isCountKind(params.kind);
  const countKind = isInventory ? params.kind : 'inventory';
  const valuesTable = valuesTableFor(params.kind);
  if (viewer.role === 'worker' && params.shopId && !viewer.shopIds.includes(params.shopId)) {
    return false;
  }

  const targetShop = await resolveRequestedShop(viewer, params.shopId);
  if (!targetShop) {
    return false;
  }

  if (viewer.role === 'worker' && !viewer.shopIds.includes(targetShop.id)) {
    return false;
  }

  if (viewer.role === 'worker' && !isInventory) {
    const workerWeek = currentWeekRange();
    if (params.date < workerWeek.from || params.date > workerWeek.to) {
      return false;
    }
  }

  const productResult = await opsDb.query<{ id: string; business_category: BusinessCategory | null }>(
    `
      SELECT id, business_category
      FROM stock_products
      WHERE id = $1
        AND is_active = TRUE
      LIMIT 1;
    `,
    [params.productId],
  );
  const product = productResult.rows[0];
  if (!product) {
    return false;
  }

  if (isInventory) {
    await opsDb.query(
      `
        INSERT INTO inventory_counts (shop_id, business_category, kind, day_date, counted_at, updated_at)
        VALUES ($1, $2, $3, $4::date, $5::timestamptz, NOW())
        ON CONFLICT (shop_id, business_category, kind, day_date)
        DO UPDATE SET counted_at = EXCLUDED.counted_at, updated_at = NOW();
      `,
      [targetShop.id, product.business_category ?? DEFAULT_BUSINESS_CATEGORY, countKind, params.date, params.countedAt ?? new Date().toISOString()],
    );
  }

  if (params.value === '') {
    await opsDb.query(
      `
        DELETE FROM ${valuesTable}
        WHERE shop_id = $1
          AND product_id = $2
          AND day_date = $3::date;
      `,
      [targetShop.id, params.productId, params.date],
    );
    return true;
  }

  await opsDb.query(
    `
      INSERT INTO ${valuesTable} (shop_id, product_id, day_date, value, updated_at)
      VALUES ($1, $2, $3::date, $4::numeric, NOW())
      ON CONFLICT (shop_id, product_id, day_date)
      DO UPDATE SET value = EXCLUDED.value, updated_at = NOW();
    `,
    [targetShop.id, params.productId, params.date, params.value.replace(',', '.')],
  );
  return true;
};
