export const IDLE_BEFORE_RELOAD_MS = 5 * 60_000;
const RETRY_RELOAD_MS = 60_000;

type UpdateStatus = { pending: boolean; busy: boolean };

type UpdateActions = {
  now: () => number;
  isForeground: () => boolean;
  canReload: () => boolean;
  getStatus: () => UpdateStatus;
  check: () => Promise<{ isAvailable: boolean; isRollBackToEmbedded?: boolean }>;
  download: () => Promise<{ isNew: boolean; isRollBackToEmbedded?: boolean }>;
  reload: () => Promise<void>;
  onError: (step: 'check' | 'reload', error: unknown) => void;
};

export const createAutoAppUpdate = (actions: UpdateActions) => {
  let lastActivityAt = actions.now();
  let disposed = false;
  let checking = false;
  let downloaded = false;
  let reloading = false;
  let retryReloadAt = 0;

  const applyIfIdle = async () => {
    const { pending, busy } = actions.getStatus();
    if (disposed || checking || reloading || busy || !(pending || downloaded)) return;
    if (!actions.isForeground() || !actions.canReload()) return;
    const now = actions.now();
    if (now - lastActivityAt < IDLE_BEFORE_RELOAD_MS || now < retryReloadAt) return;

    reloading = true;
    try {
      await actions.reload();
    } catch (error) {
      retryReloadAt = actions.now() + RETRY_RELOAD_MS;
      reloading = false;
      actions.onError('reload', error);
    }
  };

  const check = async () => {
    const { pending, busy } = actions.getStatus();
    if (disposed || checking || reloading || busy || !actions.isForeground()) return;
    if (pending || downloaded) {
      await applyIfIdle();
      return;
    }

    checking = true;
    try {
      const result = await actions.check();
      if (disposed || !actions.isForeground() || actions.getStatus().pending) return;
      if (result.isAvailable || result.isRollBackToEmbedded) {
        const update = await actions.download();
        downloaded = update.isNew || Boolean(update.isRollBackToEmbedded);
      }
    } catch (error) {
      actions.onError('check', error);
    } finally {
      checking = false;
      await applyIfIdle();
    }
  };

  return {
    check,
    applyIfIdle,
    markActivity: () => { lastActivityAt = actions.now(); },
    dispose: () => { disposed = true; },
  };
};
