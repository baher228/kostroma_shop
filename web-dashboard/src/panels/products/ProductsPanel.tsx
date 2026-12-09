import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { Feedback, Modal, NumberInput, PageHeader, RefreshButton } from '../../components/ui';
import {
  BUSINESS_CATEGORIES,
  categoryDisplayName,
  DASHBOARD_COLUMNS,
  DEFAULT_BUSINESS_CATEGORY,
  DEFAULT_PRODUCT_CATEGORY,
  MAX_ORDER_VALUE_LEN,
  PRODUCT_CATEGORIES,
  WEEK_DAYS,
  type DashboardColumnKey,
  type DashboardManualOrderKey,
} from '../../dashboardConfig';
import { addDays, toDateKey, formatDateLabel, formatDateShort, formatWeekdayDateShort, formatWeekdayName, getTwoWeeksEnd, isDelicaciesOrderDate, nearestDelicaciesOrderDate, parseDateKey, startOfWeek } from '../../dateUtils';
import { buildCsv, safeFileName } from '../../export/csv';
import {
  buildDashboardRowValues,
  computeDashboardSold,
  computeStockWithOrder,
  dashboardHeaderSubtitle,
  deriveDashboardWeeks,
  followingMonday,
  type DashboardWeeks,
  isManualOrderKey,
  isManualStockKey,
  orderUnitsFromPacks,
  productFormPayload,
  productReferenceLabel,
  productToForm,
  type ProductForm,
  sanitizeOrderValue,
  sanitizeStock,
} from '../../domain/inventory/dashboard';
import { inventoryHistoryCell } from '../../domain/inventory/history';
import { intOrZero, messageOf, normalizeText, numberOrZero } from '../../shared/format';
import type { InventorySnapshotItem, Product, ProductCategory, ProductPayload, Session, Shop, StockTable } from '../../types';
import type { BusinessCategory } from '../../types';
import { isBreadSectionBreakProduct, managerProductName } from '../../../../shared/product-display';
import { mgOrderAmount } from '../../../../shared/mg-order-amount';
import { sortProductsLikeImage } from '../../productOrdering';

type LoadedWeekRange = {
  from: string;
  to: string;
};

const buildDateRange = (from: string, to: string): string[] => {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    dates.push(date);
  }
  return dates;
};

const viewDatesForWindowStart = (weekStart: string): string[] => {
  const from = addDays(weekStart, -WEEK_DAYS);
  return buildDateRange(from, getTwoWeeksEnd(from));
};

const bufferedWeekStartsFor = (weekStart: string): string[] => [
  weekStart,
  addDays(weekStart, WEEK_DAYS),
];

const isTuesday = (date: string): boolean => parseDateKey(date).getDay() === 2;

const visibleStockRangeForWindowStart = (weekStart: string): LoadedWeekRange => ({
  from: addDays(weekStart, -WEEK_DAYS),
  to: addDays(weekStart, WEEK_DAYS * 2 - 1),
});

const rangeFromDates = (dates: Array<string | undefined>, fallback: LoadedWeekRange): LoadedWeekRange => {
  const sortedDates = dates.filter((date): date is string => Boolean(date)).sort();
  return {
    from: sortedDates[0] && sortedDates[0] < fallback.from ? sortedDates[0] : fallback.from,
    to: sortedDates[sortedDates.length - 1] && sortedDates[sortedDates.length - 1] > fallback.to
      ? sortedDates[sortedDates.length - 1]
      : fallback.to,
  };
};

const dashboardFormulaStockRangeForWindowStart = (weekStart: string): LoadedWeekRange => {
  const visibleRange = visibleStockRangeForWindowStart(weekStart);
  const formulaDates = bufferedWeekStartsFor(weekStart).flatMap((start) => {
    const weeks = deriveDashboardWeeks(viewDatesForWindowStart(start));
    const previousSundayBeforeWeek = weeks.previous?.mon ? addDays(weeks.previous.mon, -1) : undefined;
    return [
      previousSundayBeforeWeek,
      weeks.previous?.mon,
      weeks.previous?.tue,
      weeks.previous?.wed,
      weeks.previous?.thu,
      weeks.previous?.fri,
      weeks.previous?.sun,
      weeks.current.mon,
      weeks.current.tue,
      weeks.current.wed,
      weeks.current.thu,
      weeks.current.fri,
      weeks.current.sun,
      followingMonday(weeks.current),
    ];
  });
  return rangeFromDates(formulaDates, visibleRange);
};

const dashboardFormulaOrderRangeForWindowStart = (weekStart: string): LoadedWeekRange => {
  const stockRange = dashboardFormulaStockRangeForWindowStart(weekStart);
  const formulaDates = bufferedWeekStartsFor(weekStart).flatMap((start) => {
    const weeks = deriveDashboardWeeks(viewDatesForWindowStart(start));
    return [
      weeks.previous?.tue,
      weeks.previous?.thu,
      weeks.previous?.thu ? addDays(weeks.previous.thu, 2) : undefined,
      weeks.current.tue,
      weeks.current.thu,
      weeks.current.thu ? addDays(weeks.current.thu, 2) : undefined,
      weeks.current.sun ? addDays(weeks.current.sun, 2) : undefined,
    ];
  });
  return rangeFromDates(formulaDates, stockRange);
};

const dailyFormulaStockRangeForWindowStart = (weekStart: string): LoadedWeekRange => {
  const range = visibleStockRangeForWindowStart(weekStart);
  return { ...range, from: addDays(range.from, -1) };
};

const dailyOrderDateForStockDate = (date: string, businessCategory: BusinessCategory): string =>
  businessCategory === 'Деликатесы' && !isDelicaciesOrderDate(date)
    ? nearestDelicaciesOrderDate(date)
    : date;

const orderHeaderDateForStockDate = (date: string, businessCategory: BusinessCategory): string =>
  addDays(dailyOrderDateForStockDate(date, businessCategory), 1);

const dailyFormulaOrderRangeForWindowStart = (weekStart: string, businessCategory: BusinessCategory): LoadedWeekRange => {
  const stockRange = dailyFormulaStockRangeForWindowStart(weekStart);
  const orderDates = buildDateRange(stockRange.from, stockRange.to).map((date) => dailyOrderDateForStockDate(date, businessCategory));
  return rangeFromDates(orderDates, stockRange);
};

const stockFetchRangeForWindowStart = (weekStart: string, businessCategory: BusinessCategory): LoadedWeekRange => {
  return businessCategory === 'Молоко'
    ? dashboardFormulaStockRangeForWindowStart(weekStart)
    : dailyFormulaStockRangeForWindowStart(weekStart);
};

const orderFetchRangeForWindowStart = (weekStart: string, businessCategory: BusinessCategory): LoadedWeekRange => {
  if (businessCategory === 'Молоко') {
    return dashboardFormulaOrderRangeForWindowStart(weekStart);
  }
  return dailyFormulaOrderRangeForWindowStart(weekStart, businessCategory);
};

const startsNewSubcategory = <T extends { category: string }>(rows: T[], index: number): boolean =>
  index > 0 && rows[index - 1]?.category !== rows[index]?.category;

