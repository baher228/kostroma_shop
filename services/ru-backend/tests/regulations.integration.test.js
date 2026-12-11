const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { createQcTestDatabase } = require('./quality-control.db-helper');
const { createRussiaApp } = require('../dist/app/russiaApp');
const { personalDb } = require('../dist/db/personalDb');
const { findUserById } = require('../dist/repositories/userRepository');
const { signSessionToken } = require('../dist/auth/auth');

test('seller regulations are seeded, editable by managers and readable by tablets', async (t) => {
  const { db } = await createQcTestDatabase();
  t.after(() => db.close());
  t.mock.method(personalDb, 'query', db.query);
  const tabletId = 'regulations_test_tablet';
  await db.query(
    `INSERT INTO users (id, username, first_name, last_name, role, password_hash, shop_id)
     VALUES ($1, $1, 'Test', 'Tablet', 'store_tablet', 'unused', 'shop_main') ON CONFLICT DO NOTHING`,
    [tabletId],
  );

  const manager = signSessionToken(await findUserById('u_manager_01'));
  const tablet = signSessionToken(await findUserById(tabletId));
  const server = createRussiaApp().listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/regulations`;
  const send = (method, token, path = '', input) => fetch(url + path, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(input && { 'Content-Type': 'application/json' }),
    },
    body: input && JSON.stringify(input),
  });
  assert.equal((await send('GET')).status, 401);
  const list = async () => {
    const response = await send('GET', tablet);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).regulations;
  };
  const seed = await list();
  assert.equal(seed.length, 34);
  assert.equal(new Set(seed.map(({ section }) => section)).size, 6);
  assert.equal(seed.filter(({ important }) => important).length, 4);
  assert.equal(seed.find(({ title }) => title === 'Уборка по графику').body.split('\n').filter((line) => line.startsWith('•')).length, 15);

  const input = { section: 'Новый раздел', title: 'Проверить закрытие', body: 'Строка 1\nСтрока 2', important: true };
  assert.equal((await send('POST', tablet, '', input)).status, 403);
  assert.equal((await send('POST', manager, '', { ...input, title: '  ' })).status, 400);

  const response = await send('POST', manager, '', input);
  assert.equal(response.status, 201);
  const { regulation: created } = await response.json();
  assert.deepEqual((await list()).at(-1), { ...input, id: created.id, revision: 1 });
  const path = `/${created.id}`;
  const edit = { ...input, title: 'Проверить закрытие смены', revision: created.revision };
  assert.equal((await send('PUT', tablet, path, edit)).status, 403);
  assert.equal((await send('DELETE', tablet, `${path}?revision=1`)).status, 403);

  const updates = await Promise.all([send('PUT', manager, path, edit), send('PUT', manager, path, edit)]);
  assert.deepEqual(updates.map(({ status }) => status).sort(), [200, 409]);
  const { regulation: updated } = await updates.find(({ ok }) => ok).json();
  assert.deepEqual((await list()).at(-1), { ...edit, id: created.id, revision: 2 });

  assert.equal((await send('DELETE', manager, `${path}?revision=1`)).status, 409);
  assert.equal((await send('DELETE', manager, `${path}?revision=${updated.revision}`)).status, 204);
  assert.deepEqual(await list(), seed);
});
