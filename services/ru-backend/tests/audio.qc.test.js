const assert = require('node:assert/strict');
const test = require('node:test');

const installDbMock = (handler) => {
  const personalDbPath = require.resolve('../dist/db/personalDb');
  require.cache[personalDbPath] = {
    id: personalDbPath,
    filename: personalDbPath,
    loaded: true,
    exports: {
      personalDb: {
        query: handler,
      },
    },
  };
  delete require.cache[require.resolve('../dist/repositories/audioQcRepository')];
  return require('../dist/repositories/audioQcRepository');
};

test('Audio QC default tablet policy is disabled and bounded', async () => {
  const { defaultAudioQcPolicy } = installDbMock(async () => ({ rows: [] }));

  const policy = defaultAudioQcPolicy('shop_main');

  assert.equal(policy.shopId, 'shop_main');
  assert.equal(policy.enabled, false);
  assert.equal(policy.mode, 'vad_auto');
  assert.equal(policy.targetRole, 'store_tablet');
  assert.equal(policy.maxSegmentDurationSec, 300);
  assert.equal(policy.silenceToStopSec, 10);
  assert.equal(policy.preRollSec, 5);
});

test('Manual commands are rejected while old tablet heartbeat telemetry is accepted', () => {
  const { audioQcPolicySchema, audioQcBulkPolicySchema, audioQcHeartbeatSchema } = require('../dist/http/validation');
  assert.equal(audioQcPolicySchema.safeParse({ enabled: true, mode: 'manual' }).success, false);
  assert.equal(audioQcBulkPolicySchema.safeParse({ shopIds: ['one', 'one'], policy: { enabled: false, mode: 'vad_auto' } }).success, false);
  assert.equal(audioQcBulkPolicySchema.safeParse({ shopIds: ['one', 'two'], policy: { enabled: false, mode: 'vad_auto' } }).success, true);
  assert.equal(audioQcHeartbeatSchema.safeParse({ deviceId: 'old-tablet', currentMode: 'manual', queueSize: 0, isRecording: false }).success, true);
});

test('All-shops recording history omits shop filter and retains pagination', async () => {
  const calls = [];
  const { listAudioQcRecordings } = installDbMock(async (sql, params) => {
    calls.push({ sql, params });
    return { rows: sql.includes('COUNT(*)') ? [{ total: 0 }] : [] };
  });
  await listAudioQcRecordings({ limit: 25, offset: 25 });
  assert.equal(calls.some(call => call.sql.includes('WHERE r.shop_id')), false);
  assert.deepEqual(calls.find(call => call.sql.includes('LEFT JOIN qc_sessions')).params, [25, 25]);
});

test('Recording history accepts explicit boolean query values for the score filter', () => {
  const { audioQcRecordingsQuerySchema } = require('../dist/http/validation');
  assert.equal(audioQcRecordingsQuerySchema.parse({}).scoredOnly, undefined);
  assert.equal(audioQcRecordingsQuerySchema.parse({ scoredOnly: 'true' }).scoredOnly, true);
  assert.equal(audioQcRecordingsQuerySchema.parse({ scoredOnly: 'false' }).scoredOnly, false);
  assert.equal(audioQcRecordingsQuerySchema.safeParse({ scoredOnly: '1' }).success, false);
});

test('Fleet policy command uses one atomic statement with disabled VAD settings', async () => {
  const calls = [];
  const { upsertAudioQcPolicies } = installDbMock(async (sql, params) => {
    calls.push({ sql, params }); return { rows: [] };
  });
  await upsertAudioQcPolicies(['one', 'two'], {
    enabled: false, mode: 'vad_auto', maxSegmentDurationSec: 300, silenceToStopSec: 10, preRollSec: 5, uploadImmediately: true,
  }, 'manager');
  const writes = calls.filter(call => call.sql.includes('INSERT INTO'));
  assert.equal(writes.length, 1);
  assert.ok(writes[0].sql.includes('unnest($1::text[])'));
  assert.deepEqual(writes[0].params, [['one', 'two'], false, 300, 10, 5, true, 'manager']);
});

test('Audio QC policy upsert stores manager vad_auto command in RU backend', async () => {
  const calls = [];
  const { upsertAudioQcPolicy } = installDbMock(async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes('INSERT INTO audio_qc_policies')) return { rows: [] };
    if (sql.includes('FROM audio_qc_policies')) {
      return {
        rows: [{
          shop_id: 'shop_main',
          enabled: true,
          mode: 'vad_auto',
          max_segment_duration_sec: 300,
          silence_to_stop_sec: 3,
          pre_roll_sec: 5,
          upload_immediately: true,
          updated_at: '2026-07-23T12:00:00.000Z',
        }],
      };
    }
    if (sql.includes('FROM audio_qc_device_heartbeats')) return { rows: [] };
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  const policy = await upsertAudioQcPolicy(
    'shop_main',
    {
      enabled: true,
      mode: 'vad_auto',
      maxSegmentDurationSec: 300,
      silenceToStopSec: 3,
      preRollSec: 5,
      uploadImmediately: true,
    },
    'manager_1',
  );

  assert.equal(policy.enabled, true);
  assert.equal(policy.mode, 'vad_auto');
  assert.equal(policy.heartbeat, null);
  assert.equal(calls[0].sql.includes('ON CONFLICT (shop_id)'), true);
  assert.equal(calls[0].params[1], 'shop_main');
  assert.equal(calls[0].params[3], 'vad_auto');
  assert.equal(calls[0].params[8], 'manager_1');
});