const moveGridFocus = (input: HTMLInputElement, delta: number) => {
  const column = input.dataset.gridCol;
  const table = input.closest('table');
  if (!column || !table) return;
  const cells = Array.from(table.querySelectorAll<HTMLInputElement>('input[data-grid-col]'))
    .filter((cell) => cell.dataset.gridCol === column && !cell.disabled);
  const target = cells[cells.indexOf(input) + delta];
  if (target) {
    target.focus();
    target.select();
  } else if (delta > 0) {
    input.blur();
  }
};

const handleGridKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
  if (event.key === 'Enter' || event.key === 'ArrowDown') {
    event.preventDefault();
    moveGridFocus(event.currentTarget, 1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveGridFocus(event.currentTarget, -1);
  }
};

const StockCellInput = ({
  value,
  gridCol,
  label,
  onCommit,
}: {
  value: string;
  gridCol: string;
  label: string;
  onCommit: (value: string) => void;
}) => {
  const [draft, setDraft] = useState(value);
  const committed = useRef(value);
  const focused = useRef(false);

  useEffect(() => {
    committed.current = value;
    if (!focused.current) setDraft(value);
  }, [value]);

  const commit = () => {
    if (draft === committed.current) return;
    committed.current = draft;
    onCommit(draft);
  };

  return (
    <input
      className="dashboard-order-input stock-cell-input"
      data-grid-col={gridCol}
      aria-label={label}
      inputMode="numeric"
      value={draft}
      placeholder="-"
      maxLength={2}
      onFocus={(event) => {
        focused.current = true;
        event.currentTarget.select();
      }}
      onBlur={() => {
        focused.current = false;
        commit();
      }}
      onChange={(event) => setDraft(sanitizeStock(event.target.value))}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          setDraft(committed.current);
          return;
        }
        if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === 'ArrowUp') commit();
        handleGridKeyDown(event);
      }}
    />
  );
};

const INVENTORY_HISTORY_DAYS = 365;

const inventoryFetchRange = () => {
  const today = toDateKey(new Date());
  return { from: addDays(today, -INVENTORY_HISTORY_DAYS), to: addDays(today, 31) };
};

const formatInventoryMoney = (value: number): string => {
  const [whole, fraction] = (Math.round(value * 100) / 100).toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return fraction === '00' ? grouped : `${grouped},${fraction}`;
};

