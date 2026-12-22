import { hasLineAfter } from '../../../../shared/product-display';
import { useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../api';
import { Feedback, Modal, NumberInput } from '../../components/ui';
import { categoryDisplayName, DEFAULT_PRODUCT_CATEGORY } from '../../dashboardConfig';
import { productFormPayload, productToForm } from '../../domain/inventory/dashboard';
import { placementOptions } from '../../../../shared/product-ordering';
import { intOrZero, messageOf } from '../../shared/format';
import type { BusinessCategory, OrderSheetRow, Product, ProductCategory, Session } from '../../types';

type Action = 'add' | 'move' | 'line';
const titles = { add: 'Добавить товар', move: 'Переместить товар', line: 'Жирная линия' };

type Props = {
  linesOnly?: boolean;
  session: Session;
  category: BusinessCategory;
  rows?: Product[] | OrderSheetRow[];
  disabled?: boolean;
  onSaved: () => void;
};

export const OrderQuantumInput = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <label className="product-edit-field">
    <span>Квант (кг или шт. на единицу заказа)</span>
    <input inputMode="decimal" value={value} onChange={(event) => onChange(event.target.value)} />
  </label>
);

export function ProductListActions({ linesOnly, session, category: activeBusinessCategory, rows, disabled, onSaved }: Props) {
  const [action, setAction] = useState<Action | null>(null);
  const [productId, setProductId] = useState('');
  const [beforeId, setBeforeId] = useState('');
  const [form, setForm] = useState(productToForm);
  const [activeSubcategories, setCategories] = useState<string[]>([]);
  const [newSubcategoryName, setNewSubcategoryName] = useState('');
  const [loadingCategories, setLoadingCategories] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const unavailable = disabled || !rows || rows.some(row => row.businessCategory !== activeBusinessCategory);
  const products = action ? placementOptions(rows ?? []) : [];
  const selectedIndex = products.findIndex(item => item.productId === productId);
  const hasLine = hasLineAfter(products, selectedIndex);
  const targets = products.filter(item => item.productId !== productId);

  const open = async (next: Action) => {
    setProductId('');
    setBeforeId('');
    setError('');
    setAction(next);
    if (next !== 'add') return;
    setNewSubcategoryName('');
    setCategories([]);
    setLoadingCategories(true);
    try {
      const categories = (await api.stock.listSubcategories(session.token))[activeBusinessCategory];
      setCategories(categories.length ? categories : [activeBusinessCategory]);
      setForm({ ...productToForm(), businessCategory: activeBusinessCategory, category: categories[0] || activeBusinessCategory });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoadingCategories(false);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || unavailable || loadingCategories) return;
    if (action === 'add' && !activeSubcategories.includes(form.category)) return;
    const placement = { orderedIds: products.map(item => item.productId), beforeId: beforeId || null };
    setSaving(true);
    setError('');
    try {
      if (action === 'line') {
        if (selectedIndex < 0) return;
        await api.stock.updateProduct(session.token, productId, { lineAfter: !hasLine });
      } else if (action === 'move') {
        await api.stock.updateProduct(session.token, productId, { placement });
      } else {
        await api.stock.createProduct(session.token, { ...productFormPayload(form), placement });
      }
      setAction(null);
      onSaved();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };

  const addSubcategory = async () => {
    const name = newSubcategoryName.trim();
    if (!name) {
      return;
    }
    try {
      const next = await api.stock.createSubcategory(session.token, { businessCategory: activeBusinessCategory, name });
      setCategories(next[activeBusinessCategory]);
      setNewSubcategoryName('');
      setForm((current) => ({ ...current, category: name }));
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const removeSubcategory = async (name: string) => {
    try {
      await api.stock.deleteSubcategory(session.token, { businessCategory: activeBusinessCategory, name });
      const next = await api.stock.listSubcategories(session.token);
      setCategories(next[activeBusinessCategory]);
      setForm((current) => current.category === name ? { ...current, category: next[activeBusinessCategory]?.[0] ?? DEFAULT_PRODUCT_CATEGORY } : current);
    } catch (err) {
      setError(messageOf(err));
    }
  };

  return (
    <>
      {!linesOnly && (
        <>
          <button disabled={unavailable || loadingCategories} onClick={() => void open('add')}>Добавить товар</button>
          <button className="secondary" disabled={unavailable || (rows?.filter(row => row.isActive !== false).length ?? 0) < 2}
            onClick={() => void open('move')}>Переместить товар</button>
        </>
      )}
      <button className="secondary" disabled={unavailable || !rows?.some(row => row.isActive !== false)}
        onClick={() => void open('line')}>Жирная линия</button>
      {action && createPortal(
        <Modal title={titles[action]} onClose={() => { if (!saving) setAction(null); }}>
          <form className="modal-form product-modal-form product-list-form" onSubmit={save}>
            <Feedback error={error} />
            <p className="modal-meta">Порядок и линии в категории «{categoryDisplayName(activeBusinessCategory)}» общие для всех магазинов и разделов.</p>
            {action !== 'add' && (
              <label className="product-edit-field">
                <span>Товар</span>
                <select required value={productId} onChange={event => {
                  setProductId(event.target.value);
                  setBeforeId('');
                }}>
                  <option value="">Выберите товар</option>
                  {products.map((item, index) => <option key={item.productId} value={item.productId}>{index + 1}. {item.name}{action === 'line' && hasLineAfter(products, index) ? ' — есть линия' : ''}</option>)}
                </select>
              </label>
            )}
            {action !== 'line' && (
              <label className="product-edit-field">
                <span>Место в списке</span>
                <select disabled={action === 'move' && !productId} value={beforeId} onChange={event => setBeforeId(event.target.value)}>
                  {targets.map((item, index) => (
                    <option key={item.productId} value={item.productId}>
                      {index === 0 ? 'В начало' : String(index + 1) + '.'} Перед «{item.name}»
                    </option>
                  ))}
                  <option value="">В конец списка</option>
                </select>
              </label>
            )}
            {loadingCategories && <p role="status">Загружаем подкатегории…</p>}
            {action === 'add' && !loadingCategories && (
              <>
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
                <input aria-label="Вес упаковки, кг" placeholder="Вес упаковки, кг" inputMode="decimal" value={form.packWeightKg} onChange={(event) => setForm({ ...form, packWeightKg: event.target.value })} />
                {activeBusinessCategory === 'Деликатесы' && (
                  <OrderQuantumInput value={form.orderQuantum} onChange={(orderQuantum) => setForm({ ...form, orderQuantum })} />
                )}
                <NumberInput label="Срок годности, дней" value={form.shelfLifeDays} onChange={(value) => setForm({ ...form, shelfLifeDays: intOrZero(value) })} />
                <input aria-label="Цена с НДС, руб" placeholder="Цена с НДС, руб" inputMode="decimal" value={form.unitPriceRubVat} onChange={(event) => setForm({ ...form, unitPriceRubVat: event.target.value })} />
                <NumberInput label="Минимальный остаток" value={form.minStockUnits} onChange={(value) => setForm({ ...form, minStockUnits: intOrZero(value) })} />
                <NumberInput label="Максимальный остаток" value={form.maxStockUnits} onChange={(value) => setForm({ ...form, maxStockUnits: intOrZero(value) })} />
              </>
            )}
            <div className="modal-actions">
              <button type="button" className="secondary" disabled={saving} onClick={() => setAction(null)}>Отмена</button>
              <button type="submit" disabled={saving || unavailable || (action !== 'add' ? selectedIndex < 0 : !activeSubcategories.includes(form.category))}>
                {action === 'line' ? (hasLine ? 'Убрать линию' : 'Поставить линию') : titles[action]}
              </button>
            </div>
          </form>
        </Modal>,
        document.body,
      )}
    </>
  );
}
