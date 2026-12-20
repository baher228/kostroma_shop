import test from 'node:test';
import assert from 'node:assert/strict';
import { recommendations } from '../src/panels/orders/recommendations.ts';
import { addDays } from '../src/dateUtils.ts';
import { groupOrderShops, orderLabelDate } from '../src/panels/orders/orderSheet.ts';

test('order sheet and forecast preserve API order within machines', () => {
  const shops = [
    {name:'Центральный', machineNumber:3},
    {name:'Панова', machineNumber:1},
    {name:'Боровая', machineNumber:1},
  ];
  assert.deepEqual(groupOrderShops(shops), [
    {machineNumber:1, shops:[shops[1], shops[2]]},
    {machineNumber:3, shops:[shops[0]]},
  ]);
});

test('label follows sheet key by a day including weekends and year end', () => {
  assert.equal(orderLabelDate('2026-12-10'), '2026-12-11');
  assert.equal(orderLabelDate('2026-12-12'), '2026-12-13');
  assert.equal(orderLabelDate('2026-12-31'), '2027-01-01');
});

function fixture(delivery = '2026-01-01', orders = [1, 1, 1, 1]) {
  const measured = addDays(delivery, -2);
  const values = { [measured]: '8' };
  const history = orders.map((packs, i) => {
    const date = addDays(delivery, -7 * (i + 1));
    values[addDays(date, -2)] = '8';
    values[addDays(date, -1)] = '6';
    const gap = new Date(date).getUTCDay() === 6 ? 3 : 2;
    values[addDays(date, gap - 1)] = '6';
    return { productId: 'p', orderDate: date, packs };
  });
  const product = { productId:'p', values, unitsInPack: 10 };
  return { values, product, history, measured, calc: reserve => recommendations([product], history, delivery, reserve)[0] };
}

test('milk delivery calendar including Saturday to Tuesday and new year', () => {
  for (const date of ['2026-01-01','2026-01-03','2026-01-06']) {
    const f = fixture(date);
    assert.equal(f.calc().norm, 1);
    assert.equal(f.calc().similar, 1);
    f.values[f.measured] = '12';
    assert.equal(f.calc(0).norm, 0);
    assert.equal(f.calc(0.25).norm, 1);
  }
});

test('explicit zeros count, absent orders do not, current order cannot leak', () => {
  const f = fixture(undefined, [0,0,0]);
  assert.equal(f.calc().norm, 0);
  assert.equal(f.calc().similar, 0);
  f.history.pop();
  f.history.push({productId:'p',orderDate:'2026-01-01',packs:50});
  assert.equal(f.calc().similar, null);
  assert.equal(f.calc().norm, null);
});

test('missing stock and invalid pack sizes are not recommendations', () => {
  const f = fixture();
  f.values[f.measured] = '';
  assert.equal(f.calc().norm, null);
  f.values[f.measured] = '0';
  assert.equal(f.calc().norm, 2);
  f.product.unitsInPack = 0;
  assert.equal(f.calc().similar, null);
});

test('fallback when stock is far away, no forced order with ample stock', () => {
  const f = fixture();
  f.values[f.measured] = '90';
  assert.equal(f.calc().fallback, true);
  assert.equal(f.calc().similar, 0);
});

test('without closing measurements only the three nearest orders are used', () => {
  const f = fixture(undefined,[0,1,1,8]);
  for (const h of f.history) delete f.values[addDays(h.orderDate,1)];
  assert.equal(f.calc().norm, null);
  assert.equal(f.calc().similar, 1);
});

test('auto reserve reacts to demand variability and stays within one pack', () => {
  const f = fixture(undefined, [4,0,0,0]);
  assert.equal(f.calc(0).norm, 1);
  assert.equal(f.calc('auto').norm, 2);
  assert.equal(f.calc('auto').similar, 2);
});

test('a high historical order is offset by the unsold closing balance', () => {
  const f = fixture(undefined, [3,3,3,3]);
  for (const h of f.history) f.values[addDays(h.orderDate,1)] = '36';
  assert.equal(f.calc().norm, 0);
  assert.equal(f.calc().similar, 1);
});
