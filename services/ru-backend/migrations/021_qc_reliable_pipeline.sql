CREATE TABLE qc_nexara_pause (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  retry_at TIMESTAMPTZ,
  paused_at TIMESTAMPTZ,
  probe_job_id TEXT REFERENCES qc_processing_jobs(id) ON DELETE SET NULL
);
INSERT INTO qc_nexara_pause(singleton) VALUES(TRUE);

CREATE TABLE qc_dialog_members (
  session_id TEXT PRIMARY KEY REFERENCES qc_sessions(id) ON DELETE CASCADE,
  anchor_session_id TEXT NOT NULL REFERENCES qc_sessions(id) ON DELETE CASCADE,
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 2),
  UNIQUE (anchor_session_id, position),
  CHECK (session_id <> anchor_session_id)
);

ALTER TABLE qc_sessions ADD COLUMN analysis_disposition TEXT
  CHECK (analysis_disposition IN ('insufficient_data', 'included_in_dialog', 'scored'));
