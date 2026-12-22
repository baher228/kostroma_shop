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

export const editQuantityDraft = (
  value: string,
  selection: { start: number; end: number },
  key: string,
  wholeDigits: number,
) => {
  const { start, end } = selection;
  const deleting = key === 'Backspace';
  const from = deleting && start === end ? Math.max(0, start - 1) : start;
  const prefix = value.slice(0, from);
  const suffix = value.slice(end);
  const insertion = deleting ? '' : decimalDraft(key);
  const next = prefix + insertion + suffix;
  if (!acceptsDecimalDraft(next, wholeDigits)) return null;

  const leadingZero = insertion === ',' && !prefix ? '0' : '';
  const cursor = from + leadingZero.length + insertion.length;
  return { value: leadingZero + next, selection: { start: cursor, end: cursor } };
};
