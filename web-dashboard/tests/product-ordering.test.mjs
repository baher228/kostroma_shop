import assert from 'node:assert/strict';
import test from 'node:test';

import { placementOptions, sortProductsLikeImage } from '../../shared/product-ordering.ts';

test('flat milk table keeps the old subcategory block order', () => {
  const rows = [
    { category: 'Творог', name: 'Масло сливочное 82.5% фольга 0.2 кг' },
    { category: 'Кефир, Ряженка, Снежок', name: 'Кефир 1.0% ПЭТ 480 гр.' },
    { category: 'Йогурты', name: 'Йогурт Абрикос 2,5% ПЭТ 480 г' },
    { category: 'Молоко', name: 'Молоко 3,2% ПЭТ 930 мл' },
    { category: 'Сметана', name: 'Сметана 15% ст 0.25 кг' },
    { category: 'Йогурты', name: 'Биойогурт Черника 3% стак 0,18 кг' },
  ];

  assert.deepEqual(
    sortProductsLikeImage(rows).map((row) => row.name),
    [
      'Йогурт Абрикос 2,5% ПЭТ 480 г',
      'Биойогурт Черника 3% стак 0,18 кг',
      'Кефир 1.0% ПЭТ 480 гр.',
      'Молоко 3,2% ПЭТ 930 мл',
      'Сметана 15% ст 0.25 кг',
      'Масло сливочное 82.5% фольга 0.2 кг',
    ],
  );
});

test('unknown products keep their relative order inside a known category', () => {
  const rows = [
    { category: 'Йогурты', name: 'Новый йогурт 1' },
    { category: 'Йогурты', name: 'Йогурт Клубника 2,5% ПЭТ 480 г' },
    { category: 'Йогурты', name: 'Новый йогурт 2' },
  ];

  assert.deepEqual(
    sortProductsLikeImage(rows).map((row) => row.name),
    [
      'Йогурт Клубника 2,5% ПЭТ 480 г',
      'Новый йогурт 1',
      'Новый йогурт 2',
    ],
  );
});

test('manual positions take priority across subcategories, even after renaming and filtering', () => {
  const rows = [
    { category: 'Йогурты', name: 'Йогурт Абрикос 2,5% ПЭТ 480 г', manualPosition: 3 },
    { category: 'Сметана', name: 'Новое название', manualPosition: 1 },
    { category: 'Молоко', name: 'Добавлено позже', manualPosition: null },
    { category: 'Молоко', name: 'Молоко 3,2% ПЭТ 930 мл', manualPosition: 2 },
  ];
  assert.deepEqual(sortProductsLikeImage(rows), [rows[1], rows[3], rows[0], rows[2]]);
  assert.deepEqual(sortProductsLikeImage(rows.slice(0, 2)), [rows[1], rows[0]]);
});

test('stock and order pickers share the active product list and ignore archived rows', () => {
  const rows = [
    { productId: 'a', category: 'Хлеб', name: 'Батон', manualPosition: 2 },
    { productId: 'b', category: 'Хлеб', name: 'Хлеб', manualPosition: 1 },
    { productId: 'c', category: 'Хлеб', name: 'Архив', isActive: false },
  ];
  const sheet = rows.map(({ name, ...row }) => ({ ...row, productName: name }));
  assert.deepEqual(placementOptions(rows).map(row => row.productId), ['b', 'a']);
  assert.deepEqual(placementOptions(sheet), placementOptions(rows));
});
