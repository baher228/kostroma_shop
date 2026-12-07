import assert from 'node:assert/strict';
import test from 'node:test';

import { mgOrderAmount } from '../../shared/mg-order-amount.ts';

test('Заказ кг/шт multiplies the order by the product квант from column C', () => {
  assert.equal(mgOrderAmount('Сосиски Детские (з.ср.)', '3'), '7,5');
  assert.equal(mgOrderAmount('Рагу из свинины замороженное, кат.Г', '3'), '3,3');
  assert.equal(mgOrderAmount('Говядина тушеная высший сорт 325г', '2'), '24');
  assert.equal(mgOrderAmount('Холодец Говяжий кат Б 300г', '4'), '4');
  assert.equal(mgOrderAmount('  сосиски  детские (з.ср.) ', '1'), '2,5');
});

test('Заказ кг/шт keeps zero orders and leaves blanks and unknown products empty', () => {
  assert.equal(mgOrderAmount('Сосиски Детские (з.ср.)', '0'), '0');
  assert.equal(mgOrderAmount('Сосиски Детские (з.ср.)', ''), '');
  assert.equal(mgOrderAmount('Новый товар', '5'), '');
});
