import { listOrderSheetValues, upsertOrderSheetValue } from '../repositories/orderSheetRepository';
import {
  createProduct,
  saveWithPlacement,
  createProductSubcategory,
  createInventorySubmission,
  deleteProduct,
  deleteProductSubcategory,
  getStockTable,
  getPreviousInventorySubmission,
  listProductSubcategories,
  updateProduct,
  updateProductMeta,
  upsertStockValue,
} from '../repositories/stockRepository';
import type { BusinessCategory, OpsTokenClaims } from '../domain/types';
import {
  createRowSchema,
  inventorySubmissionSchema,
  listStockTableQuerySchema,
  previousInventorySubmissionQuerySchema,
  subcategorySchema,
  updateProductMetaSchema,
  updateProductSchema,
  upsertOrderSheetValueSchema,
  upsertStockValueSchema,
} from '../http/validation';
import { z } from 'zod';

export const getVisibleStockTable = (
  viewer: OpsTokenClaims,
  query: z.infer<typeof listStockTableQuerySchema>,
) => getStockTable(viewer, query);

export { ProductListConflict } from '../repositories/stockRepository';

export const createStockProduct = ({ placement, ...payload }: z.infer<typeof createRowSchema>) =>
  saveWithPlacement(placement, 'create', () => createProduct(payload));

export const updateStockProduct = (
  productId: string,
  { placement, ...payload }: z.infer<typeof updateProductSchema>,
) => saveWithPlacement(placement, 'move', () => updateProduct(productId, payload));

export const updateStockProductMeta = (
  productId: string,
  payload: z.infer<typeof updateProductMetaSchema>,
) => updateProductMeta(productId, payload);

export const removeStockProduct = (productId: string) => deleteProduct(productId);

export const getProductSubcategories = () => listProductSubcategories();

export const addProductSubcategory = (payload: z.infer<typeof subcategorySchema>) =>
  createProductSubcategory(payload.businessCategory, payload.name);

export const removeProductSubcategory = (payload: z.infer<typeof subcategorySchema>) =>
  deleteProductSubcategory(payload.businessCategory, payload.name);

export const setStockValue = (
  viewer: OpsTokenClaims,
  payload: z.infer<typeof upsertStockValueSchema>,
) => upsertStockValue(viewer, payload);

export const submitInventory = (
  viewer: OpsTokenClaims,
  payload: z.infer<typeof inventorySubmissionSchema>,
) => createInventorySubmission(viewer, payload);

export const getPreviousInventory = (
  viewer: OpsTokenClaims,
  query: z.infer<typeof previousInventorySubmissionQuerySchema>,
) => getPreviousInventorySubmission(viewer, query);

export const getShopOrderValues = (
  viewer: OpsTokenClaims,
  shopId: string,
  from: string,
  to: string,
  businessCategory?: BusinessCategory,
) => {
  if (viewer.role === 'worker' && !viewer.shopIds.includes(shopId)) {
    return null;
  }
  return listOrderSheetValues(shopId, from, to, businessCategory);
};

export const setShopOrderValue = (payload: z.infer<typeof upsertOrderSheetValueSchema>) =>
  upsertOrderSheetValue({
    shopId: payload.shopId,
    productId: payload.productId,
    date: payload.date,
    value: payload.value,
  });
