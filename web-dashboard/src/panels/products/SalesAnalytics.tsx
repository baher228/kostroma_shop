import { useState } from 'react';
import { addDays, formatDateShort as date, formatDateLabel } from '../../dateUtils';
import { salesReport, summarize, type Item, type Period, type Report } from '../../domain/inventory/sales';
import { buildCsv, safeFileName } from '../../export/csv';
import type { Product } from '../../types';
import './sales.css';

const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const decimal = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const num = (value: number | null) => value === null ? '—' : decimal.format(value);
const rawQuantity = (value: number | null) => value === null ? '' : String(value).replace('.', ',');
const pct = (value: number | null) => value === null ? '—' : Math.round(value * 100) + '%';
const ratio = (a: number | null, b: number | null) => num(a) + ' / ' + num(b);
const daily = (total: number | null, days: number) => total === null ? null : total / days;

function action(item: Item) {
  if (item.excess) return item.cover === null ? 'Нет продаж · не повышать' : 'Запас на ' + num(item.cover) + ' дн. · не повышать';
  if (!item.order) return '—';
  return item.order.alternating ? '1 шт через день' : num(item.order.units);
}

function cards(report: Report, days: number) {
  const t = report.totals;
  const stats = [
    ['Продано', num(t.sold), ratio(t.sold, days) + ' = ' + num(daily(t.sold, days)) + ' в день'],
    ['Доля уценки', pct(t.markdownRate), ratio(t.markdown, t.markdownSales) + ' · Пн–Пт'],
    ['Нулевой остаток · OOS', pct(t.oos), (t.zeros ?? '—') + ' / ' + t.count + ' товаро-дней'],
  ];
  if (days === 6) return [...stats,
    ['Точность заказа', num(report.accuracy), ratio(t.arrived, t.receiptSales) + ' · приход / продажи'],
    ['Расхождение баланса', num(t.balance), t.balanceCount + ' из ' + t.count + ' проверено'],
  ];
  return [...stats,
    ['Запас на полке, дн.', num(t.cover), ratio(daily(t.stock, days), daily(t.sold, days)) + ' · остаток / продажи в день'],
    ['Постоянно не хватает', t.sold === null ? '—' : String(report.shortages.length), 'из ' + report.items.length + ' товаров · ≥ 3 недель'],
  ];
}

function Profile({ report }: { report: Report }) {
  const values = report.profile.map(day => day.sales);
  const maximum = Math.max(...values.map(value => value ?? 0));
  const minimum = Math.min(...values.map(value => value ?? Infinity));
  const names = (target: number) => weekdays.filter((_, i) => values[i] === target).join(', ');
  return <section>
    <h3>Продажи по дням недели · среднее за 4 недели</h3>
    <div className="sales-profile">{values.map((value, index) =>
      <div key={index}>{weekdays[index]} <strong>{num(value)}</strong>
        <meter min={0} max={maximum || 1} value={value ?? 0} aria-label={weekdays[index]} />
      </div>)}</div>
    {!values.includes(null) && <p>Пик — {names(maximum)}. Минимум — {names(minimum)}.</p>}
  </section>;
}

function Actions({ title, items, trend }: { title: string; items: Item[]; trend?: boolean }) {
  return <section>
    <h3>{title} · {items.length}</h3>
    {items.map(item => <p key={item.product.productId}>{item.product.name} — <strong>
      {trend ? pct(item.trend) : action(item)}
    </strong></p>)}
  </section>;
}