const formatInventoryTime = (iso: string | undefined): string => {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  return Number.isNaN(date.valueOf()) ? '' : `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

const priceToDraft = (price: number | null | undefined) =>
  price === null || price === undefined ? '' : String(price).replace('.', ',');

const OrderQuantumInput = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <label className="product-edit-field">
    <span>Квант (кг или шт. на единицу заказа)</span>
    <input inputMode="decimal" value={value} onChange={(event) => onChange(event.target.value)} />
  </label>
);

const InventoryPriceInput = ({ value, label, onCommit }: { value: number | null | undefined; label: string; onCommit: (raw: string) => void }) => {
  const [draft, setDraft] = useState(priceToDraft(value));
  useEffect(() => setDraft(priceToDraft(value)), [value]);

  return (
    <input
      className="dashboard-order-input stock-cell-input inventory-price-input"
      aria-label={label}
      inputMode="decimal"
      value={draft}
      onChange={(event) => setDraft(event.target.value.replace(/[^0-9.,]/g, '').slice(0, 12))}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={() => {
        if (draft !== priceToDraft(value)) onCommit(draft);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setDraft(priceToDraft(value));
          return;
        }
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
};

const SHOW_BREAD_WEEK_STOCK_COLUMN = false;

export const ProductsPanel = ({ session, mode = 'stock' }: { session: Session; mode?: 'stock' | 'inventory' | 'markdown' }) => {
  const isInventory = mode !== 'stock';
  const isMarkdown = mode === 'markdown';
  const valueKind = isInventory ? mode : undefined;
  const countTitle = isMarkdown ? 'Уценка' : 'Инвентаризация';
  const currentWeekStart = startOfWeek();
  const [activeBusinessCategory, setActiveBusinessCategory] = useState<BusinessCategory>(DEFAULT_BUSINESS_CATEGORY);
  const [shops, setShops] = useState<Shop[]>([]);
  const [table, setTable] = useState<StockTable | null>(null);
  const [selectedShopId, setSelectedShopId] = useState('');
  const [query, setQuery] = useState('');
  const [windowStart, setWindowStart] = useState(currentWeekStart);
  const [loadedRange, setLoadedRange] = useState<LoadedWeekRange | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const [orderValues, setOrderValues] = useState<Record<string, string>>({});
  const [markdownValues, setMarkdownValues] = useState<Record<string, string>>({});
  const [form, setForm] = useState<ProductForm>(productToForm);
  const [subcategories, setSubcategories] = useState<Record<BusinessCategory, string[]>>({
    Хлеб: [],
    Молоко: [...PRODUCT_CATEGORIES],
    Деликатесы: [],
    Сыр: [],
    Мороженое: [],
    Курица: [],
  });
  const [newSubcategoryName, setNewSubcategoryName] = useState('');
  const [isAddProductOpen, setIsAddProductOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editForm, setEditForm] = useState<ProductForm>(productToForm);
  const [productSaveError, setProductSaveError] = useState('');
  const [savingProduct, setSavingProduct] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const topScrollRef = useRef<HTMLDivElement | null>(null);
  const [tableScrollWidth, setTableScrollWidth] = useState(0);
  const centeredWeekRef = useRef('');

  const loadMarkdownValues = async (shopId: string, from: string, to: string): Promise<Record<string, string>> => {
    try {
      const markdownTable = await api.stock.table(session.token, { shopId, businessCategory: activeBusinessCategory, from, to, kind: 'markdown' });
      const loaded: Record<string, string> = {};
      for (const markdownRow of markdownTable.rows) {
        for (const [date, value] of Object.entries(markdownRow.values)) {
          if (value !== '' && value !== null && value !== undefined) loaded[`${markdownRow.productId}:${date}`] = String(value);
        }
      }
      return loaded;
    } catch {
      return {};
    }
  };

  const load = async (shopId = selectedShopId, nextWindowStart = windowStart, force = false) => {
    const cachedShopId = shopId || shops[0]?.id || '';
    const cachedLoadedKey = cachedShopId ? `${cachedShopId}:${activeBusinessCategory}` : '';
    const targetRange = isInventory ? inventoryFetchRange() : stockFetchRangeForWindowStart(nextWindowStart, activeBusinessCategory);
    if (!force && cachedLoadedKey && table && loadedKey === cachedLoadedKey && loadedRange && loadedRange.from === targetRange.from && loadedRange.to === targetRange.to) {
      return;
    }

    const hasCurrentTable = Boolean(table);
    setLoading(!hasCurrentTable);
    setLoadingMore(hasCurrentTable);
    setError('');
    try {
      const nextShops = await api.shops.list(session.token);
      setShops(nextShops);
      const resolvedShopId = shopId || nextShops[0]?.id || '';
      setSelectedShopId(resolvedShopId);
      if (!resolvedShopId) {
        setTable(null);
        return;
      }

      const nextLoadedKey = `${resolvedShopId}:${activeBusinessCategory}`;
      const canUseLoadedRange = loadedKey === nextLoadedKey;
      if (!force && table && canUseLoadedRange && loadedRange && loadedRange.from === targetRange.from && loadedRange.to === targetRange.to) {
        return;
      }

      const from = targetRange.from;
      const to = targetRange.to;
      const markdownRequest = !isInventory && activeBusinessCategory === 'Хлеб'
        ? loadMarkdownValues(resolvedShopId, addDays(from, -1), to)
        : Promise.resolve({});
      const nextTable = await api.stock.table(session.token, { shopId: resolvedShopId, businessCategory: activeBusinessCategory, from, to, kind: valueKind });
      const nextMarkdownValues = await markdownRequest;
      setTable(nextTable);
      setMarkdownValues(nextMarkdownValues);
      setLoadedRange(targetRange);
      setLoadedKey(nextLoadedKey);
      const nextSubcategories = await api.stock.listSubcategories(session.token);
      setSubcategories(nextSubcategories);

      if (isInventory) {
        setOrderValues({});
        return;
      }
      try {
        const loaded: Record<string, string> = {};
        const orderRange = orderFetchRangeForWindowStart(nextWindowStart, activeBusinessCategory);
        const nextOrderValues = await api.stock.listShopOrderValues(
          session.token,
          resolvedShopId,
          orderRange.from,
          orderRange.to,
          activeBusinessCategory,
        );
        for (const entry of nextOrderValues) {
          loaded[`${entry.productId}:${entry.orderDate}`] = String(entry.packs);
        }
        setOrderValues(loaded);
      } catch {
        setOrderValues({});
      }
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    void load(selectedShopId, windowStart);
  }, [session.token, selectedShopId, windowStart, activeBusinessCategory]);

  const loadedDates = useMemo(() => {
    const range = visibleStockRangeForWindowStart(windowStart);
    return buildDateRange(range.from, range.to);
  }, [windowStart]);
  const inventoryDates = useMemo(() => (isInventory ? [...(table?.dates ?? [])].sort().reverse() : []), [isInventory, table]);
  const dashboardWeekStarts = useMemo(() => bufferedWeekStartsFor(windowStart), [windowStart]);
  const activeViewDates = useMemo(() => viewDatesForWindowStart(windowStart), [windowStart]);

  const visibleRows = useMemo(() => {
    const normalized = normalizeText(query);
    return (table?.rows ?? []).filter((row) => !normalized || normalizeText(row.name).includes(normalized));
  }, [query, table]);

  const orderedRows = useMemo(() => sortProductsLikeImage(visibleRows), [visibleRows]);
  const submittedInventoryByDate = useMemo(() => new Map(
    Object.entries(table?.inventorySubmissions ?? {}).map(([date, submission]) => [
      date, new Map((submission.items ?? []).map((item) => [item.productId, item])),
    ]),
  ), [table?.inventorySubmissions]);
  const inventoryRows = useMemo(() => {
    if (!isInventory) return [];
    const products = new Set(table?.rows.map((product) => product.productId));
    const archivedItems = new Map<string, InventorySnapshotItem>();
    const filter = normalizeText(query);
    for (const date of inventoryDates) {
      for (const item of submittedInventoryByDate.get(date)?.values() ?? []) {
        if (!products.has(item.productId) && !archivedItems.has(item.productId)) archivedItems.set(item.productId, item);
      }
    }
    return [
      ...orderedRows.map((product) => ({ productId: product.productId, name: product.name, product })),
      ...Array.from(archivedItems.values())
        .filter((item) => !filter || normalizeText(item.name).includes(filter))
        .map((item) => ({ productId: item.productId, name: item.name, product: undefined })),
    ];
  }, [inventoryDates, isInventory, orderedRows, query, submittedInventoryByDate, table?.rows]);
  const cellForInventoryDate = (row: typeof inventoryRows[number], date: string) =>
    inventoryHistoryCell(row.product?.values[date], row.product?.inventoryPrice, submittedInventoryByDate.get(date), row.productId);
  const inventoryDateStatus = (date: string) => {
    const submittedAt = table?.inventorySubmissions?.[date]?.submittedAt;
    if (submittedAt) return `Отправлено ${formatInventoryTime(submittedAt)}`;
    return ['Не отправлено', formatInventoryTime(table?.inventoryCounts?.[date])].filter(Boolean).join(', ');
  };

  const activeSubcategories = useMemo(
    () => table?.subcategories?.length ? table.subcategories : subcategories[activeBusinessCategory] ?? [DEFAULT_PRODUCT_CATEGORY],
    [activeBusinessCategory, subcategories, table?.subcategories],
  );

  const isMilkTable = activeBusinessCategory === 'Молоко';
  const usesMilkTones = (['Хлеб', 'Деликатесы', 'Сыр', 'Мороженое', 'Курица'] as BusinessCategory[]).includes(activeBusinessCategory);
  const showsMarkdownColumns = !isInventory && activeBusinessCategory === 'Хлеб';
  const showsMgOrderAmount = !isInventory && activeBusinessCategory === 'Деликатесы';
  // Уценка is entered for the previous day, so it sits after that evening's stock column.
  const markdownDateForStockDate = (date: string) => addDays(date, -1);
  const markdownFor = (productId: string, stockDate: string) => markdownValues[`${productId}:${markdownDateForStockDate(stockDate)}`] ?? '';
  const usesEveningStockHeaders = activeBusinessCategory === 'Хлеб' || activeBusinessCategory === 'Деликатесы' || activeBusinessCategory === 'Сыр';
  const isBreadTable = activeBusinessCategory === 'Хлеб';
  // Хлеб: a thick line after every Saturday's «Продано». The «Остаток» column there (Saturday stock + order on Sunday) is switched off.
  const isWeekEndDate = (date: string) => isBreadTable && parseDateKey(date).getDay() === 6;
  const isWeekStockDate = (date: string) => SHOW_BREAD_WEEK_STOCK_COLUMN && isWeekEndDate(date);
  const usesWeekdayHeaders = usesMilkTones;
  const eveningHeaderDate = (date: string) => usesWeekdayHeaders ? formatWeekdayDateShort(date) : formatDateShort(date);
  const eveningHeaderLines = (date: string) => usesWeekdayHeaders ? `${formatWeekdayName(date)}\n${formatDateShort(date)}` : formatDateShort(date);

  const dashboardWeeks: DashboardWeeks = useMemo(
    () => (table ? deriveDashboardWeeks(activeViewDates) : { current: {}, previous: null, currentStart: undefined, previousStart: undefined }),
    [activeViewDates, table],
  );
  const dashboardWeeksForStart = (weekStart: string): DashboardWeeks => deriveDashboardWeeks(viewDatesForWindowStart(weekStart));

  useEffect(() => {
    const scroller = tableScrollRef.current;
    if (!scroller || !table || centeredWeekRef.current === windowStart) {
      return;
    }
    const currentWeekCell = scroller.querySelector<HTMLElement>(`[data-week-start="${windowStart}"]`);
    if (currentWeekCell) {
      scroller.scrollLeft = Math.max(0, currentWeekCell.offsetLeft - 160);
      centeredWeekRef.current = windowStart;
    }
  }, [table, windowStart]);

  useEffect(() => {
    const scroller = tableScrollRef.current;
    const tableElement = scroller?.querySelector('table');
    if (!scroller || !tableElement) {
      setTableScrollWidth(0);
      return;
    }

    const updateScrollWidth = () => setTableScrollWidth(tableElement.scrollWidth);
    updateScrollWidth();

    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateScrollWidth);
    resizeObserver?.observe(tableElement);
    resizeObserver?.observe(scroller);
    window.addEventListener('resize', updateScrollWidth);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', updateScrollWidth);
    };
  }, [activeBusinessCategory, dashboardWeekStarts, loadedDates, orderedRows, table]);

  const syncScrollLeft = (source: HTMLDivElement | null, target: HTMLDivElement | null) => {
    if (!source || !target || source.scrollLeft === target.scrollLeft) {
      return;
    }
    target.scrollLeft = source.scrollLeft;
  };

  const renderTopScrollbar = () => (
    <div
      aria-hidden="true"
      className="manager-table-top-scroll"
      onScroll={() => syncScrollLeft(topScrollRef.current, tableScrollRef.current)}
      ref={topScrollRef}
    >
      <div className="manager-table-top-spacer" style={{ width: tableScrollWidth || '100%' }} />
    </div>
  );

  const shiftWeek = (direction: -1 | 1) => {
    setWindowStart((current) => addDays(current, direction * WEEK_DAYS));
  };

  const orderDateForKey = (key: DashboardManualOrderKey, weeks = dashboardWeeks): string | undefined => {
    if (key === 'orderPackThu') return weeks.current.thu;
    if (key === 'orderPackSat') return weeks.current.thu ? addDays(weeks.current.thu, 2) : undefined;
    if (key === 'orderPackTue') return weeks.current.sun ? addDays(weeks.current.sun, 2) : undefined;
    return undefined;
  };

  const orderPacksForDate = (productId: string, date?: string): string => (date ? orderValues[`${productId}:${date}`] ?? '' : '');

  const rowValuesFor = (row: Product, weeks = dashboardWeeks) =>
    buildDashboardRowValues({
      row,
      weeks,
      orderPacks: orderPacksForDate,
    });

  const setOrderCellValue = (productId: string, key: DashboardManualOrderKey, value: string, weeks = dashboardWeeks) => {
    const date = orderDateForKey(key, weeks);
    if (!date || !selectedShopId) {
      return;
    }
    const nextValue = sanitizeOrderValue(value);
    setOrderValues((current) => ({ ...current, [`${productId}:${date}`]: nextValue }));
    const packs = nextValue ? Number.parseInt(nextValue, 10) : 0;
    void api.stock.updateOrderValue(session.token, {
      shopId: selectedShopId,
      productId,
      orderDate: date,
      packs: Number.isNaN(packs) ? 0 : packs,
    }).catch((err) => setError(messageOf(err)));
  };

  const currentStockDateForColumn = (key: DashboardColumnKey, weeks = dashboardWeeks): string | undefined => {
    if (key === 'currentTue') return weeks.current.tue;
    if (key === 'currentWed') return weeks.current.wed;
    if (key === 'currentThu') return weeks.current.thu;
    if (key === 'currentFri') return weeks.current.fri;
    if (key === 'currentSun') return weeks.current.sun;
    if (key === 'currentMon') return followingMonday(weeks.current);
    return undefined;
  };

  const updateCalendarCell = (productId: string, date: string, value: string) => {
    setTable((current) => current
      ? { ...current, rows: current.rows.map((row) => row.productId === productId ? { ...row, values: { ...row.values, [date]: sanitizeStock(value) } } : row) }
      : current);
  };

  const saveInventoryPrice = async (productId: string, raw: string) => {
    const normalized = raw.trim().replace(',', '.');
    const price = normalized === '' ? null : Number.parseFloat(normalized);
    if (price !== null && (Number.isNaN(price) || price < 0)) {
      setError('Цена должна быть числом.');
      return;
    }
    const rounded = price === null ? null : Math.round(price * 100) / 100;
    try {
      await api.stock.updateInventoryPrice(session.token, productId, rounded, mode === 'markdown' ? 'markdown' : 'inventory');
      setTable((current) => current
        ? { ...current, rows: current.rows.map((row) => row.productId === productId ? { ...row, inventoryPrice: rounded } : row) }
        : current);
      setError('');
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const saveStockCell = async (productId: string, date: string, value: string) => {
    if (!selectedShopId) {
      return;
    }
    try {
      const sanitized = sanitizeStock(value);
      await api.stock.updateValue(session.token, { shopId: selectedShopId, productId, date, value: sanitized, kind: valueKind });
      updateCalendarCell(productId, date, sanitized);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const createProduct = async (event: React.FormEvent) => {
    event.preventDefault();
    setProductSaveError('');
    try {
      const payload = productFormPayload({
        ...form,
        businessCategory: activeBusinessCategory,
        category: form.category || activeSubcategories[0] || DEFAULT_PRODUCT_CATEGORY,
      });
      await api.stock.createProduct(session.token, payload);
      setForm({ ...productToForm(), businessCategory: activeBusinessCategory, category: activeSubcategories[0] || DEFAULT_PRODUCT_CATEGORY });
      setIsAddProductOpen(false);
      await load(selectedShopId, windowStart, true);
    } catch (err) {
      setProductSaveError(messageOf(err));
    }
  };

  const openEditProduct = (product: Product) => {
    setProductSaveError('');
    setEditingProduct(product);
    setEditForm(productToForm(product));
  };

  const saveProduct = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingProduct) return;
    setProductSaveError('');
    try {
      const original = { ...productToForm(editingProduct), orderQuantum: editingProduct.orderQuantum ?? null };
      const next = productFormPayload(editForm);
      const changes = Object.fromEntries(
        (Object.keys(next) as (keyof ProductPayload)[])
          .filter((key) => next[key] !== original[key])
          .map((key) => [key, next[key]]),
      ) as Partial<ProductPayload>;
      if (Object.keys(changes).length === 0) {
        setEditingProduct(null);
        return;
      }
      setSavingProduct(true);
      await api.stock.updateProduct(session.token, editingProduct.productId, changes);
      setEditingProduct(null);
      await load(selectedShopId, windowStart, true);
    } catch (err) {
      setProductSaveError(messageOf(err));
    } finally {
      setSavingProduct(false);
    }
  };

  const removeProduct = async (product: Product) => {
    if (!window.confirm(`Удалить товар «${product.name}»?\n\nВместе с ним во всех магазинах удалятся его остатки и заказы. Это нельзя отменить.`)) {
      return;
    }
    try {
      await api.stock.deleteProduct(session.token, product.productId);
      setEditingProduct(null);
      await load(selectedShopId, windowStart, true);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const exportDashboard = () => {
    if (!table) {
      return;
    }
    if (isInventory) {
      const inventoryHeaders = [
        'Категория',
        'Товар',
        'Текущая цена',
        ...inventoryDates.flatMap((date) => {
          const label = `${countTitle} ${formatDateShort(date)} ${inventoryDateStatus(date)}`;
          return [`${label}: Количество`, `${label}: Сумма`];
        }),
      ];
      const exportRows = inventoryRows.map((row) => [
        categoryDisplayName(row.product?.category ?? ''),
        row.name,
        row.product?.inventoryPrice == null ? '' : String(row.product.inventoryPrice),
        ...inventoryDates.flatMap((date) => {
          const { quantity, sum } = cellForInventoryDate(row, date);
          return [String(quantity), sum === null ? '' : String(Math.round(sum * 100) / 100)];
        }),
      ]);
      const inventoryBlob = new Blob([`\uFEFF${buildCsv([inventoryHeaders, ...exportRows])}`], { type: 'text/csv;charset=utf-8;' });
      const inventoryUrl = URL.createObjectURL(inventoryBlob);
      const inventoryLink = document.createElement('a');
      inventoryLink.href = inventoryUrl;
      inventoryLink.download = `${safeFileName(`inventory_${table.shop.name}_${categoryDisplayName(activeBusinessCategory)}`)}.csv`;
      document.body.appendChild(inventoryLink);
      inventoryLink.click();
      inventoryLink.remove();
      URL.revokeObjectURL(inventoryUrl);
      return;
    }
    const headers = [
      'Категория',
      'Товар',
      'Упаковка',
      'Количество в упаковке',
      'Вес упаковки, кг',
      'Срок годности, сут',
      'Цена в руб, с НДС',
      ...(isInventory
        ? loadedDates.map((date) => `Остаток (${formatDateLabel(date)})`)
        : isMilkTable
        ? dashboardWeekStarts.flatMap((weekStart) => {
          const weeks = dashboardWeeksForStart(weekStart);
          return DASHBOARD_COLUMNS.map((column) => {
            const subtitle = dashboardHeaderSubtitle(weeks, column).replace('\n', ' ');
            return subtitle ? `${column.title} (${subtitle})` : column.title;
          });
        })
        : loadedDates.flatMap((date) => {
          const stockDateLabel = eveningHeaderDate(date);
          const orderDateLabel = eveningHeaderDate(usesEveningStockHeaders
            ? orderHeaderDateForStockDate(date, activeBusinessCategory)
            : dailyOrderDateForStockDate(date, activeBusinessCategory));
          return [
            `${usesEveningStockHeaders ? 'Остаток вечер' : 'Остаток'} (${stockDateLabel})`,
            ...(showsMarkdownColumns ? [`Уценка (${eveningHeaderDate(markdownDateForStockDate(date))})`] : []),
            `${usesEveningStockHeaders ? 'Заказ на' : 'Заказ'} (${orderDateLabel})`,
            ...(showsMgOrderAmount ? [`Заказ кг/шт (${orderDateLabel})`] : []),
            `Продано (${stockDateLabel})`,
            ...(isWeekStockDate(date) ? [`Остаток (${stockDateLabel})`] : []),
          ];
        })),
    ];
    const rows = orderedRows.map((row) => {
      return [
        categoryDisplayName(row.category),
        row.name,
        row.packType ?? '',
        row.unitsInPack !== null ? String(row.unitsInPack) : '',
        row.packWeightKg !== null ? String(row.packWeightKg) : '',
        row.shelfLifeDays !== null ? String(row.shelfLifeDays) : '',
        row.unitPriceRubVat !== null && row.unitPriceRubVat !== undefined ? String(row.unitPriceRubVat) : '',
        ...(isInventory
          ? loadedDates.map((date) => row.values[date] ?? '')
          : isMilkTable
          ? dashboardWeekStarts.flatMap((weekStart) => {
            const values = rowValuesFor(row, dashboardWeeksForStart(weekStart));
            return DASHBOARD_COLUMNS.map((column) => values[column.key] ?? '');
          })
          : loadedDates.flatMap((date) => {
            const orderDate = dailyOrderDateForStockDate(date, activeBusinessCategory);
            return [
              row.values[date] ?? '',
              ...(showsMarkdownColumns ? [markdownFor(row.productId, date)] : []),
              orderPacksForDate(row.productId, orderDate),
              ...(showsMgOrderAmount ? [mgOrderAmount(row.orderQuantum, orderPacksForDate(row.productId, orderDate))] : []),
              soldFor(row, date),
              ...(isWeekStockDate(date) ? [weekStockFor(row, date)] : []),
            ];
          })),
      ];
    });
    const blob = new Blob([`\uFEFF${buildCsv([headers, ...rows])}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${safeFileName(`${isInventory ? mode : 'manager_dashboard'}_${table.shop.name}_${loadedDates[0]}_${loadedDates[loadedDates.length - 1]}`)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const addSubcategory = async () => {
    const name = newSubcategoryName.trim();
    if (!name) {
      return;
    }
    try {
      const next = await api.stock.createSubcategory(session.token, { businessCategory: activeBusinessCategory, name });
      setSubcategories(next);
      setNewSubcategoryName('');
      if (!form.category) {
        setForm((current) => ({ ...current, category: name }));
      }
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const removeSubcategory = async (name: string) => {
    try {
      await api.stock.deleteSubcategory(session.token, { businessCategory: activeBusinessCategory, name });
      const next = await api.stock.listSubcategories(session.token);
      setSubcategories(next);
      setForm((current) => current.category === name ? { ...current, category: next[activeBusinessCategory]?.[0] ?? DEFAULT_PRODUCT_CATEGORY } : current);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const renderDashboardTable = (rows: Product[]) => (
    <section className="manager-category-block">
      {renderTopScrollbar()}
      <div className="manager-table-scroll" onScroll={() => syncScrollLeft(tableScrollRef.current, topScrollRef.current)} ref={tableScrollRef}>
        <table className="manager-stock-table manager-dashboard-table">
          <colgroup>
            <col className="manager-name-col-width" />
            {dashboardWeekStarts.map((weekStart) => (
              <React.Fragment key={weekStart}>
                {DASHBOARD_COLUMNS.map((column) => (
                  <col key={`${weekStart}:${column.key}`} className={`dashboard-col-${column.kind}-width`} />
                ))}
              </React.Fragment>
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="manager-name-col dashboard-name-header">Товар</th>
              {dashboardWeekStarts.flatMap((weekStart) => {
                const weeks = dashboardWeeksForStart(weekStart);
                return DASHBOARD_COLUMNS.map((column, columnIndex) => (
                    <th
                      key={`${weekStart}:${column.key}`}
                      className={`dashboard-col-${column.kind} dashboard-tone-${column.tone}${columnIndex === 0 ? ' week-start-col' : ''}`}
                      data-week-start={columnIndex === 0 ? weekStart : undefined}
                    >
                      <span className={column.kind === 'stock' ? 'dashboard-title-stock' : ''}>{column.title}</span>
                      {dashboardHeaderSubtitle(weeks, column) && <small>{dashboardHeaderSubtitle(weeks, column)}</small>}
                    </th>
                  ));
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={dashboardWeekStarts.length * DASHBOARD_COLUMNS.length + 1} className="manager-empty-row">Нет товаров в этой таблице</td></tr>
            ) : rows.map((row, index) => {
              return (
                <tr
                  key={row.productId}
                  className={[
                    startsNewSubcategory(rows, index) ? 'subcategory-start-row' : '',
                    isBreadSectionBreakProduct(row) ? 'bread-section-end-row' : '',
                  ].filter(Boolean).join(' ') || undefined}
                >
                  <td className="manager-name-col">
                    <button type="button" className="manager-name-button" title="Изменить или удалить товар" onClick={() => openEditProduct(row)}>
                    <strong>{managerProductName(row.name)}</strong>
                    <small>{productReferenceLabel(row)}</small>
                  </button>
                  </td>
                  {dashboardWeekStarts.flatMap((weekStart) => {
                    const weeks = dashboardWeeksForStart(weekStart);
                    const values = rowValuesFor(row, weeks);
                    return DASHBOARD_COLUMNS.map((column, columnIndex) => {
                    const value = values[column.key] ?? '';
                    const cellClassName = `dashboard-col-${column.kind} dashboard-value-${column.tone}${columnIndex === 0 ? ' week-start-col' : ''}`;
                    if (column.kind === 'order' && isManualOrderKey(column.key)) {
                      const manualOrderKey = column.key;
                      return (
                        <td key={`${weekStart}:${column.key}`} className={cellClassName}>
                          <input
                            className="dashboard-order-input"
                            data-grid-col={`${weekStart}:${column.key}`}
                            value={value}
                            maxLength={MAX_ORDER_VALUE_LEN}
                            placeholder="-"
                            onFocus={(event) => event.currentTarget.select()}
                            onKeyDown={handleGridKeyDown}
                            onChange={(event) => setOrderCellValue(row.productId, manualOrderKey, event.target.value, weeks)}
                          />
                        </td>
                      );
                    }
                    if (column.kind === 'stock' && isManualStockKey(column.key)) {
                      const date = currentStockDateForColumn(column.key, weeks);
                      return (
                        <td key={`${weekStart}:${column.key}`} className={cellClassName}>
                          {date ? (
                            <StockCellInput
                              value={value}
                              gridCol={`${weekStart}:${column.key}`}
                              label={`${row.name}, ${formatDateLabel(date)}`}
                              onCommit={(nextValue) => void saveStockCell(row.productId, date, nextValue)}
                            />
                          ) : (
                            <span className="dashboard-cell-value dashboard-stock-value">{value || '-'}</span>
                          )}
                        </td>
                      );
                    }
                    return (
                      <td key={`${weekStart}:${column.key}`} className={cellClassName}>
                        <span className={`dashboard-cell-value ${column.kind === 'stock' ? 'dashboard-stock-value' : column.kind === 'order' ? 'dashboard-order-value' : ''}`}>
                          {value || '-'}
                        </span>
                      </td>
                    );
                    });
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );

  // Хлеб's formula for every daily category: Остаток вечер (D-1) + Заказ на D − Остаток вечер D, blanks count as 0.
  const soldFor = (row: Product, date: string): string => {
    const previousDate = addDays(date, -1);
    const deliveryUnits = orderUnitsFromPacks(orderPacksForDate(row.productId, previousDate), row.unitsInPack ?? 1);
    return computeDashboardSold(row.values[previousDate], deliveryUnits, row.values[date]);
  };

  const weekStockFor = (row: Product, date: string): string => {
    const orderUnits = orderUnitsFromPacks(orderPacksForDate(row.productId, dailyOrderDateForStockDate(date, activeBusinessCategory)), row.unitsInPack ?? 1);
    return computeStockWithOrder(row.values[date], orderUnits);
  };

  const renderInventoryTable = () => (
    <section className="manager-category-block">
      {renderTopScrollbar()}
      <div
        className="manager-table-scroll"
        onScroll={() => syncScrollLeft(tableScrollRef.current, topScrollRef.current)}
        ref={tableScrollRef}
      >
        <table className="manager-stock-table manager-dashboard-table inventory-history-table">
          <colgroup>
            <col className="manager-name-col-width" />
            <col className="inventory-price-col-width" />
            {inventoryDates.map((date) => (
              <React.Fragment key={date}>
                <col className="dashboard-col-stock-width" />
                <col className="inventory-sum-col-width" />
              </React.Fragment>
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="manager-name-col dashboard-name-header" rowSpan={2}>Товар</th>
              <th rowSpan={2}>Текущая цена</th>
              {inventoryDates.map((date) => (
                <th key={date} colSpan={2} className="inventory-date-start">
                  {countTitle} {formatDateShort(date)}
                  <small>
                    {formatWeekdayName(date)}, {inventoryDateStatus(date)}
                  </small>
                </th>
              ))}
            </tr>
            <tr>
              {inventoryDates.map((date) => (
                <React.Fragment key={date}>
                  <th className="inventory-date-start">Количество</th>
                  <th>Сумма</th>
                </React.Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {inventoryRows.length === 0 ? (
              <tr><td colSpan={inventoryDates.length * 2 + 2} className="manager-empty-row">Нет товаров в этой таблице</td></tr>
            ) : inventoryRows.map((row, index) => (
              <tr
                key={row.productId}
                className={[
                  row.product && startsNewSubcategory(orderedRows, index) ? 'subcategory-start-row' : '',
                  row.product && isBreadSectionBreakProduct(row.product) ? 'bread-section-end-row' : '',
                ].filter(Boolean).join(' ') || undefined}
              >
                <td className="manager-name-col">
                  {row.product ? <button
                    type="button"
                    className="manager-name-button"
                    title="Изменить или удалить товар"
                    onClick={() => openEditProduct(row.product)}
                  >
                    <strong>{managerProductName(row.name)}</strong>
                    <small>{productReferenceLabel(row.product)}</small>
                  </button> : <strong>{managerProductName(row.name)}</strong>}
                </td>
                <td>
                  {row.product && <InventoryPriceInput
                    value={row.product.inventoryPrice}
                    label={`Цена: ${row.name}`}
                    onCommit={(raw) => void saveInventoryPrice(row.productId, raw)}
                  />}
                </td>
                {inventoryDates.map((date) => {
                  const { quantity, price, sum } = cellForInventoryDate(row, date);
                  return (
                    <React.Fragment key={date}>
                      <td className="inventory-date-start inventory-value-cell">{quantity}</td>
                      <td className="inventory-value-cell" title={price === null ? undefined : `Цена: ${formatInventoryMoney(price)}`}>{sum === null ? '' : formatInventoryMoney(sum)}</td>
                    </React.Fragment>
                  );
                })}
              </tr>
            ))}
            {inventoryRows.length > 0 && inventoryDates.length > 0 && (
              <tr className="inventory-total-row">
                <td className="manager-name-col"><strong>Итого</strong></td>
                <td />
                {inventoryDates.map((date) => (
                  <React.Fragment key={date}>
                    <td className="inventory-date-start" />
                    <td className="inventory-value-cell">
                      <strong>{formatInventoryMoney(inventoryRows.reduce((total, row) => total + (cellForInventoryDate(row, date).sum ?? 0), 0))}</strong>
                    </td>
                  </React.Fragment>
                ))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {inventoryDates.length === 0 && (
        <p className="manager-loading">Планшеты ещё не отправляли {isMarkdown ? 'уценку' : 'инвентаризацию'} по категории «{categoryDisplayName(activeBusinessCategory)}» в этом магазине.</p>
      )}
    </section>
  );

  const renderDailyTable = (rows: Product[]) => (
    <section className="manager-category-block">
      {renderTopScrollbar()}
      <div className="manager-table-scroll" onScroll={() => syncScrollLeft(tableScrollRef.current, topScrollRef.current)} ref={tableScrollRef}>
        <table lang="ru" className={`manager-stock-table manager-dashboard-table${usesWeekdayHeaders ? ' weekday-header-table' : ''}`}>
          <colgroup>
            <col className="manager-name-col-width" />
            {loadedDates.flatMap((date) => (
              <React.Fragment key={date}>
                <col className="dashboard-col-stock-width" />
                {showsMarkdownColumns && <col className="dashboard-col-metric-width" />}
                <col className="dashboard-col-order-width" />
                {showsMgOrderAmount && <col className="dashboard-col-metric-width" />}
                <col className="dashboard-col-metric-width" />
                {isWeekStockDate(date) && <col className="dashboard-col-stock-width" />}
              </React.Fragment>
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="manager-name-col dashboard-name-header">Товар</th>
              {loadedDates.map((date) => (
                <React.Fragment key={date}>
                  <th data-week-start={date === windowStart ? windowStart : undefined}>
                    {usesEveningStockHeaders ? 'Остаток вечер' : 'Остаток'}
                    <small>{eveningHeaderLines(date)}</small>
                  </th>
                  {showsMarkdownColumns && (
                    <th className="markdown-col">
                      Уценка
                      <small>{eveningHeaderLines(markdownDateForStockDate(date))}</small>
                    </th>
                  )}
                  <th className={usesMilkTones ? 'dashboard-tone-order' : undefined}>
                    {usesEveningStockHeaders ? 'Заказ на' : 'Заказ'}
                    <small>{eveningHeaderLines(usesEveningStockHeaders ? orderHeaderDateForStockDate(date, activeBusinessCategory) : dailyOrderDateForStockDate(date, activeBusinessCategory))}</small>
                  </th>
                  {showsMgOrderAmount && (
                    <th className={usesMilkTones ? 'dashboard-tone-order' : undefined}>
                      Заказ кг/шт
                      <small>{eveningHeaderLines(orderHeaderDateForStockDate(date, activeBusinessCategory))}</small>
                    </th>
                  )}
                  <th className={[usesMilkTones ? 'dashboard-tone-yellow' : '', isWeekEndDate(date) ? 'week-end-col' : ''].filter(Boolean).join(' ') || undefined}>
                    Продано
                    <small>{eveningHeaderLines(date)}</small>
                  </th>
                  {isWeekStockDate(date) && (
                    <th className="week-stock-col">
                      Остаток
                      <small>{eveningHeaderLines(date)}</small>
                    </th>
                  )}
                </React.Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={loadedDates.length * (3 + Number(showsMarkdownColumns) + Number(showsMgOrderAmount)) + loadedDates.filter(isWeekStockDate).length + 1} className="manager-empty-row">Нет товаров в этой таблице</td></tr>
            ) : rows.map((row, index) => (
              <tr
                key={row.productId}
                className={[
                  startsNewSubcategory(rows, index) ? 'subcategory-start-row' : '',
                  isBreadSectionBreakProduct(row) ? 'bread-section-end-row' : '',
                ].filter(Boolean).join(' ') || undefined}
              >
                <td className="manager-name-col">
                  <button type="button" className="manager-name-button" title="Изменить или удалить товар" onClick={() => openEditProduct(row)}>
                    <strong>{managerProductName(row.name)}</strong>
                    <small>{productReferenceLabel(row)}</small>
                  </button>
                </td>
                {loadedDates.map((date) => {
                  const orderDate = dailyOrderDateForStockDate(date, activeBusinessCategory);
                  return (
                    <React.Fragment key={`${row.productId}:${date}`}>
                      <td>
                        <StockCellInput
                          value={row.values[date] ?? ''}
                          gridCol={`stock:${date}`}
                          label={`${row.name}, ${formatDateLabel(date)}`}
                          onCommit={(nextValue) => void saveStockCell(row.productId, date, nextValue)}
                        />
                      </td>
                      {showsMarkdownColumns && <td className="markdown-col">{markdownFor(row.productId, date) || '-'}</td>}
                      <td className={usesMilkTones ? 'dashboard-value-order' : undefined}>
                        <input
                          className="dashboard-order-input"
                          data-grid-col={`order:${date}`}
                          value={orderPacksForDate(row.productId, orderDate)}
                          maxLength={MAX_ORDER_VALUE_LEN}
                          placeholder="-"
                          onFocus={(event) => event.currentTarget.select()}
                          onKeyDown={handleGridKeyDown}
                          onChange={(event) => {
                            const nextValue = sanitizeOrderValue(event.target.value);
                            setOrderValues((current) => ({ ...current, [`${row.productId}:${orderDate}`]: nextValue }));
                            const packs = nextValue ? Number.parseInt(nextValue, 10) : 0;
                            void api.stock.updateOrderValue(session.token, {
                              shopId: selectedShopId,
                              productId: row.productId,
                              orderDate,
                              packs: Number.isNaN(packs) ? 0 : packs,
                            }).catch((err) => setError(messageOf(err)));
                          }}
                        />
                      </td>
                      {showsMgOrderAmount && <td className="dashboard-value-order">{mgOrderAmount(row.orderQuantum, orderPacksForDate(row.productId, orderDate)) || '-'}</td>}
                      <td className={[usesMilkTones ? 'dashboard-value-yellow' : '', isWeekEndDate(date) ? 'week-end-col' : ''].filter(Boolean).join(' ') || undefined}>{soldFor(row, date) || '-'}</td>
                      {isWeekStockDate(date) && <td className="week-stock-col">{weekStockFor(row, date) || '-'}</td>}
                    </React.Fragment>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <section className="page-section stock-page-section">
      <PageHeader
        title={isInventory ? countTitle : 'Остатки'}
        subtitle={isInventory ? `История ${isMarkdown ? 'уценок' : 'инвентаризаций'} с планшетов по магазину и категории. Цену меняет только администратор.` : 'Менеджерская таблица остатков, заказов и продаж по магазину.'}
        action={<RefreshButton onClick={() => load(selectedShopId, windowStart, true)} />} />
      <Feedback error={error} />

      <div className="manager-controls">
        <div className="category-tabs">
          {BUSINESS_CATEGORIES.map((category) => (
            <button
              key={category}
              className={activeBusinessCategory === category ? 'active' : ''}
              onClick={() => {
                setActiveBusinessCategory(category);
                setForm({ ...productToForm(), businessCategory: category, category: subcategories[category]?.[0] ?? DEFAULT_PRODUCT_CATEGORY });
              }}
            >
              {categoryDisplayName(category)}
            </button>
          ))}
        </div>
        <input className="manager-search" placeholder="Поиск товара" value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="manager-button-row">
          <select value={selectedShopId} onChange={(event) => setSelectedShopId(event.target.value)}>
            {shops.map((shop) => <option key={shop.id} value={shop.id}>{shop.name}</option>)}
          </select>
          {!isInventory && (
            <>
              <button className="secondary" onClick={() => shiftWeek(-1)} disabled={loadingMore}>Прогрузить назад</button>
              <button className="secondary" onClick={() => setWindowStart(startOfWeek())} disabled={loadingMore}>Текущая неделя</button>
              <button className="secondary" onClick={() => shiftWeek(1)} disabled={loadingMore}>Прогрузить дальше</button>
            </>
          )}
          <button onClick={() => {
            setProductSaveError('');
            setIsAddProductOpen(true);
          }}>Добавить товар</button>
          <button className="secondary" onClick={exportDashboard}>Экспорт в Excel</button>
        </div>
      </div>

      <div className="manager-meta-row">
        <strong>Позиций: {visibleRows.length}</strong>
        <strong>{isInventory ? `${categoryDisplayName(activeBusinessCategory)}: ${isMarkdown ? 'уценок' : 'инвентаризаций'} ${inventoryDates.length}` : loadedRange ? `${categoryDisplayName(activeBusinessCategory)}: ${activeViewDates[0]} - ${activeViewDates[activeViewDates.length - 1]}` : ''}</strong>
        {loadingMore && <strong>Подгружаем период...</strong>}
      </div>

      <div className="manager-table-wrap">
        {loading
          ? <p className="manager-loading">{isInventory ? (isMarkdown ? 'Загружаем уценку...' : 'Загружаем инвентаризацию...') : 'Загружаем остатки...'}</p>
          : isInventory
            ? renderInventoryTable()
            : isMilkTable
            ? renderDashboardTable(orderedRows)
            : renderDailyTable(orderedRows)}
      </div>

      {isAddProductOpen && (
        <Modal title="Добавить товар" onClose={() => setIsAddProductOpen(false)}>
          <form className="modal-form product-modal-form" onSubmit={createProduct}>
            <Feedback error={productSaveError} />
            <input placeholder="Название товара" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
            <select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value as ProductCategory })}>
              {activeSubcategories.map((category) => <option key={category} value={category}>{categoryDisplayName(category, activeSubcategories)}</option>)}
            </select>
            <div className="manager-button-row">
              <input placeholder="Новая подкатегория" value={newSubcategoryName} onChange={(event) => setNewSubcategoryName(event.target.value)} />
              <button type="button" className="secondary" onClick={() => void addSubcategory()}>Добавить подкатегорию</button>
            </div>
            <div className="manager-button-row">
              {activeSubcategories.map((category) => (
                <button key={category} type="button" className="secondary" onClick={() => void removeSubcategory(category)}>
                  Удалить {categoryDisplayName(category, activeSubcategories)}
                </button>
              ))}
            </div>
            <input placeholder="Тип упаковки" value={form.packType} onChange={(event) => setForm({ ...form, packType: event.target.value })} />
            <NumberInput label="Штук в упаковке" value={form.unitsInPack} onChange={(value) => setForm({ ...form, unitsInPack: intOrZero(value) })} />
            <NumberInput label="Вес упаковки, кг" value={form.packWeightKg} onChange={(value) => setForm({ ...form, packWeightKg: numberOrZero(value) })} />
            {activeBusinessCategory === 'Деликатесы' && (
              <OrderQuantumInput value={form.orderQuantum} onChange={(orderQuantum) => setForm({ ...form, orderQuantum })} />
            )}
            <NumberInput label="Срок годности, дней" value={form.shelfLifeDays} onChange={(value) => setForm({ ...form, shelfLifeDays: intOrZero(value) })} />
            <NumberInput label="Цена с НДС, руб" value={form.unitPriceRubVat} onChange={(value) => setForm({ ...form, unitPriceRubVat: numberOrZero(value) })} />
            <NumberInput label="Минимальный остаток" value={form.minStockUnits} onChange={(value) => setForm({ ...form, minStockUnits: intOrZero(value) })} />
            <NumberInput label="Максимальный остаток" value={form.maxStockUnits} onChange={(value) => setForm({ ...form, maxStockUnits: intOrZero(value) })} />
            <div className="modal-actions">
              <button type="button" className="secondary" onClick={() => setIsAddProductOpen(false)}>Отмена</button>
              <button type="submit">Сохранить</button>
            </div>
          </form>
        </Modal>
      )}

      {editingProduct && (
        <Modal title="Изменить товар" onClose={() => setEditingProduct(null)}>
          <form className="modal-form product-modal-form" onSubmit={saveProduct}>
            <Feedback error={productSaveError} />
            <label className="product-edit-field"><span>Название</span><input placeholder="Название товара" value={editForm.name} onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} /></label>
            <label className="product-edit-field"><span>Подкатегория</span><select value={editForm.category} onChange={(event) => setEditForm({ ...editForm, category: event.target.value as ProductCategory })}>
              {(activeSubcategories.includes(editForm.category) ? activeSubcategories : [editForm.category, ...activeSubcategories])
                .map((category) => <option key={category} value={category}>{categoryDisplayName(category, activeSubcategories)}</option>)}
            </select></label>
            <label className="product-edit-field"><span>Тип упаковки</span><input placeholder="Тип упаковки" value={editForm.packType} onChange={(event) => setEditForm({ ...editForm, packType: event.target.value })} /></label>
            <label className="product-edit-field"><span>Штук в упаковке</span><NumberInput label="Штук в упаковке" value={editForm.unitsInPack} onChange={(value) => setEditForm({ ...editForm, unitsInPack: intOrZero(value) })} /></label>
            <label className="product-edit-field"><span>Вес упаковки, кг</span><NumberInput label="Вес упаковки, кг" value={editForm.packWeightKg} onChange={(value) => setEditForm({ ...editForm, packWeightKg: numberOrZero(value) })} /></label>
            {editForm.businessCategory === 'Деликатесы' && (
              <OrderQuantumInput value={editForm.orderQuantum} onChange={(orderQuantum) => setEditForm({ ...editForm, orderQuantum })} />
            )}
            <label className="product-edit-field"><span>Срок годности, дней</span><NumberInput label="Срок годности, дней" value={editForm.shelfLifeDays} onChange={(value) => setEditForm({ ...editForm, shelfLifeDays: intOrZero(value) })} /></label>
            <label className="product-edit-field"><span>Цена с НДС, руб</span><NumberInput label="Цена с НДС, руб" value={editForm.unitPriceRubVat} onChange={(value) => setEditForm({ ...editForm, unitPriceRubVat: numberOrZero(value) })} /></label>
            <label className="product-edit-field"><span>Минимальный остаток</span><NumberInput label="Минимальный остаток" value={editForm.minStockUnits} onChange={(value) => setEditForm({ ...editForm, minStockUnits: intOrZero(value) })} /></label>
            <label className="product-edit-field"><span>Максимальный остаток</span><NumberInput label="Максимальный остаток" value={editForm.maxStockUnits} onChange={(value) => setEditForm({ ...editForm, maxStockUnits: intOrZero(value) })} /></label>
            <small className="product-edit-note">Изменения применяются во всех магазинах.</small>
            <div className="modal-actions">
              <button type="button" className="danger product-delete-button" onClick={() => void removeProduct(editingProduct)} disabled={savingProduct}>Удалить товар</button>
              <button type="button" className="secondary" onClick={() => setEditingProduct(null)}>Отмена</button>
              <button type="submit" disabled={savingProduct}>{savingProduct ? 'Сохраняем...' : 'Сохранить'}</button>
            </div>
          </form>
        </Modal>
      )}

    </section>
  );
};
