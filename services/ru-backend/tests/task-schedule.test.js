const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { signSessionToken } = require('../dist/auth/auth');
const { personalDb } = require('../dist/db/personalDb');
const { projectTaskSchedule } = require('../dist/domain/taskSchedule');
const { registerTaskRoutes } = require('../dist/routes/taskRoutes');
const { createTaskSchema } = require('../dist/http/validation');
const { createManagedTask } = require('../dist/services/taskService');

test('Schedule follows Moscow weekdays and skips elapsed dates', () => {
  const [first, second] = projectTaskSchedule([{
    id: 'series', title: 'Opening', repeat: 'weekdays', weekdays: [1, 4],
    utcOffsetMinutes: 180, nextDeadlineAt: '2026-11-22T22:00:00Z',
  }], Date.parse('2026-11-26T00:00:00Z'));
  assert.deepEqual([first.deadlineAt, second.deadlineAt], ['2026-11-29T22:00:00.000Z', '2026-12-02T22:00:00.000Z']);
});

test('Task routes with a real database', async (t) => {
  const db = new PGlite();
  const originalQuery = personalDb.query;
  personalDb.query = db.query.bind(db);
  t.after(async () => {
    personalDb.query = originalQuery;
    await db.close();
  });

  for (const migration of ['001_personal_schema.sql', '004_worker_checkin_events.sql', '005_fob_qr_checkin.sql',
    '007_task_photo_review.sql', '008_task_deadline_reminders.sql', '013_task_groups.sql', '014_task_series.sql', '015_task_instruction_photos.sql',
    '016_task_series_weekday_repeats.sql', '017_task_series_weekday_sets.sql']) {
    await db.exec(readFileSync(join(__dirname, '..', 'migrations', migration), 'utf8'));
  }
  await db.exec(`
    INSERT INTO users (id, username, first_name, last_name, role, password_hash, shop_id)
      VALUES ('tablet-a','tablet-a','Tablet','A','store_tablet','unused','shop-a'),
             ('tablet-b','tablet-b','Tablet','B','store_tablet','unused','shop-b'),
             ('tablet-c','tablet-c','Tablet','C','store_tablet','unused','shop-c');
    INSERT INTO task_series (id,title,assignee_ids,created_by_id,created_by_display_name,repeat,next_deadline_at,active) VALUES
      ('shared','Shared duty',ARRAY['tablet-a','tablet-b'],'manager','Manager','daily',NOW()+INTERVAL '1 day',TRUE),
      ('other','Other store',ARRAY['tablet-b'],'manager','Manager','daily',NOW()+INTERVAL '1 day',TRUE),
      ('stopped','Old duty',ARRAY['tablet-a'],'manager','Manager','daily',NOW()+INTERVAL '1 day',FALSE);
  `);
  const app = express();
  app.use(express.json());
  registerTaskRoutes(app);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = signSessionToken({ id: 'tablet-a', username: 'tablet-a', firstName: 'Tablet', lastName: 'A', fullName: 'Tablet A', role: 'store_tablet', shopId: 'shop-a', shopName: null });
  const manager = { id: 'u_manager_01', username: 'manager', firstName: 'Main', lastName: 'Manager', fullName: 'Main Manager', role: 'manager', shopId: null, shopName: null };
  await t.test('The schedule returns only future slots for the signed-in tablet and active series', async () => {
    const url = `${base}/api/task-schedule?assigneeId=tablet-b`;
    assert.equal((await fetch(url)).status, 401);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    const { occurrences } = await response.json();
    assert.ok(occurrences.length >= 7);
    assert.deepEqual([...new Set(occurrences.map(({ seriesId }) => seriesId))], ['shared']);
    assert.ok(occurrences.every(({ deadlineAt }) => Date.parse(deadlineAt) > Date.now()));
    assert.deepEqual(Object.keys(occurrences[0]).sort(), ['deadlineAt', 'seriesId', 'title']);
  });

  await t.test('Weekday repeats use the Moscow calendar, translating the selection from older clients', async () => {
    const deadlineAt = '2026-12-06T21:15:00.000Z'; // Monday 00:15 MSK, Sunday UTC
    for (const schedule of [
      { repeatWeekdays: [1, 3] }, // Monday and Wednesday in Moscow
      { repeatWeekdays: [0, 2], repeatUtcOffsetMinutes: 0 }, // Sunday and Tuesday in London
    ]) {
      const [task] = await createManagedTask(manager, createTaskSchema.parse({
        title: 'Opening', assigneeId: 'tablet-a', deadlineAt, repeat: 'weekdays', ...schedule,
      }));
      const { rows } = await db.query('SELECT weekdays, utc_offset_minutes, next_deadline_at FROM task_series WHERE id = $1', [task.seriesId]);
      assert.equal(task.deadlineAt, deadlineAt);
      assert.deepEqual(rows[0].weekdays, [1, 3]);
      assert.equal(rows[0].utc_offset_minutes, 180);
      assert.equal(rows[0].next_deadline_at.toISOString(), '2026-12-08T21:15:00.000Z'); // Wednesday 00:15 MSK
    }
  });

  await t.test('A manager can edit open stores in an assigned group without rewriting completed tasks or future repeats', async () => {
    const managerToken = signSessionToken(manager);
    const patch = (id, body, auth = managerToken) => fetch(`${base}/api/tasks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
      body: JSON.stringify(body),
    });
    const previousDeadline = '2099-12-04T15:12:34.000Z';
    const newDeadline = '2099-12-04T16:00:00.000Z'; // 19:00 Moscow time
    const [anchor, second, completed] = await createManagedTask(manager, createTaskSchema.parse({
      title: 'Closing', assigneeIds: ['tablet-a', 'tablet-b', 'tablet-c'],
      deadlineAt: previousDeadline, requiresPhotoConfirmation: true, repeat: 'daily',
    }));
    const [unrelated] = await createManagedTask(manager, createTaskSchema.parse({
      title: 'Other', assigneeId: 'tablet-a', deadlineAt: previousDeadline,
    }));
    const [closed] = await createManagedTask(manager, createTaskSchema.parse({ title: 'Closed', assigneeId: 'tablet-a' }));
    await db.query("UPDATE tasks SET status='done', completed_at=NOW() WHERE id IN ($1,$2)", [completed.id, closed.id]);
    await db.query('UPDATE tasks SET reminder_hour_before_sent_at=NOW(), reminder_deadline_sent_at=NOW() WHERE group_id=$1', [anchor.groupId]);
    const beforeSeries = (await db.query('SELECT title, next_deadline_at FROM task_series WHERE id=$1', [anchor.seriesId])).rows;

    assert.equal((await patch(anchor.id, { deadlineAt: newDeadline }, '')).status, 401);
    assert.equal((await patch(anchor.id, { deadlineAt: newDeadline }, token)).status, 403);
    assert.equal((await patch(anchor.id, { deadlineAt: '2099-12-04T19:00' })).status, 400);
    assert.equal((await patch(anchor.id, { title: 'Closing', status: 'done' })).status, 400);
    assert.equal((await patch(anchor.id, { deadlineAt: null })).status, 409);
    assert.equal((await patch(closed.id, { title: 'Still closed' })).status, 409);

    const rename = await patch(anchor.id, { title: 'Closing checklist' });
    assert.equal(rename.status, 200);
    const renamed = (await rename.json()).tasks;
    assert.equal(renamed.length, 2);
    assert.ok(renamed.every((task) => task.deadlineAt === previousDeadline && task.title === 'Closing checklist'));
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM tasks WHERE group_id=$1 AND reminder_deadline_sent_at IS NOT NULL', [anchor.groupId])).rows[0].count, 3);

    const move = await patch(anchor.id, { deadlineAt: newDeadline });
    assert.equal(move.status, 200);
    const { tasks } = await move.json();
    assert.deepEqual(new Set(tasks.map((task) => task.id)), new Set([anchor.id, second.id]));
    assert.ok(tasks.every((task) => task.deadlineAt === newDeadline && task.requiresPhotoConfirmation && task.seriesId === anchor.seriesId && task.status === 'open'));
    const readBack = await fetch(`${base}/api/tasks`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(readBack.status, 200);
    assert.equal((await readBack.json()).tasks.find((task) => task.id === anchor.id).deadlineAt, newDeadline);
    const rows = (await db.query('SELECT id, title, deadline_at, reminder_hour_before_sent_at, reminder_deadline_sent_at FROM tasks WHERE group_id=$1 OR id=$2', [anchor.groupId, unrelated.id])).rows;
    const byId = new Map(rows.map((row) => [row.id, row]));
    assert.equal(byId.get(anchor.id).reminder_hour_before_sent_at, null);
    assert.equal(byId.get(second.id).reminder_deadline_sent_at, null);
    assert.equal(byId.get(completed.id).title, 'Closing');
    assert.equal(byId.get(completed.id).deadline_at.toISOString(), previousDeadline);
    assert.equal(byId.get(unrelated.id).deadline_at.toISOString(), previousDeadline);
    assert.deepEqual((await db.query('SELECT title, next_deadline_at FROM task_series WHERE id=$1', [anchor.seriesId])).rows, beforeSeries);

    const clear = await patch(unrelated.id, { deadlineAt: null });
    assert.equal(clear.status, 200);
    assert.equal((await clear.json()).tasks[0].deadlineAt, null);
  });
});
