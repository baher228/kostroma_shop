const BUTTER_LABELS: Array<[RegExp, string]> = [
  [/^Масло\s+сливочное\s+72(?:[.,]5)?%/i, 'Масло 72% сл'],
  [/^Масло\s+сливочное\s+82(?:[.,]5)?%/i, 'Масло 82% сл'],
];

const BREAD_SECTION_BREAK_PRODUCTS = new Set([
  'Батон Зерновой 0.350 нарезка',
  'Хлеб Тостовый 0.430 нарезка',
  'Хлеб Тостовый Бородинский 0.430 нарезка',
  'Багет простой 0.250',
]);

export const managerProductName = (name: string): string => {
  const trimmed = name.trim();
  const match = BUTTER_LABELS.find(([pattern]) => pattern.test(trimmed));
  return match ? match[1] : name;
};

export const isBreadSectionBreakProduct = (product: { category: string; name: string }): boolean =>
  product.category === 'Хлеб' && BREAD_SECTION_BREAK_PRODUCTS.has(product.name);

type LineRow = { category: string; name?: string; lineAfter?: boolean | null };

export const hasLineAfter = (rows: LineRow[], index: number): boolean => {
  const row = rows[index];
  if (!row) return false;
  if (row.lineAfter != null) return row.lineAfter;
  // Servers predating line settings only have the original bread dividers.
  if (row.lineAfter === undefined && row.name && isBreadSectionBreakProduct({ category: row.category, name: row.name })) {
    return true;
  }
  const next = rows[index + 1];
  return Boolean(next && row.category !== next.category);
};

// Resolve automatic boundaries in catalog order before a search hides neighboring products.
export const withProductLines = <T extends LineRow>(rows: T[]) =>
  rows.map((row, index) => ({ ...row, lineAfter: hasLineAfter(rows, index) }));
