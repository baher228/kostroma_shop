import { addDays } from '../../dateUtils.ts';
import type { Product } from '../../types';
import { orderUnitsFromPacks } from '../../../../shared/dashboard-calculations.ts';
import { parseDecimal, roundQuantity } from '../../../../shared/decimal-input.ts';

export type Period = 1 | 4;
type Amount = number | null;
export type Day = {
  date: string;
  stock: Amount;
  sold: Amount;
  arrival: Amount;
  markdown: Amount;
  balance: Amount;
  missingOpening: boolean;
};

export const weekStarts = (monday: string, period: Period) =>
  Array.from({ length: period }, (_, i) => addDays(monday, (i + 1 - period) * 7));

export const reportRange = (monday: string, period: Period) => ({
  from: addDays(weekStarts(monday, period)[0], -1),
  to: addDays(monday, 5),
});

type Source = {
  soldFor: (row: Product, date: string) => string;
  orders: Record<string, string>;
  markdowns: Record<string, string>;
};

export function readWeek(row: Product, monday: string, source: Source): Day[] {
  const intervalSales = row.businessCategory === 'Молоко';
  return Array.from({ length: 6 }, (_, index) => {
    const date = addDays(monday, index);
    const previous = addDays(date, -1);
    const stock = parseDecimal(row.values[date]);
    const opening = parseDecimal(row.values[previous]);
    // The order entered in yesterday's block supplies today. Markdown is keyed
    // by its actual date in the API, even though tomorrow's block displays it.
    const packs = source.orders[`${row.productId}:${previous}`];
    const arrival = intervalSales ? null : parseDecimal(orderUnitsFromPacks(packs, row.unitsInPack ?? 1));
    const rawMarkdown = source.markdowns[`${row.productId}:${date}`] ?? (row.businessCategory === 'Хлеб' && stock !== null ? '-' : undefined);
    const markdown = index === 5 ? null : rawMarkdown === '-' ? 0 : parseDecimal(rawMarkdown);
    // A missing closing count must not turn yesterday's inventory into sales.
    const sold = intervalSales || opening === null || stock === null ? null : parseDecimal(source.soldFor(row, date));
    const balance = opening === null || arrival === null || sold === null || stock === null
      ? null : roundQuantity(opening + arrival - sold - stock);
    return { date, stock, sold, arrival, markdown, balance, missingOpening: opening === null };
  });
}

const sum = (values: number[]) => roundQuantity(values.reduce((total, value) => total + value, 0));
const divide = (value: Amount, by: Amount) => value === null || !by ? null : value / by;
const known = (value: Amount): value is number => value !== null;
const completeSum = (values: Amount[]) => values.length && values.every(known) ? sum(values) : null;

export function summarize(days: Day[]) {
  const sold = completeSum(days.map(day => day.sold));
  const stock = completeSum(days.map(day => day.stock));
  const zeros = stock === null ? null : days.filter(day => day.stock === 0).length;
  const markdownDays = days.filter(day => day.markdown !== null && day.sold !== null);
  const markdown = completeSum(markdownDays.map(day => day.markdown));
  const markdownSales = completeSum(markdownDays.map(day => day.sold));
  const receipts = days.filter(day => day.arrival !== null && day.sold !== null);
  const arrived = completeSum(receipts.map(day => day.arrival));
  const receiptSales = completeSum(receipts.map(day => day.sold));
  const deviations = days.filter(day => day.arrival !== null).map(day => day.balance === null ? null : Math.abs(day.balance));
  return {
    sold, stock, zeros, oos: divide(zeros, days.length), markdown, markdownSales,
    markdownRate: divide(markdown, markdownSales), arrived, receiptSales,
    balance: completeSum(deviations), balanceCount: deviations.filter(known).length,
    cover: divide(stock, sold), count: days.length,
  };
}

export function weekMetrics(days: Day[]) {
  const metrics = summarize(days);
  const daily = divide(metrics.sold, 6);
  const averageStock = divide(metrics.stock, 6);
  const complete = daily !== null && averageStock !== null && metrics.zeros !== null;
  const short = complete && metrics.zeros! >= 2 && daily >= 1;
  const excess = complete && averageStock >= Math.max(2, 1.8 * daily);
  return { ...metrics, days, daily, averageStock, complete, short, excess };
}

