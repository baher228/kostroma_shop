import assert from 'node:assert/strict';
import test from 'node:test';

import { mgOrderAmount } from '../../shared/mg-order-amount.ts';

test('Заказ кг/шт multiplies the order by the saved product квант', () => {
  assert.equal(mgOrderAmount(2.5, '3'), '7,5');
  assert.equal(mgOrderAmount(1.1, '3'), '3,3');
  assert.equal(mgOrderAmount(12, '2'), '24');
  assert.equal(mgOrderAmount(1, '4'), '4');
});

test('Заказ кг/шт keeps zero orders and leaves blank orders and missing quanta empty', () => {
  assert.equal(mgOrderAmount(2.5, '0'), '0');
  assert.equal(mgOrderAmount(2.5, ''), '');
  assert.equal(mgOrderAmount(null, '5'), '');
  assert.equal(mgOrderAmount(undefined, '5'), '');
});
