import { personalDb } from '../db/personalDb';
import {
  AudioQcDeviceHeartbeat,
  AudioQcPolicy,
  AudioQcPolicyWithHeartbeat,
  AudioQcRecordingMode,
  AudioQcRecordingStatus,
  AudioQcRecordingSummary,
} from '../domain/types';

const HEARTBEAT_ONLINE_WINDOW_MS = 90_000;

type AudioQcPolicyRow = {
  shop_id: string;
  enabled: boolean;
  mode: string;
  max_segment_duration_sec: number;
  silence_to_stop_sec: number;
  pre_roll_sec: number;
  upload_immediately: boolean;
  updated_at: Date | string;
};

type AudioQcHeartbeatRow = {
  device_id: string;
  shop_id: string;
  user_id: string | null;
  app_version: string | null;
  current_mode: string | null;
  queue_size: number;
  is_recording: boolean;
  last_error: string | null;
  last_upload_at: Date | string | null;
  last_seen_at: Date | string;
};

type AudioQcQcSessionStatus = NonNullable<AudioQcRecordingSummary['qc']>['status'];

type AudioQcRecordingRow = {
  local_recording_id: string;
  ml_session_id: string | null;
  job_id: string | null;
  shop_id: string;
  seller_id: string | null;
  shift_id: string | null;
  device_id: string;
  started_at: Date | string;
  ended_at: Date | string | null;
  app_version: string;
  timezone: string;
  recording_mode: AudioQcRecordingMode;
  duration_sec: number | null;
  file_size_bytes: number | string | null;
  status: AudioQcRecordingStatus;
  last_error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  qc_session_id?: string | null;
  qc_status?: AudioQcQcSessionStatus | null;
  analysis_disposition?: NonNullable<AudioQcRecordingSummary['qc']>['analysisDisposition'] | null;
  analysis_id?: string | null;
  analysis_version?: number | string | null;
  overall_score?: number | string | null;
  quality_class?: 'good' | 'neutral' | 'bad' | null;
  score_scope?: string | null;
  analyzed_at?: Date | string | null;
};

export type AudioQcPolicyPatch = {
  enabled: boolean;
  mode: AudioQcRecordingMode;
  maxSegmentDurationSec: number;
  silenceToStopSec: number;
  preRollSec: number;
  uploadImmediately: boolean;
};

export type AudioQcHeartbeatInput = {
  deviceId: string;
  shopId: string;
  userId: string | null;
  appVersion: string | null;
  currentMode: AudioQcRecordingMode | null;
  queueSize: number;
  isRecording: boolean;
  lastError: string | null;
  lastUploadAt: string | null;
};

export type AudioQcRecordingInput = Omit<AudioQcRecordingSummary, 'createdAt' | 'updatedAt' | 'qc'>;

export type AudioQcRecordingsFilter = {
  shopId?: string;
  from?: string;
  to?: string;
  scoredOnly?: boolean;
  limit: number;
  offset: number;
};

