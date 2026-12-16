import type { InventorySnapshotItem, StockTable } from '../../types';
import { parseDecimal } from '../../../../shared/decimal-input.ts';

export type InventoryColumn = {
  key: string;
  date: string;
  submittedAt?: string;
  version?: number;
  snapshot?: Map<string, InventorySnapshotItem>;
};

export const inventoryHistoryColumns = (table: StockTable): InventoryColumn[] => {
  const byDate = new Map<string, InventoryColumn[]>();
  // The API returns newest submissions first, using the submission ID to break ties.
  for (const submission of table.inventoryHistory?.submissions ?? []) {
    const date = submission.dayDate;
    const columns = byDate.get(date) ?? [];
    columns.push({
      key: submission.id,
      date,
      submittedAt: submission.submittedAt,
      snapshot: new Map(submission.items.map((item) => [item.productId, item])),
    });
    byDate.set(date, columns);
  }
  return [...table.dates].sort().reverse().flatMap((date): InventoryColumn[] => {
    const columns = byDate.get(date);
    if (columns) {
      return columns.length === 1 ? columns : columns.map((column, index) => ({
        ...column, version: columns.length - index,
      }));
    }
    const latest = table.inventorySubmissions?.[date];
    return [{
      key: date,
      date,
      submittedAt: latest?.submittedAt,
      snapshot: latest?.items && new Map(latest.items.map((item) => [item.productId, item])),
    }];
  });
};

export const inventoryHistoryCell = (
  draftQuantity: string | undefined,
  draftPrice: number | null | undefined,
  snapshot?: ReadonlyMap<string, InventorySnapshotItem>,
  productId?: string,
) => {
  const item = snapshot && productId ? snapshot.get(productId) : undefined;
  const quantity = snapshot ? item?.quantity ?? null : parseDecimal(draftQuantity);
  const price = snapshot ? item?.inventoryPrice ?? null : draftPrice ?? null;
  return {
    quantity: quantity ?? '',
    price,
    sum: price !== null && quantity !== null && Number.isFinite(quantity) ? price * quantity : null,
  };
};
