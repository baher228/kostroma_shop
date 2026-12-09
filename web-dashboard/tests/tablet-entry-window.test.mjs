import assert from 'node:assert/strict';
import test from 'node:test';

import { isTabletEntryOpenForDate, isTabletEntryOpenToday } from '../../shared/entry-window.ts';

test('stock opens at 18:00 local time on that day for other categories', () => {
  assert.equal(isTabletEntryOpenForDate('Молоко', '2026-11-26', new Date(2026, 10, 26, 17, 59, 59)), false);
  assert.equal(isTabletEntryOpenForDate('Молоко', '2026-11-26', new Date(2026, 10, 26, 18, 0, 0)), true);
  assert.equal(isTabletEntryOpenForDate('Молоко', '2026-11-26', new Date(2026, 10, 26, 23, 59)), true);
});

test('earlier days stay open and later days stay closed', () => {
  assert.equal(isTabletEntryOpenForDate('Хлеб', '2026-11-25', new Date(2026, 10, 26, 9, 0)), true);
  assert.equal(isTabletEntryOpenForDate('Хлеб', '2026-11-27', new Date(2026, 10, 26, 20, 0)), false);
});

test('orders for other categories are closed before 18:00 and close again after midnight', () => {
  assert.equal(isTabletEntryOpenToday('Сыр', new Date(2026, 10, 26, 12, 0)), false);
  assert.equal(isTabletEntryOpenToday('Сыр', new Date(2026, 10, 26, 18, 30)), true);
  assert.equal(isTabletEntryOpenToday('Сыр', new Date(2026, 10, 27, 0, 30)), false);
});

test('МГ stock and orders are open before 18:00, including after midnight', () => {
  const now = new Date(2026, 10, 26, 0, 30);
  assert.equal(isTabletEntryOpenForDate('Деликатесы', '2026-11-26', now), true);
  assert.equal(isTabletEntryOpenForDate('Деликатесы', '2026-11-27', now), true);
  assert.equal(isTabletEntryOpenToday('Деликатесы', now), true);
});
