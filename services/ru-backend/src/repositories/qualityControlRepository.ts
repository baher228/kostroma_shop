import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { personalDb } from '../db/personalDb';
import type { Database } from '../db/dbFactory';
import type { SessionUser } from '../domain/types';
import { classifyQuality, validateAnalysis } from '../quality-control/analysis';
import { qcConfig } from '../quality-control/config';
import type { DialogAssembly, DialogPiece, DialogSource } from '../quality-control/dialog';
import { retentionForAnalysis } from '../quality-control/retention';
import { AnalysisResult, CreateSessionInput, DialogContext, DialogTranscript, ProviderMetadata, QcError, QcFilters, QcJob, QcMedia, QcSession, SttResult } from '../quality-control/types';

type Row = Record<string, any>;
type Queryable = Pick<Database, 'query'>;
const id = (prefix: string) => `${prefix}_${randomUUID()}`;
const iso = (value: string | Date) => new Date(value).toISOString();
const mapSession = (r: Row): QcSession => ({
  id: r.id, shopId: r.shop_id, sellerId: r.seller_id, shiftId: r.shift_id, createdBy: r.created_by,
  externalSessionId: r.external_session_id, startedAt: iso(r.started_at), endedAt: r.ended_at ? iso(r.ended_at) : null,
  status: r.status, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
});
const mapJob = (r: Row): QcJob => ({ id: r.id, sessionId: r.session_id, stage: r.stage, status: r.status,
  attempt: r.attempt, leaseToken: r.lease_token, transcriptId: r.transcript_id,
  errorCode: r.error_code, errorMessage: r.error_message, createdAt: iso(r.created_at) });
const mapMedia = (r: Row): QcMedia => ({ id: r.id, sessionId: r.session_id, type: r.type, storageKey: r.storage_key,
  storageBucket: r.storage_bucket, originalFilename: r.original_filename, mimeType: r.mime_type,
  size: Number(r.size), duration: r.duration, sha256: r.sha256,
  retentionClass: r.retention_class, retentionReason: r.retention_reason,
  expiresAt: r.expires_at ? iso(r.expires_at) : null, pinnedAt: r.pinned_at ? iso(r.pinned_at) : null,
  pinnedBy: r.pinned_by, deletedAt: r.deleted_at ? iso(r.deleted_at) : null });
const technicalMetadata = (m: ProviderMetadata) => ({ provider: m.provider, model: m.model,
  latencyMs: m.latencyMs, inputTokens: m.inputTokens, outputTokens: m.outputTokens, totalTokens: m.totalTokens });

// Managers are global in existing RU RBAC. Tablets only upload and inspect
// processing metadata for their assigned shop; workers only access their own QC.
export const assertQcScope = (user: SessionUser, session: Pick<QcSession, 'shopId' | 'sellerId'>, sensitive = false) => {
  if (user.role === 'manager') return;
  if (user.role === 'worker' && session.sellerId === user.id) return;
  if (!sensitive && user.role === 'store_tablet' && user.shopId && user.shopId === session.shopId) return;
  throw new QcError('FORBIDDEN', 'Not enough permissions for Quality Control.', 403);
};

const latestJoin = `LEFT JOIN LATERAL (SELECT * FROM qc_analysis_results ar
  WHERE ar.session_id=s.id AND s.analysis_disposition IS DISTINCT FROM 'insufficient_data'
  ORDER BY ar.version DESC LIMIT 1) a ON TRUE`;

export class QualityControlRepository {
  constructor(private readonly db: Database = personalDb) {}

