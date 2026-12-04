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

test('The schedule endpoint returns future slots only for the signed-in tablet and active series', async (t) => {
  const db = new PGlite();
  const originalQuery = personalDb.query;
  personalDb.query = db.query.bind(db);
  t.after(async () => {
    personalDb.query = originalQuery;
    await db.close();
  });

  for (const migration of ['001_personal_schema.sql', '004_worker_checkin_events.sql', '005_fob_qr_checkin.sql',
    '007_task_photo_review.sql', '013_task_groups.sql', '014_task_series.sql', '015_task_instruction_photos.sql',
    '016_task_series_weekday_repeats.sql', '017_task_series_weekday_sets.sql']) {
    await db.exec(readFileSync(join(__dirname, '..', 'migrations', migration), 'utf8'));
  }
  await db.exec(`
    INSERT INTO users (id, username, first_name, last_name, role, password_hash, shop_id)
      VALUES ('tablet-a','tablet-a','Tablet','A','store_tablet','unused','shop-a');
    INSERT INTO task_series (id,title,assignee_ids,created_by_id,created_by_display_name,repeat,next_deadline_at,active) VALUES
      ('shared','Shared duty',ARRAY['tablet-a','tablet-b'],'manager','Manager','daily',NOW()+INTERVAL '1 day',TRUE),
      ('other','Other store',ARRAY['tablet-b'],'manager','Manager','daily',NOW()+INTERVAL '1 day',TRUE),
      ('stopped','Old duty',ARRAY['tablet-a'],'manager','Manager','daily',NOW()+INTERVAL '1 day',FALSE);
  `);
  const app = express();
  registerTaskRoutes(app);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/task-schedule?assigneeId=tablet-b`;
  assert.equal((await fetch(url)).status, 401);

  const token = signSessionToken({ id: 'tablet-a', username: 'tablet-a', firstName: 'Tablet', lastName: 'A', fullName: 'Tablet A', role: 'store_tablet', shopId: 'shop-a', shopName: null });
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  const { occurrences } = await response.json();
  assert.ok(occurrences.length >= 7);
  assert.deepEqual([...new Set(occurrences.map(({ seriesId }) => seriesId))], ['shared']);
  assert.ok(occurrences.every(({ deadlineAt }) => Date.parse(deadlineAt) > Date.now()));
  assert.deepEqual(Object.keys(occurrences[0]).sort(), ['deadlineAt', 'seriesId', 'title']);

  await t.test('Weekday repeats use the Moscow calendar, translating the selection from older clients', async () => {
    const manager = { id: 'u_manager_01', fullName: 'Main Manager' };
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
});
