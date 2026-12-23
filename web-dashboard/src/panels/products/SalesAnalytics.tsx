import { Fragment, useState } from 'react';
import { addDays, formatDateShort as date, formatDateLabel } from '../../dateUtils';
import { salesReport, NO_DATA, SHORT, EXCESS, type Item, type Period, type Report } from '../../domain/inventory/sales';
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
    [days === 6 ? 'Продано за неделю' : 'Продано за 4 недели', num(t.sold), ratio(t.sold, days) + ' = ' + num(daily(t.sold, days)) + ' в день'],
    ['Доля уценки', pct(t.markdownRate), ratio(t.markdown, t.markdownSales) + ' · Пн–Пт'],
    ['Дефицит вечером (OOS)', pct(t.oos), (t.zeros ?? '—') + ' / ' + t.count + ' товаро-дней'],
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

type Values = (number | null)[];
const signed = (value: number | null) => (value && value > 0 ? '+' : '') + pct(value);
const range = (start: string) => date(start) + '–' + date(addDays(start, 5));

function Spark({ values }: { values: Values }) {
  const max = Math.max(...values.map(value => value ?? 0));
  const title = values.map(num).join(' → ');
  return <span className="sales-spark" title={title} aria-label={title}>
    {values.map((value, i) => <i key={i} style={{ height: max && value ? (100 * value / max) + '%' : 2 }}
      className={value === null ? 'unknown' : ''} />)}
  </span>;
}

function Stats({ report }: { report: Report }) {
  const { weeks } = report;
  const month = weeks.length === 4;
  const history = [
    weeks.map(w => w.sold), weeks.map(w => w.markdownRate), weeks.map(w => w.oos),
    weeks.map(w => w.cover), weeks.map(w => w.sold === null ? null : w.shortages),
  ];
  return <div className="sales-stats">
    {cards(report, month ? 24 : 6).map(([label, value, caption], i) =>
      <section key={label}>
        <span>{label}</span>
        <div><strong>{value}</strong>{month && <Spark values={history[i]} />}</div>
        <small>{caption}</small>
      </section>)}
  </div>;
}

function Bars({ report }: { report: Report }) {
  const month = report.weeks.length === 4;
  const values = report.profile.map(day => day.sales);
  const maximum = Math.max(...values.map(value => value ?? 0));
  const minimum = Math.min(...values.map(value => value ?? Infinity));
  const names = (target: number) => weekdays.filter((_, i) => values[i] === target).join(', ');
  return <section>
    <h3>{month ? 'Профиль дня недели' : 'Продажи и дефицит по дням'}</h3>
    <div className="sales-bars">
      {report.profile.map(({ sales, zeros }, i) => <div key={i}>
        <div className="bar-track">
          <b>{num(sales)}</b>
          <i style={{ height: sales && maximum ? 100 * sales / maximum : 0 }}
            className={month && sales !== maximum ? 'muted' : ''} />
        </div>
        <span>{weekdays[i]}{!month && ' ' + addDays(report.weeks[0].start, i).slice(-2)}</span>
        {!month && <b className={(zeros ?? 0) >= 4 ? 'deficit' : ''}>{zeros ?? '—'}</b>}
      </div>)}
    </div>
    {month ? <small>{values.includes(null) ? 'Средние продажи за четыре недели' :
      'Пик — ' + names(maximum) + '. Минимум — ' + names(minimum) + '.'}</small> :
      <small>В кружке — сколько товаров закончилось к вечеру. Красный — 4 и более.</small>}
  </section>;
}

function Matrix({ report }: { report: Report }) {
  const groups = new Map<string, string[]>();
  for (const { product } of report.items) {
    const code = report.classes.get(product.productId);
    if (!code) continue;
    const names = groups.get(code) ?? [];
    names.push(product.name);
    groups.set(code, names);
  }
  return <section>
    <h3>ABC / XYZ</h3>
    <small>A — до 80% продаж, B — до 95%, C — остальные. От X к Z растёт разброс спроса.</small>
    <div className="sales-matrix"><span />{['X', 'Y', 'Z'].map(x => <b key={x}>{x}</b>)}
      {['A', 'B', 'C'].map(a => <Fragment key={a}>
        <b>{a}</b>
        {['X', 'Y', 'Z'].map(x => {
          const names = groups.get(a + x) ?? [];
          return <div key={x} title={names.join('\n')} className={'group-' + a}>
            <b>{report.classes.size ? names.length : '—'}</b>
            <small>{names[0] ?? '—'}</small>
          </div>;
        })}
      </Fragment>)}
    </div>
    <small>Окно — 6 дней. Для более устойчивой оценки откройте месяц.</small>
  </section>;
}

