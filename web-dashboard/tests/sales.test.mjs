import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../src/dateUtils.ts';
import { computeDashboardSold, orderUnitsFromPacks } from '../../shared/dashboard-calculations.ts';
import { readWeek, recommendation, reportRange, salesReport, summarize, weekStarts } from '../src/domain/inventory/sales.ts';

const monday = '2026-12-14';
const product = { productId: 'a', businessCategory: 'Хлеб', unitsInPack: 2, minStockUnits: 0, maxStockUnits: 56 };
const source = {
  orders: { 'a:2026-12-14': '1,5', 'a:2026-12-15': '0' },
  markdowns: { 'a:2026-12-15': '2', 'a:2026-12-19': '9' },
  soldFor(row, date) {
    const prior = addDays(date, -1);
    const units = orderUnitsFromPacks(this.orders[row.productId + ':' + prior], row.unitsInPack);
    return computeDashboardSold(row.values[prior], units, row.values[date]);
  },
};

test('daily categories use preceding orders, same-date markdown, real zeros and missing counts', () => {
  for (const businessCategory of ['Хлеб', 'Деликатесы', 'Сыр', 'Мороженое', 'Курица']) {
    const values = { '2026-12-14': '2', '2026-12-15': '0', '2026-12-16': '3' };
    const days = readWeek({ ...product, businessCategory, values }, monday, source);
    assert.equal(days[0].arrival, null);
    assert.equal(days[0].sold, null);
    assert.deepEqual(days[1], { date: '2026-12-15', missingOpening: false, arrival: 3, sold: 5, stock: 0, markdown: 2, balance: 0 });
    assert.equal(days[2].balance, -3);
    assert.equal(days[3].sold, null);
    assert.equal(days[5].markdown, null);
    assert.equal(summarize(days).balance, 3);
    assert.equal(summarize(days).sold, null);
  }
});

test('week example uses distinct sales denominators for markdown and receipts', () => {
  const sales = [27, 18, 48, 31, 21, 29];
  const days = sales.flatMap((sold, i) => Array.from({ length: 13 }, (_, j) => ({
    sold: j ? 0 : sold, stock: j < [4, 0, 2, 6, 1, 4][i] ? 0 : 1,
    arrival: i ? 1 : null, balance: i ? 0 : null, markdown: i === 5 ? null : j === 0 && i === 0 ? 24 : 0,
  })));
  const stats = summarize(days);
  assert.equal(stats.sold, 174);
  assert.equal(stats.markdownRate, 24 / 145);
  assert.equal(stats.oos, 17 / 78);
  assert.equal(stats.receiptSales, 147);
});

test('four weeks span Sundays but use only 24 trading days and independent weekly flags', () => {
  assert.deepEqual(reportRange(monday, 4), { from: '2026-11-22', to: '2026-12-19' });
  const dates = weekStarts(monday, 4).flatMap(start => Array.from({ length: 7 }, (_, i) => addDays(start, i - 1)));
  const rows = [0, 12, 1].map((stock, i) => ({
    ...product, productId: String(i), values: Object.fromEntries(dates.map(date => [date, String(stock)])),
  }));
  const report = salesReport(rows, monday, 4, {
    ...source, soldFor: (row, date) => row.productId === '2' ? '0' : date >= monday ? '5' : '4',
  });
  assert.equal(report.accuracy, null);
  assert.equal(report.totals.sold, 204);
  assert.equal(report.totals.cover, 312 / 204);
  assert.equal(report.profile[0].sales, 8.5);
  assert.equal(report.items[0].status, 'Постоянно не хватает');
  assert.equal(report.items[1].status, 'Постоянно лишнее');
  assert.equal(report.items[1].order, null);
  assert.equal(report.changes.length, 2);
  assert.equal(report.items[2].trend, null);
  assert.deepEqual([...report.classes.values()], ['AX', 'CX', 'CZ']);
});

test('recommendations respect low demand, order limits and decimal rounding', () => {
  assert.deepEqual(recommendation(0.5, false, product), { units: 1, alternating: true });
  assert.equal(recommendation(7, true, product).units, 9);
  assert.equal(recommendation(50, true, product).units, 56);
  assert.equal(recommendation(5.0001, true, product).units, 7);
  assert.equal(recommendation(1, false, { minStockUnits: 3, maxStockUnits: null }).units, 3);
});

test('empty reports retain period axes and distinguish absent values from zero', () => {
  for (const period of [1, 4]) {
    const empty = salesReport([], monday, period, source);
    assert.equal(empty.weeks.length, period);
    assert.equal(empty.profile.length, 6);
    assert.equal(empty.totals.sold, null);
    const blank = salesReport([{ ...product, values: {} }], monday, period, { ...source, orders: {}, markdowns: {} });
    assert.equal(blank.items[0].discounts, null);
    assert.equal(blank.items[0].order, null);
    assert.equal(blank.classes.size, 0);
  }
});

test('milk shows recorded stock without treating interval sales or orders as daily', () => {
  const values = { '2026-12-14': '5', '2026-12-15': '0' };
  const days = readWeek({ ...product, businessCategory: 'Молоко', values }, monday, source);
  assert.equal(days[0].markdown, null);
  assert.equal(days[1].markdown, 2);
  assert.equal(days[1].stock, 0);
  assert.equal(days[1].sold, null);
  assert.equal(days[1].arrival, null);
  assert.equal(days[1].balance, null);
});
