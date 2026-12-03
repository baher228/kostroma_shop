import assert from 'node:assert/strict';
import test from 'node:test';
import { createTaskPushRegistration } from '../frontend/src/hooks/taskPushRegistration.ts';
import { confirmedDeadlineReminders } from '../frontend/src/hooks/taskDeadlineReminderState.ts';
import { createTaskChimeGate } from '../frontend/src/hooks/taskNotificationSound.ts';

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

test('a native-token rotation re-fetches Expo tokens; logout removes all registered Expo tokens', async () => {
  const saved = [];
  const removed = [];
  const tokens = ['ExpoPushToken[first]', 'ExpoPushToken[rotated]'];
  const nativeToken = { type: 'android', data: 'native-fcm-token' };
  const inputs = [];
  const registration = createTaskPushRegistration({
    getExpoToken: async (input) => { inputs.push(input); return tokens.shift(); },
    save: async (token) => { saved.push(token); },
    remove: async (token) => { removed.push(token); },
  });
  await registration.register();
  await registration.register(nativeToken);
  await registration.unregister();
  assert.deepEqual(inputs, [undefined, nativeToken]);
  assert.deepEqual(saved, ['ExpoPushToken[first]', 'ExpoPushToken[rotated]']);
  assert.deepEqual(removed, saved);
});

test('logout waits for an in-flight save, then deletes the token and blocks later registrations', async () => {
  const saving = deferred();
  const saved = deferred();
  const calls = [];
  const registration = createTaskPushRegistration({
    getExpoToken: async () => 'ExpoPushToken[first]',
    save: async () => { saved.resolve(); await saving.promise; calls.push('save'); },
    remove: async () => { calls.push('delete'); },
  });
  const registering = registration.register();
  await saved.promise;
  const unregistering = registration.unregister();
  const queued = registration.register();
  saving.resolve();
  await Promise.all([registering, unregistering, queued]);
  await registration.register();
  assert.deepEqual(calls, ['save', 'delete']);
});

test('logout during token acquisition does not register the late token', async () => {
  const acquired = deferred();
  const fetching = deferred();
  const registration = createTaskPushRegistration({
    getExpoToken: async () => { fetching.resolve(); return acquired.promise; },
    save: async () => assert.fail('must not register after logout'),
    remove: async () => assert.fail('no token was saved'),
  });
  const registering = registration.register();
  await fetching.promise;
  const unregistering = registration.unregister();
  acquired.resolve('ExpoPushToken[late]');
  await Promise.all([registering, unregistering]);
});

test('failed registration can retry and an ambiguously saved token is still removed on logout', async () => {
  let count = 0;
  const removed = [];
  const registration = createTaskPushRegistration({
    getExpoToken: async () => 'ExpoPushToken[first]',
    save: async () => { if (++count === 1) throw new Error('timeout'); },
    remove: async (token) => { removed.push(token); },
  });
  await assert.rejects(registration.register(), /timeout/);
  await registration.register();
  await registration.unregister();
  assert.equal(count, 2);
  assert.deepEqual(removed, ['ExpoPushToken[first]']);
});

test('only confirmed alarms suppress pushes, including fired alarms across restarts', () => {
  const planned = [
    { id: 'scheduled', at: 200 },
    { id: 'failed-to-schedule', at: 200 },
    { id: 'fired', at: 50 },
    { id: 'missed-while-asleep', at: 50 },
    { id: 'cancelled-in-system', at: 200 },
  ];
  const confirmed = confirmedDeadlineReminders(
    planned, ['scheduled'], ['fired', 'changed-deadline', 'completed-task', 'cancelled-in-system'], 100,
  );
  assert.deepEqual(confirmed, ['fired', 'scheduled']);
});

test('foreground chime works without system sound and rings once across polling and push delivery', () => {
  let foreground = true;
  let chimes = 0;
  const announce = createTaskChimeGate(() => foreground, () => { chimes++; });
  announce(['poll-first']);
  announce(['poll-first']);
  announce(['push-first']);
  announce(['poll-first', 'push-first']);
  assert.equal(chimes, 2);
  foreground = false;
  announce(['background-task']);
  assert.equal(chimes, 2);
  foreground = true;
  announce(['background-task']);
  assert.equal(chimes, 3);
});