function WeeklyTotals({ report }: { report: Report }) {
  return <section>
    <h3>По неделям</h3>
    <div className="sales-scroll"><table>
      <thead><tr><th>Неделя</th><th>Продано</th><th>Уценка</th><th>OOS</th><th>Запас, дн.</th><th>Недозаказов</th></tr></thead>
      <tbody>{report.weeks.map(w => <tr key={w.start}><th>{range(w.start)}</th>
        <td>{num(w.sold)}</td><td>{pct(w.markdownRate)}</td><td>{pct(w.oos)}</td>
        <td>{num(w.cover)}</td><td>{w.sold === null ? '—' : w.shortages}</td></tr>)}</tbody>
    </table></div>
  </section>;
}

function Actions({ title, items, kind, incomplete }: {
  title: string; items: Item[]; kind: 'short' | 'extra' | 'trend'; incomplete: boolean;
}) {
  return <section className={'sales-' + kind}>
    <h3>{title}</h3>
    {!items.length && <p>{incomplete ? 'Недостаточно данных' : 'Таких товаров нет'}</p>}
    {items.map(item => {
      let detail = 'Остаток 0 в ' + item.zeros + ' из ' + item.days.length + ' вечеров · ' + num(item.daily) + ' в день';
      let result = 'Заказ ' + (item.averageOrder === null ? '' : num(item.averageOrder) + ' → ') + action(item);
      if (kind === 'trend') {
        detail = item.weeks.map(w => num(w.sold)).join(' → ') + ' по неделям';
        result = signed(item.trend);
      } else if (kind === 'extra') {
        detail = 'Ср. остаток ' + num(item.averageStock) + ' · продажи ' + num(item.daily) + ' в день';
        result = action(item);
      }
      return <p key={item.product.productId}>
        <span><b>{item.product.name}</b><small>{detail}</small></span><strong>{result}</strong>
      </p>;
    })}
  </section>;
}

function SalesMap({ report, items }: { report: Report; items: Item[] }) {
  const { weeks } = report;
  const month = weeks.length === 4;
  const headers = month ? [...weeks.map(w => range(w.start)), 'Тренд'] :
    weekdays.map((name, i) => name + ' ' + addDays(weeks[0].start, i).slice(-2));
  return <section className="sales-map">
    <div className="sales-row">
      <h3>{month ? 'Товар × неделя: продажи и вечера без товара' : 'Товар × день: продажи и остаток вечером'}</h3>
      <div className="sales-legend">
        <span className="deficit">{month ? '2+ вечера с нулём' : 'Остаток 0'}</span>
        {month && <span className="low">1 вечер</span>}
        <span className="surplus">Лишний запас</span><span>Норма</span>
      </div>
    </div>
    <div className="sales-scroll"><table>
      <thead><tr><th>Товар</th>{headers.map(label => <th key={label}>{label}</th>)}</tr></thead>
      <tbody>
        {!items.length && <tr><th>Нет товаров</th>{headers.map(h => <td key={h}>—</td>)}</tr>}
        {items.map(item => <tr key={item.product.productId}><th>{item.product.name}</th>
          {month ? <>
            {item.weeks.map((w, i) => {
              const tone = (w.zeros ?? 0) >= 2 ? 'deficit' : w.zeros === 1 ? 'low' : w.excess ? 'surplus' : '';
              const counts = w.days.filter(day => day.stock !== null);
              const last = counts.at(-1);
              const partial = w.stock === null && last;
              const stockLabel = partial ? date(last.date) + ' · ост ' + num(last.stock) :
                w.zeros ? 'без товара ' + w.zeros : 'ост ' + num(w.averageStock);
              const stockDetail = partial ? counts.map(day => date(day.date) + ' · ост ' + num(day.stock)).join('\n') :
                'Ср. остаток ' + num(w.averageStock);
              return <td key={i} className={w.stock === null ? 'unknown' : tone}
                title={stockDetail + ' · уценка ' + num(w.markdown)}>
                <b>{num(w.sold)}</b><small>{stockLabel}</small>
              </td>;
            })}
            <td className={item.changes ? (item.trend! > 0 ? 'gain' : 'loss') : ''}>{signed(item.trend)}</td>
          </> : item.days.map(day => {
            const high = day.stock !== null && item.daily !== null && day.stock >= Math.max(3, 2 * item.daily);
            const tone = day.stock === null ? 'unknown' : day.stock === 0 ? 'deficit' : high ? 'surplus' : '';
            return <td key={day.date} className={tone}
              title={'Приход ' + num(day.arrival) + ' · расхождение ' + num(day.balance)}>
              <b>{num(day.sold)}</b><small>ост {num(day.stock)} · уц {num(day.markdown)}</small>
            </td>;
          })}
        </tr>)}
      </tbody>
    </table></div>
    <small>{month ? 'Крупно — продажи за неделю. Тренд сравнивает последнюю неделю с первой.' :
      'Крупно — продажи за день, ниже — вечерний остаток и уценка. Наведите на ячейку для проверки прихода и баланса.'}</small>
  </section>;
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

  return <Results key={props.monday} report={report} shop={props.shop} category={props.category} />;
}

