import assert from 'node:assert/strict';
import test from 'node:test';
import { recurringTasksToday } from '../frontend/src/components/home/recurringTasksToday.ts';

const iso = (day, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const task = (id, overrides = {}) => ({
  id, title: id, assigneeId: 'tablet-1', seriesId: 'daily-series', status: 'open',
  deadlineAt: iso(4), completedAt: null, ...overrides,
});
const ids = (tasks) => tasks.map(({ id }) => id);

test('only today’s recurring occurrences for this tablet contribute to progress', () => {
  const tasks = [
    task('daily'), task('weekly', { seriesId: 'weekly-series' }),
    task('one-off', { seriesId: null }),
    task('other-tablet', { assigneeId: 'tablet-2' }),
    task('yesterday', { deadlineAt: iso(3) }), task('tomorrow', { deadlineAt: iso(5) }),
    task('yesterday-completed-today', { status: 'done', deadlineAt: iso(3), completedAt: iso(4) }),
  ];
  const { today, done } = recurringTasksToday(tasks, 'tablet-1', Date.parse(iso(4)));
  assert.deepEqual(ids(today), ['daily', 'weekly']);
  assert.equal(done.length, 0);
});

test('completed occurrences count once; pending tasks include overdue ones and sort by deadline', () => {
  const tasks = [
    task('evening', { deadlineAt: iso(4, 21) }),
    task('done', { status: 'done', deadlineAt: iso(4, 9), completedAt: iso(4, 8) }),
    task('afternoon', { deadlineAt: iso(4, 14) }),
    task('overdue', { deadlineAt: iso(4, 10) }),
    task('photo-review', { status: 'done', deadlineAt: iso(4, 11), photoReviewStatus: 'pending' }),
  ];
  const original = [...tasks];
  const { today, pending, done } = recurringTasksToday(tasks, 'tablet-1', Date.parse(iso(4, 13)));
  assert.equal(today.length, 5);
  assert.deepEqual(ids(pending), ['overdue', 'afternoon', 'evening']);
  assert.deepEqual(ids(done), ['done', 'photo-review']);
  assert.deepEqual(tasks, original, 'Do not reorder the task list shared with the rest of Home.');
});

test('midnight starts a new day and excludes the next midnight', () => {
  const tasks = [
    task('first-minute', { deadlineAt: iso(4, 0) }),
    task('last-minute', { deadlineAt: iso(4, 23, 59) }),
    task('next-midnight', { deadlineAt: iso(5, 0) }),
  ];
  assert.deepEqual(ids(recurringTasksToday(tasks, 'tablet-1', Date.parse(iso(4, 23, 59))).today), ['first-minute', 'last-minute']);
  assert.deepEqual(ids(recurringTasksToday(tasks, 'tablet-1', Date.parse(iso(5, 0))).today), ['next-midnight']);
});

test('calendar day uses the tablet’s local timezone, including UTC dates on the previous day', (t) => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'Europe/Moscow';
  t.after(() => {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  });
  const tasks = [
    task('local-midnight', { deadlineAt: '2026-12-03T21:00:00Z' }),
    task('before-local-midnight', { deadlineAt: '2026-12-03T20:59:59Z' }),
    task('next-local-day', { deadlineAt: '2026-12-04T21:00:00Z' }),
  ];
  assert.deepEqual(ids(recurringTasksToday(tasks, 'tablet-1', Date.parse('2026-12-04T08:00:00Z')).today), ['local-midnight']);
});

test('a daylight-saving transition does not include the next calendar day', (t) => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  });
  const tasks = [
    task('start', { deadlineAt: new Date(2026, 2, 8, 0).toISOString() }),
    task('end', { deadlineAt: new Date(2026, 2, 8, 23, 59).toISOString() }),
    task('tomorrow', { deadlineAt: new Date(2026, 2, 9, 0).toISOString() }),
  ];
  assert.deepEqual(ids(recurringTasksToday(tasks, 'tablet-1', new Date(2026, 2, 8, 12).getTime()).today), ['start', 'end']);
});

test('empty lists and malformed or missing deadlines produce no scheduled tasks', () => {
  const now = Date.parse(iso(4));
  assert.deepEqual(recurringTasksToday([], 'tablet-1', now), { today: [], pending: [], done: [] });
  const tasks = [task('null', { deadlineAt: null }), task('invalid', { deadlineAt: 'invalid' }), task('no-series', { seriesId: undefined })];
  assert.equal(recurringTasksToday(tasks, 'tablet-1', now).today.length, 0);
});
