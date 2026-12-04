import type { PlannedTask, Task } from '../../types/models';

export type CalendarStatus = 'done' | 'missed' | 'planned';
export type WeekCell = { deadline: number; task?: Task; status: CalendarStatus };
type WeekRow = { id: string; title: string; cells: WeekCell[][] };

const localDay = (date: Date, offset = 0) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset);

export const weekDays = (now: number) => {
  const today = new Date(now);
  const mondayOffset = (today.getDay() + 6) % 7;
  return Array.from({ length: 8 }, (_, i) => localDay(today, i - mondayOffset));
};

const deadlineOf = (task: Task) => Date.parse(task.deadlineAt ?? '');
export const taskCalendarStatus = (task: Task, now: number): CalendarStatus =>
  task.status === 'done' ? 'done' : deadlineOf(task) <= now ? 'missed' : 'planned';

export const todayTasks = (tasks: Task[], now: number) => {
  const start = +localDay(new Date(now));
  const end = +localDay(new Date(now), 1);
  const oneOff: Task[] = [];
  const overdue: Task[] = [];
  const awaitingReview: Task[] = [];
  const regular: [Task[], Task[], Task[]] = [[], [], []];
  for (const task of tasks) {
    const deadline = deadlineOf(task);
    const completed = Date.parse(task.completedAt ?? '');
    if (deadline >= start && deadline < end) {
      const hour = new Date(deadline).getHours();
      if (task.seriesId) regular[hour < 12 ? 0 : hour < 18 ? 1 : 2].push(task);
      else oneOff.push(task);
    } else if (task.photoReviewStatus === 'pending') {
      awaitingReview.push(task);
    } else if (task.status === 'open' && deadline < start) {
      overdue.push(task);
    } else if (!task.seriesId && ((task.status === 'open' && !Number.isFinite(deadline)) ||
      (completed >= start && completed < end))) {
      oneOff.push(task);
    }
  }
  const byDeadline = (a: Task, b: Task) =>
    (deadlineOf(a) || Infinity) - (deadlineOf(b) || Infinity) || a.title.localeCompare(b.title, 'ru');
  oneOff.sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || byDeadline(a, b));
  overdue.sort((a, b) => deadlineOf(b) - deadlineOf(a));
  awaitingReview.sort((a, b) => Date.parse(b.completedAt ?? '') - Date.parse(a.completedAt ?? ''));
  regular.forEach((group) => group.sort(byDeadline));
  const doneCount = (items: Task[]) => items.filter((task) => task.status === 'done').length;
  const routine = regular.flat();
  const regularDone = doneCount(routine);
  return { oneOff, overdue, awaitingReview, regular, regularCount: routine.length, regularDone, done: regularDone + doneCount(oneOff) };
};

export const weekTasks = (tasks: Task[], planned: PlannedTask[], now: number) => {
  const days = weekDays(now);
  const dayIndex = (ms: number) => days.findIndex((date, i) => i < 7 && ms >= +date && ms < +days[i + 1]);
  const oneOff: { task: Task; date: number }[] = [];
  const later: Task[] = [];
  const rows = new Map<string, WeekRow>();
  const cell = (id: string, title: string, column: number) => {
    let row = rows.get(id);
    if (!row) {
      row = { id, title, cells: Array.from({ length: 7 }, () => []) };
      rows.set(id, row);
    }
    return row.cells[column];
  };

  let onTime = 0;
  let eligible = 0;
  for (const task of tasks) {
    const deadline = deadlineOf(task);
    if (deadline >= +days[7] && task.status === 'open') {
      later.push(task);
      continue;
    }
    const date = Number.isFinite(deadline) ? deadline : Date.parse(task.createdAt);
    const index = dayIndex(date);
    if (index < 0) continue;
    if (!task.seriesId) {
      oneOff.push({ task, date });
    } else if (Number.isFinite(deadline)) {
      const status = taskCalendarStatus(task, now);
      cell(task.seriesId, task.title, index).push({ task, deadline, status });
      if (status !== 'planned') {
        eligible += 1;
        if (status === 'done' && Date.parse(task.completedAt ?? '') <= deadline) onTime += 1;
      }
    }
  }

  for (const item of planned) {
    const deadline = Date.parse(item.deadlineAt);
    const index = dayIndex(deadline);
    if (index < 0 || deadline <= now) continue;
    const entries = cell(item.seriesId, item.title, index);
    if (!entries.some((entry) => entry.deadline === deadline)) {
      entries.push({ deadline, status: 'planned' });
    }
  }
  const orderedRows = [...rows.values()].map((row) => {
    const times = row.cells.flat().map(({ deadline }) => {
      const date = new Date(deadline);
      return date.getHours() * 60 + date.getMinutes();
    });
    return { row, time: Math.min(...times) };
  }).sort((a, b) => a.time - b.time || a.row.title.localeCompare(b.row.title, 'ru'));

  return {
    days: days.slice(0, 7),
    todayIndex: dayIndex(now),
    rows: orderedRows.map(({ row }) => row),
    oneOff: oneOff.sort((a, b) => a.date - b.date),
    later: later.sort((a, b) => deadlineOf(a) - deadlineOf(b)),
    onTimePercent: eligible === 0 ? null : Math.round(100 * onTime / eligible),
  };
};
