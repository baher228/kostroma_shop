import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutoAppUpdate, IDLE_BEFORE_RELOAD_MS } from '../frontend/src/hooks/autoAppUpdate.ts';

const setup = (overrides = {}) => {
  const calls = [];
  const state = { now: 0, foreground: true, canReload: true, pending: false, busy: false };
  const actions = {
    now: () => state.now,
    isForeground: () => state.foreground,
    canReload: () => state.canReload,
    getStatus: () => state,
    check: async () => { calls.push('check'); return { isAvailable: true }; },
    download: async () => { calls.push('download'); return { isNew: true }; },
    reload: async () => { calls.push('reload'); },
    onError: (step) => { calls.push(step + ' error'); },
    ...overrides,
  };
  return { updater: createAutoAppUpdate(actions), calls, state, actions };
};

test('an update predownloaded by Expo can apply offline without another check', async () => {
  const { updater, state, calls } = setup();
  state.pending = true;
  await updater.check();
  state.now = IDLE_BEFORE_RELOAD_MS;
  await Promise.all([updater.applyIfIdle(), updater.check(), updater.applyIfIdle()]);
  assert.deepEqual(calls, ['reload']);
});

test('an open draft prevents reload but not download; activity restarts the idle clock', async () => {
  const { updater, state, calls } = setup();
  state.canReload = false;
  await updater.check();
  state.now = IDLE_BEFORE_RELOAD_MS + 1;
  await updater.applyIfIdle();
  assert.deepEqual(calls, ['check', 'download']);
  updater.markActivity();
  state.canReload = true;
  state.now += IDLE_BEFORE_RELOAD_MS - 1;
  await updater.applyIfIdle();
  assert.deepEqual(calls, ['check', 'download']);
  state.now++;
  await updater.applyIfIdle();
  assert.deepEqual(calls, ['check', 'download', 'reload']);
});

test('background and native startup work both defer update activity', async () => {
  const { updater, state, calls } = setup();
  state.foreground = false;
  await updater.check();
  state.now = IDLE_BEFORE_RELOAD_MS;
  state.pending = true;
  await updater.applyIfIdle();
  state.foreground = true;
  state.busy = true;
  await updater.check();
  await updater.applyIfIdle();
  assert.deepEqual(calls, []);
  state.busy = false;
  updater.markActivity();
  await updater.applyIfIdle();
  assert.deepEqual(calls, []);
  state.now += IDLE_BEFORE_RELOAD_MS;
  await updater.applyIfIdle();
  assert.deepEqual(calls, ['reload']);
});

test('an in-flight check is shared and disposed work does not start a download', async () => {
  let finishCheck;
  let checks = 0;
  const { updater, calls } = setup({ check: () => {
    checks++;
    return new Promise((resolve) => { finishCheck = resolve; });
  } });
  const inFlight = updater.check();
  await updater.check();
  assert.equal(checks, 1);
  updater.dispose();
  finishCheck({ isAvailable: true });
  await inFlight;
  assert.deepEqual(calls, []);
});

test('a failed restart is retried after a delay, with no second download', async () => {
  let attempts = 0;
  const { updater, state, calls } = setup({ reload: async () => {
    if (++attempts === 1) throw new Error('transient error');
  } });
  state.pending = true;
  state.now = IDLE_BEFORE_RELOAD_MS;
  await updater.applyIfIdle();
  await updater.check();
  assert.equal(attempts, 1);
  state.now += 60_000;
  await updater.applyIfIdle();
  assert.equal(attempts, 2);
  assert.deepEqual(calls, ['reload error']);
});

test('a restart deferred by Android stays ready for the next idle check', async () => {
  let recording = true;
  let attempts = 0;
  const { updater, state, calls } = setup({ reload: async () => {
    attempts++;
    return !recording;
  } });
  state.pending = true;
  state.now = IDLE_BEFORE_RELOAD_MS;
  assert.equal(await updater.applyManually(), false);
  recording = false;
  await updater.applyIfIdle();
  await updater.applyIfIdle();
  assert.equal(attempts, 2);
  assert.deepEqual(calls, []);
});

test('a rollback directive is fetched and applied even though it is not a new bundle', async () => {
  const { updater, calls, state } = setup({
    check: async () => ({ isAvailable: false, isRollBackToEmbedded: true }),
    download: async () => ({ isNew: false, isRollBackToEmbedded: true }),
  });
  await updater.check();
  state.now = IDLE_BEFORE_RELOAD_MS;
  await updater.applyIfIdle();
  assert.deepEqual(calls, ['reload']);
});

test('a manual restart bypasses the idle timer but still respects open work and background state', async () => {
  const { updater, state, calls } = setup();
  state.pending = true;
  state.canReload = false;
  assert.equal(await updater.applyManually(), false);
  state.canReload = true;
  state.foreground = false;
  assert.equal(await updater.applyManually(), false);
  state.foreground = true;
  assert.equal(await updater.applyManually(), true);
  assert.deepEqual(calls, ['reload']);
});

test('manual and automatic paths share a single restart attempt', async () => {
  let finishReload;
  let reloads = 0;
  const { updater, state } = setup({ reload: () => {
    reloads++;
    return new Promise((resolve) => { finishReload = resolve; });
  } });
  state.pending = true;
  state.now = IDLE_BEFORE_RELOAD_MS;
  const inFlight = updater.applyIfIdle();
  assert.equal(await updater.applyManually(), false);
  assert.equal(await updater.prepareUpdate(), 'busy');
  finishReload();
  await inFlight;
  assert.equal(reloads, 1);
});

test('a manual download shares the automatic check lock and can restart from the downloaded bundle', async () => {
  let finishDownload;
  const { updater, calls } = setup({ download: () =>
    new Promise((resolve) => { finishDownload = resolve; }),
  });
  const manualCheck = updater.prepareUpdate();
  await Promise.resolve();
  await updater.check();
  assert.equal(await updater.applyManually(), false);
  finishDownload({ isNew: true });
  assert.equal(await manualCheck, 'ready');
  assert.equal(await updater.applyManually(), true);
  assert.deepEqual(calls, ['check', 'reload']);
});
