import { useMemo } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { TASK_TIME_ZONE, taskMoscowDate, taskMoscowDayStart } from '../../../../shared/task-deadline';
import type { PlannedTask, Task } from '../../types/models';
import { homeTheme as t } from '../home/theme';
import { taskCalendarStatus, todayTasks, weekTasks } from './taskCalendar';
import type { CalendarStatus } from './taskCalendar';

export type TaskView = 'today' | 'week';

const daysOfWeek = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const timeOfDay = ['Утро', 'День', 'Вечер'];
const statusLabels = { done: 'сделано', missed: 'пропущено', planned: 'по плану' };
const statusGlyph = { done: '✓', missed: '×', planned: '' };
const todayBlue = '#12568e';
const timeFormat = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: TASK_TIME_ZONE });
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', timeZone: TASK_TIME_ZONE });
const fullDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: TASK_TIME_ZONE });

const weekRange = (first: Date, last: Date) => {
  const start = taskMoscowDate(+first);
  const end = taskMoscowDate(+last);
  return (start.getUTCMonth() === end.getUTCMonth() ? start.getUTCDate() : fullDate.format(first)) + '–' + fullDate.format(last);
};

type Props = {
  tasks: Task[];
  planned: PlannedTask[];
  view: TaskView;
  now: number;
  fontScale: number;
  refreshing: boolean;
  scheduleUnavailable: boolean;
  onView: (view: TaskView) => void;
  onRefresh: () => void;
  onTask: (task: Task) => void;
};

