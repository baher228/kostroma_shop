const decimalDraftPattern = /^(\d*)(?:[.,](\d*))?$/;
const decimalNumberPattern = /^-?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;

export const acceptsDecimalDraft = (value: string, wholeDigits: number, fractionDigits = 3): boolean => {
  const match = decimalDraftPattern.exec(value);
  return match !== null && match[1].length <= wholeDigits && (match[2]?.length ?? 0) <= fractionDigits;
};

export const parseDecimal = (raw?: string): number | null => {
  const value = raw?.trim() ?? '';
  if (!decimalNumberPattern.test(value)) return null;
  const parsed = Number(value.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
};

export const decimalDraft = (value: string | number): string => String(value).replace('.', ',');

export const roundQuantity = (value: number): number => Number(value.toFixed(3));

export const normalizeQuantity = (raw: string, max: number): string => {
  const value = parseDecimal(raw);
  return value === null ? '' : String(Math.min(max, Math.max(0, value)));
};
