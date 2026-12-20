import { MACHINE_NUMBERS } from '../../../../shared/dashboard-config.ts';
import { addDays } from '../../dateUtils.ts';

// Keep the sheet key used by the API separate from the date printed on the order.
export const orderLabelDate = (sheetDate: string) => addDays(sheetDate, 1);

export function groupOrderShops<T extends { machineNumber: number }>(shops: T[]) {
  return MACHINE_NUMBERS.map(machineNumber => ({
    machineNumber,
    shops: shops.filter(shop => shop.machineNumber === machineNumber),
  })).filter(group => group.shops.length > 0);
}
