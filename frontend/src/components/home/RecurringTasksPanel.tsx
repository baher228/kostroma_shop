import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Task } from '../../types/models';
import { taskTimeParts } from '../../../../shared/task-timeline';
import { AppIcon } from './AppIcon';
import { recurringTasksToday } from './recurringTasksToday';
import { homeTheme as t } from './theme';

type RecurringTasksPanelProps = {
  tasks: Task[];
  assigneeId: string;
  now: number;
  fontScale: number;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onOpenTasks: () => void;
};

export const RecurringTasksPanel = ({
  tasks, assigneeId, now, fontScale, loading, error, onRetry, onOpenTasks,
}: RecurringTasksPanelProps) => {
  const fs = (size: number) => Math.round(size * fontScale);
  const { today, done, pending } = recurringTasksToday(tasks, assigneeId, now);
  const initialLoad = loading && tasks.length === 0;
  const nextId = pending.find((task) => Date.parse(task.deadlineAt!) >= now)?.id;
  const completedNames = done.map((task) =>
    task.title + (task.photoReviewStatus === 'pending' ? ' (фото на проверке)' : ''),
  ).join(', ');

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <View style={styles.heading}>
          <AppIcon name="repeat" size={fs(24)} color={t.accent} />
          <Text accessibilityRole="header" style={[styles.title, { fontSize: fs(21) }]}>Регулярные на сегодня</Text>
        </View>
        {!initialLoad && !error && (
          <Text style={[styles.count, { fontSize: fs(19) }]}>{done.length} из {today.length}</Text>
        )}
      </View>

      {initialLoad ? (
        <View style={styles.messageRow}>
          <ActivityIndicator color={t.accent} />
          <Text style={[styles.muted, { fontSize: fs(17) }]}>Загружаем задачи…</Text>
        </View>
      ) : error ? (
        <View style={styles.messageRow}>
          <Text style={[styles.muted, styles.flex, { fontSize: fs(17) }]}>Не удалось обновить задачи.</Text>
          <Pressable accessibilityRole="button" onPress={onRetry} style={styles.action}>
            <Text style={[styles.all, { fontSize: fs(17) }]}>Повторить</Text>
          </Pressable>
        </View>
      ) : (
        <>
          {today.length > 0 && (
            <View
              accessibilityRole="progressbar"
              accessibilityLabel="Выполнение регулярных задач за сегодня"
              accessibilityValue={{ min: 0, max: today.length, now: done.length, text: `${done.length} из ${today.length}` }}
              style={styles.track}
            >
              <View style={[styles.progress, { width: `${done.length / today.length * 100}%` }]} />
            </View>
          )}
          {pending.slice(0, 2).map((task) => {
            const overdue = Date.parse(task.deadlineAt!) < now;
            const next = task.id === nextId;
            const time = taskTimeParts(task.deadlineAt, now).time;
            const status = overdue ? 'просрочено' : next ? 'следующая' : '';
            return (
              <Pressable
                key={task.id}
                accessibilityRole="button"
                accessibilityLabel={`${time}, ${task.title}${status ? ', ' + status : ''}. Открыть задачи`}
                onPress={onOpenTasks}
                style={styles.taskRow}
              >
                <Text style={[styles.time, { fontSize: fs(20), minWidth: fs(58) }, next && styles.blue, overdue && styles.overdue]}>
                  {time}
                </Text>
                <View style={styles.taskDetails}>
                  <Text style={[styles.taskTitle, { fontSize: fs(20) }, next && styles.bold]} numberOfLines={2}>{task.title}</Text>
                  {status ? (
                    <Text style={[styles.status, { fontSize: fs(15) }, overdue && styles.overdueStatus]}>{status}</Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
          {pending.length === 0 && (
            <Text style={[styles.message, today.length > 0 ? styles.complete : styles.muted, { fontSize: fs(18) }]}>
              {today.length > 0 ? 'Все регулярные задачи на сегодня выполнены' : 'На сегодня регулярных задач нет'}
            </Text>
          )}
          {pending.length > 2 && (
            <Text style={[styles.muted, { fontSize: fs(16) }]}>Ещё задач: {pending.length - 2}</Text>
          )}
        </>
      )}

      <View style={styles.footer}>
        <Text
          style={[styles.completed, styles.flex, { fontSize: fs(17) }]}
          numberOfLines={1}
          accessibilityLabel={completedNames && !error && !initialLoad ? `Выполнено: ${completedNames}` : undefined}
        >
          {!error && !initialLoad && completedNames ? `✓ ${completedNames}` : ''}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Все задачи" onPress={onOpenTasks} style={styles.action}>
          <Text style={[styles.all, { fontSize: fs(18) }]}>Все →</Text>
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  panel: { backgroundColor: t.card, borderWidth: 1, borderColor: t.border, borderRadius: 18, paddingHorizontal: 18, paddingTop: 16, paddingBottom: 6, gap: 10 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  title: { color: t.text, fontWeight: '800', flexShrink: 1 },
  count: { color: t.muted },
  track: { height: 6, borderRadius: 3, backgroundColor: t.accentSoft, overflow: 'hidden' },
  progress: { height: '100%', backgroundColor: t.accent },
  taskRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#eef0ed', minHeight: 54 },
  time: { color: t.muted, fontVariant: ['tabular-nums'] },
  taskDetails: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  taskTitle: { color: t.text, flexGrow: 1, flexShrink: 1, flexBasis: 150 },
  bold: { fontWeight: '700' },
  blue: { color: '#2d70b9', fontWeight: '700' },
  overdue: { color: t.danger },
  status: { color: '#2d70b9', backgroundColor: '#e2eefb', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3, overflow: 'hidden', fontWeight: '700' },
  overdueStatus: { color: t.danger, backgroundColor: t.badgeBg },
  message: { paddingVertical: 12 },
  messageRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  complete: { color: t.accent },
  muted: { color: t.muted },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  flex: { flex: 1 },
  completed: { color: t.accent },
  action: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  all: { color: t.accent, fontWeight: '700' },
});
