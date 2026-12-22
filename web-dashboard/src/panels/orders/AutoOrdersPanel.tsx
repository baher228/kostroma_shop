import { withProductLines } from '../../../../shared/product-display';
import { sortProductsLikeImage } from '../../productOrdering';
import { ProductListActions } from '../products/ProductListActions';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { Feedback, PageHeader, RefreshButton } from '../../components/ui';
import { BUSINESS_CATEGORIES } from '../../dashboardConfig';
import { addDays, formatDateLabel, formatWeekdayLabel, shiftToAllowedOrderDate, isAllowedOrderDate, todayDateKey } from '../../dateUtils';
import { formatWeight, messageOf } from '../../shared/format';
import type { OrderValueEntry, Session, Shop, StockTable } from '../../types';
import { makeXlsxBlob, xlsxColumnName, type XlsxCell } from '../../export/xlsx';
import { recommendations } from './recommendations';
import { groupOrderShops, orderLabelDate } from './orderSheet.ts';

type History = { shop: Shop; stock: StockTable; orders: OrderValueEntry[] };
type Cell = { packs: number | null; reason: string; actual?: number; fallback: boolean };
type Row = { lineAfter?: boolean | null; manualPosition?: number | null; id: string; name: string; category: string; packWeightKg: number | null; cells: Map<string, Cell> };
const strategies = { similar: 'Три похожих остатка', norm: 'SAP' };

