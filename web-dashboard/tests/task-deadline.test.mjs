import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { alignTaskDeadlineToWeekdays, formatTaskDateTime, resolveTaskDeadlineAtSubmission, taskWeekdaysInMoscow } from '../../shared/task-deadline.ts';
import { taskTimeParts } from '../../shared/task-timeline.ts';

test('a «Сейчас» deadline uses the submission time, not the selection time', () => {
  const submittedAt = new Date('2026-11-18T17:49:30.000Z');
  const selectedEarlier = '2026-11-18T17:40:00.000Z';

  assert.equal(
    resolveTaskDeadlineAtSubmission(true, selectedEarlier, submittedAt),
    submittedAt.toISOString(),
  );
});

test('scheduled and unset deadlines keep their existing meanings', () => {
  const submittedAt = new Date('2026-11-18T17:49:30.000Z');
  const selectedDeadline = '2026-11-19T09:00:00.000Z';

  assert.equal(
    resolveTaskDeadlineAtSubmission(false, selectedDeadline, submittedAt),
    selectedDeadline,
  );
  assert.equal(resolveTaskDeadlineAtSubmission(false, null, submittedAt), null);
  assert.equal(resolveTaskDeadlineAtSubmission(false, 'invalid', submittedAt), null);
});

test('task input and existing deadlines use MSK regardless of the browser time zone', (t) => {
  const original = process.env.TZ;
  t.after(() => { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; });
  const beforeMidnight = Date.parse('2026-12-04T20:55:00Z');
  for (const zone of ['Europe/London', 'Asia/Dubai', 'America/Los_Angeles', 'Europe/Moscow']) {
    process.env.TZ = zone;
    const deadline = resolveTaskDeadlineAtSubmission(false, '2026-12-05T00:10');
    assert.equal(deadline, '2026-12-04T21:10:00.000Z', zone);
    assert.deepEqual(taskTimeParts(deadline, beforeMidnight), { time: '00:10', day: 'завтра' }, zone);
    assert.deepEqual(taskTimeParts(deadline, beforeMidnight + 5 * 60_000), { time: '00:10', day: 'сегодня' }, zone);
    assert.match(formatTaskDateTime(deadline), /05\.12\.2026.*00:10/);
    assert.equal(alignTaskDeadlineToWeekdays('2026-11-01T18:00', [6], beforeMidnight), '2026-12-05T18:00', zone);
    assert.equal(alignTaskDeadlineToWeekdays('2026-12-04T23:30', [5], beforeMidnight), '2026-12-11T23:30', zone);
  }
  assert.equal(resolveTaskDeadlineAtSubmission(false, '2026-02-30T09:00'), null);
});

test('older series retain their exact next deadline and show the corresponding Moscow weekdays', () => {
  const reference = '2026-12-04T23:00:00Z'; // Friday in London, Saturday in Moscow
  assert.deepEqual(taskWeekdaysInMoscow([1, 5], reference, 0), [2, 6]);
  assert.deepEqual(taskWeekdaysInMoscow([1, 5], reference, 180), [1, 5]);
  assert.deepEqual(taskWeekdaysInMoscow([1, 5], '2026-12-04T19:00:00Z', 480), [0, 4]);
});

test('dashboard and tablet resolve the deadline when creating the task', async () => {
  const dashboard = await readFile(new URL('../src/panels/tasks/TasksPanel.tsx', import.meta.url), 'utf8');
  const tablet = await readFile(new URL('../../frontend/src/components/TasksPanel.tsx', import.meta.url), 'utf8');

  assert.match(dashboard, /resolveTaskDeadlineAtSubmission\(deadlineNow, scheduledDeadlineAt\)/);
  assert.match(tablet, /resolveTaskDeadlineAtSubmission\(\s*deadlineNow,\s*deadlineDate \?/);
});
