import assert from 'node:assert/strict';
import test from 'node:test';
import { todayTasks, weekTasks } from '../frontend/src/components/tasks/taskCalendar.ts';

process.env.TZ = 'America/Los_Angeles';
const now = Date.parse('2026-11-26T13:00:00+03:00');
const task = (id, deadlineAt, overrides = {}) => ({
  id, title: id, seriesId: null, deadlineAt, status: 'open',
  createdAt: '2026-11-21T13:00:00+03:00', completedAt: null, ...overrides,
});
const local = (day, time = '12:00') => `2026-11-${day}T${time}:00+03:00`;
const routine = (id, day, time, rest) => task(id, local(day, time), { seriesId: 'routine', ...rest });

test('Today groups by Moscow time and keeps older overdue and unscheduled tasks reachable', () => {
  const data = todayTasks([
    routine('morning', 26, '08:00', { status: 'done', completedAt: local(26, '07:59') }),
    routine('day', 26, '12:00'),
    routine('evening', 26, '18:00'),
    routine('yesterday', 25, '21:00'),
    task('next midnight', '2026-11-26T21:00:00Z'),
    task('first minute', '2026-11-25T21:00:00Z'),
    task('no deadline', null),
    task('older', local(24)),
    task('done today', local(24), { status: 'done', completedAt: local(26) }),
  ], now);
  assert.deepEqual(data.regular.map(group => group.map(({ id }) => id)), [['morning'], ['day'], ['evening']]);
  assert.deepEqual(data.oneOff.map(({ id }) => id), ['first minute', 'no deadline', 'done today']);
  assert.deepEqual(data.overdue.map(({ id }) => id), ['yesterday', 'older']);
  assert.deepEqual([data.regularDone, data.regularCount, data.done], [1, 3, 2]);
});

test('Week combines real occurrences and forecast without duplicates and calculates the on-time share', () => {
  const data = weekTasks([
    routine('timely', 23, '21:00', { status: 'done', completedAt: local(23, '21:00') }),
    routine('missed', 24, '21:00'),
    routine('late', 25, '21:00', { status: 'done', completedAt: local(26) }),
    routine('current', 26, '21:00'),
    task('one-off', local(28)),
    task('next week', local(30)),
    task('without deadline', null, { createdAt: local(25) }),
  ], [
    { seriesId: 'routine', title: 'Duty', deadlineAt: local(26, '21:00') },
    { seriesId: 'routine', title: 'Duty', deadlineAt: local(27, '21:00') },
    { seriesId: 'routine', title: 'Duty', deadlineAt: local(22, '21:00') },
    { seriesId: 'only-forecast', title: 'Saturday duty', deadlineAt: local(28) },
  ], now);
  assert.equal(data.days[0].toISOString(), '2026-11-22T21:00:00.000Z');
  assert.equal(data.days[6].toISOString(), '2026-11-28T21:00:00.000Z');
  assert.equal(data.todayIndex, 3);
  assert.equal(data.onTimePercent, 33);
  const row = data.rows.find(row => row.id === 'routine');
  assert.deepEqual(row.cells.map(group => group.map(x => [x.status, x.task?.id])), [
    [['done', 'timely']], [['missed', 'missed']], [['done', 'late']], [['planned', 'current']], [['planned', undefined]], [], [],
  ]);
  assert.equal(data.rows.length, 2);
  assert.deepEqual(data.oneOff.map(({ task }) => task.id), ['without deadline', 'one-off']);
  assert.deepEqual(data.later.map(({ id }) => id), ['next week']);
});

test('A late photo for a previous week stays accessible from Today until reviewed', () => {
  const overdue = routine('last week', 22, '08:00');
  const pending = { ...overdue, status: 'done', completedAt: local(26), photoReviewStatus: 'pending' };
  const approved = { ...pending, photoReviewStatus: 'approved' };
  const current = routine('today', 26, '08:00', { status: 'done', completedAt: local(26), photoReviewStatus: 'pending' });
  assert.deepEqual(todayTasks([overdue], now).overdue, [overdue]);
  const today = todayTasks([pending, current], now);
  assert.deepEqual(today.awaitingReview, [pending]);
  assert.deepEqual(today.regular[0], [current]);
  assert.deepEqual(today.overdue, []);
  assert.equal(today.done, 1);
  assert.deepEqual(todayTasks([approved], now).awaitingReview, []);
});

test('Week uses Moscow midnight through a DST change abroad and omits percentages on empty data', () => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  try {
    const spring = Date.parse('2026-03-29T17:00:00+02:00');
    const result = weekTasks([task('sunday', '2026-03-29T20:59:00Z'), task('monday', '2026-03-29T21:00:00Z')], [], spring);
    assert.equal(result.todayIndex, 6);
    assert.equal(result.days[0].toISOString(), '2026-03-22T21:00:00.000Z');
    assert.deepEqual(result.oneOff.map(({ task }) => task.id), ['sunday']);
    assert.deepEqual(result.later.map(({ id }) => id), ['monday']);
    assert.equal(result.onTimePercent, null);
  } finally {
    process.env.TZ = previousZone;
  }
});
