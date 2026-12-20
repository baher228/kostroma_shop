import type { OrderValueEntry, Product } from '../../types';
import { addDays, shiftToAllowedOrderDate } from '../../dateUtils.ts';

function quantity(value: string | undefined) {
  if (!value?.trim()) return null;
  const n = Number(value.replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

type Period = { lead: number; demand: number };
const mean = (a: number[]) => a.reduce((sum, n) => sum + n, 0) / a.length;
const roundPacks = (n: number) => Math.max(0, Math.ceil(n - 1e-10));

// Each call covers one shop. API orderDate is the delivery date for milk.
export function recommendations(products: Product[], orders: OrderValueEntry[], delivery: string, reserve: number | 'auto' = 'auto') {
  const measured = addDays(delivery, -2);
  const packs = new Map(orders.map(entry => [entry.productId + ':' + entry.orderDate, entry.packs]));
  const weeks = Array.from({ length: 52 }, (_, i) => {
    const date = addDays(delivery, -7 * (i + 1));
    const next = shiftToAllowedOrderDate(date, 1);
    return { date, before: addDays(date, -2), after: addDays(date, -1), close: addDays(next, -1) };
  });
  return products.map(product => {
    const read = (date: string) => quantity(product.values[date]);
    const stock = read(measured);
    const pack = product.unitsInPack;
    const result = { id: product.productId, name: product.name, stock, pack };
    if (stock === null || !pack || !Number.isFinite(pack) || pack <= 0) {
      return { ...result, norm: null, similar: null, fallback: false, reason: stock === null ? 'Нет замера' : 'Нет фасовки' };
    }
    const periods: Period[] = [];
    const peers: { before: number; packs: number }[] = [];
    for (const week of weeks) {
      const before = read(week.before);
      const ordered = packs.get(product.productId + ':' + week.date);
      if (before === null || ordered === undefined || !Number.isSafeInteger(ordered) || ordered < 0) continue;
      peers.push({ before, packs: ordered });
      const after = read(week.after);
      const close = read(week.close);
      if (periods.length >= 4 || after === null || close === null || after > before) continue;
      const demand = after + ordered * pack - close;
      if (demand >= 0) periods.push({ lead: before - after, demand });
    }

    let norm: number | null = null;
    let minimum = 0;
    let buffer = reserve === 'auto' ? 0 : reserve;
    if (periods.length >= 3) {
      const lead = mean(periods.map(p => p.lead));
      const demand = mean(periods.map(p => p.demand));
      const remaining = Math.max(0, stock - lead);
      if (reserve === 'auto') {
        const variance = mean(periods.map(p => (p.demand - demand) ** 2));
        const latest = periods[0].demand;
        const shortfall = Math.max(0, latest - mean(periods.slice(1).map(p => p.demand)));
        buffer = demand === 0 ? 0 : Math.min(1, Math.round(10 * (
          0.25 + 1.2 * Math.sqrt(variance) / pack + 0.25 * shortfall / pack
        )) / 10);
      }
      norm = roundPacks((demand - remaining) / pack + buffer);
      minimum = roundPacks((demand - remaining) / pack + (reserve === 'auto' ? Math.max(0, buffer - 0.15) : buffer));
    }

    // Stable sort prefers more recent observations at equal distance.
    const target = Math.max(0, stock - (reserve === 'auto' ? 0 : buffer) * pack);
    const distance = (p: { before: number }) => Math.abs(p.before - target);
    const nearest = peers.filter(p => distance(p) <= pack)
      .sort((a, b) => distance(a) - distance(b)).slice(0, 3);
    const middle = nearest.map(p => p.packs).sort((a, b) => a - b)[1];
    let similar: number | null = null;
    if (nearest.length === 3) {
      similar = Math.max(minimum, middle);
      if (reserve === 'auto' && norm !== null) {
        // Keep the historical median within one pack of the forecast.
        similar = Math.max(minimum, norm - 1, Math.min(norm + 1, middle));
      }
    }
    const fallback = similar === null && norm !== null;
    const reason = 'Полных периодов: ' + periods.length + '/4 · Похожих остатков: ' + nearest.length +
      '/3 · Запас: ' + buffer.toLocaleString('ru-RU') + ' уп.';
    return { ...result, norm, similar: similar ?? norm, fallback, reason };
  });
}
