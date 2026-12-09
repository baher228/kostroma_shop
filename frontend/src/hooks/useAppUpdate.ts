import { useContext } from 'react';
import * as Updates from 'expo-updates';
import { appUpdatesEnabled, AppUpdateStatusContext, AutoAppUpdateContext } from './useAutoAppUpdate';

const pad = (value: number) => String(value).padStart(2, '0');

const installedVersionDetail = () => {
  if (!appUpdatesEnabled) return null;
  const createdAt = Updates.createdAt;
  if (!createdAt || Updates.isEmbeddedLaunch) return 'Из APK';
  return `От ${pad(createdAt.getDate())}.${pad(createdAt.getMonth() + 1)} ${pad(createdAt.getHours())}:${pad(createdAt.getMinutes())}`;
};

export const useAppUpdate = () => {
  const { phase } = useContext(AppUpdateStatusContext);
  const actions = useContext(AutoAppUpdateContext);

  return {
    canCheck: appUpdatesEnabled && !!actions,
    busy: phase === 'checking' || phase === 'downloading' || phase === 'applying',
    checkForAppUpdate: actions?.checkManually,
    versionDetail: installedVersionDetail(),
    isCurrent: phase === 'current',
    updateReady: phase === 'ready' || phase === 'apply-error',
  };
};
