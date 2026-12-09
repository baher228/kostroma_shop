import type { OrderValueEntry, Product } from '../../types';
import { addDays } from '../../dateUtils';

function quantity(value: string | undefined) {
  if (!value?.trim()) return null;
  const n = Number(value.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function median(values: number[]) {
  const sorted = values.sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return (sorted[i] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

export function recommendations(products: Product[], orders: OrderValueEntry[], delivery: string, reserve = 0) {
  const measured = addDays(delivery, -2);
  const packs = new Map(orders.map(entry => [entry.productId + ':' + entry.orderDate, entry.packs]));
  const weeks = Array.from({ length: 52 }, (_, i) => {
    const date = addDays(delivery, -7 * (i + 1));
    return { date, before: addDays(date, -2), after: addDays(date, -1) };
  });
  return products.map(product => {
    const stock = quantity(product.values[measured]);
    const pack = product.unitsInPack;
    const result = { id: product.productId, name: product.name, stock, pack };
    if (stock === null || !pack || pack <= 0) return { ...result, norm: null, similar: null,
      reason: stock === null ? 'Нет замера' : 'Нет фасовки' };
    const availableStock = Math.max(0, stock - reserve * pack);
    const peers: { distance: number; packs: number }[] = [];
    const targets: number[] = [];
    const leads: number[] = [];
    for (const week of weeks) {
      const before = quantity(product.values[week.before]);
      const ordered = packs.get(product.productId + ':' + week.date);
      if (before === null || ordered === undefined || !Number.isFinite(ordered) || ordered < 0) continue;
      const distance = Math.abs(before - availableStock);
      if (distance <= pack) peers.push({ distance, packs: ordered });
      const after = quantity(product.values[week.after]);
      if (targets.length < 4 && after !== null && after <= before) {
        targets.push(after + ordered * pack);
        leads.push(before - after);
      }
    }
    const nearest = peers.sort((a, b) => a.distance - b.distance).slice(0, 3);
    const similar = nearest.length === 3 ? median(nearest.map(p => p.packs)) : nearest[0]?.packs;
    const norm = targets.length ? Math.max(0, Math.ceil((median(targets) - Math.max(0, availableStock - median(leads))) / pack - 1e-10)) : null;
    return { ...result, norm, similar: similar === undefined ? null : Math.ceil(similar), reason: 'Мало истории' };
  });
}
