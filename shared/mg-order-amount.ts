import { parseDecimal } from './decimal-input.ts';

// «Заказ кг/шт» = «Заказ на …» × the product's saved quantum.
export const mgOrderAmount = (quantum: number | null | undefined, orderPacks: string): string => {
  const packs = parseDecimal(orderPacks);
  if (quantum == null || packs === null) return '';
  return String(Math.round(packs * quantum * 1000) / 1000).replace('.', ',');
};