const createPolicyId = (shopId: string): string =>
  `audio_qc_policy_${shopId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

const createHeartbeatId = (deviceId: string): string =>
  `audio_qc_hb_${deviceId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

const supportedModeOrNull = (mode: string | null): AudioQcRecordingMode | null =>
  mode === 'manual' || mode === 'vad_auto' ? mode : null;

export const defaultAudioQcPolicy = (shopId: string): AudioQcPolicy => ({
  enabled: false,
  mode: 'vad_auto',
  shopId,
  targetRole: 'store_tablet',
  maxSegmentDurationSec: 300,
  silenceToStopSec: 10,
  preRollSec: 5,
  uploadImmediately: true,
  updatedAt: new Date(0).toISOString(),
});

const mapPolicy = (row: AudioQcPolicyRow): AudioQcPolicy => ({
  enabled: row.enabled,
  // Never advertise the retired manual mode to older tablets.
  mode: 'vad_auto',
  shopId: row.shop_id,
  targetRole: 'store_tablet',
  maxSegmentDurationSec: row.max_segment_duration_sec,
  silenceToStopSec: row.silence_to_stop_sec,
  preRollSec: row.pre_roll_sec,
  uploadImmediately: row.upload_immediately,
  updatedAt: new Date(row.updated_at).toISOString(),
});

const mapHeartbeat = (row: AudioQcHeartbeatRow): AudioQcDeviceHeartbeat => {
  const lastSeenAt = new Date(row.last_seen_at);
  return {
    deviceId: row.device_id,
    shopId: row.shop_id,
    userId: row.user_id,
    appVersion: row.app_version,
    currentMode: supportedModeOrNull(row.current_mode),
    queueSize: row.queue_size,
    isRecording: row.is_recording,
    lastError: row.last_error,
    lastUploadAt: row.last_upload_at ? new Date(row.last_upload_at).toISOString() : null,
    lastSeenAt: lastSeenAt.toISOString(),
    online: Date.now() - lastSeenAt.getTime() <= HEARTBEAT_ONLINE_WINDOW_MS,
  };
};

const mapRecording = (row: AudioQcRecordingRow): AudioQcRecordingSummary => ({
  localRecordingId: row.local_recording_id,
  mlSessionId: row.ml_session_id,
  jobId: row.job_id,
  shopId: row.shop_id,
  sellerId: row.seller_id,
  shiftId: row.shift_id,
  deviceId: row.device_id,
  startedAt: new Date(row.started_at).toISOString(),
  endedAt: row.ended_at ? new Date(row.ended_at).toISOString() : null,
  appVersion: row.app_version,
  timezone: row.timezone,
  recordingMode: row.recording_mode,
  durationSec: row.duration_sec,
  fileSizeBytes: row.file_size_bytes === null ? null : Number(row.file_size_bytes),
  status: row.status,
  lastError: row.last_error,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
  qc: row.qc_session_id ? {
    sessionId: row.qc_session_id,
    status: row.qc_status!,
    ...(row.analysis_disposition ? { analysisDisposition: row.analysis_disposition } : {}),
    latestAnalysis: row.analysis_id ? {
      id: row.analysis_id,
      version: Number(row.analysis_version),
      overallScore: Number(row.overall_score),
      qualityClass: row.quality_class!,
      analyzedAt: new Date(row.analyzed_at!).toISOString(),
      ...(row.score_scope === 'fragment' ? { scoreScope: 'fragment' as const } : {}),
    } : null,
  } : null,
});

const listLatestHeartbeats = async (): Promise<Map<string, AudioQcDeviceHeartbeat>> => {
  const result = await personalDb.query<AudioQcHeartbeatRow>(
    `
      SELECT DISTINCT ON (shop_id)
        device_id,
        shop_id,
        user_id,
        app_version,
        current_mode,
        queue_size,
        is_recording,
        last_error,
        last_upload_at,
        last_seen_at
      FROM audio_qc_device_heartbeats
      ORDER BY shop_id, last_seen_at DESC;
    `,
  );
  return new Map(result.rows.map((row: AudioQcHeartbeatRow) => [row.shop_id, mapHeartbeat(row)]));
};

export const listAudioQcPolicies = async (): Promise<AudioQcPolicyWithHeartbeat[]> => {
  const [policyResult, heartbeats] = await Promise.all([
    personalDb.query<AudioQcPolicyRow>(
      `
        SELECT
          shop_id,
          enabled,
          mode,
          max_segment_duration_sec,
          silence_to_stop_sec,
          pre_roll_sec,
          upload_immediately,
          updated_at
        FROM audio_qc_policies
        ORDER BY shop_id ASC;
      `,
    ),
    listLatestHeartbeats(),
  ]);
  return policyResult.rows.map((row: AudioQcPolicyRow) => {
    const policy = mapPolicy(row);
    return { ...policy, heartbeat: heartbeats.get(policy.shopId) ?? null };
  });
};

export const getAudioQcPolicyByShopId = async (shopId: string): Promise<AudioQcPolicy> => {
  const result = await personalDb.query<AudioQcPolicyRow>(
    `
      SELECT
        shop_id,
        enabled,
        mode,
        max_segment_duration_sec,
        silence_to_stop_sec,
        pre_roll_sec,
        upload_immediately,
        updated_at
      FROM audio_qc_policies
      WHERE shop_id = $1
      LIMIT 1;
    `,
    [shopId],
  );
  return result.rows[0] ? mapPolicy(result.rows[0]) : defaultAudioQcPolicy(shopId);
};

export const getAudioQcPolicyWithHeartbeatByShopId = async (shopId: string): Promise<AudioQcPolicyWithHeartbeat> => {
  const policy = await getAudioQcPolicyByShopId(shopId);
  const heartbeatResult = await personalDb.query<AudioQcHeartbeatRow>(
    `
      SELECT
        device_id,
        shop_id,
        user_id,
        app_version,
        current_mode,
        queue_size,
        is_recording,
        last_error,
        last_upload_at,
        last_seen_at
      FROM audio_qc_device_heartbeats
      WHERE shop_id = $1
      ORDER BY last_seen_at DESC
      LIMIT 1;
    `,
    [shopId],
  );
  return {
    ...policy,
    heartbeat: heartbeatResult.rows[0] ? mapHeartbeat(heartbeatResult.rows[0]) : null,
  };
};

export const upsertAudioQcPolicy = async (
  shopId: string,
  patch: AudioQcPolicyPatch,
  updatedBy: string,
): Promise<AudioQcPolicyWithHeartbeat> => {
  await personalDb.query(
    `
      INSERT INTO audio_qc_policies (
        id,
        shop_id,
        enabled,
        mode,
        max_segment_duration_sec,
        silence_to_stop_sec,
        pre_roll_sec,
        upload_immediately,
        updated_by,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
      ON CONFLICT (shop_id)
      DO UPDATE SET
        enabled = EXCLUDED.enabled,
        mode = EXCLUDED.mode,
        max_segment_duration_sec = EXCLUDED.max_segment_duration_sec,
        silence_to_stop_sec = EXCLUDED.silence_to_stop_sec,
        pre_roll_sec = EXCLUDED.pre_roll_sec,
        upload_immediately = EXCLUDED.upload_immediately,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW();
    `,
    [
      createPolicyId(shopId),
      shopId,
      patch.enabled,
      patch.mode,
      patch.maxSegmentDurationSec,
      patch.silenceToStopSec,
      patch.preRollSec,
      patch.uploadImmediately,
      updatedBy,
    ],
  );
  return getAudioQcPolicyWithHeartbeatByShopId(shopId);
};

// One statement makes a fleet command atomic; a failed save cannot enable only
// part of the selected fleet.
export const upsertAudioQcPolicies = async (shopIds: string[], patch: AudioQcPolicyPatch, updatedBy: string) => {
  await personalDb.query(`
    INSERT INTO audio_qc_policies
      (id,shop_id,enabled,mode,max_segment_duration_sec,silence_to_stop_sec,pre_roll_sec,upload_immediately,updated_by)
    SELECT 'audio_qc_policy_' || shop_id,shop_id,$2,'vad_auto',$3,$4,$5,$6,$7
    FROM unnest($1::text[]) AS shops(shop_id)
    ON CONFLICT (shop_id) DO UPDATE SET
      enabled=EXCLUDED.enabled,mode='vad_auto',max_segment_duration_sec=EXCLUDED.max_segment_duration_sec,
      silence_to_stop_sec=EXCLUDED.silence_to_stop_sec,pre_roll_sec=EXCLUDED.pre_roll_sec,
      upload_immediately=EXCLUDED.upload_immediately,updated_by=EXCLUDED.updated_by,updated_at=NOW()
  `, [shopIds,patch.enabled,patch.maxSegmentDurationSec,patch.silenceToStopSec,patch.preRollSec,patch.uploadImmediately,updatedBy]);
  return (await listAudioQcPolicies()).filter(policy => shopIds.includes(policy.shopId));
};

export const upsertAudioQcHeartbeat = async (heartbeat: AudioQcHeartbeatInput): Promise<AudioQcDeviceHeartbeat> => {
  const result = await personalDb.query<AudioQcHeartbeatRow>(
    `
      INSERT INTO audio_qc_device_heartbeats (
        id,
        device_id,
        shop_id,
        user_id,
        app_version,
        current_mode,
        queue_size,
        is_recording,
        last_error,
        last_upload_at,
        last_seen_at,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, NOW(), NOW(), NOW())
      ON CONFLICT (device_id)
      DO UPDATE SET
        shop_id = EXCLUDED.shop_id,
        user_id = EXCLUDED.user_id,
        app_version = EXCLUDED.app_version,
        current_mode = EXCLUDED.current_mode,
        queue_size = EXCLUDED.queue_size,
        is_recording = EXCLUDED.is_recording,
        last_error = EXCLUDED.last_error,
        last_upload_at = EXCLUDED.last_upload_at,
        last_seen_at = NOW(),
        updated_at = NOW()
      RETURNING
        device_id,
        shop_id,
        user_id,
        app_version,
        current_mode,
        queue_size,
        is_recording,
        last_error,
        last_upload_at,
        last_seen_at;
    `,
    [
      createHeartbeatId(heartbeat.deviceId),
      heartbeat.deviceId,
      heartbeat.shopId,
      heartbeat.userId,
      heartbeat.appVersion,
      heartbeat.currentMode,
      heartbeat.queueSize,
      heartbeat.isRecording,
      heartbeat.lastError,
      heartbeat.lastUploadAt,
    ],
  );
  return mapHeartbeat(result.rows[0]);
};

const recordingColumns = `
  local_recording_id,
  ml_session_id,
  job_id,
  shop_id,
  seller_id,
  shift_id,
  device_id,
  started_at,
  ended_at,
  app_version,
  timezone,
  recording_mode,
  duration_sec,
  file_size_bytes,
  status,
  last_error,
  created_at,
  updated_at
`;

export const upsertAudioQcRecording = async (recording: AudioQcRecordingInput): Promise<AudioQcRecordingSummary> => {
  const result = await personalDb.query<AudioQcRecordingRow>(
    `
      INSERT INTO audio_qc_recordings (
        local_recording_id,
        ml_session_id,
        job_id,
        shop_id,
        seller_id,
        shift_id,
        device_id,
        started_at,
        ended_at,
        app_version,
        timezone,
        recording_mode,
        duration_sec,
        file_size_bytes,
        status,
        last_error,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10, $11, $12, $13, $14, $15, $16, NOW(), NOW())
      ON CONFLICT (local_recording_id)
      DO UPDATE SET
        ml_session_id = EXCLUDED.ml_session_id,
        job_id = EXCLUDED.job_id,
        shop_id = EXCLUDED.shop_id,
        seller_id = EXCLUDED.seller_id,
        shift_id = EXCLUDED.shift_id,
        device_id = EXCLUDED.device_id,
        started_at = EXCLUDED.started_at,
        ended_at = EXCLUDED.ended_at,
        app_version = EXCLUDED.app_version,
        timezone = EXCLUDED.timezone,
        recording_mode = EXCLUDED.recording_mode,
        duration_sec = EXCLUDED.duration_sec,
        file_size_bytes = EXCLUDED.file_size_bytes,
        status = EXCLUDED.status,
        last_error = EXCLUDED.last_error,
        updated_at = NOW()
      RETURNING ${recordingColumns};
    `,
    [
      recording.localRecordingId,
      recording.mlSessionId,
      recording.jobId,
      recording.shopId,
      recording.sellerId,
      recording.shiftId,
      recording.deviceId,
      recording.startedAt,
      recording.endedAt,
      recording.appVersion,
      recording.timezone,
      recording.recordingMode,
      recording.durationSec,
      recording.fileSizeBytes,
      recording.status,
      recording.lastError,
    ],
  );
  return mapRecording(result.rows[0]);
};

export const listAudioQcRecordings = async (
  filter: AudioQcRecordingsFilter,
): Promise<{ recordings: AudioQcRecordingSummary[]; total: number }> => {
  const params: unknown[] = [];
  const clauses: string[] = [];
  const add = (condition: string, value: unknown) => {
    params.push(value);
    clauses.push(condition.replace('?', `$${params.length}`));
  };
  if (filter.shopId) add('r.shop_id = ?', filter.shopId);
  if (filter.from) add('r.started_at >= ?::timestamptz', filter.from);
  if (filter.to) add('r.started_at < ?::timestamptz', filter.to);
  if (filter.scoredOnly) clauses.push('a.id IS NOT NULL');
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const analysisJoins = `
    LEFT JOIN qc_sessions linked ON linked.id = r.ml_session_id AND linked.shop_id = r.shop_id
    LEFT JOIN LATERAL (
      SELECT s.id
      FROM qc_sessions s
      WHERE s.shop_id = r.shop_id
        AND s.started_at = r.started_at
        AND s.external_session_id = r.local_recording_id
        AND linked.id IS NULL
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT 1
    ) recovered ON TRUE
    LEFT JOIN qc_sessions q ON q.id = COALESCE(linked.id, recovered.id)
    LEFT JOIN LATERAL (
      SELECT ar.id, ar.version, ar.overall_score, ar.quality_class, ar.analyzed_at,
        ar.technical_metadata->>'scoreScope' AS score_scope
      FROM qc_analysis_results ar
      WHERE ar.session_id = q.id AND q.analysis_disposition IS DISTINCT FROM 'insufficient_data'
      ORDER BY ar.version DESC
      LIMIT 1
    ) a ON TRUE`;
  const selectColumns = recordingColumns
    .split(',')
    .map((column) => `r.${column.trim()}`)
    .join(',\n        ');

  const [recordingsResult, countResult] = await Promise.all([
    personalDb.query<AudioQcRecordingRow>(
      `
        SELECT
          ${selectColumns},
          q.id AS qc_session_id,
          q.status AS qc_status,
          q.analysis_disposition,
          a.id AS analysis_id,
          a.version AS analysis_version,
          a.overall_score,
          a.quality_class,
          a.score_scope,
          a.analyzed_at
        FROM audio_qc_recordings r
        ${analysisJoins}
        ${where}
        ORDER BY r.started_at DESC, r.local_recording_id DESC
        LIMIT $${params.length + 1}
        OFFSET $${params.length + 2};
      `,
      [...params, filter.limit, filter.offset],
    ),
    personalDb.query<{ total: number | string }>(
      `SELECT COUNT(*)::int AS total FROM audio_qc_recordings r ${filter.scoredOnly ? analysisJoins : ''} ${where};`,
      params,
    ),
  ]);
  return {
    recordings: recordingsResult.rows.map(mapRecording),
    total: Number(countResult.rows[0]?.total ?? 0),
  };
};
