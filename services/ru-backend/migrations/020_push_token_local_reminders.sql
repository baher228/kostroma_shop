ALTER TABLE user_push_tokens
  ADD COLUMN IF NOT EXISTS scheduled_reminders TEXT[] NOT NULL DEFAULT '{}';
