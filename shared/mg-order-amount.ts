// «Заказ кг/шт» = «Заказ на …» × the product's saved quantum.
export const mgOrderAmount = (quantum: number | null | undefined, orderPacks: string): string => {
  const packs = Number.parseInt(orderPacks, 10);
  if (quantum == null || Number.isNaN(packs)) return '';
  return String(Math.round(packs * quantum * 1000) / 1000).replace('.', ',');
};