test('Audio QC heartbeat is upserted by device id', async () => {
  const { upsertAudioQcHeartbeat } = installDbMock(async (sql, params = []) => {
    assert.equal(sql.includes('ON CONFLICT (device_id)'), true);
    assert.equal(params[1], 'tablet_device_1');
    assert.equal(params[2], 'shop_main');
    return {
      rows: [{
        device_id: 'tablet_device_1',
        shop_id: 'shop_main',
        user_id: 'tablet_1',
        app_version: '1.0.0',
        current_mode: 'vad_auto',
        queue_size: 2,
        is_recording: true,
        last_error: null,
        last_upload_at: '2026-07-23T12:01:00.000Z',
        last_seen_at: new Date().toISOString(),
      }],
    };
  });

  const heartbeat = await upsertAudioQcHeartbeat({
    deviceId: 'tablet_device_1',
    shopId: 'shop_main',
    userId: 'tablet_1',
    appVersion: '1.0.0',
    currentMode: 'vad_auto',
    queueSize: 2,
    isRecording: true,
    lastError: null,
    lastUploadAt: '2026-07-23T12:01:00.000Z',
  });

  assert.equal(heartbeat.deviceId, 'tablet_device_1');
  assert.equal(heartbeat.queueSize, 2);
  assert.equal(heartbeat.isRecording, true);
  assert.equal(heartbeat.currentMode, 'vad_auto');
  assert.equal(heartbeat.online, true);
});

test('Audio QC recording history is paginated and includes only the latest linked analysis', async () => {
  const calls = [];
  const { listAudioQcRecordings } = installDbMock(async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes('COUNT(*)::int AS total')) return { rows: [{ total: 31 }] };
    assert.equal(sql.includes('LEFT JOIN qc_sessions q'), true);
    assert.equal(sql.includes('linked.shop_id = r.shop_id'), true);
    assert.equal(sql.includes('s.shop_id = r.shop_id'), true);
    assert.equal(sql.includes('s.external_session_id = r.local_recording_id'), true);
    assert.equal(sql.includes('ORDER BY ar.version DESC'), true);
    assert.equal(sql.includes('r.started_at DESC, r.local_recording_id DESC'), true);
    return { rows: [{
      local_recording_id: 'recording-1', ml_session_id: 'qc-1', job_id: 'job-1', shop_id: 'shop_main',
      seller_id: 'u_worker_01', shift_id: null, device_id: 'tablet-1',
      started_at: '2026-08-03T10:00:00.000Z', ended_at: '2026-08-03T10:01:00.000Z',
      app_version: '1.0.0', timezone: 'Europe/Moscow', recording_mode: 'vad_auto', duration_sec: 60,
      file_size_bytes: '2048', status: 'completed', last_error: null,
      created_at: '2026-08-03T10:00:00.000Z', updated_at: '2026-08-03T10:02:00.000Z',
      qc_session_id: 'qc-1', qc_status: 'completed', analysis_id: 'analysis-2', analysis_version: '2',
      overall_score: '42.5', quality_class: 'bad', analyzed_at: '2026-08-03T10:03:00.000Z',
    }] };
  });

  const page = await listAudioQcRecordings({
    shopId: 'shop_main', from: '2026-08-01T00:00:00+03:00', to: '2026-08-08T00:00:00+03:00',
    limit: 25, offset: 25,
  });

  assert.equal(page.total, 31);
  assert.equal(page.recordings[0].qc.status, 'completed');
  assert.deepEqual(page.recordings[0].qc.latestAnalysis, {
    id: 'analysis-2', version: 2, overallScore: 42.5, qualityClass: 'bad', analyzedAt: '2026-08-03T10:03:00.000Z',
  });
  assert.deepEqual(calls.find((call) => call.sql.includes('LEFT JOIN qc_sessions')).params,
    ['shop_main', '2026-08-01T00:00:00+03:00', '2026-08-08T00:00:00+03:00', 25, 25]);
  assert.deepEqual(calls.find((call) => call.sql.includes('COUNT(*)')).params,
    ['shop_main', '2026-08-01T00:00:00+03:00', '2026-08-08T00:00:00+03:00']);
});
