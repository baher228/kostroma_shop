import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createTaskPushRegistration } from '../frontend/src/hooks/taskPushRegistration.ts';
import { confirmedDeadlineReminders } from '../frontend/src/hooks/taskDeadlineReminderState.ts';
import { createTaskChimeGate, taskIdsForPollChime } from '../frontend/src/hooks/taskNotificationSound.ts';

const require = createRequire(import.meta.url);
const configureApp = require('../app.config.js');
const baseConfig = require('../app.json').expo;
const buildProfiles = require('../eas.json').build;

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

test('logout removes known tokens without waiting for a stalled Expo lookup', { timeout: 1000 }, async () => {
  const acquired = deferred();
  const fetching = deferred();
  const saved = [];
  const removed = [];
  const registration = createTaskPushRegistration({
    getExpoToken: async (nativeToken) => {
      if (!nativeToken) return 'ExpoPushToken[first]';
      fetching.resolve();
      return acquired.promise;
    },
    save: async (token) => { saved.push(token); },
    remove: async (token) => { removed.push(token); },
  });
  await registration.register();
  const registering = registration.register({ type: 'android', data: 'rotated' });
  await fetching.promise;
  await registration.unregister();
  assert.deepEqual(removed, ['ExpoPushToken[first]']);
  acquired.resolve('ExpoPushToken[late]');
  await registering;
  assert.deepEqual(saved, ['ExpoPushToken[first]']);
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
  const { announce } = createTaskChimeGate(() => foreground, () => { chimes++; });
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

test('wake-up polling does not re-chime background assignments when Android handles push', () => {
  let foreground = false;
  let chimes = 0;
  const { announce, recordDelivered } = createTaskChimeGate(() => foreground, () => { chimes++; });
  recordDelivered(['delivered-asleep']);
  foreground = true;
  const openedAt = Date.parse('2026-12-03T16:00:00Z');
  const asleep = { id: 'presented-by-android', createdAt: '2026-12-03T15:59:00Z' };
  const awake = { id: 'new-foreground-task', createdAt: '2026-12-03T16:01:00Z' };
  announce(taskIdsForPollChime([asleep], true, openedAt));
  announce(['delivered-asleep']);
  assert.equal(chimes, 0);
  announce(taskIdsForPollChime([asleep, awake], true, openedAt));
  assert.equal(chimes, 1);
  announce([awake.id]);
  assert.equal(chimes, 1);
  announce(taskIdsForPollChime([asleep], false, openedAt));
  assert.equal(chimes, 2);
});

test('preview/production Firebase package matches while local-apk omits incompatible Firebase', () => {
  const previous = { ...process.env };
  try {
    const firebasePackages = require('../google-services.json').client
      .map(client => client.client_info.android_client_info.package_name);
    for (const profile of ['preview', 'production', 'local-apk']) {
      process.env = { ...previous, EXPO_LOCAL_APK: '0', ...buildProfiles[profile].env };
      const config = configureApp({ config: baseConfig });
      if (profile === 'local-apk') {
        assert.equal(config.android.package, 'com.gringobochka.analitika.local');
        assert.equal(config.android.googleServicesFile, undefined);
        assert.equal(config.updates.enabled, false);
      } else {
        assert.ok(firebasePackages.includes(config.android.package));
        assert.equal(config.android.googleServicesFile, './google-services.json');
      }
      assert.ok(config.android.permissions.includes('POST_NOTIFICATIONS'));
      assert.ok(config.android.permissions.includes('SCHEDULE_EXACT_ALARM'));
      assert.ok(config.android.permissions.includes('USE_EXACT_ALARM'));
    }
    assert.equal(baseConfig.android.package, 'com.gringobochka.analitika');
    assert.equal(baseConfig.android.googleServicesFile, './google-services.json');
  } finally {
    process.env = previous;
  }
});
