import { personalDb } from '../db/personalDb';

export type PushTokenRecord = { token: string; alarmSound: boolean; localReminders: boolean };

export const savePushToken = async (
  userId: string,
  token: string,
  alarmSound: boolean,
  localReminders: boolean,
) => {
  await personalDb.query(
    `
      INSERT INTO user_push_tokens (token, user_id, alarm_sound, local_reminders, updated_at)
      VALUES ($1, $2, $3, $4, NOW())
      ON CONFLICT (token) DO UPDATE
      SET user_id = EXCLUDED.user_id,
          alarm_sound = EXCLUDED.alarm_sound,
          local_reminders = EXCLUDED.local_reminders,
          updated_at = NOW();
    `,
    [token, userId, alarmSound, localReminders],
  );
};

export const listPushTokens = async (userId: string): Promise<PushTokenRecord[]> => {
  type Row = { token: string; alarm_sound: boolean; local_reminders: boolean };
  const result = await personalDb.query<Row>(
    `SELECT token, alarm_sound, local_reminders
     FROM user_push_tokens WHERE user_id = $1 ORDER BY updated_at DESC;`,
    [userId],
  );
  return result.rows.map((row: Row) => ({
    token: row.token,
    alarmSound: row.alarm_sound,
    localReminders: row.local_reminders,
  }));
};

export const deletePushToken = async (userId: string, token: string) => {
  await personalDb.query('DELETE FROM user_push_tokens WHERE user_id = $1 AND token = $2;', [userId, token]);
};
