import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { tasksApi } from '../api/tasks';
import type { Task } from '../types/models';

export const useHomeTasks = (token: string, refreshKey: number) => {
  const [data, setData] = useState({ token, tasks: [] as Task[], loading: true, error: false });
  const [now, setNow] = useState(Date.now);
  const [retry, setRetry] = useState(0);
  const reload = useCallback(() => setRetry((current) => current + 1), []);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    setData((current) => ({
      token, tasks: current.token === token ? current.tasks : [], loading: true, error: false,
    }));

    const load = async () => {
      setNow(Date.now());
      if (inFlight) return;
      inFlight = true;
      try {
        const tasks = await tasksApi.list(token);
        if (active) setData({ token, tasks, loading: false, error: false });
      } catch {
        if (active) setData((current) => ({ ...current, loading: false, error: true }));
      } finally {
        inFlight = false;
      }
    };

    void load();
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') void load();
    }, 30_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load();
    });
    return () => {
      active = false;
      clearInterval(interval);
      subscription.remove();
    };
  }, [token, refreshKey, retry]);

  return {
    tasks: data.token === token ? data.tasks : [],
    loading: data.token !== token || data.loading,
    error: data.token === token && data.error,
    now,
    reload,
  };
};
