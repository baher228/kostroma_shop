export const createTaskChimeGate = (isForeground: () => boolean, play: () => void) => {
  const announced = new Set<string>();
  return (taskIds: string[]) => {
    if (!isForeground()) return;
    const unheard = taskIds.filter((id) => !announced.has(id));
    if (unheard.length === 0) return;
    unheard.forEach((id) => announced.add(id));
    play();
  };
};
