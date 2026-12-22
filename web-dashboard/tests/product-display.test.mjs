import assert from 'node:assert/strict';
import test from 'node:test';

import { withProductLines, hasLineAfter, isBreadSectionBreakProduct, managerProductName } from '../../shared/product-display.ts';

test('bread separator follows sliced toast bread, before the bran variety', () => {
  assert.equal(isBreadSectionBreakProduct({ category: 'Хлеб', name: 'Хлеб Тостовый 0.430 нарезка' }), true);
  assert.equal(isBreadSectionBreakProduct({ category: 'Хлеб', name: 'Хлеб Тостовый с отрубями 0.430 нарезка' }), false);
});

test('manager butter labels show the fat percentage before truncation-sensitive text', () => {
  assert.equal(managerProductName('Масло сливочное 72.5% фольга 0,2кг'), 'Масло 72% сл');
  assert.equal(managerProductName('Масло сливочное 82.5% фольга 0.2 кг'), 'Масло 82% сл');
});

test('manager product label keeps other products unchanged', () => {
  assert.equal(managerProductName('Творог 5% фольга 0.2'), 'Творог 5% фольга 0.2');
});

test('explicit product lines override automatic boundaries in both directions', () => {
  const rows = [
    { category: 'Хлеб', name: 'Хлеб Тостовый 0.430 нарезка', lineAfter: false },
    { category: 'А', lineAfter: true },
    { category: 'А', lineAfter: null },
    { category: 'Б', lineAfter: false },
    { category: 'В', lineAfter: true },
  ];
  assert.deepEqual(rows.map((_, index) => hasLineAfter(rows, index)), [false, true, true, false, true]);
  assert.equal(hasLineAfter(rows, -1), false);
  assert.equal(hasLineAfter([{ category: 'А', lineAfter: null }], 0), false);
});

test('search keeps an automatic line attached to the last catalog item of its category', () => {
  const catalog = withProductLines([{ category: 'А' }, { category: 'А' }, { category: 'Б' }]);
  assert.equal(hasLineAfter([catalog[0], catalog[2]], 0), false);
  assert.equal(hasLineAfter([catalog[1]], 0), true);
});
