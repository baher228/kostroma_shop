import { useContext } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppUpdateStatusContext, AutoAppUpdateContext } from '../hooks/useAutoAppUpdate';
import { homeTheme as t } from './home/theme';

const messages = {
  checking: 'Проверяем обновления…',
  downloading: 'Скачиваем обновление…',
  ready: 'Обновление скачано. Новая версия откроется автоматически, когда планшет освободится.',
  applying: 'Открываем новую версию…',
  'check-error': 'Не удалось проверить обновления.',
  'download-error': 'Не удалось скачать обновление.',
  'apply-error': 'Не удалось открыть новую версию.',
};

export const AppUpdateStatus = () => {
  const { phase, progress } = useContext(AppUpdateStatusContext);
  const actions = useContext(AutoAppUpdateContext);
  if (phase === 'idle' || phase === 'current') return null;

  const percent = phase === 'downloading' && progress != null && Number.isFinite(progress)
    ? Math.floor(Math.max(0, Math.min(1, progress)) * 100)
    : null;
  const failed = phase === 'check-error' || phase === 'download-error' || phase === 'apply-error';
  const showSpinner = phase === 'checking' || phase === 'applying' || (phase === 'downloading' && percent === null);

  return (
    <View style={[styles.status, failed && styles.error]}>
      <View style={styles.row}>
        {showSpinner && <ActivityIndicator size="small" color={t.accent} />}
        <Text accessibilityLiveRegion="polite" style={[styles.message, failed && styles.errorText]}>
          {messages[phase]}
        </Text>
        {percent !== null && <Text style={styles.percent} accessible={false}>{percent}%</Text>}
        {failed && (
          <Pressable accessibilityRole="button" onPress={actions?.checkManually} style={styles.retry}>
            <Text style={styles.retryText}>Повторить</Text>
          </Pressable>
        )}
      </View>
      {percent !== null && (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel="Загрузка обновления"
          accessibilityValue={{ min: 0, max: 100, now: percent }}
          style={styles.track}
        >
          <View style={[styles.fill, { width: `${percent}%` }]} />
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  status: { backgroundColor: t.accentSoft, paddingHorizontal: 16, paddingVertical: 8, gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  message: { flex: 1, color: t.accent, fontSize: 15, fontWeight: '600' },
  percent: { color: t.accent, fontSize: 15, fontVariant: ['tabular-nums'] },
  track: { height: 5, borderRadius: 3, overflow: 'hidden', backgroundColor: '#cbd9cc' },
  fill: { height: '100%', backgroundColor: t.accent },
  error: { backgroundColor: t.badgeBg },
  errorText: { color: t.danger },
  retry: { justifyContent: 'center', minHeight: 40, paddingHorizontal: 8 },
  retryText: { color: t.danger, fontSize: 15, fontWeight: '700' },
});
