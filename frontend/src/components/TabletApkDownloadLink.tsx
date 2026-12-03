import { useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { fetchLatestTabletApkUrl } from '../api/tabletApk';

export const TabletApkDownloadLink = ({ fontSize = 16, style }: { fontSize?: number; style?: StyleProp<ViewStyle> }) => {
  const [opening, setOpening] = useState(false);

  const openDownload = async () => {
    if (opening) return;
    setOpening(true);
    try {
      await Linking.openURL(await fetchLatestTabletApkUrl());
    } catch {
      Alert.alert('Не удалось открыть скачивание APK', 'Проверьте подключение к интернету и попробуйте снова.');
    } finally {
      setOpening(false);
    }
  };

  return (
    <Pressable
      accessibilityRole="link"
      accessibilityHint="Открывает скачивание в браузере"
      accessibilityState={{ busy: opening, disabled: opening }}
      disabled={opening}
      onPress={openDownload}
      style={[styles.link, style]}
    >
      <Text style={[styles.label, { fontSize }]}>{opening ? 'Ищем актуальный APK…' : 'Скачать APK для планшета'}</Text>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  link: { minHeight: 44, justifyContent: 'center' },
  label: { color: '#2f6f4f', fontWeight: '700', textDecorationLine: 'underline' },
});
