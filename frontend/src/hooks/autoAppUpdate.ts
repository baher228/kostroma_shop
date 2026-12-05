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
  reload: () => Promise<boolean | void>;
  onError: (step: 'check' | 'reload', error: unknown) => void;
};

export const createAutoAppUpdate = (actions: UpdateActions) => {
  let lastActivityAt = actions.now();
  let disposed = false;
  let checking = false;
  let downloaded = false;
  let reloading = false;
  let retryReloadAt = 0;

  const reload = async (automatic: boolean) => {
    const { pending, busy } = actions.getStatus();
    if (disposed || checking || reloading || busy || !(pending || downloaded)) return false;
    if (!actions.isForeground() || !actions.canReload()) return false;
    if (automatic) {
      const now = actions.now();
      if (now - lastActivityAt < IDLE_BEFORE_RELOAD_MS || now < retryReloadAt) return false;
    }

    reloading = true;
    try {
      if (await actions.reload() === false) {
        reloading = false;
        return false;
      }
      return true;
    } catch (error) {
      retryReloadAt = actions.now() + RETRY_RELOAD_MS;
      reloading = false;
      throw error;
    }
  };

  const applyIfIdle = async () => {
    try {
      await reload(true);
    } catch (error) {
      actions.onError('reload', error);
    }
  };

  const prepareUpdate = async () => {
    const { pending, busy } = actions.getStatus();
    if (disposed || checking || reloading || busy || !actions.isForeground()) return 'busy';
    if (pending || downloaded) return 'ready';

    checking = true;
    try {
      const result = await actions.check();
      if (disposed || !actions.isForeground()) return 'busy';
      if (actions.getStatus().pending) return 'ready';
      if (result.isAvailable || result.isRollBackToEmbedded) {
        const update = await actions.download();
        downloaded = update.isNew || Boolean(update.isRollBackToEmbedded);
      }
      return downloaded || actions.getStatus().pending ? 'ready' : 'current';
    } finally {
      checking = false;
    }
  };

  const check = async () => {
    try {
      await prepareUpdate();
    } catch (error) {
      actions.onError('check', error);
    }
    await applyIfIdle();
  };

  return {
    check,
    prepareUpdate,
    applyManually: () => reload(false),
    applyIfIdle,
    markActivity: () => { lastActivityAt = actions.now(); },
    dispose: () => { disposed = true; },
  };
};