export function AutoOrdersPanel({ session }: { session: Session }) {
  const [query, setQuery] = useState('');
  const [date, setDate] = useState(() => shiftToAllowedOrderDate(todayDateKey(), 1));
  const measured = date ? addDays(date, -2) : '';
  const labelDate = date ? orderLabelDate(date) : '';
  const valid = !!date && isAllowedOrderDate(date);
  const [strategy, setStrategy] = useState<keyof typeof strategies>('norm');
  const [reserve, setReserve] = useState<number | 'auto'>('auto');
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [data, setData] = useState<History[] | null>(null);
  const table = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let active = true;
    setError('');
    setData(null);
    if (!valid) return;
    async function load() {
      const shops = await api.shops.list(session.token);
      const from = addDays(measured, -364);
      const result: History[] = [];
      for (let i = 0; active && i < shops.length; i += 4) {
        result.push(...await Promise.all(shops.slice(i,i+4).map(async shop => {
          const [stock, orders] = await Promise.all([
            api.stock.table(session.token, { shopId: shop.id, businessCategory: 'Молоко', from, to: measured }),
            api.stock.listShopOrderValues(session.token, shop.id, from, date, 'Молоко'),
          ]);
          return { shop, stock, orders };
        })));
      }
      if (active) setData(result);
    }
    load().catch(err => { if (active) setError(messageOf(err)); });
    return () => { active = false; };
  }, [session.token, measured, date, valid, refresh]);

  const rows = useMemo(() => {
    const products = new Map<string, Row>();
    for (const {shop, stock, orders} of data ?? []) {
      const actual = new Map(orders.filter(o => o.orderDate === date).map(o => [o.productId, o.packs]));
      recommendations(stock.rows, orders, date, reserve).forEach((r, i) => {
        const row = products.get(r.id) ?? {id:r.id, name:r.name, lineAfter:stock.rows[i].lineAfter, manualPosition:stock.rows[i].manualPosition, category:stock.rows[i].category, packWeightKg:stock.rows[i].packWeightKg, cells:new Map<string, Cell>()};
        const fallback = strategy === 'similar' && r.fallback;
        const reason = (fallback ? 'Расчёт SAP · ' : '') + r.reason;
        row.cells.set(shop.id, {packs:r[strategy], reason, fallback, actual:actual.get(r.id)});
        products.set(r.id, row);
      });
    }
    return withProductLines(sortProductsLikeImage([...products.values()]));
  }, [data, date, reserve, strategy]);
  const visible = rows.filter(r => r.name.toLowerCase().includes(query.trim().toLowerCase()));
  const shops = (data ?? []).map(h => h.shop);
  const groups = groupOrderShops(shops).map(({machineNumber, shops}) => ({number: machineNumber, shops}));
  function totals(row: Row, stores: Shop[]) {
    const packs = stores.reduce((sum, s) => sum + (row.cells.get(s.id)?.packs ?? 0), 0);
    const weight = formatWeight(packs, row.packWeightKg);
    return {packs, weight: weight ? Number(weight) : ''};
  }
  let hits = 0, compared = 0, missing = 0, fallbacks = 0, proposed = 0, requested = 0;
  let excess = 0, addedOnZero = 0;
  for (const row of rows) for (const cell of row.cells.values()) {
    if (cell.packs === null) missing++;
    else if (cell.actual !== undefined) {
      compared++;
      proposed += cell.packs;
      requested += cell.actual;
      excess += Math.max(0, cell.packs - cell.actual);
      if (cell.actual === 0 && cell.packs > 0) addedOnZero++;
      if (cell.actual === cell.packs) hits++;
    }
    if (cell.fallback) fallbacks++;
  }
  useEffect(() => {
    const el = table.current;
    if (!el?.firstElementChild) return;
    const observer = new ResizeObserver(() => setWidth(el.scrollWidth));
    observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, [data]);
  function machineWeight(stores: Shop[]) {
    let kg = 0;
    for (const row of visible) {
      const {packs} = totals(row, stores);
      if (packs && row.packWeightKg == null) return 'Нет веса';
      kg += packs * (row.packWeightKg ?? 0);
    }
    return Math.round(kg * 100) / 100;
  }
  function download() {
    const header = (value: string): XlsxCell => ({value, style:1});
    const merges: string[] = [];
    let col = 2;
    const values: XlsxCell[][] = [
      [header(''), ...groups.flatMap(g => {
        const last = col + g.shops.length + 1;
        merges.push(xlsxColumnName(col) + '1:' + xlsxColumnName(last) + '1');
        col = last + 1;
        return [header('МАШИНА ' + g.number), ...Array.from({length:g.shops.length+1}, () => header(''))];
      })],
      [header('Номенклатура'), ...groups.flatMap(g => [...g.shops.map(s => header(s.name)), header('ИТОГО'), header('ВЕС')])],
      ...visible.map(r => [{value:r.name}, ...groups.flatMap(g => {
        const {packs, weight} = totals(r, g.shops);
        return [...g.shops.map(s => {
          const c = r.cells.get(s.id);
          return c ? c.packs === null ? '—' : c.packs || '' : '—';
        }), packs || '', weight].map((value): XlsxCell => ({value, style:3, type: typeof value === 'number' ? 'number' : 'string'}));
      })]),
      [{value:'ОБЩИЙ ВЕС ПО МАШИНАМ', style:2}, ...groups.flatMap(g =>
        [...g.shops.map(() => ''), 'ОБЩИЙ ВЕС, КГ', machineWeight(g.shops)].map((value): XlsxCell => ({value, style:2, type: typeof value === 'number' ? 'number' : 'string'})))],
    ];
    const link = document.createElement('a');
    link.href = URL.createObjectURL(makeXlsxBlob('Заказ ' + formatDateLabel(labelDate), values, merges));
    link.download = ['СМЗ','автозаказ',labelDate,strategies[strategy],'запас '+(reserve === 'auto' ? 'авто' : reserve)].join('_') + '.xlsx';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  function shift(step: 1 | -1) { setDate(shiftToAllowedOrderDate(date || todayDateKey(), step)); }
  return <section className="page-section">
    <PageHeader title="Автозаказ" subtitle="Рекомендации в упаковках по магазинам и машинам."
      action={<RefreshButton onClick={() => setRefresh(n => n + 1)} />} />
    <Feedback error={error} />
    <div className="category-tabs">{BUSINESS_CATEGORIES.map(c => <button key={c} className={c === 'Молоко' ? 'active' : ''} disabled={c !== 'Молоко'} title={c !== 'Молоко' ? 'Расчёт настроен для молока' : undefined}>{c}</button>)}</div>
    <div className="toolbar hero-toolbar auto-order-toolbar">
      <button className="secondary date-step" aria-label="Предыдущая заявка" onClick={() => shift(-1)}>‹</button>
      <input aria-label="Дата заявки" type="date" value={date} onChange={e => setDate(e.target.value)} />
      <button className="secondary date-step" aria-label="Следующая заявка" onClick={() => shift(1)}>›</button>
      <label>Стратегия<select value={strategy} onChange={e => setStrategy(e.target.value as keyof typeof strategies)}>{Object.entries(strategies).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label title="Авто учитывает разброс расхода и недавний рост спроса. Максимум одна упаковка.">Запас
        <select value={reserve} onChange={e => setReserve(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}>
          <option value="auto">Авто</option>
          {[0, 0.25, 0.5].map(amount => <option key={amount} value={amount}>{amount ? amount.toLocaleString('ru-RU') + ' уп.' : 'Без запаса'}</option>)}
        </select>
      </label>
      <ProductListActions session={session} category="Молоко" rows={data?.[0]?.stock.rows} onSaved={() => setRefresh(n => n + 1)} />
      <button disabled={!visible.length} onClick={download}>Скачать</button>
      <div className="auto-order-search"><input className="search-field" placeholder="Поиск по названию" aria-label="Поиск по названию" value={query} onChange={e => setQuery(e.target.value)} /></div>
    </div>
    {!valid ? <p>Выберите дату заявки во вторник, четверг или субботу.</p> : !data ? !error && <p role="status">Загрузка остатков и заказов…</p> :
    <div className="order-sheet-wrap">
      <div className="order-sheet-meta"><span className="weekday-badge">{formatWeekdayLabel(labelDate)}</span><strong>Заказ на {formatDateLabel(labelDate)}</strong>
        <span>Замер: {formatDateLabel(measured)}</span>
        <span>{compared ? 'Совпадения с заявками на эту дату: ' + hits + ' из ' + compared + ' (' + (hits*100/compared).toLocaleString('ru-RU',{maximumFractionDigits:1}) + '%)' : 'Нет заявок для сравнения'}</span>
        {compared > 0 && <span>По сравнимым позициям — расчёт {proposed} уп., заявки {requested} уп.</span>}
        {excess > 0 && <span title="Сумма превышений по товарам и магазинам без вычета недобора">Сверх заявок по позициям: {excess} уп. · При нуле у продавца: {addedOnZero} поз.</span>}
        {fallbacks > 0 && <span>Меньше трёх примеров, применён SAP: {fallbacks}</span>}
        <span>Без рекомендации: {missing}</span><span>Магазинов: {shops.length}</span></div>
      <div className="order-sheet-top-scroll" ref={top} onScroll={e => { if(table.current) table.current.scrollLeft=e.currentTarget.scrollLeft; }}><div style={{width}} /></div>
      <div className="order-sheet-scroll" ref={table} style={{overflowX:'auto'}} onScroll={e => { if(top.current) top.current.scrollLeft=e.currentTarget.scrollLeft; }}>
        <table className="order-sheet-table"><thead><tr className="machine-row"><th className="sticky order-name-col" />
          {groups.map(g => <th key={g.number} className="machine-title" colSpan={g.shops.length+2}>Машина {g.number}</th>)}</tr>
          <tr><th className="sticky order-name-col">Номенклатура</th>{groups.flatMap(g => [
            ...g.shops.map(s => <th key={s.id} className="shop-col">{s.name}</th>),
            <th key={'total:'+g.number} className="total-col">Итого</th>,
            <th key={'weight:'+g.number} className="weight-col">Вес</th>,
          ])}</tr></thead>
          <tbody>{visible.map((row,i) => <tr key={row.id} className={row.lineAfter ? 'product-line-after' : undefined}>
            <td className="sticky order-name-col product-name">{row.name}</td>{groups.flatMap(g => {
              const {packs, weight} = totals(row, g.shops);
              const cells = g.shops.map(s => {
              const c = row.cells.get(s.id);
              const details = c?.actual === undefined ? c?.reason : c.reason + ' · Заявка: ' + c.actual + ' уп.';
              return <td key={s.id} className="number-cell" title={details}>
                {c ? c.packs === null ? '—' : c.packs || '' : '—'}</td>;
              });
              return [...cells, <td key={'total:'+g.number} className="number-cell total-cell">{packs || ''}</td>,
                <td key={'weight:'+g.number} className="number-cell weight-cell">{weight}</td>];
            })}</tr>)}
            {!visible.length && <tr><td colSpan={shops.length+2*groups.length+1}>{query ? 'Ничего не найдено.' : 'Нет товаров.'}</td></tr>}
          </tbody>{visible.length > 0 && <tfoot><tr className="machine-weight-row">
            <td className="sticky order-name-col">Общий вес по машинам</td>{groups.flatMap(g => [
              ...g.shops.map(s => <td key={s.id} />),
              <td key={'label:'+g.number} className="total-cell">Общий вес, кг</td>,
              <td key={'kg:'+g.number} className="weight-cell">{machineWeight(g.shops)}</td>,
            ])}</tr></tfoot>}</table>
      </div>
    </div>}
  </section>;
}
