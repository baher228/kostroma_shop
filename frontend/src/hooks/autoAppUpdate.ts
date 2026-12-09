export const IDLE_BEFORE_RELOAD_MS = 30_000;
const RETRY_RELOAD_MS = 60_000;

export type AppUpdatePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'current'
  | 'ready'
  | 'applying'
  | 'check-error'
  | 'download-error'
  | 'apply-error';

type UpdateStatus = { pending: boolean; busy: boolean };

type UpdateActions = {
  now: () => number;
  isForeground: () => boolean;
  canReload: () => boolean;
  getStatus: () => UpdateStatus;
  check: () => Promise<{ isAvailable: boolean; isRollBackToEmbedded?: boolean }>;
  download: () => Promise<{ isNew: boolean; isRollBackToEmbedded?: boolean }>;
  reload: () => Promise<boolean | void>;
  onPhase: (phase: AppUpdatePhase) => void;
  onError: (step: 'check' | 'download' | 'reload', error: unknown) => void;
};

export const createAutoAppUpdate = (actions: UpdateActions) => {
  let lastActivityAt = actions.now();
  let disposed = false;
  let checking = false;
  let downloaded = false;
  let reloading = false;
  let retryReloadAt = 0;

  const report = (phase: AppUpdatePhase) => {
    if (!disposed) actions.onPhase(phase);
  };

  const reload = async (automatic: boolean) => {
    const { pending, busy } = actions.getStatus();
    if (disposed || checking || reloading || busy || !(pending || downloaded)) return false;
    if (!actions.isForeground() || !actions.canReload()) return false;
    if (automatic) {
      const now = actions.now();
      if (now - lastActivityAt < IDLE_BEFORE_RELOAD_MS || now < retryReloadAt) return false;
    }

    reloading = true;
    report('applying');
    try {
      if (await actions.reload() === false) {
        reloading = false;
        retryReloadAt = actions.now() + RETRY_RELOAD_MS;
        report('ready');
        return false;
      }
      return true;
    } catch (error) {
      retryReloadAt = actions.now() + RETRY_RELOAD_MS;
      reloading = false;
      report('apply-error');
      actions.onError('reload', error);
      return false;
    }
  };

  const prepareUpdate = async () => {
    const { pending, busy } = actions.getStatus();
    if (disposed || checking || reloading || busy || !actions.isForeground()) return 'busy';
    if (pending || downloaded) return 'ready';

    checking = true;
    let step: 'check' | 'download' = 'check';
    report('checking');
    try {
      const result = await actions.check();
      if (disposed) return 'busy';
      if (!actions.getStatus().pending && (result.isAvailable || result.isRollBackToEmbedded)) {
        if (!actions.isForeground()) {
          report('idle');
          return 'busy';
        }
        step = 'download';
        report('downloading');
        const update = await actions.download();
        downloaded = update.isNew || Boolean(update.isRollBackToEmbedded);
      }
      const phase = downloaded || actions.getStatus().pending ? 'ready' : 'current';
      report(phase);
      return phase;
    } catch (error) {
      report(step === 'check' ? 'check-error' : 'download-error');
      actions.onError(step, error);
      return 'failed';
    } finally {
      checking = false;
    }
  };

  const check = async (automatic = true) => {
    const alreadyDownloaded = downloaded || actions.getStatus().pending;
    if (await prepareUpdate() === 'ready') {
      // Checking for a new update doesn't interrupt work started during the download.
      await reload(automatic || !alreadyDownloaded);
    }
  };

  return {
    check,
    applyIfIdle: () => reload(true),
    markActivity: () => { lastActivityAt = actions.now(); },
    dispose: () => { disposed = true; },
  };
};
