import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Session } from '../../types/models';
import { useHomeTasks } from '../../hooks/useHomeTasks';
import { AppIcon } from './AppIcon';
import { greetingFor, HomeSection, HomeSectionGroup, HomeSectionKey } from './sections';
import { homeTheme as t, initialsOf } from './theme';
import { RecurringTasksPanel } from './RecurringTasksPanel';

type HomePanelProps = {
  session: Session;
  groups: HomeSectionGroup[];
  fontScale: number;
  refreshKey: number;
  updateAvailable: boolean;
  onApplyUpdate: () => void;
  onOpenSection: (key: HomeSectionKey) => void;
  onSearchProducts: (query: string) => void;
  onOpenMore: () => void;
};

export const HomePanel = ({
  session,
  groups,
  fontScale,
  refreshKey,
  updateAvailable,
  onApplyUpdate,
  onOpenSection,
  onSearchProducts,
  onOpenMore,
}: HomePanelProps) => {
  const { tasks, loading: tasksLoading, error: tasksError, now, reload: reloadTasks } = useHomeTasks(session.token, refreshKey);
  const [search, setSearch] = useState('');
  const fs = (size: number) => Math.round(size * fontScale);

  const openTaskCount = useMemo(() => tasks.filter((task) => task.status === 'open').length, [tasks]);
  const normalizedSearch = search.trim().toLocaleLowerCase('ru');
  const matches = useMemo(
    () =>
      normalizedSearch
        ? groups.flatMap((group) => group.sections).filter((section) => section.label.toLocaleLowerCase('ru').includes(normalizedSearch))
        : [],
    [groups, normalizedSearch],
  );

  const name = session.user.firstName?.trim() || session.user.fullName;
  const subtitle = session.user.shopName ?? (session.user.role === 'manager' ? 'Менеджер' : 'Сотрудник');

  const renderCard = (section: HomeSection) => {
    const badge = section.key === 'tasks' ? openTaskCount : section.badge ?? 0;
    return (
      <Pressable
        key={section.key}
        accessibilityRole="button"
        accessibilityLabel={section.label}
        style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
        onPress={() => onOpenSection(section.key)}
      >
        <Text style={[styles.cardLabel, { fontSize: fs(21) }]} numberOfLines={2}>
          {section.label}
        </Text>
        {badge > 0 && (
          <View style={styles.badge}>
            <Text style={[styles.badgeText, { fontSize: fs(15) }]}>{badge}</Text>
          </View>
        )}
      </Pressable>
    );
  };

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={[styles.greeting, { fontSize: fs(28) }]} numberOfLines={1}>
            {greetingFor(new Date())}, {name}
          </Text>
          <Text style={[styles.subtitle, { fontSize: fs(17) }]}>{subtitle}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Открыть «Ещё»" style={styles.avatar} onPress={onOpenMore}>
          <Text style={[styles.avatarText, { fontSize: fs(17) }]}>{initialsOf(session.user.fullName)}</Text>
        </Pressable>
      </View>

      <View style={styles.search}>
        <AppIcon name="search" size={20} color={t.muted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Найти раздел или товар"
          placeholderTextColor="#8a8984"
          style={[styles.searchInput, { fontSize: fs(18) }]}
          returnKeyType="search"
          onSubmitEditing={() => {
            if (matches[0]) onOpenSection(matches[0].key);
            else if (search.trim()) onSearchProducts(search.trim());
          }}
        />
      </View>

      {updateAvailable && (
        <View style={styles.banner}>
          <View style={styles.bannerText}>
            <Text style={[styles.bannerTitle, { fontSize: fs(17) }]}>Доступно обновление</Text>
            <Text style={[styles.bannerSubtitle, { fontSize: fs(16) }]}>Новая версия приложения готова</Text>
          </View>
          <Pressable accessibilityRole="button" style={styles.bannerButton} onPress={onApplyUpdate}>
            <Text style={[styles.bannerButtonText, { fontSize: fs(17) }]}>Обновить</Text>
          </Pressable>
        </View>
      )}

      {!normalizedSearch && session.user.role === 'store_tablet' && (
        <RecurringTasksPanel
          tasks={tasks}
          assigneeId={session.user.id}
          now={now}
          fontScale={fontScale}
          loading={tasksLoading}
          error={tasksError}
          onRetry={reloadTasks}
          onOpenTasks={() => onOpenSection('tasks')}
        />
      )}

      {normalizedSearch ? (
        <View style={styles.group}>
          <Text style={[styles.groupTitle, { fontSize: fs(15) }]}>РЕЗУЛЬТАТЫ ПОИСКА</Text>
          {matches.length > 0 && <View style={styles.grid}>{matches.map(renderCard)}</View>}
          <Pressable style={styles.productSearch} onPress={() => onSearchProducts(search.trim())}>
            <Text style={[styles.productSearchText, { fontSize: fs(17) }]} numberOfLines={1}>
              Найти товар «{search.trim()}» в остатках
            </Text>
            <AppIcon name="chevronRight" size={20} color={t.muted} />
          </Pressable>
        </View>
      ) : (
        groups.map((group) => (
          <View key={group.key} style={styles.group}>
            <Text style={[styles.groupTitle, { fontSize: fs(15) }]}>{group.title.toLocaleUpperCase('ru')}</Text>
            <View style={styles.grid}>{group.sections.map(renderCard)}</View>
          </View>
        ))
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingBottom: 24, gap: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 4 },
  headerText: { flex: 1 },
  greeting: { fontWeight: '800', color: t.text },
  subtitle: { marginTop: 2, color: t.muted, fontWeight: '500' },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: t.accentSoft, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: t.accent, fontWeight: '800' },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    borderRadius: 14,
    paddingHorizontal: 16,
    minHeight: 54,
  },
  searchInput: { flex: 1, color: t.text, paddingVertical: 12 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: t.bannerBg,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  bannerText: { flex: 1 },
  bannerTitle: { color: t.bannerText, fontWeight: '800' },
  bannerSubtitle: { color: t.bannerText, marginTop: 2 },
  bannerButton: { backgroundColor: t.bannerButton, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 11 },
  bannerButtonText: { color: '#ffffff', fontWeight: '800' },
  group: { gap: 10 },
  groupTitle: { color: t.muted, fontWeight: '700', letterSpacing: 0.6 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  card: {
    flexGrow: 1,
    flexBasis: '45%',
    maxWidth: '49%',
    minHeight: 92,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    borderRadius: 16,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  cardPressed: { opacity: 0.75 },
  badge: { minWidth: 32, borderRadius: 12, backgroundColor: t.badgeBg, paddingHorizontal: 9, paddingVertical: 3, alignItems: 'center' },
  badgeText: { color: t.badgeText, fontWeight: '800' },
  cardLabel: { flex: 1, color: t.text, fontWeight: '800' },
  productSearch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    borderRadius: 14,
    padding: 16,
  },
  productSearchText: { flex: 1, color: t.text, fontWeight: '600' },
});
