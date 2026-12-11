import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { groupRegulations, type Regulation } from '../../../shared/seller-regulations';
import { request } from '../api/http';
import { homeTheme } from './home/theme';

export const RegulationsPanel = ({ token, fontScale }: { token: string; fontScale: number }) => {
  const [regulations, setRegulations] = useState<Regulation[] | null>(null);
  const [selected, setSelected] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    request<{ regulations: Regulation[] }>('/api/regulations', { token })
      .then(({ regulations }) => { if (active) setRegulations(regulations); })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, refresh]);

  const groups = groupRegulations(regulations ?? []);
  const activeSection = groups.has(selected) ? selected : groups.keys().next().value;
  const refreshRegulations = () => setRefresh((value) => value + 1);
  const bodySize = Math.round(18 * fontScale);
  const titleSize = Math.round(21 * fontScale);

  return (
    <View style={styles.panel}>
      {groups.size > 0 && (
        <ScrollView horizontal style={styles.sectionScroll} contentContainerStyle={styles.sections}>
          <View style={styles.sectionTabs} accessibilityRole="tablist">
            {[...groups.keys()].map((section) => {
              const active = section === activeSection;
              return (
                <Pressable key={section} accessibilityRole="tab" accessibilityState={{ selected: active }}
                  onPress={() => setSelected(section)} style={[styles.section, active && styles.sectionActive]}>
                  <Text style={[styles.sectionText, { fontSize: bodySize }, active && styles.sectionTextActive]}>{section}</Text>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      )}
      <ScrollView key={activeSection} style={styles.scroll} contentContainerStyle={styles.cards}
        refreshControl={<RefreshControl refreshing={loading && regulations !== null} onRefresh={refreshRegulations} />}>
        {loading && regulations === null && <ActivityIndicator color={homeTheme.accent} size="large" accessibilityLabel="Загрузка регламента" />}
        {error && (
          <View style={styles.feedback}>
            <Text accessibilityRole="alert" style={[styles.important, { fontSize: bodySize }]}>Не удалось загрузить регламент.</Text>
            <Pressable accessibilityRole="button" style={[styles.section, styles.sectionActive]} onPress={refreshRegulations}>
              <Text style={[styles.sectionTextActive, { fontSize: bodySize }]}>Повторить</Text>
            </Pressable>
          </View>
        )}
        {!loading && !error && regulations?.length === 0 && <Text style={{ color: homeTheme.text, fontSize: bodySize }}>Обязанностей пока нет.</Text>}
        {activeSection && groups.get(activeSection)?.map((item) => (
          <View key={item.id} style={[styles.card, item.important && styles.importantCard]}>
            <Text accessibilityRole="header" style={[styles.title, { fontSize: titleSize }]}>{item.title}</Text>
            <Text style={[styles.body, { fontSize: bodySize, lineHeight: Math.round(bodySize * 1.45) }, item.important && styles.important]}>
              {item.body}
            </Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  panel: { flex: 1, gap: 10 },
  sectionScroll: { flexGrow: 0 },
  sections: { paddingBottom: 6 },
  sectionTabs: { flexDirection: 'row', gap: 6 },
  section: {
    backgroundColor: homeTheme.card,
    borderColor: homeTheme.border,
    borderWidth: 1,
    borderRadius: 9,
    justifyContent: 'center',
    maxWidth: 320,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  sectionActive: { backgroundColor: homeTheme.accent, borderColor: homeTheme.accent },
  sectionText: { color: homeTheme.text, fontWeight: '600' },
  sectionTextActive: { color: homeTheme.card },
  scroll: { flex: 1 },
  cards: { gap: 10, paddingBottom: 10 },
  card: {
    backgroundColor: homeTheme.card,
    borderColor: homeTheme.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 14,
    gap: 5,
  },
  importantCard: { backgroundColor: '#fff6f4', borderColor: '#edaaa4' },
  important: { color: homeTheme.danger },
  title: { color: homeTheme.text, fontWeight: '700' },
  body: { color: homeTheme.text },
  feedback: { alignItems: 'flex-start', gap: 8, paddingVertical: 8 },
});
