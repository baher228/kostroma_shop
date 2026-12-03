import type { DevicePushToken } from 'expo-notifications';

type PushRegistrationActions = {
  getExpoToken: (devicePushToken?: DevicePushToken) => Promise<string>;
  save: (token: string) => Promise<unknown>;
  remove: (token: string) => Promise<unknown>;
};

export const createTaskPushRegistration = (actions: PushRegistrationActions) => {
  const tokens = new Set<string>();
  let stopped = false;
  let pending: Promise<unknown> = Promise.resolve();

  return {
    register: (devicePushToken?: DevicePushToken) => {
      const registration = pending.then(async () => {
        if (stopped) return;
        const token = await actions.getExpoToken(devicePushToken);
        if (stopped) return;
        // Keep attempted tokens too: a timed-out save may still have reached the server.
        tokens.add(token);
        await actions.save(token);
      });
      pending = registration.catch(() => undefined);
      return registration;
    },
    unregister: async () => {
      stopped = true;
      await pending;
      await Promise.all([...tokens].map((token) => actions.remove(token)));
      tokens.clear();
    },
    dispose: () => { stopped = true; },
  };
};
