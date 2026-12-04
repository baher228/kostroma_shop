import React, { useEffect, useRef, useState } from 'react';
import { resolveTaskDeadlineAtSubmission, taskMoscowDate } from '../../../../shared/task-deadline';
import { messageOf } from '../../shared/format';
import type { Task, TaskEditInput } from '../../types';

export const TaskEditDialog = ({ task, openCount, onSave, onDismiss }: {
  task: Task;
  openCount: number;
  onSave: (input: TaskEditInput) => Promise<void>;
  onDismiss: () => void;
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const initialDeadline = task.deadlineAt ? taskMoscowDate(Date.parse(task.deadlineAt)).toISOString().slice(0, 16) : '';
  const [title, setTitle] = useState(task.title);
  const [deadline, setDeadline] = useState(initialDeadline);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const titleChanged = title.trim() !== task.title;
  const deadlineChanged = deadline !== initialDeadline;
  const repeating = Boolean(task.seriesId);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || (!titleChanged && !deadlineChanged)) return;
    const deadlineAt = resolveTaskDeadlineAtSubmission(false, deadline || null);
    if (title.trim().length < 2 || (deadlineChanged && !deadlineAt && (deadline || repeating))) {
      setError('Введите название и проверьте дату и время.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave({
        ...(titleChanged ? { title: title.trim() } : {}),
        ...(deadlineChanged ? { deadlineAt } : {}),
      });
      onDismiss();
    } catch (err) {
      setError(messageOf(err));
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="task-edit-dialog"
      aria-labelledby="task-edit-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onDismiss();
      }}
    >
      <form onSubmit={submit} aria-busy={saving}>
        <h3 id="task-edit-heading">Редактировать задачу</h3>
        {openCount > 1 && <p>Изменения применятся в магазинах, где задача ещё открыта: {openCount}.</p>}
        {repeating && <p>Изменится только это назначение. Расписание следующих повторов сохранится.</p>}
        <fieldset disabled={saving}>
          <label className="task-field">
            <span>Название</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)} required minLength={2} maxLength={240} />
          </label>
          <label className="task-field">
            <span>Дедлайн (МСК)</span>
            <input type="datetime-local" value={deadline} onChange={(event) => setDeadline(event.target.value)} required={repeating} />
          </label>
        </fieldset>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="secondary" disabled={saving} onClick={onDismiss}>Отмена</button>
          <button type="submit" disabled={saving || (!titleChanged && !deadlineChanged)}>{saving ? 'Сохраняем…' : 'Сохранить'}</button>
        </div>
      </form>
    </dialog>
  );
};
