export const confirmedDeadlineReminders = (
  planned: { id: string; at: number }[],
  scheduled: string[],
  previous: string[],
  now: number,
) => {
  const scheduledIds = new Set(scheduled);
  const previousIds = new Set(previous);
  // Fired alarms disappear from Android's pending list; keep their confirmations.
  return planned
    .filter(({ id, at }) => scheduledIds.has(id) || (at <= now && previousIds.has(id)))
    .map(({ id }) => id)
    .sort()
    .slice(0, 1000);
};