function DayMap({ report, items }: { report: Report; items: Item[] }) {
  return <details open={report.weeks.length === 1}>
    <summary>Карта продаж · красный — нулевой остаток, жёлтый — избыток</summary>
    {report.weeks.map(({ start }, w) => {
      const totals = weekdays.map((_, i) => summarize(report.items.map(item => item.weeks[w].days[i])));
      return <div className="sales-scroll" key={start}>
        <table>
          <thead><tr><th>Товар</th>{weekdays.map((name, i) => <th key={name}>{name} {date(addDays(start, i))}</th>)}</tr>
            <tr><th>Вся категория<small>Продано · вечеров с 0</small></th>
              {totals.map((day, i) => <td key={i} className={(day.zeros ?? 0) >= 4 ? 'deficit' : ''}>
                {num(day.sold)} · {day.zeros ?? '—'} {(day.zeros ?? 0) >= 4 && 'Тревога'}
              </td>)}
            </tr></thead>
          <tbody>{items.map(item => {
            const week = item.weeks[w];
            return <tr key={item.product.productId}><th>{item.product.name}</th>
              {week.days.map(day => {
                const high = day.stock !== null && week.daily !== null && day.stock >= Math.max(3, 2 * week.daily);
                return <td key={day.date} className={day.stock === 0 ? 'deficit' : high ? 'surplus' : ''}>
                  <strong>{num(day.sold)}</strong><small>ост {num(day.stock)} · уц {num(day.markdown)}</small>
                </td>;
              })}
            </tr>;
          })}</tbody>
        </table>
      </div>;
    })}
  </details>;
}

function issues(item: Item) {
  return item.days.flatMap(day => {
    const missing = [
      day.missingOpening && 'остаток за предыдущий день', day.stock === null && 'остаток', day.sold === null && 'продано',
      day.arrival === null && 'приход', day.markdown === null && 'уценка',
      day.balance === null && day.arrival !== null && 'баланс',
    ].filter(Boolean);
    const gap = missing.length ? 'нет данных (' + missing.join(', ') + ')' : '';
    const deviation = day.balance ? (day.balance > 0 ? '+' : '') + num(day.balance) +
      (day.balance > 0 ? ' возможные потери' : ' ошибка учёта') : '';
    const note = [gap, deviation].filter(Boolean).join(', ');
    return note ? [date(day.date) + ' — ' + note] : [];
  });
}

type Props = {
  monday: string;
  period: Period;
  shop: string;
  category: string;
  products: Product[];
} & Parameters<typeof salesReport>[3];

export function SalesAnalytics(props: Props) {
  const report = salesReport(props.products, props.monday, props.period, props);
  if (!report.items.length) return <p>В категории нет товаров.</p>;
  return <Results report={report} shop={props.shop} category={props.category} />;
}

