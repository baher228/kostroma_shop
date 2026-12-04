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

test('Schedule follows weekday selection with the manager’s offset and skips elapsed dates', () => {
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

  await db.exec(`
    CREATE TABLE users (id text, username text, first_name text, last_name text, role text, password_hash text, shop_id text);
    INSERT INTO users VALUES ('tablet-a','tablet-a','Tablet','A','store_tablet','unused','shop-a');
    CREATE TABLE tasks (id text);
  `);
  for (const migration of ['014_task_series.sql', '015_task_instruction_photos.sql', '016_task_series_weekday_repeats.sql', '017_task_series_weekday_sets.sql']) {
    await db.exec(readFileSync(join(__dirname, '..', 'migrations', migration), 'utf8'));
  }
  await db.exec(`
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
});
