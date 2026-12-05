import { useContext, useState } from 'react';
import { Alert, Platform } from 'react-native';
import * as Updates from 'expo-updates';
import { AutoAppUpdateContext } from './useAutoAppUpdate';

const pad = (value: number) => String(value).padStart(2, '0');

const installedVersionLabel = () => {
  if (Platform.OS === 'web' || !Updates.isEnabled) return null;
  const createdAt = Updates.createdAt;
  if (!createdAt || Updates.isEmbeddedLaunch) return 'Версия из APK';
  return `Версия от ${pad(createdAt.getDate())}.${pad(createdAt.getMonth() + 1)} ${pad(createdAt.getHours())}:${pad(createdAt.getMinutes())}`;
};

const installedVersionDetail = () => installedVersionLabel()?.replace(/^Версия /, '') ?? null;

export const useAppUpdate = () => {
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const { isUpdateAvailable, isUpdatePending, isChecking, isDownloading, isRestarting } = Updates.useUpdates();
  const actions = useContext(AutoAppUpdateContext);

  const checkForAppUpdate = async () => {
    if (Platform.OS === 'web' || !Updates.isEnabled || __DEV__ || !actions) {
      Alert.alert('Обновления приложения', 'OTA-обновления доступны только в установленном приложении.');
      return;
    }

    if (isUpdatePending) {
      try {
        if (!await actions.applyManually()) {
          Alert.alert('Обновление готово', 'Закройте диалоги и завершите текущие действия, затем нажмите «Перезапустить».');
        }
      } catch (error) {
        Alert.alert('Не удалось перезапустить приложение', error instanceof Error ? error.message : 'Попробуйте снова.');
      }
      return;
    }

    try {
      setCheckingUpdate(true);
      const result = await actions.prepareUpdate();
      if (result === 'current') {
        Alert.alert('Обновления приложения', 'Установлена последняя версия.');
      } else if (result === 'ready') {
        Alert.alert('Обновление готово', 'Нажмите «Перезапустить», чтобы открыть новую версию приложения.');
      }
    } catch (updateError) {
      Alert.alert('Не удалось проверить обновление', updateError instanceof Error ? updateError.message : 'Server error.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  return {
    checkingUpdate: checkingUpdate || isChecking || isDownloading || isRestarting,
    checkForAppUpdate,
    versionLabel: installedVersionLabel(),
    versionDetail: installedVersionDetail(),
    updateAvailable: isUpdateAvailable || isUpdatePending,
    updateReady: isUpdatePending,
  };
};
