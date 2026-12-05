import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { AppState, Keyboard, Platform } from 'react-native';
import * as Updates from 'expo-updates';
import { createAutoAppUpdate } from './autoAppUpdate';

const CHECK_INTERVAL_MS = 5 * 60_000;
const IDLE_CHECK_INTERVAL_MS = 30_000;

type UpdateController = ReturnType<typeof createAutoAppUpdate>;
export const AutoAppUpdateContext = createContext<{
  blockReload: (markReleaseAsActivity: boolean) => () => void;
  prepareUpdate: UpdateController['prepareUpdate'];
  applyManually: UpdateController['applyManually'];
} | null>(null);

const tabletRestart = Platform.OS === 'android'
  ? requireOptionalNativeModule<{ restart: () => Promise<boolean> }>('TabletRestart')
  : null;

// Native dialogs and drafts can remain open even with the keyboard hidden.
export const useBlockAutoAppUpdate = (blocked: boolean, { markReleaseAsActivity = true } = {}) => {
  const block = useContext(AutoAppUpdateContext)?.blockReload;
  useLayoutEffect(() => {
    if (blocked) return block?.(markReleaseAsActivity);
  }, [blocked, block, markReleaseAsActivity]);
};

export const useAutoAppUpdate = () => {
  const { isUpdatePending, isStartupProcedureRunning, isChecking, isDownloading, isRestarting } = Updates.useUpdates();
  const busy = isStartupProcedureRunning || isChecking || isDownloading || isRestarting;
  const status = useRef({ pending: isUpdatePending, busy });
  const updater = useRef<UpdateController | null>(null);
  const blockers = useRef(0);

  useLayoutEffect(() => {
    status.current = { pending: isUpdatePending, busy };
    if (isUpdatePending && !busy) void updater.current?.applyIfIdle();
  }, [isUpdatePending, busy]);

  useEffect(() => {
    if (Platform.OS === 'web' || !Updates.isEnabled || __DEV__) return;
    let obscured = false;
    const controller = createAutoAppUpdate({
      now: Date.now,
      isForeground: () => AppState.currentState === 'active',
      canReload: () => !obscured && blockers.current === 0 && !Keyboard.isVisible(),
      getStatus: () => status.current,
      check: Updates.checkForUpdateAsync,
      download: Updates.fetchUpdateAsync,
      // An Android process restart lets Expo select the downloaded update on a clean launch.
      reload: () => tabletRestart ? tabletRestart.restart() : Updates.reloadAsync(),
      onError: (step, error) => console.warn(
        step === 'check' ? 'Failed to check for app update' : 'Failed to apply app update', error,
      ),
    });
    updater.current = controller;
    const onForeground = () => {
      controller.markActivity();
      void controller.check();
    };
    void controller.check();
    const checkTimer = setInterval(() => void controller.check(), CHECK_INTERVAL_MS);
    const idleTimer = setInterval(() => void controller.applyIfIdle(), IDLE_CHECK_INTERVAL_MS);
    const stateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') onForeground();
    });
    const blurSubscription = AppState.addEventListener('blur', () => { obscured = true; });
    const focusSubscription = AppState.addEventListener('focus', () => {
      if (obscured) controller.markActivity();
      obscured = false;
    });
    return () => {
      controller.dispose();
      updater.current = null;
      clearInterval(checkTimer);
      clearInterval(idleTimer);
      stateSubscription.remove();
      blurSubscription.remove();
      focusSubscription.remove();
    };
  }, []);

  const markActivity = useCallback(() => updater.current?.markActivity(), []);
  const blockReload = useCallback((markReleaseAsActivity: boolean) => {
    blockers.current += 1;
    return () => {
      blockers.current -= 1;
      if (markReleaseAsActivity) updater.current?.markActivity();
    };
  }, []);
  const prepareUpdate = useCallback(async () => updater.current?.prepareUpdate() ?? 'busy', []);
  const applyManually = useCallback(async () => updater.current?.applyManually() ?? false, []);
  return { markActivity, blockReload, prepareUpdate, applyManually };
};
