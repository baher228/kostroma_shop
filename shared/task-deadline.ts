export const TASK_TIME_ZONE = 'Europe/Moscow';
// Moscow has used UTC+03:00 year-round since 2014. Task inputs are modern dates.
export const TASK_MOSCOW_OFFSET_MINUTES = 180;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const MOSCOW_OFFSET_MS = TASK_MOSCOW_OFFSET_MINUTES * MINUTE_MS;

// A calendar cursor: its UTC fields represent Moscow wall time, not the actual instant.
export const taskMoscowDate = (instant = Date.now()) => new Date(instant + MOSCOW_OFFSET_MS);

export const taskMoscowDayStart = (instant: number, dayOffset = 0) =>
  (Math.floor((instant + MOSCOW_OFFSET_MS) / DAY_MS) + dayOffset) * DAY_MS - MOSCOW_OFFSET_MS;

const moscowDateTimeFormat = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', timeZone: TASK_TIME_ZONE,
});

export const formatTaskDateTime = (iso: string): string => {
  const instant = Date.parse(iso);
  return Number.isFinite(instant) ? moscowDateTimeFormat.format(instant) : '—';
};

const moscowDeadline = (value: string): number => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return NaN;
  const instant = Date.parse(`${value}+03:00`);
  return Number.isFinite(instant) && taskMoscowDate(instant).toISOString().slice(0, 16) === value ? instant : NaN;
};

export const alignTaskDeadlineToWeekdays = (value: string, weekdays: number[], now = Date.now()): string => {
  if (weekdays.length === 0) return value;
  const selected = moscowDeadline(value);
  const time = Number.isFinite(selected) ? value.slice(11, 16) : '09:00';
  const start = taskMoscowDayStart(Math.max(now, Number.isFinite(selected) ? selected : now));
  for (let i = 0; i < 8; i += 1) {
    const day = taskMoscowDate(start + i * DAY_MS);
    const deadline = `${day.toISOString().slice(0, 10)}T${time}`;
    if (weekdays.includes(day.getUTCDay()) && moscowDeadline(deadline) > now) return deadline;
  }
  return value;
};

// Translate legacy weekday labels without moving their saved deadlines.
export const taskWeekdaysInMoscow = (weekdays: number[], referenceAt: string, originalOffsetMinutes: number) => {
  const instant = Date.parse(referenceAt);
  if (!Number.isFinite(instant)) return weekdays;
  const originalDay = Math.floor((instant + originalOffsetMinutes * MINUTE_MS) / DAY_MS);
  const moscowDay = Math.floor((instant + MOSCOW_OFFSET_MS) / DAY_MS);
  return weekdays.map((day) => (day + moscowDay - originalDay + 7) % 7);
};

export const resolveTaskDeadlineAtSubmission = (
  useCurrentTime: boolean,
  selectedDeadlineAt: string | null,
  submittedAt = new Date(),
): string | null => {
  if (useCurrentTime) return submittedAt.toISOString();
  if (!selectedDeadlineAt) return null;
  const instant = /(?:Z|[+-]\d{2}:\d{2})$/i.test(selectedDeadlineAt)
    ? Date.parse(selectedDeadlineAt)
    : moscowDeadline(selectedDeadlineAt);
  return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
};
