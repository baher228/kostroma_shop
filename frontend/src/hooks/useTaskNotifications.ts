import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import { AudioPlayer, createAudioPlayer } from 'expo-audio';
import * as Notifications from 'expo-notifications';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform, Vibration } from 'react-native';
import { notificationsApi } from '../api/notifications';
import { tasksApi } from '../api/tasks';
import { Session, Task } from '../types/models';
import { createTaskPushRegistration } from './taskPushRegistration';
import { confirmedDeadlineReminders } from './taskDeadlineReminderState';
import { createTaskChimeGate, taskIdsForPollChime } from './taskNotificationSound';

const TASK_NOTIFICATION_TYPES = new Set(['task_assigned', 'task_deadline']);
const DEADLINE_NOTIFICATION_TYPE = 'task_deadline';
const DEADLINE_VIBRATION_PATTERN = [0, 1000, 500, 1000, 500, 1000, 500, 1000];
const DEADLINE_ALARM_CHANNEL_ID = 'task-deadline-alarm';
const DEADLINE_ALARM_SOUND = 'deadline_alarm.wav';
// APKs from versionCode 2 bundle res/raw/deadline_alarm; older installs only get OTA JS.
const DEADLINE_ALARM_MIN_BUILD = 2;

const nativeApplication =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<{ nativeBuildVersion?: string | null }>('ExpoApplication')
    : null;
const hasDeadlineAlarmSound = Number(nativeApplication?.nativeBuildVersion ?? 0) >= DEADLINE_ALARM_MIN_BUILD;
const deadlineChannelId = hasDeadlineAlarmSound ? DEADLINE_ALARM_CHANNEL_ID : 'task-deadlines';

// Report only alarms actually scheduled on this device; the server sends pushes for the rest.
const LOCAL_REMINDER_PREFIX = 'local-deadline:';
const LOCAL_REMINDER_REFRESH_MS = 30_000;
const LOCAL_NEW_TASK_PREFIX = 'local-new-task:';
const SILENT_TASKS_CHANNEL_ID = 'tasks-silent';
const NEW_TASK_CHIME = require('../../../assets/sounds/new_task_chime.wav');
const HOUR_MS = 60 * 60 * 1000;
const localReminderTitles = {
  hour_before: 'Через 1 час срок задачи',
  deadline: 'Срок задачи истёк',
} as const;

type LocalDeadlineReminder = {
  id: string;
  taskId: string;
  kind: keyof typeof localReminderTitles;
  body: string;
  at: number;
};

export const plannedDeadlineReminders = (tasks: Task[]): LocalDeadlineReminder[] =>
  tasks.flatMap((task) => {
    if (task.status !== 'open' || !task.deadlineAt) return [];
    const deadline = Date.parse(task.deadlineAt);
    if (!Number.isFinite(deadline)) return [];
    return (['hour_before', 'deadline'] as const)
      .map((kind) => ({ kind, at: kind === 'hour_before' ? deadline - HOUR_MS : deadline }))
      .map(({ kind, at }) => ({
        id: `${LOCAL_REMINDER_PREFIX}${task.id}:${kind}:${deadline}`,
        taskId: task.id,
        kind,
        body: task.title,
        at,
      }));
  });

const listLocalReminderIds = async () =>
  (await Notifications.getAllScheduledNotificationsAsync())
    .map((request) => request.identifier)
    .filter((identifier) => identifier.startsWith(LOCAL_REMINDER_PREFIX));

const reminderStorageKey = (userId: string) => `scheduled_task_reminders:${userId}`;

