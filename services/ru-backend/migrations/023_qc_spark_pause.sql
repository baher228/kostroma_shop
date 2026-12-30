CREATE TABLE qc_spark_pause (
  stage text PRIMARY KEY CHECK (stage IN ('transcription', 'analysis')),
  retry_at timestamptz,
  probe_job_id text REFERENCES qc_processing_jobs(id) ON DELETE SET NULL
);

INSERT INTO qc_spark_pause(stage) VALUES ('transcription'), ('analysis');