type Week = ReturnType<typeof weekMetrics>;
export const NO_DATA = 'Нет данных';
export const SHORT = 'Недозаказ';
export const EXCESS = 'Перезаказ';
export const CHRONIC_SHORT = 'Постоянно не хватает';
export const CHRONIC_EXCESS = 'Постоянно лишнее';

function statusFor(weeks: Week[]) {
  if (weeks.some(week => !week.complete)) return NO_DATA;
  const shortages = weeks.filter(week => week.short).length;
  const excesses = weeks.filter(week => week.excess).length;
  if (weeks.length === 1) return shortages ? SHORT : excesses ? EXCESS : 'Норма';
  if (shortages >= 3) return CHRONIC_SHORT;
  if (excesses >= 3) return CHRONIC_EXCESS;
  return shortages || excesses ? 'Иногда сбои' : 'Норма';
}

export function recommendation(daily: number, shortage: boolean, product: Pick<Product, 'minStockUnits' | 'maxStockUnits'>) {
  const alternating = daily < 0.75;
  const target = alternating ? 1 : shortage ? Math.ceil(Number((daily * 1.2).toFixed(6))) : Math.max(1, Math.round(daily));
  const units = Math.min(product.maxStockUnits ?? Infinity, Math.max(product.minStockUnits ?? 0, target));
  return { units, alternating: alternating && units === 1 };
}

function productMetrics(product: Product, weeks: Week[]) {
  const days = weeks.flatMap(week => week.days);
  const totals = summarize(days);
  const daily = divide(totals.sold, days.length);
  const receipts = days.map(day => day.arrival).filter(known);
  const discounts = days.map(day => day.markdown).filter(known);
  const status = statusFor(weeks);
  const first = weeks[0].sold;
  const last = weeks[weeks.length - 1].sold;
  const trend = weeks.length === 4 && first && last !== null ? roundQuantity(last - first) / first : null;
  const changes = trend !== null && Math.abs(trend) >= 0.25 && (totals.sold ?? 0) >= 12;
  const shortage = status === SHORT || status === CHRONIC_SHORT;
  const excess = status === EXCESS || status === CHRONIC_EXCESS;
  const order = daily === null || status === NO_DATA || excess ? null : recommendation(daily, shortage, product);
  return {
    ...totals, product, weeks, days, daily, status, trend, changes, shortage, excess, order,
    averageStock: divide(totals.stock, days.length), averageOrder: divide(sum(receipts), receipts.length),
    discounts: discounts.length ? sum(discounts) : null,
  };
}

export type Item = ReturnType<typeof productMetrics>;

function classify(items: Item[], total: Amount) {
  const classes = new Map<string, string>();
  if (total === null) return classes;
  const sorted = [...items].sort((a, b) => b.sold! - a.sold!);
  let accumulated = 0;
  sorted.forEach((item, index) => {
    accumulated = roundQuantity(accumulated + item.sold!);
    const share = total ? accumulated / total : 1;
    const abc = !index || share <= 0.8 ? 'A' : share <= 0.95 ? 'B' : 'C';
    const mean = item.daily!;
    const variance = item.days.reduce((value, day) => value + (day.sold! - mean) ** 2, 0) / item.days.length;
    const cv = mean ? Math.sqrt(variance) / mean : Infinity;
    classes.set(item.product.productId, abc + (cv <= 0.5 ? 'X' : cv <= 0.9 ? 'Y' : 'Z'));
  });
  return classes;
}

export function salesReport(products: Product[], monday: string, period: Period, source: Source) {
  const starts = weekStarts(monday, period);
  const items = products.map(product => productMetrics(product, starts.map(start => weekMetrics(readWeek(product, start, source)))));
  const totals = summarize(items.flatMap(item => item.days));
  const weeks = starts.map((start, i) => ({
    start, ...summarize(items.flatMap(item => item.weeks[i].days)),
    shortages: items.filter(item => item.weeks[i].short).length,
  }));
  const profile = Array.from({ length: 6 }, (_, index) => {
    const days = items.flatMap(item => item.weeks.map(week => week.days[index]));
    const metrics = summarize(days);
    return { sales: divide(metrics.sold, period), zeros: metrics.zeros };
  });
  return {
    items, totals, weeks, profile, classes: classify(items, totals.sold),
    accuracy: period === 1 ? divide(totals.arrived, totals.receiptSales) : null,
    shortages: items.filter(item => item.shortage), excesses: items.filter(item => item.excess),
    changes: items.filter(item => item.changes),
  };
}

export type Report = ReturnType<typeof salesReport>;