export const TaskCalendar = ({
  tasks, planned, view, now, fontScale, refreshing, scheduleUnavailable, onView, onRefresh, onTask,
}: Props) => {
  const fs = (value: number) => Math.round(value * fontScale);
  const today = useMemo(() => view === 'today' ? todayTasks(tasks, now) : null, [tasks, now, view]);
  const week = useMemo(() => view === 'week' ? weekTasks(tasks, planned, now) : null, [tasks, planned, now, view]);
  const startOfToday = taskMoscowDayStart(now);

  const caption = (label: string) => (
    <Text accessibilityRole="header" style={[styles.caption, { fontSize: fs(16) }]}>□  {label}</Text>
  );

  const mark = (status: CalendarStatus, isRound = false) => (
    <View style={[styles.mark, isRound && styles.roundMark, styles[status]]}>
      <Text style={[styles.markText, status === 'missed' && styles.red, { fontSize: fs(16) }]}>{statusGlyph[status]}</Text>
    </View>
  );

  const taskCard = (task: Task, showDate = false) => {
    const status = taskCalendarStatus(task, now);
    const waiting = task.photoReviewStatus === 'pending';
    const due = task.deadlineAt ? new Date(task.deadlineAt) : null;
    const urgent = status === 'missed' || (due && +due - now <= 2 * 60 * 60 * 1000);
    const isNew = taskMoscowDayStart(Date.parse(task.createdAt)) === startOfToday;
    const badge = waiting ? 'на проверке' : status === 'done' ? statusLabels.done : status === 'missed' && showDate ? statusLabels.missed : urgent ? 'срочно' : isNew ? 'новая' : '';
    const meta = [
      due && Number.isFinite(+due) ? `до ${showDate ? shortDate.format(due) + ' ' : ''}${timeFormat.format(due)}` : 'без срока',
      view === 'today' && task.createdByDisplayName && `от: ${task.createdByDisplayName}`,
      task.requiresPhotoConfirmation && 'фото обязательно',
    ].filter(Boolean).join(' · ');
    return (
      <Pressable key={task.id} accessibilityRole="button" onPress={() => onTask(task)}
        accessibilityLabel={`${task.title}, ${meta}, ${waiting ? 'фото на проверке' : statusLabels[status]}`}
        style={[styles.card, status === 'done' ? styles.cardDone : status === 'missed' && showDate ? styles.cardOverdue : styles.cardYellow]}>
        {mark(status)}
        <View style={styles.cardBody}>
          <View style={styles.cardTitleRow}>
            <Text style={[styles.taskTitle, { fontSize: fs(19) }]}>{task.title}</Text>
            {!!badge && <Text style={[styles.badge, status === 'done' && !waiting && styles.badgeDone, status === 'missed' && styles.red, { fontSize: fs(14) }]}>{badge}</Text>}
          </View>
          <Text style={[styles.meta, { fontSize: fs(15) }]}>{meta}</Text>
        </View>
      </Pressable>
    );
  };

  return (
    <>
      <View style={styles.switcher}>
        {(['today', 'week'] as const).map((item) => (
          <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: item === view }}
            onPress={() => onView(item)} style={[styles.switchButton, item === view && styles.switchSelected]}>
            <Text style={[styles.switchText, item === view && styles.switchTextSelected, { fontSize: fs(18) }]}>
              {item === 'today' ? 'Сегодня' : 'Неделя'}
            </Text>
          </Pressable>
        ))}
      </View>
      <ScrollView key={view} style={styles.scroll} contentContainerStyle={styles.page}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[t.accent]} />}>
        {today && (
          <>
            <View style={styles.summary}>
              <Text accessibilityRole="header" style={[styles.date, { fontSize: fs(22) }]}>
                Сегодня, {daysOfWeek[(taskMoscowDate(now).getUTCDay() + 6) % 7].toLowerCase()} {'\n'}{shortDate.format(now)} · МСК
              </Text>
              <Text style={[styles.meta, { fontSize: fs(16) }]}>{today.done} из {today.oneOff.length + today.regularCount}</Text>
            </View>
            {caption(`Новые задачи · ${today.oneOff.length}`)}
            {today.oneOff.length ? today.oneOff.map((task) => taskCard(task)) : (
              <Text style={[styles.meta, { fontSize: fs(15) }]}>На сегодня нет разовых задач.</Text>
            )}
            {caption(`Регулярные · ${today.regularDone} из ${today.regularCount}`)}
            {today.regularCount > 0 ? (
              <View style={styles.routine}>
                {today.regular.map((group, index) => group.length > 0 && (
                  <View key={timeOfDay[index]}>
                    <Text style={[styles.band, { fontSize: fs(15) }]}>{timeOfDay[index]}</Text>
                    {group.map((task) => {
                      const status = taskCalendarStatus(task, now);
                      const time = timeFormat.format(Date.parse(task.deadlineAt!));
                      return (
                        <Pressable key={task.id} accessibilityRole="button"
                          accessibilityLabel={`${time}, ${task.title}, ${statusLabels[status]}`}
                          onPress={() => onTask(task)} style={styles.routineRow}>
                          <Text style={[styles.meta, { fontSize: fs(16) }]}>{time}</Text>
                          <Text style={[styles.taskTitle, status === 'done' && styles.green, { fontSize: fs(18) }]}>{task.title}</Text>
                          {mark(status)}
                        </Pressable>
                      );
                    })}
                  </View>
                ))}
              </View>
            ) : <Text style={[styles.meta, { fontSize: fs(15) }]}>На сегодня нет регулярных задач.</Text>}
            {today.overdue.length > 0 && caption(`Просрочены с прошлых дней · ${today.overdue.length}`)}
            {today.overdue.map((task) => taskCard(task, true))}
            {today.awaitingReview.length > 0 && caption(`Фото на проверке · ${today.awaitingReview.length}`)}
            {today.awaitingReview.map((task) => taskCard(task, true))}
            <Pressable accessibilityRole="button" onPress={() => onView('week')} style={styles.hint}>
              <Text style={[styles.meta, { textAlign: 'center', fontSize: fs(16) }]}>Остальные дни — во вкладке «Неделя»</Text>
            </Pressable>
          </>
        )}
        {week && (
          <>
            <View style={styles.summary}>
              <Text accessibilityRole="header" style={[styles.date, { fontSize: fs(22) }]}>
                {weekRange(week.days[0], week.days[6])} · МСК
              </Text>
              {week.onTimePercent !== null && (
                <Text style={[styles.meta, { fontSize: fs(16) }]}>регулярные: {week.onTimePercent}% вовремя</Text>
              )}
            </View>
            {caption('Регулярные обязанности')}
            {scheduleUnavailable && <Text style={[styles.meta, { fontSize: fs(15) }]}>Не удалось загрузить прогноз. Показаны назначенные задачи.</Text>}
            {week.rows.length ? (
              <View style={styles.grid}>
                <View style={styles.gridRow}>
                  <View style={styles.gridTitle} />
                  {daysOfWeek.map((day, i) => (
                    <View key={day} style={[styles.gridCell, i === week.todayIndex && styles.gridToday, i === week.todayIndex && styles.gridTodayTop]}>
                      <Text style={[styles.meta, i === week.todayIndex && styles.blue, { fontSize: fs(14) }]}>{day}</Text>
                    </View>
                  ))}
                </View>
                {week.rows.map((row, rowIndex) => (
                  <View key={row.id} style={styles.gridRow}>
                    <Text style={[styles.gridTitle, { fontSize: fs(17) }]}>{row.title}</Text>
                    {row.cells.map((entries, i) => (
                      <View key={daysOfWeek[i]} style={[styles.gridCell, i === week.todayIndex && styles.gridToday,
                        i === week.todayIndex && rowIndex === week.rows.length - 1 && styles.gridTodayBottom]}>
                        {entries.map(({ deadline, status, task }) => {
                          const label = `${daysOfWeek[i]}, ${row.title}, ${timeFormat.format(deadline)}, ${statusLabels[status]}`;
                          return task ? (
                            <Pressable key={task.id} accessibilityRole="button" accessibilityLabel={label}
                              style={styles.gridHit} onPress={() => onTask(task)}>
                              {mark(status, true)}
                            </Pressable>
                          ) : (
                            <View key={deadline} accessible accessibilityLabel={label} style={styles.gridHit}>
                              {mark(status, true)}
                            </View>
                          );
                        })}
                      </View>
                    ))}
                  </View>
                ))}
                <View style={styles.legend}>
                  {(Object.keys(statusLabels) as CalendarStatus[]).map((status) => (
                    <Text key={status} style={[styles.meta, { fontSize: fs(14) }]}>
                      {statusGlyph[status] || '○'} {statusLabels[status]}
                    </Text>
                  ))}
                </View>
              </View>
            ) : <Text style={[styles.meta, { fontSize: fs(15) }]}>На этой неделе нет регулярных задач.</Text>}
            {caption(`Разовые задачи недели · ${week.oneOff.length}`)}
            {week.oneOff.length === 0 && <Text style={[styles.meta, { fontSize: fs(15) }]}>На этой неделе нет разовых задач.</Text>}
            {week.oneOff.map(({ task, date }) => {
              const isToday = taskMoscowDayStart(date) === startOfToday;
              const status = taskCalendarStatus(task, now);
              return (
                <Pressable key={task.id} accessibilityRole="button" onPress={() => onTask(task)}
                  style={[styles.card, styles.weekCard, isToday && status !== 'done' && styles.cardYellow]}>
                  <Text style={[styles.meta, isToday && styles.blue, { fontSize: fs(14) }]}>
                    {daysOfWeek[(taskMoscowDate(date).getUTCDay() + 6) % 7]}{'\n'}{isToday ? 'сегодня' : shortDate.format(date)}
                  </Text>
                  <Text style={[styles.taskTitle, { fontSize: fs(17) }]}>{task.title}</Text>
                  <Text style={[styles.badge, status === 'done' && styles.badgeDone, status === 'missed' && styles.red, { fontSize: fs(14) }]}>
                    {status !== 'planned' ? statusLabels[status] : isToday && task.deadlineAt ? 'до ' + timeFormat.format(date) : 'план'}
                  </Text>
                </Pressable>
              );
            })}
            {week.later.length > 0 && caption(`После этой недели · ${week.later.length}`)}
            {week.later.map((task) => taskCard(task, true))}
          </>
        )}
      </ScrollView>
    </>
  );
};

