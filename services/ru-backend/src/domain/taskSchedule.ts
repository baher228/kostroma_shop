import { dueTaskOccurrence, nextTaskDeadline } from './taskRepeat';
import type { TaskSeries } from './types';

type ScheduleSeries = Pick<TaskSeries, 'id' | 'title' | 'nextDeadlineAt' | 'repeat' | 'weekdays' | 'utcOffsetMinutes'>;

// Cover the rest of the current local week, including a possible long day at a clock change.
export const projectTaskSchedule = (series: ScheduleSeries[], now: number) => {
  const end = now + 8 * 24 * 60 * 60 * 1000;
  return series.flatMap((item) => {
    const cursor = Date.parse(item.nextDeadlineAt);
    // Follow the same catch-up rules as the series worker. Do not invent historical misses.
    let ms = dueTaskOccurrence(cursor, item.repeat, now, item)?.deadlineMs ?? cursor;
    const occurrences = [];
    while (ms > now && ms < end) {
      occurrences.push({ seriesId: item.id, title: item.title, deadlineAt: new Date(ms).toISOString() });
      ms = nextTaskDeadline(ms, item.repeat, item);
    }
    return occurrences;
  });
};
