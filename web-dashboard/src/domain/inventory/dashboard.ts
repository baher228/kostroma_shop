// Pure stock/order dashboard calculations.
// Everything here is side-effect free and independent of React state.
// Week-relative assembly (dashboardRowValues) lives here too, because it is
// a deterministic function of (product, weeks, orderValues) — it does not own state.

import {
  PRODUCT_CATEGORIES,
  DEFAULT_BUSINESS_CATEGORY,
} from '../../dashboardConfig';
import type { Product, ProductPayload } from '../../types';
import { formatOptionalPrice } from '../../shared/format';
import { decimalDraft, parseDecimal } from '../../../../shared/decimal-input';
export {
  buildDashboardRowValues,
  computeDashboardSold,
  computeSold,
  computeStockWithOrder,
  dashboardDateFor,
  dashboardHeaderSubtitle,
  dashboardRangeLabel,
  deriveDashboardWeeks,
  diffStocks,
  followingMonday,
  isManualOrderKey,
  isManualStockKey,
  mapWeekDates,
  orderUnitsFromPacks,
  parseStockNumber,
  splitWeeks,
  type DashboardWeeks,
} from '../../../../shared/dashboard-calculations';

type DecimalProductField = 'packWeightKg' | 'unitPriceRubVat' | 'orderQuantum';
export type ProductForm = Omit<ProductPayload, DecimalProductField> & Record<DecimalProductField, string>;

export const productToForm = (product?: Product): ProductForm => ({
  name: product?.name ?? '',
  businessCategory: product?.businessCategory ?? DEFAULT_BUSINESS_CATEGORY,
  category: product?.category ?? PRODUCT_CATEGORIES[0],
  packType: product?.packType ?? '',
  unitsInPack: product?.unitsInPack ?? 1,
  packWeightKg: product ? decimalDraft(product.packWeightKg ?? '') : '1',
  orderQuantum: product?.orderQuantum == null ? '' : String(product.orderQuantum).replace('.', ','),
  shelfLifeDays: product?.shelfLifeDays ?? 1,
  unitPriceRubVat: product ? decimalDraft(product.unitPriceRubVat ?? '') : '0',
  minStockUnits: product?.minStockUnits ?? 0,
  maxStockUnits: product?.maxStockUnits ?? 0,
});

export const productFormPayload = ({ orderQuantum, packWeightKg, unitPriceRubVat, ...form }: ProductForm): ProductPayload => {
  const weight = parseDecimal(packWeightKg);
  const price = unitPriceRubVat === '' ? 0 : parseDecimal(unitPriceRubVat);
  if (weight === null || weight <= 0) throw new Error('Введите вес упаковки больше нуля.');
  if (price === null || price < 0) throw new Error('Введите цену от нуля.');
  const payload = { ...form, name: form.name.trim(), packType: form.packType.trim(), packWeightKg: weight, unitPriceRubVat: price };
  if (form.businessCategory !== 'Деликатесы') return payload;

  const raw = orderQuantum.trim();
  if (!raw) return { ...payload, orderQuantum: null };

  const value = Number(raw.replace(',', '.'));
  if (!/^(?:\d+(?:[.,]\d{1,3})?|[.,]\d{1,3})$/.test(raw) || value < 0.001 || value > 99999) {
    throw new Error('Введите квант от 0,001 до 99 999 с точностью до трёх знаков после запятой.');
  }
  return { ...payload, orderQuantum: value };
};

const hasNumber = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isFinite(Number(value));

export const productReferenceLabel = (row: Product): string => {
  const parts: string[] = [];
  if (row.packType) parts.push(row.packType);
  if (hasNumber(row.unitsInPack)) parts.push(`${row.unitsInPack} шт/уп`);
  if (hasNumber(row.packWeightKg)) parts.push(`${row.packWeightKg} кг`);
  if (hasNumber(row.shelfLifeDays)) parts.push(`${row.shelfLifeDays} сут`);
  const price = formatOptionalPrice(row.unitPriceRubVat);
  if (price) parts.push(price);
  if (row.minStockUnits !== null || row.maxStockUnits !== null) {
    parts.push(`границы: ${row.minStockUnits ?? '-'}-${row.maxStockUnits ?? '-'}`);
  }
  return parts.join(' · ');
};
