import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { groupRegulations, type Regulation, type RegulationInput } from '../../../../shared/seller-regulations';
import { api, ApiError } from '../../api';
import { Feedback, PageHeader } from '../../components/ui';
import type { Session } from '../../types';
import './regulations.css';

type Editor = {
  original: Regulation | null;
  input: RegulationInput;
};

export const RegulationsPanel = ({ session }: { session: Session }) => {
  const [regulations, setRegulations] = useState<Regulation[] | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sectionField = useRef<HTMLInputElement>(null);
  const editorOpen = editor !== null;
  const canEdit = session.user.role === 'manager';

  useEffect(() => {
    let active = true;
    setLoading(true);
    api.regulations.list(session.token)
      .then((items) => { if (active) setRegulations(items); })
      .catch(() => { if (active) setError('Не удалось загрузить регламент. Попробуйте обновить список.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [session.token, refresh]);

  useEffect(() => {
    if (editorOpen) sectionField.current?.focus();
  }, [editorOpen]);

  const groups = groupRegulations(regulations ?? []);

  const openEditor = (original: Regulation | null) => {
    setError('');
    setNotice('');
    setEditor({
      original,
      input: original
        ? { section: original.section, title: original.title, body: original.body, important: original.important }
        : { section: '', title: '', body: '', important: false },
    });
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editor || loading || saving) return;
    const { original, input } = editor;
    if (![input.section, input.title, input.body].every((value) => value.trim())) {
      setError('Заполните раздел, название и текст обязанности.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const saved = original
        ? await api.regulations.update(session.token, original.id, { ...input, revision: original.revision })
        : await api.regulations.create(session.token, input);
      setRegulations((items) => original
        ? (items ?? []).map((item) => item.id === saved.id ? saved : item)
        : [...(items ?? []), saved]);
      setEditor(null);
      setNotice('Обязанность сохранена.');
    } catch (error) {
      setError(error instanceof ApiError && error.status === 409
        ? 'Пункт уже изменён или удалён. Скопируйте свои правки, обновите список и откройте пункт снова.'
        : 'Не удалось сохранить обязанность. Попробуйте ещё раз.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (item: Regulation) => {
    if (loading || saving || !window.confirm(`Удалить обязанность «${item.title}»?`)) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await api.regulations.remove(session.token, item);
      setRegulations((items) => (items ?? []).filter((entry) => entry.id !== item.id));
      setNotice('Обязанность удалена.');
    } catch (error) {
      setError(error instanceof ApiError && error.status === 409
        ? error.message
        : 'Не удалось удалить обязанность. Попробуйте ещё раз.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="page-section regulations-page">
      <PageHeader title="Регламент" subtitle="Обязанности продавца для всех магазинов" action={(
        <div className="regulation-actions">
          <button type="button" className="secondary" disabled={loading || saving} onClick={() => {
            setError('');
            setNotice('');
            setRefresh((value) => value + 1);
          }}>Обновить</button>
          {canEdit && <button type="button" disabled={loading || saving || editorOpen || regulations === null} onClick={() => openEditor(null)}>
            Добавить обязанность
          </button>}
        </div>
      )} />

      <Feedback error={error} notice={notice} />
      {editor && (
        <form className="regulation-editor" onSubmit={save} aria-busy={saving} aria-labelledby="regulation-editor-title">
          <h3 id="regulation-editor-title">{editor.original ? 'Редактирование обязанности' : 'Новая обязанность'}</h3>
          <fieldset disabled={saving}>
            <label>
              Раздел
              <input ref={sectionField} required maxLength={80} list="regulation-sections" value={editor.input.section}
                onChange={(event) => setEditor({ ...editor, input: { ...editor.input, section: event.target.value } })} />
              <datalist id="regulation-sections">
                {[...groups.keys()].map((name) => <option key={name} value={name} />)}
              </datalist>
            </label>
            <label>
              Название
              <input required maxLength={140} value={editor.input.title}
                onChange={(event) => setEditor({ ...editor, input: { ...editor.input, title: event.target.value } })} />
            </label>
            <label className="regulation-body-field">
              Текст обязанности
              <textarea required maxLength={5000} rows={6} value={editor.input.body}
                onChange={(event) => setEditor({ ...editor, input: { ...editor.input, body: event.target.value } })} />
            </label>
            <label className="regulation-important-field">
              <input type="checkbox" checked={editor.input.important}
                onChange={(event) => setEditor({ ...editor, input: { ...editor.input, important: event.target.checked } })} />
              Выделить как важное
            </label>
          </fieldset>
          <div className="regulation-actions">
            <button type="submit" disabled={loading || saving}>{saving ? 'Сохраняем…' : 'Сохранить'}</button>
            <button type="button" className="secondary" disabled={saving} onClick={() => { setEditor(null); setError(''); }}>Отмена</button>
          </div>
        </form>
      )}
      {loading && <p role="status">Загрузка регламента…</p>}
      {!loading && regulations?.length === 0 && <p>Обязанностей пока нет.</p>}
      <div className="regulation-groups">
        {[...groups].map(([section, items]) => (
          <section className="regulation-group" key={section}>
            <h3>{section}</h3>
            {items.map((item) => (
              <article key={item.id} className={item.important ? 'regulation-card regulation-card-important' : 'regulation-card'}>
                <h4>{item.title}</h4>
                <p>{item.body}</p>
                {canEdit && (
                  <div className="regulation-actions">
                    <button type="button" className="secondary" disabled={loading || saving || editorOpen}
                      aria-label={`Изменить «${item.title}»`} onClick={() => openEditor(item)}>Изменить</button>
                    <button type="button" className="ghost" disabled={loading || saving || editorOpen}
                      aria-label={`Удалить «${item.title}»`} onClick={() => void remove(item)}>Удалить</button>
                  </div>
                )}
              </article>
            ))}
          </section>
        ))}
      </div>
    </section>
  );
};