const readConfirmedReminders = async (userId: string): Promise<string[]> => {
  const stored = await AsyncStorage.getItem(reminderStorageKey(userId));
  try {
    const ids: unknown = JSON.parse(stored ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

const syncLocalDeadlineReminders = async (tasks: Task[], userId: string) => {
  const planned = plannedDeadlineReminders(tasks);
  const previous = await readConfirmedReminders(userId);
  const plannedIds = new Set(planned.map((reminder) => reminder.id));
  const scheduledIds = new Set(await listLocalReminderIds());
  // Android may deliver an alarm after its time, so only cancel reminders whose task or deadline changed.
  for (const identifier of scheduledIds) {
    if (!plannedIds.has(identifier)) await Notifications.cancelScheduledNotificationAsync(identifier);
  }
  const now = Date.now();
  for (const reminder of planned) {
    if (scheduledIds.has(reminder.id) || reminder.at <= now) continue;
    await Notifications.scheduleNotificationAsync({
      identifier: reminder.id,
      content: {
        title: localReminderTitles[reminder.kind],
        body: reminder.body,
        sound: hasDeadlineAlarmSound ? DEADLINE_ALARM_SOUND : 'default',
        priority: Notifications.AndroidNotificationPriority.MAX,
        vibrate: DEADLINE_VIBRATION_PATTERN,
        data: { type: DEADLINE_NOTIFICATION_TYPE, kind: reminder.kind, taskId: reminder.taskId },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: reminder.at,
        channelId: deadlineChannelId,
      },
    }).then(() => {
      scheduledIds.add(reminder.id);
    }).catch((error) => {
      console.warn('Failed to schedule a local task reminder', error);
    });
  }
  const confirmed = confirmedDeadlineReminders(planned, [...scheduledIds], previous, now);
  await AsyncStorage.setItem(reminderStorageKey(userId), JSON.stringify(confirmed));
  return confirmed;
};

export const newTasksToAnnounce = (tasks: Task[], knownTaskIds: Set<string>, userId: string) =>
  tasks.filter((task) => task.status === 'open' && task.createdById !== userId && !knownTaskIds.has(task.id));

const knownTasksStorageKey = (userId: string) => `known_task_ids:${userId}`;

const readKnownTaskIds = async (storageKey: string) => {
  const stored = await AsyncStorage.getItem(storageKey);
  if (stored === null) return null;
  try {
    const ids: unknown = JSON.parse(stored);
    return new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch {
    return new Set<string>();
  }
};

let newTaskChime: AudioPlayer | null = null;

// Played by the app itself, so it is heard even where the system mutes app notifications (e.g. kids mode).
const playNewTaskChime = () => {
  try {
    newTaskChime ??= createAudioPlayer(NEW_TASK_CHIME);
    const player = newTaskChime;
    void player
      .seekTo(0)
      .catch(() => undefined)
      .then(() => player.play());
  } catch (error) {
    console.warn('Failed to play new task chime', error);
  }
};

// APKs without FCM never receive the server's «Новая задача» push, so the tablet announces new tasks itself.
const announceNewTasks = async (tasks: Task[], userId: string, canNotify: boolean) => {
  const storageKey = knownTasksStorageKey(userId);
  const knownTaskIds = await readKnownTaskIds(storageKey);
  await AsyncStorage.setItem(storageKey, JSON.stringify(tasks.map((task) => task.id)));
  // First run on this tablet: remember the existing tasks without ringing for all of them.
  if (!knownTaskIds) return [];
  const newTasks = newTasksToAnnounce(tasks, knownTaskIds, userId);
  // In the foreground the chime is the sound, so the banner goes to a silent channel.
  const foreground = AppState.currentState === 'active';
  if (canNotify) {
    for (const task of newTasks) {
      await Notifications.scheduleNotificationAsync({
        identifier: `${LOCAL_NEW_TASK_PREFIX}${task.id}`,
        content: {
          title: 'Новая задача',
          body: task.title,
          sound: foreground ? false : 'default',
          priority: Notifications.AndroidNotificationPriority.MAX,
          data: { type: 'task_assigned', taskId: task.id },
        },
        trigger: { channelId: foreground ? SILENT_TASKS_CHANNEL_ID : 'tasks' },
      });
    }
  }
  return newTasks;
};

const cancelLocalDeadlineReminders = async () => {
  await Promise.all(
    (await listLocalReminderIds()).map((identifier) => Notifications.cancelScheduledNotificationAsync(identifier)),
  );
};

let androidChannelsReady: Promise<void> | null = null;

const ensureAndroidChannels = () => {
  if (Platform.OS !== 'android') return Promise.resolve();
  androidChannelsReady ??= createAndroidChannels().catch((error) => {
    androidChannelsReady = null;
    throw error;
  });
  return androidChannelsReady;
};

const createAndroidChannels = async () => {
  await Notifications.setNotificationChannelAsync('tasks', {
    name: 'Задачи',
    importance: Notifications.AndroidImportance.MAX,
    sound: 'default',
    vibrationPattern: [0, 250, 150, 250],
  });
  await Notifications.setNotificationChannelAsync(SILENT_TASKS_CHANNEL_ID, {
    name: 'Задачи (без звука)',
    importance: Notifications.AndroidImportance.HIGH,
    sound: null,
    enableVibrate: false,
  });
  await Notifications.setNotificationChannelAsync('task-deadlines', {
    name: 'Сроки задач',
    importance: Notifications.AndroidImportance.MAX,
    sound: 'default',
    vibrationPattern: DEADLINE_VIBRATION_PATTERN,
    enableVibrate: true,
    bypassDnd: true,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
  if (hasDeadlineAlarmSound) {
    await Notifications.setNotificationChannelAsync(DEADLINE_ALARM_CHANNEL_ID, {
      name: 'Сроки задач (сигнал)',
      importance: Notifications.AndroidImportance.MAX,
      sound: DEADLINE_ALARM_SOUND,
      audioAttributes: {
        usage: Notifications.AndroidAudioUsage.ALARM,
        contentType: Notifications.AndroidAudioContentType.SONIFICATION,
      },
      vibrationPattern: DEADLINE_VIBRATION_PATTERN,
      enableVibrate: true,
      bypassDnd: true,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  }
};

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => ({
      shouldShowBanner: true,
      shouldShowList: true,
      // Foreground new tasks use the app chime, even if Android's channel is muted.
      shouldPlaySound: notification.request.content.data?.type !== 'task_assigned'
        || AppState.currentState !== 'active',
      shouldSetBadge: false,
    }),
  });
}

const unreadStorageKey = (userId: string) => `unread_task_notification:${userId}`;
const viewedStorageKey = (userId: string) => `viewed_task_created_at:${userId}`;

const notificationType = (notification: Notifications.Notification) =>
  String(notification.request.content.data?.type ?? '');

const isTaskNotification = (notification: Notifications.Notification) =>
  TASK_NOTIFICATION_TYPES.has(notificationType(notification));

const isDeadlineNotification = (notification: Notifications.Notification) =>
  notificationType(notification) === DEADLINE_NOTIFICATION_TYPE;

const assignmentTaskIds = (notification: Notifications.Notification) => {
  const taskId = notification.request.content.data?.taskId;
  return notificationType(notification) === 'task_assigned' && typeof taskId === 'string' ? [taskId] : [];
};

export const useTaskNotifications = (session: Session, onOpenTasks: () => void) => {
  const [hasUnreadTasks, setHasUnreadTasks] = useState(false);
  const [taskNotificationVersion, setTaskNotificationVersion] = useState(0);
  const pushRegistrationRef = useRef<ReturnType<typeof createTaskPushRegistration> | null>(null);
  const scheduledRemindersRef = useRef<string[] | null>(null);
  const registeredRemindersRef = useRef<string | null>(null);
  // Once the server can reach this tablet by push, its «Новая задача» push replaces the local announcement.
  const pushReadyRef = useRef(false);
  const unreadVersionRef = useRef(0);
  const viewedVersionRef = useRef(0);
  const storageKey = unreadStorageKey(session.user.id);
  const viewedKey = viewedStorageKey(session.user.id);
  const isTaskAssignee = session.user.role === 'store_tablet';
  const foregroundSinceRef = useRef(Date.now());
  const taskChime = useMemo(
    () => createTaskChimeGate(() => AppState.currentState === 'active', playNewTaskChime),
    [session.user.id],
  );
  const receiveTaskAssignment = useCallback((notification: Notifications.Notification) => {
    const taskIds = assignmentTaskIds(notification);
    if (AppState.currentState !== 'active') {
      taskChime.recordDelivered(taskIds);
    } else {
      taskChime.announce(taskIds);
    }
  }, [taskChime]);

  const markUnreadTasks = useCallback(() => {
    unreadVersionRef.current += 1;
    setHasUnreadTasks(true);
    setTaskNotificationVersion((current) => current + 1);
    void AsyncStorage.setItem(storageKey, '1');
  }, [storageKey]);

  const clearUnreadTasks = useCallback(() => {
    unreadVersionRef.current += 1;
    setHasUnreadTasks(false);
    void AsyncStorage.removeItem(storageKey);
  }, [storageKey]);

  const markTasksViewed = useCallback((tasks: Task[]) => {
    viewedVersionRef.current += 1;
    clearUnreadTasks();
    const latestCreatedAt = tasks.reduce(
      (latest, task) => (task.createdAt > latest ? task.createdAt : latest),
      '',
    );
    void AsyncStorage.setItem(viewedKey, latestCreatedAt || new Date().toISOString());
  }, [clearUnreadTasks, viewedKey]);

  useEffect(() => {
    let active = true;
    const unreadVersion = unreadVersionRef.current;
    setHasUnreadTasks(false);
    void AsyncStorage.getItem(storageKey).then((value) => {
      if (active && unreadVersionRef.current === unreadVersion) setHasUnreadTasks(value === '1');
    });
    return () => {
      active = false;
    };
  }, [storageKey]);

  useEffect(() => {
    if (!isTaskAssignee) return;
    let active = true;
    const viewedVersion = viewedVersionRef.current;
    void Promise.all([AsyncStorage.getItem(viewedKey), tasksApi.list(session.token)])
      .then(([viewedAt, tasks]) => {
        const hasNewOpenTask = tasks.some(
          (task) => task.status === 'open' && (!viewedAt || task.createdAt > viewedAt),
        );
        if (active && viewedVersionRef.current === viewedVersion && hasNewOpenTask) markUnreadTasks();
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isTaskAssignee, markUnreadTasks, session.token, viewedKey]);

  useEffect(() => {
    if (!isTaskAssignee || Platform.OS === 'web') return;

    const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
    if (!projectId) return;
    const registration = createTaskPushRegistration({
      getExpoToken: async (devicePushToken) =>
        (await Notifications.getExpoPushTokenAsync({ projectId, devicePushToken })).data,
      save: async (pushToken) => {
        const reminders = scheduledRemindersRef.current ?? await readConfirmedReminders(session.user.id);
        await notificationsApi.registerPushToken(session.token, pushToken, hasDeadlineAlarmSound, reminders);
        if (pushRegistrationRef.current === registration) {
          pushReadyRef.current = true;
          registeredRemindersRef.current = JSON.stringify(reminders);
        }
      },
      remove: (pushToken) => notificationsApi.removePushToken(session.token, pushToken),
    });
    pushRegistrationRef.current = registration;

    const register = async () => {
      await ensureAndroidChannels();

      const permissions = await Notifications.getPermissionsAsync();
      const status = permissions.granted
        ? permissions.status
        : (await Notifications.requestPermissionsAsync()).status;
      if (status !== 'granted') return;

      await registration.register();
    };

    const retryRegistration = () => {
      void register().catch((error) => console.warn('Task push notifications unavailable', error));
    };
    retryRegistration();
    // Convert the supplied native token without requesting it again (which re-fires this listener).
    const tokenSubscription = Notifications.addPushTokenListener((devicePushToken) => {
      void registration.register(devicePushToken).catch((error) => {
        console.warn('Task push token refresh failed', error);
      });
    });
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') retryRegistration();
    });
    const interval = setInterval(retryRegistration, 5 * 60_000);
    return () => {
      registration.dispose();
      pushRegistrationRef.current = null;
      pushReadyRef.current = false;
      registeredRemindersRef.current = null;
      scheduledRemindersRef.current = null;
      tokenSubscription.remove();
      appStateSubscription.remove();
      clearInterval(interval);
    };
  }, [isTaskAssignee, session.token, session.user.id]);

  useEffect(() => {
    if (!isTaskAssignee || Platform.OS === 'web') return;
    let active = true;
    let running = false;

    const refreshReminders = async () => {
      if (running) return;
      running = true;
      try {
        await ensureAndroidChannels();
        const canNotify = (await Notifications.getPermissionsAsync()).granted;
        const tasks = await tasksApi.list(session.token);
        if (!active) return;
        if (canNotify) {
          const confirmed = await syncLocalDeadlineReminders(tasks, session.user.id);
          if (!active) return;
          scheduledRemindersRef.current = confirmed;
          if (JSON.stringify(scheduledRemindersRef.current) !== registeredRemindersRef.current) {
            void pushRegistrationRef.current?.register().catch((error) => {
              console.warn('Failed to register scheduled task reminders', error);
            });
          }
        }
        const pushReady = pushReadyRef.current;
        const newTasks = await announceNewTasks(tasks, session.user.id, canNotify && !pushReady);
        if (!active || newTasks.length === 0) return;
        markUnreadTasks();
        // Android can show a background push without notifying JavaScript.
        taskChime.announce(taskIdsForPollChime(newTasks, canNotify && pushReady, foregroundSinceRef.current));
      } catch (error) {
        console.warn('Failed to schedule task notifications', error);
      } finally {
        running = false;
      }
    };

    void refreshReminders();
    const interval = setInterval(() => void refreshReminders(), LOCAL_REMINDER_REFRESH_MS);
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        foregroundSinceRef.current = Date.now();
        void refreshReminders();
      }
    });
    return () => {
      active = false;
      clearInterval(interval);
      appStateSubscription.remove();
    };
  }, [taskChime, isTaskAssignee, markUnreadTasks, session.token, session.user.id]);

  useEffect(() => {
    if (!isTaskAssignee || Platform.OS === 'web') return;

    const receivedSubscription = Notifications.addNotificationReceivedListener((notification) => {
      if (!isTaskNotification(notification)) return;
      markUnreadTasks();
      if (isDeadlineNotification(notification)) Vibration.vibrate(DEADLINE_VIBRATION_PATTERN);
      receiveTaskAssignment(notification);
    });
    const responseSubscription = Notifications.addNotificationResponseReceivedListener((response) => {
      if (!isTaskNotification(response.notification)) return;
      taskChime.recordDelivered(assignmentTaskIds(response.notification));
      markUnreadTasks();
      onOpenTasks();
    });

    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (!response || !isTaskNotification(response.notification)) return;
      taskChime.recordDelivered(assignmentTaskIds(response.notification));
      markUnreadTasks();
      onOpenTasks();
      void Notifications.clearLastNotificationResponseAsync();
    });

    return () => {
      receivedSubscription.remove();
      responseSubscription.remove();
    };
  }, [taskChime, receiveTaskAssignment, isTaskAssignee, markUnreadTasks, onOpenTasks]);

  const unregisterPushToken = useCallback(async () => {
    if (!isTaskAssignee) return;
    await pushRegistrationRef.current?.unregister().catch(() => undefined);
    if (Platform.OS !== 'web') {
      await cancelLocalDeadlineReminders().catch(() => undefined);
      await AsyncStorage.removeItem(reminderStorageKey(session.user.id));
    }
    pushReadyRef.current = false;
  }, [isTaskAssignee, session.token, session.user.id]);

  return { hasUnreadTasks, markTasksViewed, taskNotificationVersion, unregisterPushToken };
};
