import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { AppState, Keyboard, Platform } from 'react-native';
import * as Updates from 'expo-updates';
import { AppUpdatePhase, createAutoAppUpdate } from './autoAppUpdate';

const CHECK_INTERVAL_MS = 5 * 60_000;
const IDLE_CHECK_INTERVAL_MS = 5_000;

type UpdateController = ReturnType<typeof createAutoAppUpdate>;
export const AutoAppUpdateContext = createContext<{
  blockReload: (markReleaseAsActivity: boolean) => () => void;
  checkManually: () => void;
} | null>(null);

export const AppUpdateStatusContext = createContext<{
  phase: AppUpdatePhase;
  progress?: number;
}>({ phase: 'idle' });

export const appUpdatesEnabled = Platform.OS !== 'web' && Updates.isEnabled && !__DEV__;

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
  const { isUpdatePending, isStartupProcedureRunning, isDownloading, downloadProgress } = Updates.useUpdates();
  const [phase, setPhase] = useState<AppUpdatePhase>('idle');
  const updater = useRef<UpdateController | null>(null);
  const blockers = useRef(0);

  useEffect(() => {
    if (!appUpdatesEnabled) return;
    let obscured = false;
    const controller = createAutoAppUpdate({
      now: Date.now,
      isForeground: () => AppState.currentState === 'active',
      canReload: () => !obscured && blockers.current === 0 && !Keyboard.isVisible(),
      // Read the native state after each awaited operation, before React commits its next render.
      getStatus: () => {
        const { isUpdatePending, isStartupProcedureRunning, isChecking, isDownloading, isRestarting } = Updates.latestContext;
        return {
          pending: isUpdatePending,
          busy: isStartupProcedureRunning || isChecking || isDownloading || isRestarting,
        };
      },
      check: Updates.checkForUpdateAsync,
      download: Updates.fetchUpdateAsync,
      // An Android process restart lets Expo select the downloaded update on a clean launch.
      reload: () => tabletRestart ? tabletRestart.restart() : Updates.reloadAsync(),
      onPhase: setPhase,
      onError: (step, error) => console.warn('App update failed', step, error),
    });
    updater.current = controller;
    const onForeground = () => {
      controller.markActivity();
      void controller.check();
    };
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

  useEffect(() => {
    if (!isStartupProcedureRunning) void updater.current?.check();
  }, [isStartupProcedureRunning]);

  const markActivity = useCallback(() => updater.current?.markActivity(), []);
  const blockReload = useCallback((markReleaseAsActivity: boolean) => {
    blockers.current += 1;
    return () => {
      blockers.current -= 1;
      if (markReleaseAsActivity) updater.current?.markActivity();
    };
  }, []);
  const checkManually = useCallback(() => { void updater.current?.check(false); }, []);
  return {
    markActivity,
    blockReload,
    checkManually,
    phase: phase === 'idle' && isUpdatePending ? 'ready' : phase,
    progress: isDownloading ? downloadProgress : undefined,
  };
};