function Results({ report, shop, category }: { report: Report; shop: string; category: string }) {
  const [search, setSearch] = useState('');
  const { weeks, totals, items, classes } = report;
  const month = weeks.length === 4;
  const days = weeks.length * 6;
  const [filter, setFilter] = useState('Все');
  const incomplete = totals.sold === null;
  const filters = ['Все', SHORT, EXCESS, 'Норма', NO_DATA];
  const matches = items.filter(item => item.product.name.toLowerCase().includes(search.trim().toLowerCase()));
  const visible = matches.filter(item => month || filter === 'Все' || item.status === filter);
  const heading = [category, shop, formatDateLabel(weeks[0].start) + ' — ' + formatDateLabel(addDays(weeks[weeks.length - 1].start, 5))];
  const stats = cards(report, days);
  const columns = ['Товар', 'Продано', 'В день', 'Вечеров с 0', 'Уценка', 'Ср. остаток', 'Запас, дн.', 'Ср. заказ',
    'Рекомендуемый заказ', 'Границы', 'Статус', 'ABC/XYZ', ...(month ? ['Тренд', 'Доля уценки'] : [])];
  const cells = (item: Item) => {
    const p = item.product;
    const limits = p.minStockUnits == null && p.maxStockUnits == null ? 'Не заданы' :
      (p.minStockUnits ?? '…') + '–' + (p.maxStockUnits ?? '…');
    return [p.name, num(item.sold), num(item.daily), String(item.zeros ?? '—'), num(item.discounts),
      num(item.averageStock), num(item.cover), num(item.averageOrder), action(item), limits, item.status,
      classes.get(p.productId) ?? '—', ...(month ? [signed(item.trend), pct(item.markdownRate)] : [])];
  };
  const exportReport = () => {
    const rows = [heading, ...stats, columns, ...matches.map(cells),
      ['Товар', 'Дата', 'Продано', 'Остаток', 'Приход', 'Уценка', 'Расхождение'],
      ...matches.flatMap(item => item.days.map(day => [item.product.name, formatDateLabel(day.date),
        ...[day.sold, day.stock, day.arrival, day.markdown, day.balance].map(rawQuantity)]))];
    const link = document.createElement('a');
    link.download = safeFileName(heading.join('_')) + '.csv';
    link.href = URL.createObjectURL(new Blob(['\uFEFF', buildCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  return <article className="sales-report">
    <div className="sales-row">
      <h2>Аналитика · {category}{month && ' · 4 недели'}</h2>
      <span>{shop} · {heading[2]} · Пн–Сб · {items.length} позиций</span>
      <button className="secondary" disabled={!items.length} onClick={exportReport}>Экспорт в Excel</button>
    </div>
    {incomplete && <p role="status">{category === 'Молоко' ?
      'В «Продано» доступны продажи молока за интервалы. Для расчёта по дням данных недостаточно.' :
      'Прочерк означает, что данных для расчёта пока недостаточно.'}</p>}
    <Stats report={report} />
    <div className="sales-overview">
      <SalesMap report={report} items={matches} />
      <aside>
        <Bars report={report} />
        {month ? <WeeklyTotals report={report} /> : <Matrix report={report} />}
      </aside>
    </div>
    <div className="sales-actions">
      <Actions title={month ? 'Постоянный дефицит' : 'Не хватает — увеличить заказ'} items={report.shortages} kind="short" incomplete={incomplete} />
      <Actions title={month ? 'Постоянный перезаказ' : 'Лишний запас — снизить заказ'} items={report.excesses} kind="extra" incomplete={incomplete} />
      {month && <Actions title="Меняется спрос" items={report.changes} kind="trend" incomplete={incomplete} />}
    </div>
    <section>
      <div className="sales-row">
        <h3>{month ? 'Товары за 4 недели' : 'Метрики и рекомендации по товарам'}</h3>
        <input className="manager-search" aria-label="Поиск товара" placeholder="Поиск товара" value={search} onChange={e => setSearch(e.target.value)} />
        {!month && <div className="manager-view-tabs">
          {filters.map(label => <button key={label} aria-pressed={filter === label}
            className={filter === label ? 'active' : ''} onClick={() => setFilter(label)}>
            {label} · {matches.filter(item => label === 'Все' || item.status === label).length}
          </button>)}
        </div>}
      </div>
      <div className="sales-scroll"><table>
        <thead><tr>{columns.map((column, i) => <Fragment key={column}>
          <th>{column}</th>{month && i === 2 && <th>По неделям</th>}
        </Fragment>)}</tr></thead>
        <tbody>
          {!visible.length && <tr><td colSpan={columns.length + Number(month)}>Нет товаров</td></tr>}
          {visible.map(item => <tr key={item.product.productId}>
            {cells(item).map((value, i) => <Fragment key={columns[i]}>
              {i === 0 ? <th>{value}</th> : <td className={i === 3 && (item.zeros ?? 0) >= 2 ? 'loss' : ''}>
                {columns[i] === 'Статус' ? <span className={'sales-status ' +
                  (item.shortage ? 'deficit' : item.excess ? 'surplus' : item.status === 'Норма' ? 'normal' : '')}>{value}</span> : value}
              </td>}
              {month && i === 2 && <td><Spark values={item.weeks.map(w => w.sold)} /></td>}
            </Fragment>)}
          </tr>)}
        </tbody>
      </table></div>
      <small>{month ? 'Рекомендации учитывают средние продажи за 24 дня и статус месяца. Постоянная проблема — в трёх или четырёх неделях.' :
        'Рекомендация учитывает продажи в день и границы товара. При недозаказе добавляется 20% запаса.'}</small>
    </section>
    {month && <details><summary>Показатели товаров по неделям</summary>
      <div className="sales-scroll"><table>
        <thead><tr><th>Товар</th><th>С понедельника</th><th>Продано</th><th>Вечеров с 0</th><th>Ср. остаток</th><th>Уценка</th><th>Флаги</th></tr></thead>
        <tbody>{visible.flatMap(item => item.weeks.map((week, i) =>
          <tr key={item.product.productId + i}><th>{item.product.name}</th><td>{date(weeks[i].start)}</td>
            <td>{num(week.sold)}</td><td>{week.zeros ?? '—'}</td><td>{num(week.averageStock)}</td><td>{num(week.markdown)}</td>
            <td>{[week.short && 'Недозаказ', week.excess && 'Перезаказ'].filter(Boolean).join(', ') || '—'}</td></tr>))}</tbody>
      </table></div>
    </details>}
    <details><summary>Пропуски и расхождения баланса</summary>
      <p>{category === 'Молоко' ? 'Для молока дневные продажи и приход недоступны. Уценка за субботу исключена.' :
        'Субботняя уценка исключена. Приход взят из заказа предыдущего дня. Продажи рассчитаны по остаткам и заказам, поэтому баланс не выявляет потери независимо от этих данных.'}</p>
      {matches.map(item => <p key={item.product.productId}><strong>{item.product.name}</strong> · {issues(item).join(' · ')}</p>)}
    </details>
  </article>;
}