  private async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.db.withClient(async client => {
      await client.query('BEGIN');
      try { const result = await fn(client); await client.query('COMMIT'); return result; }
      catch (error) { await client.query('ROLLBACK'); throw error; }
    });
  }

  private async session(user: SessionUser, sessionId: string, db: Queryable, lock = false, sensitive = false): Promise<QcSession> {
    const result = await db.query(`SELECT * FROM qc_sessions WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`, [sessionId]);
    if (!result.rows[0]) throw new QcError('SESSION_NOT_FOUND', 'QC session not found.', 404);
    const session = mapSession(result.rows[0]);
    assertQcScope(user, session, sensitive);
    return session;
  }

  async createSession(user: SessionUser, input: CreateSessionInput): Promise<QcSession> {
    const sellerId = input.sellerId ?? null;
    assertQcScope(user, { shopId: input.shopId, sellerId });
    if (user.role === 'worker' && user.shopId !== input.shopId) throw new QcError('INVALID_SHOP', 'Worker is not assigned to this shop.');
    return this.transaction(async client => {
      if (input.externalSessionId) {
        // Serialize a client recording's creation before checking relations; retries
        // may arrive after its shift closes. No duplicate is published on timeout.
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`qc:${user.id}:${input.externalSessionId}`]);
        const existing = await client.query('SELECT * FROM qc_sessions WHERE created_by=$1 AND external_session_id=$2', [user.id, input.externalSessionId]);
        if (existing.rows[0]) {
          const old = mapSession(existing.rows[0]);
          assertQcScope(user, old);
          if (old.shopId !== input.shopId || old.sellerId !== sellerId || old.shiftId !== (input.shiftId ?? null) ||
            old.startedAt !== iso(input.startedAt) || old.endedAt !== (input.endedAt ? iso(input.endedAt) : null)) {
            throw new QcError('IDEMPOTENCY_CONFLICT', 'Recording key was already used for different session metadata.', 409);
          }
          return old;
        }
      }
      const shop = await client.query(`SELECT 1 FROM users WHERE shop_id=$1
        UNION ALL SELECT 1 FROM worker_checkin_events WHERE shop_id=$1 LIMIT 1`, [input.shopId]);
      if (!shop.rows.length) throw new QcError('INVALID_SHOP', 'Shop has no existing RU assignment or check-in.');
      if (sellerId) {
        const seller = await client.query('SELECT * FROM users WHERE id=$1 AND role=\'worker\'', [sellerId]);
        if (!seller.rows[0]) throw new QcError('INVALID_SELLER', 'Seller must be an existing employee.');
        if (!input.shiftId && seller.rows[0].shop_id !== input.shopId) throw new QcError('INVALID_SELLER_SHOP', 'Seller is not assigned to this shop.');
      }
      if (input.shiftId) {
        const shift = await client.query(`SELECT e.id FROM worker_checkin_events e
          WHERE e.id=$1 AND e.worker_id=$2 AND e.shop_id=$3 AND e.status='in' AND e.event_at <= $4::timestamptz
          AND NOT EXISTS (SELECT 1 FROM worker_checkin_events n WHERE n.worker_id=e.worker_id
            AND n.event_at>e.event_at AND n.event_at < COALESCE($5::timestamptz,$4::timestamptz))`,
        [input.shiftId, sellerId, input.shopId, input.startedAt, input.endedAt ?? null]);
        if (!shift.rows.length) throw new QcError('INVALID_SHIFT', 'Shift must be the matching employee check-in covering the recording.');
      }
      const result = await client.query(`INSERT INTO qc_sessions
        (id,shop_id,seller_id,shift_id,created_by,external_session_id,started_at,ended_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id('qc'), input.shopId, sellerId, input.shiftId ?? null, user.id, input.externalSessionId ?? null, input.startedAt, input.endedAt ?? null]);
      return mapSession(result.rows[0]);
    });
  }

  getSession(user: SessionUser, sessionId: string) { return this.session(user, sessionId, this.db); }

  private filters(user: SessionUser, filter: QcFilters, sensitive = false) {
    const params: unknown[] = [];
    const clauses: string[] = [];
    const add = (sql: string, value: unknown) => { params.push(value); clauses.push(sql.replace('?', `$${params.length}`)); };
    if (user.role === 'worker') add('s.seller_id=?', user.id);
    else if (user.role === 'store_tablet' && user.shopId && !sensitive) add('s.shop_id=?', user.shopId);
    else if (user.role !== 'manager') throw new QcError('FORBIDDEN', 'Not enough permissions for Quality Control.', 403);
    if (filter.from) add('s.started_at>=?::timestamptz', filter.from);
    if (filter.to) add('s.started_at<?::timestamptz', filter.to);
    if (filter.shopId) add('s.shop_id=?', filter.shopId);
    if (filter.sellerId) add('s.seller_id=?', filter.sellerId);
    if (filter.shiftId) add('s.shift_id=?', filter.shiftId);
    if (filter.qualityClass) add('a.quality_class=?', filter.qualityClass);
    return { params, where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '' };
  }

  async listSessions(user: SessionUser, filter: QcFilters = {}) {
    const { params, where } = this.filters(user, filter);
    const result = await this.db.query(`SELECT s.* FROM qc_sessions s ${latestJoin} ${where}
      ORDER BY s.started_at DESC,s.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filter.limit ?? 50, filter.offset ?? 0]);
    return result.rows.map(mapSession);
  }

  private async insertJob(client: Queryable, sessionId: string, stage: QcJob['stage'], transcriptId: string | null, key: string): Promise<QcJob> {
    const result = await client.query(`INSERT INTO qc_processing_jobs(id,session_id,stage,transcript_id,idempotency_key)
      VALUES($1,$2,$3,$4,$5) RETURNING *`, [id('qcjob'), sessionId, stage, transcriptId, key]);
    await client.query('UPDATE qc_sessions SET status=$2,updated_at=NOW() WHERE id=$1', [sessionId, stage === 'transcription' ? 'queued' : 'analysis_queued']);
    return mapJob(result.rows[0]);
  }

  async attachAudio(user: SessionUser, sessionId: string, media: QcMedia) {
    return this.transaction(async client => {
      await this.session(user, sessionId, client, true);
      if (media.sessionId !== sessionId || media.type !== 'audio') throw new QcError('INVALID_MEDIA', 'Invalid media association.');
      const existing = await client.query("SELECT * FROM qc_media WHERE session_id=$1 AND type='audio'", [sessionId]);
      if (existing.rows[0]) {
        if (existing.rows[0].sha256 !== media.sha256) throw new QcError('AUDIO_EXISTS', 'Session audio is immutable; create another session.', 409);
        return mapMedia(existing.rows[0]);
      }
      await client.query(`INSERT INTO qc_media(id,session_id,type,storage_key,storage_bucket,original_filename,mime_type,size,duration,sha256,
        retention_class,retention_reason,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [media.id, sessionId, 'audio', media.storageKey, media.storageBucket,
        media.originalFilename, media.mimeType, media.size, media.duration, media.sha256, media.retentionClass, media.retentionReason, media.expiresAt]);
      return media;
    });
  }

  async ensureInitialTranscription(user: SessionUser, sessionId: string): Promise<QcJob> {
    return this.transaction(async client => {
      await this.session(user, sessionId, client, true);
      const jobs = await client.query('SELECT * FROM qc_processing_jobs WHERE session_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1', [sessionId]);
      return jobs.rows[0] ? mapJob(jobs.rows[0]) : this.insertJob(client, sessionId, 'transcription', null, 'transcription');
    });
  }

  async enqueue(user: SessionUser, sessionId: string, reanalyze = false, idempotencyKey?: string): Promise<QcJob> {
    if (reanalyze && user.role !== 'manager') throw new QcError('FORBIDDEN', 'Only managers can request a new analysis.', 403);
    if (reanalyze && !idempotencyKey) throw new QcError('IDEMPOTENCY_KEY_REQUIRED', 'Re-analysis requires an Idempotency-Key.');
    return this.transaction(async client => {
      await this.session(user, sessionId, client, true);
      const audio = await client.query("SELECT id FROM qc_media WHERE session_id=$1 AND type='audio'", [sessionId]);
      if (!audio.rows.length) throw new QcError('AUDIO_REQUIRED', 'Upload audio before processing.', 409);
      if (reanalyze) {
        const member = await client.query('SELECT 1 FROM qc_dialog_members WHERE session_id=$1', [sessionId]);
        if (member.rows.length) throw new QcError('QC_DIALOG_MEMBER', 'Reanalyze the first recording of the dialog.', 409);
        const prior = await client.query('SELECT * FROM qc_processing_jobs WHERE session_id=$1 AND idempotency_key=$2', [sessionId, `reanalyze:${idempotencyKey}`]);
        if (prior.rows[0]) return mapJob(prior.rows[0]);
      }
      const active = await client.query("SELECT * FROM qc_processing_jobs WHERE session_id=$1 AND status IN ('queued','running')", [sessionId]);
      if (active.rows[0]) return mapJob(active.rows[0]);
      const transcripts = await client.query('SELECT id FROM qc_transcripts WHERE session_id=$1 ORDER BY created_at DESC LIMIT 1', [sessionId]);
      if (reanalyze) {
        if (!transcripts.rows[0]) throw new QcError('TRANSCRIPT_REQUIRED', 'Transcript is not ready.', 409);
        return this.insertJob(client, sessionId, 'analysis', transcripts.rows[0].id, `reanalyze:${idempotencyKey}`);
      }
      const latest = await client.query('SELECT * FROM qc_processing_jobs WHERE session_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1', [sessionId]);
      if (latest.rows[0]?.status === 'failed') {
        const job = latest.rows[0];
        await client.query("UPDATE qc_processing_jobs SET status='queued',attempt=0,available_at=NOW(),lease_token=NULL,lease_expires_at=NULL,completed_at=NULL,updated_at=NOW() WHERE id=$1", [job.id]);
        await client.query('UPDATE qc_sessions SET status=$2,updated_at=NOW() WHERE id=$1', [sessionId, job.stage === 'analysis' ? 'analysis_queued' : 'queued']);
        return mapJob({ ...job, status: 'queued', attempt: 0, lease_token: null });
      }
      if (latest.rows[0]) return mapJob(latest.rows[0]);
      return this.insertJob(client, sessionId, 'transcription', null, 'transcription');
    });
  }

  async getStatus(user: SessionUser, sessionId: string) {
    const session = await this.getSession(user, sessionId);
    const result = await this.db.query('SELECT * FROM qc_processing_jobs WHERE session_id=$1 ORDER BY created_at DESC,id DESC', [sessionId]);
    // Fencing tokens are worker internals and must not be exposed to API callers.
    const jobs = result.rows.map((r: Row) => ({ ...mapJob(r), leaseToken: null }));
    const decision = (await this.db.query(`SELECT s.analysis_disposition,m.anchor_session_id FROM qc_sessions s
      LEFT JOIN qc_dialog_members m ON m.session_id=s.id WHERE s.id=$1`, [sessionId])).rows[0];
    return { sessionId, status: session.status, jobs, latestJob: jobs[0] ?? null,
      analysisDisposition: decision?.analysis_disposition ?? null, dialogSessionId: decision?.anchor_session_id ?? null };
  }

  async readTranscript(transcriptId: string, db: Queryable = this.db): Promise<DialogTranscript> {
    const result = await db.query('SELECT * FROM qc_transcripts WHERE id=$1', [transcriptId]);
    if (!result.rows[0]) throw new QcError('TRANSCRIPT_REQUIRED', 'Transcript not found.', 404);
    const r = result.rows[0];
    const segments = await db.query('SELECT * FROM qc_transcript_segments WHERE transcript_id=$1 ORDER BY position', [transcriptId]);
    return { sessionId: r.session_id, language: r.language, duration: r.duration,
      segments: segments.rows.map((s: Row) => ({ start: s.start_time, end: s.end_time, speaker: s.speaker, text: s.text,
        ...(s.confidence === null ? {} : { confidence: s.confidence }) })) };
  }

  async getTranscript(user: SessionUser, sessionId: string) {
    await this.session(user, sessionId, this.db, false, true);
    const result = await this.db.query('SELECT * FROM qc_transcripts WHERE session_id=$1 ORDER BY created_at DESC LIMIT 1', [sessionId]);
    const r = result.rows[0];
    return r ? { id: r.id, transcript: await this.readTranscript(r.id), metadata: r.technical_metadata, createdAt: iso(r.created_at) } : null;
  }

  async readDialogContext(sessionId: string): Promise<{ context: DialogContext; waiting: boolean; currentStart: string; nextPiece: DialogPiece | null }> {
    const current = (await this.db.query(`SELECT s.*,r.device_id FROM qc_sessions s
      LEFT JOIN audio_qc_recordings r ON r.local_recording_id=s.external_session_id AND r.shop_id=s.shop_id
      WHERE s.id=$1`, [sessionId])).rows[0];
    if (!current) throw new QcError('SESSION_NOT_FOUND', 'QC session not found.', 404);
    const context: DialogContext = { previous: null, next: null };
    const currentStart = iso(current.started_at);
    // The existing tablet recording registry supplies stable device identity.
    // An uploader account alone is insufficient when several tablets share it.
    if (!current.device_id) return { context, waiting: true, currentStart, nextPiece: null };
    let waiting = false;
    let nextPiece: DialogPiece | null = null;
    for (const direction of ['previous', 'next'] as const) {
      const previous = direction === 'previous';
      // Select the immediate recording first. Never skip an untranscribed or
      // incompatible neighbor to borrow a more distant conversation instead.
      const result = await this.db.query(`SELECT s.*,r.device_id AS context_device_id,
        (SELECT t.id FROM qc_transcripts t WHERE t.session_id=s.id ORDER BY t.created_at DESC,t.id DESC LIMIT 1) AS transcript_id
        FROM qc_sessions s LEFT JOIN audio_qc_recordings r
          ON r.local_recording_id=s.external_session_id AND r.shop_id=s.shop_id
        WHERE s.shop_id=$1 AND s.created_by=$2
          AND (r.device_id=$5 OR r.device_id IS NULL)
          AND (s.started_at,s.id) ${previous ? '<' : '>'} ($3::timestamptz,$4::text)
        ORDER BY s.started_at ${previous ? 'DESC' : 'ASC'},s.id ${previous ? 'DESC' : 'ASC'} LIMIT 1`,
      [current.shop_id, current.created_by, current.started_at, current.id, current.device_id]);
      const neighbor = result.rows[0];
      if (!neighbor) { if (!previous) waiting = true; continue; }
      if (!neighbor.context_device_id) { waiting = true; continue; }
      if (neighbor.seller_id !== current.seller_id || neighbor.shift_id !== current.shift_id) continue;
      const end = previous ? neighbor.ended_at : current.ended_at;
      if (!end) continue;
      const gapSeconds = (new Date(previous ? current.started_at : neighbor.started_at).getTime() - new Date(end).getTime()) / 1000;
      // Permit the standard pre-roll overlap but never borrow distant audio.
      if (gapSeconds < -10 || gapSeconds > 120) continue;
      if (!neighbor.transcript_id) {
        if (!['transcription_failed','analysis_failed'].includes(neighbor.status)) waiting = true;
        continue;
      }
      const transcript = await this.readTranscript(neighbor.transcript_id);
      context[direction] = { language: transcript.language, gapSeconds, segments: transcript.segments };
      if (!previous && gapSeconds <= 20 && neighbor.status === 'analysis_queued') {
        nextPiece = { transcriptId: neighbor.transcript_id, startedAt: iso(neighbor.started_at), transcript };
      }
    }
    return { context, waiting, currentStart, nextPiece };
  }

  async readDialogMembers(anchorId: string): Promise<DialogPiece[]> {
    const result = await this.db.query(`SELECT s.started_at,t.id AS transcript_id FROM qc_dialog_members m
      JOIN qc_sessions s ON s.id=m.session_id JOIN qc_transcripts t ON t.session_id=s.id
      WHERE m.anchor_session_id=$1 ORDER BY m.position`, [anchorId]);
    return Promise.all(result.rows.map(async (row: Row) => ({ transcriptId: row.transcript_id,
      startedAt: iso(row.started_at), transcript: await this.readTranscript(row.transcript_id) })));
  }

  async deferAnalysisForContext(job: QcJob, delayMs: number): Promise<boolean> {
    if (job.stage !== 'analysis') return false;
    return this.deferJob(job, delayMs);
  }

  async deferJob(job: QcJob, delayMs: number, error?: QcError): Promise<boolean> {
    return this.transaction(async client => {
      if (!await this.ownedJob(client, job)) return false;
      await client.query(`UPDATE qc_processing_jobs SET status='queued',attempt=GREATEST(0,attempt-1),
        error_code=COALESCE($3,error_code),error_message=COALESCE($4,error_message),
        available_at=NOW()+($2 * INTERVAL '1 millisecond'),lease_token=NULL,lease_expires_at=NULL,updated_at=NOW()
        WHERE id=$1`, [job.id, delayMs, error?.code ?? null, error?.message ?? null]);
      await client.query('UPDATE qc_sessions SET status=$2,updated_at=NOW() WHERE id=$1',
        [job.sessionId, job.stage === 'transcription' ? 'queued' : 'analysis_queued']);
      if (error?.code === 'SPARK_UNAVAILABLE') {
        await client.query(`UPDATE qc_spark_pause SET retry_at=NOW()+($2 * INTERVAL '1 millisecond'),probe_job_id=NULL
          WHERE stage=$1`, [job.stage, delayMs]);
      } else {
        await client.query(`UPDATE qc_spark_pause SET retry_at=NOW()+($2 * INTERVAL '1 millisecond'),probe_job_id=NULL
          WHERE probe_job_id=$1`, [job.id, delayMs]);
      }
      return true;
    });
  }

  async getAnalysis(user: SessionUser, sessionId: string, history = false) {
    await this.session(user, sessionId, this.db, false, true);
    const result = await this.db.query(`SELECT a.* FROM qc_analysis_results a JOIN qc_sessions s ON s.id=a.session_id
      WHERE a.session_id=$1 AND ($2 OR s.analysis_disposition IS DISTINCT FROM 'insufficient_data')
      ORDER BY version DESC ${history ? '' : 'LIMIT 1'}`, [sessionId, history]);
    const mapped = result.rows.map((r: Row) => {
      const { dialogSources, claimEvidence, fragmentEvidence, ...metadata } = r.technical_metadata as {
        dialogSources?: DialogSource[]; claimEvidence?: AnalysisResult['claimEvidence'];
        fragmentEvidence?: AnalysisResult['fragmentEvidence']; [key: string]: unknown;
      };
      const structuredResult = r.structured_result as AnalysisResult['analysis'];
      const projectEvidence = (findings: typeof structuredResult.problems) => findings.map(finding => ({ ...finding,
        evidence: finding.evidence.flatMap(evidence => {
          const source = dialogSources?.[evidence.segmentIndex];
          return source?.sessionId === sessionId ? [{ ...evidence, segmentIndex: source.segmentIndex }] : [];
        }),
      }));
      const locate = (evidence: typeof structuredResult.problems[number]['evidence'][number]) => ({ quote: evidence.quote,
        ...dialogSources?.[evidence.segmentIndex] });
      return { id: r.id, sessionId: r.session_id, transcriptId: r.transcript_id,
      provider: r.provider, model: r.model, promptVersion: r.prompt_version, scorecardVersion: r.scorecard_version,
      schemaVersion: r.schema_version, overallScore: r.overall_score, qualityClass: r.quality_class,
      version: r.version,
      customerSentiment: r.customer_sentiment, customerSatisfaction: r.customer_satisfaction,
      structuredResult: dialogSources ? { ...structuredResult, problems: projectEvidence(structuredResult.problems),
        violations: projectEvidence(structuredResult.violations) } : structuredResult,
      ...(dialogSources ? { dialog: { sessionIds: [...new Set(dialogSources.map(source => source.sessionId))],
        evidence: [...structuredResult.problems, ...structuredResult.violations].map(finding => ({ type: finding.type,
          description: finding.description, evidence: finding.evidence.map(locate) })),
        claims: Object.entries(claimEvidence ?? {}).map(([claim, evidence]) => ({ claim, evidence: evidence.map(locate) })),
      } } : {}), metadata, analyzedAt: iso(r.analyzed_at) };
    });
    return history ? mapped : mapped[0] ?? null;
  }

  async getMedia(sessionId: string): Promise<QcMedia> {
    const result = await this.db.query("SELECT * FROM qc_media WHERE session_id=$1 AND type='audio'", [sessionId]);
    if (!result.rows[0]) throw new QcError('AUDIO_REQUIRED', 'Audio not found.', 409);
    return mapMedia(result.rows[0]);
  }

  async claimJob(maxAttempts: number, leaseMs: number, stage?: QcJob['stage']): Promise<QcJob | null> {
    return this.transaction(async client => {
      const exhausted = await client.query(`UPDATE qc_processing_jobs SET status='failed',error_code='PROCESSING_LEASE_EXPIRED',
        error_message='Processing lease expired after the last attempt.',lease_token=NULL,lease_expires_at=NULL,completed_at=NOW(),updated_at=NOW()
        WHERE status='running' AND lease_expires_at<NOW() AND attempt >= $1
          AND ($2::text IS NULL OR stage=$2) RETURNING session_id,stage`, [maxAttempts, stage ?? null]);
      for (const r of exhausted.rows) {
        await client.query('UPDATE qc_sessions SET status=$2,updated_at=NOW() WHERE id=$1', [r.session_id, `${r.stage}_failed`]);
        await client.query(`UPDATE qc_media SET retention_class='bad',retention_reason='Failed processing retained for diagnosis.',
          expires_at=NOW()+($2 * INTERVAL '1 millisecond')
          WHERE session_id=$1 AND type='audio' AND pinned_at IS NULL AND deleted_at IS NULL`,
        [r.session_id, qcConfig.retentionBadHours * 60 * 60 * 1000]);
      }
      const pause = qcConfig.sttProvider === 'nexara' && stage !== 'analysis'
        ? (await client.query(`SELECT paused_at,retry_at<=NOW() AS probe_due
          FROM qc_nexara_pause WHERE singleton FOR UPDATE`)).rows[0]
        : null;
      const sparkStages = [
        ...(qcConfig.sttProvider === 'spark' && stage !== 'analysis' ? ['transcription'] : []),
        ...(qcConfig.llmProvider === 'spark' && stage !== 'transcription' ? ['analysis'] : []),
      ];
      const sparkPauses = sparkStages.length ? (await client.query(
        `SELECT stage,retry_at,retry_at>NOW() AS blocked FROM qc_spark_pause
         WHERE stage=ANY($1::text[]) ORDER BY stage FOR UPDATE`, [sparkStages])).rows : [];
      const result = await client.query(`SELECT j.* FROM qc_processing_jobs j
        WHERE ((j.status='queued' AND j.available_at<=NOW())
          OR (j.status='running' AND j.lease_expires_at<NOW() AND j.attempt<$1))
          AND (j.stage<>'transcription' OR $2::boolean)
          AND ($3::text IS NULL OR j.stage=$3)
          AND NOT (j.stage=ANY($4::text[]))
        ORDER BY j.available_at,j.created_at,j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
      [maxAttempts, !pause?.paused_at || pause.probe_due, stage ?? null,
        sparkPauses.filter(row => row.blocked).map(row => row.stage)]);
      if (!result.rows[0]) return null;
      const r = result.rows[0];
      const token = randomUUID();
      const updated = await client.query(`UPDATE qc_processing_jobs SET status='running',attempt=attempt+1,
        lease_token=$2,lease_expires_at=NOW()+($3 * INTERVAL '1 millisecond'),started_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING *`, [r.id, token, leaseMs]);
      if (pause?.paused_at && r.stage === 'transcription') {
        await client.query(`UPDATE qc_nexara_pause SET retry_at=NOW()+($2 * INTERVAL '1 millisecond'),probe_job_id=$1
          WHERE singleton`, [r.id, leaseMs]);
      }
      if (sparkPauses.some(row => row.stage === r.stage && row.retry_at !== null)) {
        await client.query(`UPDATE qc_spark_pause SET retry_at=NOW()+($3 * INTERVAL '1 millisecond'),probe_job_id=$2
          WHERE stage=$1`, [r.stage, r.id, leaseMs]);
      }
      await client.query('UPDATE qc_sessions SET status=$2,updated_at=NOW() WHERE id=$1', [r.session_id, r.stage === 'transcription' ? 'transcribing' : 'analyzing']);
      return mapJob(updated.rows[0]);
    });
  }

  private async ownedJob(client: Queryable, job: QcJob): Promise<boolean> {
    const result = await client.query(`SELECT id FROM qc_processing_jobs
      WHERE id=$1 AND status='running' AND lease_token=$2 AND lease_expires_at>NOW() FOR UPDATE`, [job.id, job.leaseToken]);
    return result.rows.length > 0;
  }

  private async clearSparkProbe(client: Queryable, job: QcJob) {
    await client.query('UPDATE qc_spark_pause SET retry_at=NULL,probe_job_id=NULL WHERE probe_job_id=$1', [job.id]);
  }

  async deferTranscriptionForBalance(job: QcJob, cooldownMs: number): Promise<boolean> {
    return this.transaction(async client => {
      if (job.stage !== 'transcription' || !await this.ownedJob(client, job)) return false;
      await client.query(`UPDATE qc_nexara_pause SET paused_at=COALESCE(paused_at,NOW()),
        retry_at=NOW()+($1 * INTERVAL '1 millisecond'),probe_job_id=NULL WHERE singleton`, [cooldownMs]);
      await client.query(`UPDATE qc_processing_jobs SET status='queued',attempt=GREATEST(attempt-1,0),
        error_code='NEXARA_BALANCE_ERROR',error_message='Transcription paused until Nexara balance is available.',
        available_at=NOW(),lease_token=NULL,lease_expires_at=NULL,updated_at=NOW() WHERE id=$1`, [job.id]);
      await client.query("UPDATE qc_sessions SET status='queued',updated_at=NOW() WHERE id=$1", [job.sessionId]);
      return true;
    });
  }

  async completeTranscription(job: QcJob, media: QcMedia, result: SttResult): Promise<boolean> {
    return this.transaction(async client => {
      if (!await this.ownedJob(client, job)) return false;
      if (job.stage !== 'transcription' || media.sessionId !== job.sessionId || result.transcript.sessionId !== job.sessionId) {
        throw new QcError('TRANSCRIPT_INVALID', 'Invalid transcript association.');
      }
      const transcriptId = id('qct');
      await client.query(`INSERT INTO qc_transcripts(id,session_id,media_id,provider,provider_model,language,duration,raw_result,technical_metadata)
        VALUES($1,$2,$3,$4,$5,$6,$7,NULL,$8::jsonb)`, [transcriptId, job.sessionId, media.id, result.metadata.provider, result.metadata.model,
        result.transcript.language, result.transcript.duration, JSON.stringify(technicalMetadata(result.metadata))]);
      for (const [position, segment] of result.transcript.segments.entries()) {
        await client.query(`INSERT INTO qc_transcript_segments(id,transcript_id,position,start_time,end_time,speaker,text,confidence)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id('qcs'), transcriptId, position, segment.start, segment.end, segment.speaker, segment.text, segment.confidence ?? null]);
      }
      await client.query("UPDATE qc_processing_jobs SET status='completed',lease_token=NULL,lease_expires_at=NULL,error_code=NULL,error_message=NULL,completed_at=NOW(),updated_at=NOW() WHERE id=$1", [job.id]);
      await client.query('UPDATE qc_nexara_pause SET paused_at=NULL,retry_at=NULL,probe_job_id=NULL WHERE probe_job_id=$1', [job.id]);
      await this.clearSparkProbe(client, job);
      await this.insertJob(client, job.sessionId, 'analysis', transcriptId, `analysis:${transcriptId}`);
      return true;
    });
  }

  async completeUnscoredAnalysis(job: QcJob, reason: 'short_or_unreliable' | 'incomplete_or_unconfirmed' | 'neighbor_already_processed'): Promise<boolean> {
    return this.transaction(async client => {
      if (job.stage !== 'analysis' || !await this.ownedJob(client, job)) return false;
      await client.query(`UPDATE qc_processing_jobs SET status='completed',lease_token=NULL,lease_expires_at=NULL,
        error_code='QC_INSUFFICIENT_DATA',error_message=$2,completed_at=NOW(),updated_at=NOW() WHERE id=$1`, [job.id, reason]);
      await client.query(`UPDATE qc_sessions SET status='completed',analysis_disposition='insufficient_data',updated_at=NOW()
        WHERE id=$1`, [job.sessionId]);
      await this.clearSparkProbe(client, job);
      await client.query(`UPDATE qc_media SET retention_class='standard',retention_reason='Analysis has insufficient data.',
        expires_at=GREATEST(expires_at,NOW()+($2 * INTERVAL '1 hour'))
        WHERE session_id=$1 AND type='audio' AND pinned_at IS NULL AND deleted_at IS NULL`, [job.sessionId, qcConfig.retentionStandardHours]);
      return true;
    });
  }

  async completeAnalysis(job: QcJob, result: AnalysisResult, assembly?: DialogAssembly): Promise<boolean> {
    return this.transaction(async client => {
      if (!await this.ownedJob(client, job)) return false;
      if (job.stage !== 'analysis' || !job.transcriptId) throw new QcError('PROCESSING_INTERNAL_ERROR', 'Invalid analysis job.', 500);
      const transcript = assembly?.transcript ?? await this.readTranscript(job.transcriptId, client);
      const analysis = validateAnalysis(result.analysis, transcript);
      if (!result.promptVersion.trim() || !result.scorecardVersion.trim() || result.schemaVersion !== analysis.schemaVersion) {
        throw new QcError('ANALYSIS_VERSION_INVALID', 'Analysis version metadata is invalid.', 502, true);
      }
      const members = assembly?.pieces.slice(1) ?? [];
      const memberIds = members.map(piece => piece.transcript.sessionId);
      const existing = (await client.query(`SELECT session_id FROM qc_dialog_members WHERE anchor_session_id=$1
        ORDER BY position`, [job.sessionId])).rows.map(row => row.session_id);
      if (existing.length && JSON.stringify(existing) !== JSON.stringify(memberIds)) return false;
      if (!existing.length && memberIds.length) {
        const joined = await client.query(`SELECT j.id,j.session_id,j.transcript_id FROM qc_processing_jobs j
          WHERE j.session_id=ANY($1::text[]) AND j.stage='analysis' AND j.status='queued'
            AND NOT EXISTS (SELECT 1 FROM qc_analysis_results a WHERE a.session_id=j.session_id)
          ORDER BY j.session_id FOR UPDATE OF j`, [memberIds]);
        if (joined.rows.length !== members.length || !members.every(piece => joined.rows.some(row =>
          row.session_id === piece.transcript.sessionId && row.transcript_id === piece.transcriptId))) return false;
        for (const [index, memberId] of memberIds.entries()) {
          await client.query('INSERT INTO qc_dialog_members(session_id,anchor_session_id,position) VALUES($1,$2,$3)',
            [memberId, job.sessionId, index + 1]);
        }
        await client.query(`UPDATE qc_processing_jobs SET status='completed',error_code=NULL,error_message=NULL,
          completed_at=NOW(),updated_at=NOW() WHERE id=ANY($1::text[])`, [joined.rows.map(row => row.id)]);
        await client.query(`UPDATE qc_sessions SET status='completed',analysis_disposition='included_in_dialog',updated_at=NOW()
          WHERE id=ANY($1::text[])`, [memberIds]);
      }
      const analysisId = id('qca');
      const nextVersion = await client.query('SELECT COALESCE(MAX(version),0)+1 AS version FROM qc_analysis_results WHERE session_id=$1', [job.sessionId]);
      const qualityClass = classifyQuality(analysis.quality.overallScore, { good: qcConfig.qualityGoodThreshold, neutral: qcConfig.qualityNeutralThreshold });
      const retention = retentionForAnalysis(analysis, qualityClass, {
        standardMs: qcConfig.retentionStandardHours * 60 * 60 * 1000,
        badMs: qcConfig.retentionBadHours * 60 * 60 * 1000,
        interestingMs: qcConfig.retentionInterestingHours * 60 * 60 * 1000,
      });
      await client.query(`INSERT INTO qc_analysis_results(id,session_id,transcript_id,job_id,provider,model,prompt_version,scorecard_version,schema_version,
        version,overall_score,quality_class,customer_sentiment,customer_satisfaction,has_conflict,has_complaint,has_objection,violations_count,
        critical_violations_count,structured_result,technical_metadata)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21::jsonb)`,
      [analysisId, job.sessionId, job.transcriptId, job.id, result.metadata.provider, result.metadata.model, result.promptVersion,
        result.scorecardVersion, result.schemaVersion, Number(nextVersion.rows[0].version), analysis.quality.overallScore, qualityClass, analysis.customer.sentiment,
        analysis.customer.satisfaction, analysis.dialog.hasConflict, analysis.dialog.hasComplaint, analysis.dialog.hasObjection,
        analysis.violations.length, analysis.violations.filter(v => v.severity === 'critical').length,
        JSON.stringify(analysis), JSON.stringify({ ...technicalMetadata(result.metadata),
          ...(assembly ? { dialogSources: assembly.sources, claimEvidence: result.claimEvidence } : {}),
          ...(result.scoreScope ? { scoreScope: result.scoreScope, fragmentEvidence: result.fragmentEvidence } : {}) })]);
      for (const [key, criterion] of Object.entries(analysis.quality.criteria)) {
        await client.query(`INSERT INTO qc_criterion_scores(id,analysis_id,criterion_key,score,max_score,status,comment)
          VALUES($1,$2,$3,$4,$5,$6,$7)`, [id('qcc'), analysisId, key, criterion.score, criterion.maxScore, criterion.status, criterion.comment]);
      }
      await client.query("UPDATE qc_processing_jobs SET status='completed',lease_token=NULL,lease_expires_at=NULL,error_code=NULL,error_message=NULL,completed_at=NOW(),updated_at=NOW() WHERE id=$1", [job.id]);
      await this.clearSparkProbe(client, job);
      await client.query("UPDATE qc_sessions SET status='completed',analysis_disposition='scored',updated_at=NOW() WHERE id=$1", [job.sessionId]);
      await client.query(`UPDATE qc_media SET retention_class=$2,retention_reason=$3,
        expires_at=NOW()+($4 * INTERVAL '1 millisecond')
        WHERE session_id=ANY($1::text[]) AND type='audio' AND pinned_at IS NULL AND deleted_at IS NULL`,
      [[job.sessionId, ...memberIds], retention.retentionClass, retention.retentionReason, retention.retentionMs]);
      return true;
    });
  }

  async failJob(job: QcJob, error: QcError, maxAttempts: number, retryBaseMs: number): Promise<boolean> {
    return this.transaction(async client => {
      if (!await this.ownedJob(client, job)) return false;
      const retry = error.retryable && job.attempt < maxAttempts;
      const backoff = Math.min(retryBaseMs * 2 ** (job.attempt - 1), 300_000);
      await this.clearSparkProbe(client, job);
      if (job.stage === 'transcription') {
        // An empty recognition response still proves that the provider accepted the audio.
        await client.query(`UPDATE qc_nexara_pause SET probe_job_id=NULL,
          paused_at=CASE WHEN $2 THEN NULL ELSE paused_at END,
          retry_at=CASE WHEN $2 THEN NULL ELSE NOW()+INTERVAL '5 minutes' END WHERE probe_job_id=$1`,
        [job.id, error.code === 'NEXARA_EMPTY_TRANSCRIPT']);
      }
      await client.query(`UPDATE qc_processing_jobs SET status=$2,error_code=$3,error_message=$4,
        available_at=NOW()+($5 * INTERVAL '1 millisecond'),lease_token=NULL,lease_expires_at=NULL,
        completed_at=CASE WHEN $2='failed' THEN NOW() ELSE NULL END,updated_at=NOW() WHERE id=$1`,
      [job.id, retry ? 'queued' : 'failed', error.code, error.message, backoff]);
      await client.query('UPDATE qc_sessions SET status=$2,updated_at=NOW() WHERE id=$1',
        [job.sessionId, retry ? (job.stage === 'transcription' ? 'queued' : 'analysis_queued') : `${job.stage}_failed`]);
      if (!retry) {
        await client.query(`UPDATE qc_media SET retention_class='bad',retention_reason='Failed processing retained for diagnosis.',
          expires_at=NOW()+($2 * INTERVAL '1 millisecond')
          WHERE session_id=$1 AND type='audio' AND pinned_at IS NULL AND deleted_at IS NULL`,
        [job.sessionId, qcConfig.retentionBadHours * 60 * 60 * 1000]);
      }
      return true;
    });
  }

  async getAudioInfo(user: SessionUser, sessionId: string): Promise<QcMedia> {
    await this.session(user, sessionId, this.db, false, true);
    const result = await this.db.query("SELECT * FROM qc_media WHERE session_id=$1 AND type='audio'", [sessionId]);
    if (!result.rows[0]) throw new QcError('AUDIO_REQUIRED', 'Audio not found.', 404);
    return mapMedia(result.rows[0]);
  }

  async setAudioPinned(user: SessionUser, sessionId: string, pinned: boolean): Promise<QcMedia> {
    if (user.role !== 'manager') throw new QcError('FORBIDDEN', 'Only managers can change audio retention.', 403);
    const session = await this.session(user, sessionId, this.db, false, true);
    let retentionClass = 'standard';
    let retentionReason = 'Routine dialog restored to the standard retention policy.';
    let retentionMs = qcConfig.retentionStandardHours * 60 * 60 * 1000;
    if (!pinned) {
      const latest = await this.db.query(`SELECT quality_class,structured_result
        FROM qc_analysis_results WHERE session_id=$1 ORDER BY version DESC LIMIT 1`, [sessionId]);
      const analysis = latest.rows[0];
      if (session.status === 'transcription_failed' || session.status === 'analysis_failed') {
        retentionClass = 'bad'; retentionReason = 'Failed processing retained for diagnosis.';
        retentionMs = qcConfig.retentionBadHours * 60 * 60 * 1000;
      } else if (analysis) {
        const policy = retentionForAnalysis(analysis.structured_result, analysis.quality_class, {
          standardMs: qcConfig.retentionStandardHours * 60 * 60 * 1000,
          badMs: qcConfig.retentionBadHours * 60 * 60 * 1000,
          interestingMs: qcConfig.retentionInterestingHours * 60 * 60 * 1000,
        });
        retentionClass = policy.retentionClass; retentionReason = policy.retentionReason;
        retentionMs = policy.retentionMs;
      }
    }
    const result = await this.db.query(`UPDATE qc_media SET
      retention_class=CASE WHEN $3 THEN 'pinned' ELSE $4 END,
      retention_reason=CASE WHEN $3 THEN 'Pinned by a manager.' ELSE $5 END,
      pinned_at=CASE WHEN $3 THEN NOW() ELSE NULL END,
      pinned_by=CASE WHEN $3 THEN $2 ELSE NULL END,
      expires_at=CASE WHEN $3 THEN NULL ELSE NOW()+($6 * INTERVAL '1 millisecond') END
      WHERE session_id=$1 AND type='audio' AND deleted_at IS NULL AND delete_claim_token IS NULL RETURNING *`,
    [sessionId, user.id, pinned, retentionClass, retentionReason, retentionMs]);
    if (!result.rows[0]) throw new QcError('AUDIO_EXPIRED', 'Audio has already been removed by the retention policy.', 410);
    return mapMedia(result.rows[0]);
  }

  async claimExpiredMedia(limit: number): Promise<{ media: QcMedia; claimToken: string }[]> {
    const claimToken = randomUUID();
    const result = await this.db.query(`WITH candidates AS (
        SELECT m.id FROM qc_media m
        WHERE m.deleted_at IS NULL AND m.pinned_at IS NULL AND m.expires_at<=NOW()
          AND (m.delete_claim_token IS NULL OR m.delete_claimed_at<NOW()-INTERVAL '15 minutes')
          AND NOT EXISTS (SELECT 1 FROM qc_processing_jobs j WHERE j.session_id=m.session_id AND j.status IN ('queued','running'))
        ORDER BY m.expires_at,m.id FOR UPDATE SKIP LOCKED LIMIT $1
      )
      UPDATE qc_media m SET delete_claim_token=$2,delete_claimed_at=NOW()
      FROM candidates c WHERE m.id=c.id RETURNING m.*`, [limit, claimToken]);
    return result.rows.map((row: Row) => ({ media: mapMedia(row), claimToken }));
  }

  async markMediaDeleted(mediaId: string, claimToken: string): Promise<void> {
    await this.db.query(`UPDATE qc_media SET deleted_at=NOW(),retention_reason=retention_reason || ' Audio object deleted.'
      ,delete_claim_token=NULL,delete_claimed_at=NULL
      WHERE id=$1 AND delete_claim_token=$2 AND deleted_at IS NULL AND pinned_at IS NULL AND expires_at<=NOW()`, [mediaId, claimToken]);
  }

  async releaseMediaDeleteClaim(mediaId: string, claimToken: string): Promise<void> {
    await this.db.query(`UPDATE qc_media SET delete_claim_token=NULL,delete_claimed_at=NULL
      WHERE id=$1 AND delete_claim_token=$2 AND deleted_at IS NULL`, [mediaId, claimToken]);
  }

  async operations(day: string | null = null) {
    const result = await this.db.query(`WITH day AS (
        SELECT COALESCE($1::date,(NOW() AT TIME ZONE 'Europe/Moscow')::date) AS date
      ), bounds AS (
        SELECT date,date::timestamp AT TIME ZONE 'Europe/Moscow' AS start_at,
          (date+1)::timestamp AT TIME ZONE 'Europe/Moscow' AS end_at FROM day
      ), recordings AS (
        SELECT r.shop_id,COUNT(*)::int AS count,COUNT(*) FILTER(WHERE r.ml_session_id IS NULL)::int AS no_session
        FROM audio_qc_recordings r CROSS JOIN bounds b WHERE r.started_at>=b.start_at AND r.started_at<b.end_at GROUP BY r.shop_id
      ), processing AS (
        SELECT s.shop_id,COUNT(*)::int AS received,
          COUNT(*) FILTER(WHERE COALESCE(f.has_transcript,FALSE))::int AS transcribed,
          COUNT(*) FILTER(WHERE s.status='transcription_failed')::int AS transcription_failed,
          COUNT(*) FILTER(WHERE s.status='analysis_failed')::int AS analysis_failed,
          COUNT(*) FILTER(WHERE s.analysis_disposition='insufficient_data')::int AS insufficient_data,
          COUNT(*) FILTER(WHERE s.analysis_disposition='included_in_dialog')::int AS included_in_dialog,
          COUNT(*) FILTER(WHERE COALESCE(f.has_score,FALSE) AND s.analysis_disposition IS DISTINCT FROM 'insufficient_data')::int AS scored
        FROM qc_sessions s CROSS JOIN bounds b LEFT JOIN LATERAL (
          SELECT EXISTS(SELECT 1 FROM qc_transcripts t WHERE t.session_id=s.id) AS has_transcript,
            EXISTS(SELECT 1 FROM qc_analysis_results a WHERE a.session_id=s.id) AS has_score
        ) f ON TRUE WHERE s.started_at>=b.start_at AND s.started_at<b.end_at GROUP BY s.shop_id
      ), pending AS (
        SELECT s.shop_id,COUNT(*) FILTER(WHERE j.stage='transcription')::int AS transcription,
          COUNT(*) FILTER(WHERE j.stage='analysis')::int AS analysis,MIN(j.created_at) AS oldest
        FROM qc_processing_jobs j JOIN qc_sessions s ON s.id=j.session_id WHERE j.status IN ('queued','running') GROUP BY s.shop_id
      ), shops AS (
        SELECT shop_id FROM audio_qc_policies UNION SELECT shop_id FROM users WHERE role='store_tablet' AND shop_id IS NOT NULL
        UNION SELECT shop_id FROM recordings UNION SELECT shop_id FROM processing UNION SELECT shop_id FROM pending
      )
      SELECT b.date::text AS date,NOW() AS checked_at,n.paused_at,n.retry_at,n.probe_job_id IS NOT NULL AS probe_in_flight,
        shop.shop_id,COALESCE(p.enabled,FALSE) AS enabled,p.mode,h.last_seen_at,COALESCE(h.online_count,0) AS online_count,
        COALESCE(h.queue_size,0) AS device_queue,COALESCE(h.is_recording,FALSE) AS recording_now,h.last_upload_at,
        recent.started_at AS last_received_at,COALESCE(r.count,0) AS recordings,COALESCE(r.no_session,0) AS no_session,
        COALESCE(a.received,0) AS received,COALESCE(a.transcribed,0) AS transcribed,
        COALESCE(a.transcription_failed,0) AS transcription_failed,COALESCE(a.analysis_failed,0) AS analysis_failed,
        COALESCE(a.insufficient_data,0) AS insufficient_data,COALESCE(a.included_in_dialog,0) AS included_in_dialog,
        COALESCE(a.scored,0) AS scored,COALESCE(q.transcription,0) AS transcription_pending,
        COALESCE(q.analysis,0) AS analysis_pending,q.oldest AS oldest_pending_at
      FROM bounds b CROSS JOIN qc_nexara_pause n LEFT JOIN shops shop ON TRUE
      LEFT JOIN audio_qc_policies p ON p.shop_id=shop.shop_id
      LEFT JOIN recordings r ON r.shop_id=shop.shop_id LEFT JOIN processing a ON a.shop_id=shop.shop_id
      LEFT JOIN pending q ON q.shop_id=shop.shop_id
      LEFT JOIN LATERAL (SELECT started_at FROM qc_sessions WHERE shop_id=shop.shop_id ORDER BY started_at DESC LIMIT 1) recent ON TRUE
      LEFT JOIN LATERAL (
        SELECT MAX(last_seen_at) AS last_seen_at,MAX(last_upload_at) AS last_upload_at,
          COUNT(*) FILTER(WHERE last_seen_at>=NOW()-INTERVAL '90 seconds')::int AS online_count,
          SUM(queue_size) FILTER(WHERE last_seen_at>=NOW()-INTERVAL '90 seconds')::int AS queue_size,
          BOOL_OR(is_recording AND last_seen_at>=NOW()-INTERVAL '90 seconds') AS is_recording
        FROM audio_qc_device_heartbeats WHERE shop_id=shop.shop_id
      ) h ON TRUE ORDER BY shop.shop_id`, [day]);
    const snapshot = result.rows[0];
    return { day: snapshot.date, timezone: 'Europe/Moscow', checkedAt: iso(snapshot.checked_at),
      nexara: { pausedAt: snapshot.paused_at ? iso(snapshot.paused_at) : null, retryAt: snapshot.retry_at ? iso(snapshot.retry_at) : null,
        probeInFlight: snapshot.probe_in_flight },
      shops: result.rows.filter((row: Row) => row.shop_id !== null).map((row: Row) => ({ shopId: row.shop_id, recordingEnabled: row.enabled, mode: row.mode,
        onlineDevices: row.online_count, lastHeartbeatAt: row.last_seen_at ? iso(row.last_seen_at) : null,
        localQueue: row.device_queue, recordingNow: row.recording_now,
        lastUploadAt: row.last_upload_at ? iso(row.last_upload_at) : null,
        lastReceivedAt: row.last_received_at ? iso(row.last_received_at) : null,
        recordings: row.recordings, withoutSession: row.no_session, received: row.received, transcribed: row.transcribed,
        transcriptionFailed: row.transcription_failed, analysisFailed: row.analysis_failed,
        insufficientData: row.insufficient_data, includedInDialog: row.included_in_dialog, scored: row.scored,
        transcriptionPending: row.transcription_pending, analysisPending: row.analysis_pending,
        oldestPendingAt: row.oldest_pending_at ? iso(row.oldest_pending_at) : null,
      })) };
  }

  async analytics(user: SessionUser, kind: 'overview' | 'trends' | 'criteria' | 'sellers' | 'shops', filter: QcFilters = {}) {
    const { params, where } = this.filters(user, filter, true);
    const base = `FROM qc_sessions s ${latestJoin} ${where}`;
    const metrics = `COUNT(*) FILTER(WHERE s.analysis_disposition IS DISTINCT FROM 'included_in_dialog')::int AS "totalDialogs",
      COUNT(*) FILTER(WHERE s.analysis_disposition='insufficient_data')::int AS "insufficientData",
      COUNT(a.id)::int AS "processedDialogs",AVG(a.overall_score) AS "averageScore",
      COUNT(*) FILTER(WHERE a.quality_class='good')::int AS good,COUNT(*) FILTER(WHERE a.quality_class='neutral')::int AS neutral,
      COUNT(*) FILTER(WHERE a.quality_class='bad')::int AS bad,
      COUNT(*) FILTER(WHERE a.has_conflict)::int AS conflicts,COUNT(*) FILTER(WHERE a.has_complaint)::int AS complaints,
      COALESCE(SUM(a.violations_count),0)::int AS violations,COALESCE(SUM(a.critical_violations_count),0)::int AS "criticalViolations"`;
    if (kind === 'overview') {
      const result = await this.db.query(`SELECT ${metrics} ${base}`, params);
      const r = result.rows[0];
      return { ...r, goodPercentage: r.processedDialogs ? r.good * 100 / r.processedDialogs : 0,
        neutralPercentage: r.processedDialogs ? r.neutral * 100 / r.processedDialogs : 0,
        badPercentage: r.processedDialogs ? r.bad * 100 / r.processedDialogs : 0 };
    }
    if (kind === 'criteria') {
      const result = await this.db.query(`SELECT c.criterion_key AS "criterionKey",AVG(c.score) FILTER(WHERE c.status<>'not_applicable') AS "averageScore",
        MAX(c.max_score) AS "maxScore",COUNT(*) FILTER(WHERE c.status<>'not_applicable')::int AS "evaluatedCount"
        FROM qc_sessions s ${latestJoin} JOIN qc_criterion_scores c ON c.analysis_id=a.id ${where} GROUP BY c.criterion_key ORDER BY c.criterion_key`, params);
      return result.rows;
    }
    if (kind === 'trends') {
      const interval = filter.interval ?? 'day';
      if (!['day','week','month'].includes(interval)) throw new QcError('INVALID_INTERVAL', 'Unsupported analytics interval.');
      const result = await this.db.query(`SELECT to_char(date_trunc($${params.length + 1},s.started_at AT TIME ZONE 'Europe/Moscow'),'YYYY-MM-DD') AS date,
        ${metrics} ${base} GROUP BY 1 ORDER BY 1`, [...params, interval]);
      return result.rows;
    }
    const group = kind === 'sellers' ? 'seller_id' : 'shop_id';
    const result = await this.db.query(`SELECT s.${group} AS id,${metrics} ${base} GROUP BY s.${group} ORDER BY s.${group}`, params);
    return result.rows;
  }
}
