export const taskIdsForPollChime = (
  tasks: { id: string; createdAt: string }[],
  backgroundPushEnabled: boolean,
  foregroundSince: number,
) =>
  tasks
    .filter((task) => !backgroundPushEnabled || Date.parse(task.createdAt) >= foregroundSince)
    .map((task) => task.id);

export const createTaskChimeGate = (isForeground: () => boolean, play: () => void) => {
  const announced = new Set<string>();
  return {
    recordDelivered: (taskIds: string[]) => {
      taskIds.forEach((id) => announced.add(id));
    },
    announce: (taskIds: string[]) => {
      if (!isForeground()) return;
      const unheard = taskIds.filter((id) => !announced.has(id));
      if (unheard.length === 0) return;
      unheard.forEach((id) => announced.add(id));
      play();
    },
  };
};
