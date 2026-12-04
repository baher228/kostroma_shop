import { taskMoscowDayStart } from '../../../../shared/task-deadline.ts';
import type { Task } from '../../types/models';

export const recurringTasksToday = (tasks: Task[], assigneeId: string, now: number) => {
  const start = taskMoscowDayStart(now);
  const end = taskMoscowDayStart(now, 1);
  const today = tasks
    .filter((task) => {
      const deadline = task.deadlineAt ? Date.parse(task.deadlineAt) : NaN;
      return task.assigneeId === assigneeId && Boolean(task.seriesId) && deadline >= start && deadline < end;
    })
    .sort((a, b) => Date.parse(a.deadlineAt!) - Date.parse(b.deadlineAt!) || a.id.localeCompare(b.id));
  const done = today.filter((task) => task.status === 'done');
  const pending = today.filter((task) => task.status === 'open');
  return { today, done, pending };
};