const styles = StyleSheet.create({
  switcher: { flexDirection: 'row', borderRadius: 16, padding: 4, backgroundColor: '#efefee', gap: 4, marginBottom: 12 },
  switchButton: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: 12 },
  switchSelected: { backgroundColor: t.card },
  switchText: { color: t.muted, fontWeight: '600' },
  switchTextSelected: { color: t.text, fontWeight: '800' },
  scroll: { flex: 1 },
  page: { paddingBottom: 16, gap: 11 },
  summary: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  date: { color: t.text, fontWeight: '800' },
  caption: { color: t.muted, fontWeight: '700', marginTop: 5 },
  meta: { color: t.muted },
  card: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderWidth: 1, borderColor: t.border, borderRadius: 15, padding: 13 },
  cardYellow: { backgroundColor: '#fdf6e2', borderColor: '#eed28d' },
  cardDone: { backgroundColor: '#f7faf6' },
  cardOverdue: { backgroundColor: '#fdf3f2', borderColor: '#f2d5d0' },
  cardBody: { flex: 1, gap: 3 },
  cardTitleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  taskTitle: { flex: 1, color: t.text, fontWeight: '600' },
  badge: { color: '#754707', backgroundColor: t.card, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 15, fontWeight: '600', flexShrink: 1 },
  badgeDone: { color: '#20652f', backgroundColor: '#e0f1df' },
  routine: { borderWidth: 1, borderColor: t.border, borderRadius: 15, overflow: 'hidden' },
  band: { backgroundColor: '#efefee', color: t.muted, fontWeight: '600', paddingHorizontal: 14, paddingVertical: 6 },
  routineRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 50, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border },
  green: { color: '#20652f' },
  red: { color: t.danger },
  mark: { width: 29, height: 29, borderWidth: 1, borderRadius: 8, justifyContent: 'center', alignItems: 'center', flexShrink: 0 },
  roundMark: { borderRadius: 18, width: 24, height: 24 },
  markText: { color: '#20652f', fontWeight: '800', includeFontPadding: false },
  done: { borderColor: '#dcefdc', backgroundColor: '#dcefdc' },
  missed: { borderColor: '#fae4e4', backgroundColor: '#fae4e4' },
  planned: { borderColor: '#999892', backgroundColor: t.card },
  hint: { paddingVertical: 8 },
  grid: { marginBottom: 3 },
  gridRow: { flexDirection: 'row', alignItems: 'stretch' },
  gridTitle: { flexBasis: '40%', color: t.text, paddingRight: 6, alignSelf: 'center', paddingVertical: 6 },
  gridCell: { flex: 1, minHeight: 32, justifyContent: 'center', alignItems: 'center' },
  gridToday: { backgroundColor: '#e6f0fc' },
  gridTodayTop: { borderTopLeftRadius: 10, borderTopRightRadius: 10 },
  gridTodayBottom: { borderBottomLeftRadius: 10, borderBottomRightRadius: 10 },
  blue: { color: todayBlue, fontWeight: '700' },
  gridHit: { width: '100%', minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 4, paddingTop: 9 },
  weekCard: { alignItems: 'center', minHeight: 54 },
});
