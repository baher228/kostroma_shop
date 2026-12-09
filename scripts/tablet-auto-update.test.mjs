import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutoAppUpdate, IDLE_BEFORE_RELOAD_MS } from '../frontend/src/hooks/autoAppUpdate.ts';

const setup = (overrides = {}) => {
  const calls = [];
  const phases = [];
  const state = { now: 0, foreground: true, canReload: true, pending: false, busy: false };
  const actions = {
    now: () => state.now,
    isForeground: () => state.foreground,
    canReload: () => state.canReload,
    getStatus: () => state,
    check: async () => { calls.push('check'); return { isAvailable: true }; },
    download: async () => { calls.push('download'); return { isNew: true }; },
    reload: async () => { calls.push('reload'); },
    onPhase: (phase) => { phases.push(phase); },
    onError: (step) => { calls.push(step + ' error'); },
    ...overrides,
  };
  return { updater: createAutoAppUpdate(actions), calls, phases, state, actions };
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
  await updater.check(false);
  assert.equal(attempts, 1);
  recording = false;
  await updater.applyIfIdle();
  assert.equal(attempts, 1);
  state.now += 60_000;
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
  await updater.check(false);
  state.canReload = true;
  state.foreground = false;
  await updater.check(false);
  assert.deepEqual(calls, []);
  state.foreground = true;
  await updater.check(false);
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
  await updater.check(false);
  finishReload();
  await inFlight;
  assert.equal(reloads, 1);
});

test('a manual download reports progress stages and applies without a second tap', async () => {
  let finishDownload;
  const { updater, state, calls, phases } = setup({ download: () =>
    new Promise((resolve) => { finishDownload = resolve; }),
  });
  const manualCheck = updater.check(false);
  assert.deepEqual(phases, ['checking']);
  await Promise.resolve();
  assert.deepEqual(phases, ['checking', 'downloading']);
  await updater.check();
  await updater.check(false);
  assert.deepEqual(calls, ['check']);
  finishDownload({ isNew: true });
  await manualCheck;
  assert.deepEqual(phases, ['checking', 'downloading', 'ready']);
  assert.deepEqual(calls, ['check']);
  state.now = IDLE_BEFORE_RELOAD_MS;
  await updater.applyIfIdle();
  assert.deepEqual(calls, ['check', 'reload']);
  assert.deepEqual(phases, ['checking', 'downloading', 'ready', 'applying']);
});

test('download failure becomes visible and retry can download and apply', async () => {
  const { updater, state, calls, phases, actions } = setup();
  const successfulDownload = actions.download;
  actions.download = async () => { throw new Error('network error'); };
  await updater.check();
  assert.deepEqual(phases, ['checking', 'downloading', 'download-error']);
  assert.deepEqual(calls, ['check', 'download error']);

  actions.download = successfulDownload;
  state.now = IDLE_BEFORE_RELOAD_MS;
  await updater.check();
  assert.deepEqual(phases.slice(3), ['checking', 'downloading', 'ready', 'applying']);
  assert.deepEqual(calls.slice(2), ['check', 'download', 'reload']);
});

test('check failure becomes visible and reaching the server clears it', async () => {
  const { updater, calls, phases, actions } = setup({
    check: async () => { throw new Error('offline'); },
  });
  await updater.check();
  actions.check = async () => ({ isAvailable: false });
  await updater.check(false);
  assert.deepEqual(calls, ['check error']);
  assert.deepEqual(phases, ['checking', 'check-error', 'checking', 'current']);
});

test('leaving the app during a check clears checking and waits for the foreground', async () => {
  let finishCheck;
  const { updater, state, calls, phases } = setup({
    check: () => new Promise((resolve) => { finishCheck = resolve; }),
  });
  const inFlight = updater.check();
  state.foreground = false;
  finishCheck({ isAvailable: true });
  await inFlight;
  assert.deepEqual(calls, []);
  assert.deepEqual(phases, ['checking', 'idle']);
});