function Results({ report, shop, category }: { report: Report; shop: string; category: string }) {
  const [search, setSearch] = useState('');
  const { weeks, totals, items, classes } = report;
  const month = weeks.length === 4;
  const days = weeks.length * 6;
  const visible = items.filter(item => item.product.name.toLowerCase().includes(search.trim().toLowerCase()));
  const heading = [category, shop, formatDateLabel(weeks[0].start) + ' — ' + formatDateLabel(addDays(weeks[weeks.length - 1].start, 5))];
  const stats = cards(report, days);
  const columns = ['Товар', 'Продано', 'В день', 'Вечеров с 0', 'Уценка', 'Ср. остаток', 'Запас, дн.', 'Ср. заказ',
    'Рекомендуемый заказ', 'Границы', 'Статус', 'ABC/XYZ', ...(month ? ['Тренд'] : [])];
  const cells = (item: Item) => {
    const p = item.product;
    const limits = p.minStockUnits == null && p.maxStockUnits == null ? 'Не заданы' :
      (p.minStockUnits ?? '…') + '–' + (p.maxStockUnits ?? '…');
    return [p.name, num(item.sold), num(item.daily), String(item.zeros ?? '—'), num(item.discounts),
      num(item.averageStock), num(item.cover), num(item.averageOrder), action(item), limits, item.status,
      classes.get(p.productId) ?? '—', ...(month ? [pct(item.trend)] : [])];
  };
  const exportReport = () => {
    const rows = [heading, ...stats, columns, ...visible.map(cells),
      ['Товар', 'Дата', 'Продано', 'Остаток', 'Приход', 'Уценка', 'Расхождение'],
      ...visible.flatMap(item => item.days.map(day => [item.product.name, formatDateLabel(day.date),
        ...[day.sold, day.stock, day.arrival, day.markdown, day.balance].map(rawQuantity)]))];
    const link = document.createElement('a');
    link.download = safeFileName(heading.join('_')) + '.csv';
    link.href = URL.createObjectURL(new Blob(['\uFEFF', buildCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  return <article className="sales-report">
    <h2>{heading.join(' · ')}</h2>
    {month && <small>Рекомендации рассчитаны по среднему за 24 дня и статусу месяца. Тренд сравнивает последнюю неделю с первой.</small>}
    {totals.sold === null && <p role="status">Есть пропуски. Полные итоги и ABC/XYZ недоступны. Прочерк означает, что данных недостаточно.</p>}
    <div className="sales-stats">{stats.map(([label, value, caption]) =>
      <section key={label}><span>{label}</span><strong>{value}</strong><small>{caption}</small></section>)}</div>
    {month && <>
      <div className="sales-scroll"><table>
        <thead><tr><th>Неделя</th><th>Продано</th><th>Доля уценки</th><th>OOS</th><th>Запас, дн.</th><th>Недозаказов</th></tr></thead>
        <tbody>{weeks.map(w => <tr key={w.start}><th>{date(w.start)}–{date(addDays(w.start, 5))}</th>
          <td>{num(w.sold)}</td><td>{pct(w.markdownRate)}</td><td>{pct(w.oos)}</td><td>{num(w.cover)}</td><td>{w.sold === null ? '—' : w.shortages}</td></tr>)}</tbody>
      </table></div>
      <Profile report={report} />
    </>}
    <div className="manager-button-row">
      <input className="manager-search" aria-label="Поиск товара" placeholder="Поиск товара" value={search} onChange={e => setSearch(e.target.value)} />
      <button className="secondary" onClick={exportReport}>Экспорт в Excel</button>
      <span>Товаров {visible.length} из {items.length} · ABC/XYZ за {days} дней</span>
    </div>
    <div className="sales-scroll"><table>
      <thead><tr>{columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
      <tbody>{visible.map(item => <tr key={item.product.productId} className={item.shortage ? 'deficit' : item.excess ? 'surplus' : ''}>
        {cells(item).map((value, i) => i === 0 ? <th key={i}>{value}</th> : <td key={i}>{value}</td>)}
      </tr>)}</tbody>
    </table></div>
    <div className="sales-actions">
      <Actions title={month ? 'Постоянный дефицит' : 'Не хватает'} items={report.shortages} />
      <Actions title={month ? 'Постоянный перезаказ' : 'Лишний запас'} items={report.excesses} />
      {month && <Actions title="Меняется спрос" items={report.changes} trend />}
    </div>
    {month && <details><summary>Показатели товаров по неделям</summary>
      <div className="sales-scroll"><table>
        <thead><tr><th>Товар</th><th>С понедельника</th><th>Продано</th><th>Вечеров с 0</th><th>Ср. остаток</th><th>Уценка</th><th>Флаги</th></tr></thead>
        <tbody>{visible.flatMap(item => item.weeks.map((week, i) =>
          <tr key={item.product.productId + i}><th>{item.product.name}</th><td>{date(weeks[i].start)}</td>
            <td>{num(week.sold)}</td><td>{week.zeros ?? '—'}</td><td>{num(week.averageStock)}</td><td>{num(week.markdown)}</td>
            <td>{[week.short && 'Недозаказ', week.excess && 'Перезаказ'].filter(Boolean).join(', ') || '—'}</td></tr>))}</tbody>
      </table></div>
    </details>}
    <DayMap report={report} items={visible} />
    <details><summary>Пропуски и расхождения баланса</summary>
      <p>Субботняя уценка исключена. Приход взят из заказа предыдущего дня. Продажи рассчитаны по остаткам и заказам, поэтому баланс не выявляет потери независимо от этих данных.</p>
      {visible.map(item => <p key={item.product.productId}><strong>{item.product.name}</strong> · {issues(item).join(' · ')}</p>)}
    </details>
  </article>;
}
