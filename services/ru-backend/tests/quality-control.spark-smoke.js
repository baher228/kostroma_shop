// Explicit opt-in. Exercises the normal QC HTTP route and queue against Spark,
// with an isolated PGlite database and synthetic audio in process memory.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const express = require('express');
const { createQcTestDatabase } = require('./quality-control.db-helper');
const { registerQualityControlRoutes } = require('../dist/routes/qualityControlRoutes');
const { QualityControlRepository } = require('../dist/repositories/qualityControlRepository');
const { QualityControlService } = require('../dist/services/qualityControlService');
const { QualityControlWorker } = require('../dist/quality-control/worker');
const { SparkTransport, SparkSttProvider, SparkAnalysisProvider } = require('../dist/quality-control/sparkProvider');

let checkpoint = 'setup';

async function main() {
  const { QC_SPARK_API_URL, QC_SPARK_API_KEY, QC_SPARK_HTTP_PROXY } = process.env;
  const model = process.env.QC_SPARK_LLM_MODEL || 'qwen3-4b-instruct-q4km';
  assert.ok(QC_SPARK_API_URL && QC_SPARK_API_KEY && process.argv[2], 'Specify Spark credentials and a synthetic WAV');
  assert.ok(!process.env.QC_TEST_DATABASE_URL, 'The Smoke test uses an isolated local database');
  const { db } = await createQcTestDatabase();
  const transport = new SparkTransport({ baseUrl: QC_SPARK_API_URL, apiKey: QC_SPARK_API_KEY, proxyUrl: QC_SPARK_HTTP_PROXY });
  const repository = new QualityControlRepository(db);
  const data = new Map();
  const storage = {
    bucket: 'smoke-test',
    async put(key, value) { data.set(key, Buffer.from(value)); },
    async get(key) { return data.get(key); },
    async remove(key) { data.delete(key); },
  };
  const user = { id: 'u_manager_01', role: 'manager', shopId: null };
  const worker = new QualityControlWorker({
    repository, storage, maxAttempts: 1, retryBaseMs: 1, leaseMs: 900000, pollIntervalMs: 50, scoreWholeDialogs: true,
    stt: new SparkSttProvider(transport, 360000),
    analysis: new SparkAnalysisProvider(transport, {
      model, timeoutMs: 240000, maxTranscriptChars: 24000, maxTokens: 3072, requireClaimEvidence: true,
    }),
  });
  const app = express();
  app.use(express.json());
  registerQualityControlRoutes(app, {
    enabled: true, service: new QualityControlService(repository, storage, 50 * 1024 * 1024),
    auth: (request, _response, next) => { request.user = user; next(); },
  });
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/quality-control/sessions`;
  try {
    checkpoint = 'spark-readiness';
    const ready = await transport.json('ready', 12000);
    assert.deepEqual(ready, { stt: 'ready', llm: 'ready', model });
    const startedAt = new Date(Date.now() - 60000).toISOString();
    checkpoint = 'create-session';
    const created = await fetch(base, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shopId: 'shop_main', startedAt, endedAt: new Date().toISOString(), externalSessionId: 'qc-control-wav' }),
    });
    assert.equal(created.status, 201);
    const { session } = await created.json();
    const form = new FormData();
    form.set('file', new Blob([await readFile(process.argv[2])], { type: 'audio/wav' }), 'control.wav');
    checkpoint = 'upload-audio';
    assert.equal((await fetch(`${base}/${session.id}/audio`, { method: 'POST', body: form })).status, 202);
    checkpoint = 'transcription';
    const sttStarted = performance.now();
    assert.equal(await worker.runOnce('transcription'), true);
    const transcript = await (await fetch(`${base}/${session.id}/transcript`)).json();
    const { segments } = transcript.transcript;
    assert.ok(new Set(segments.map(segment => segment.speaker).filter(speaker => speaker !== 'unknown')).size >= 2);
    assert.ok(segments.every(segment => segment.start < segment.end));
    console.log(JSON.stringify({ stt: 'completed', speakers: new Set(segments.map(segment => segment.speaker)).size,
      segments: segments.length, elapsedMs: Math.round(performance.now() - sttStarted) }));
    const llmStarted = performance.now();
    checkpoint = 'analysis';
    assert.equal(await worker.runOnce('analysis'), true);
    const status = await (await fetch(`${base}/${session.id}/status`)).json();
    assert.equal(status.status, 'completed', JSON.stringify({ status: status.status, code: status.latestJob?.errorCode }));
    const result = await fetch(`${base}/${session.id}/analysis`);
    assert.equal(result.status, 200, JSON.stringify({
      status: status.status, code: status.latestJob?.errorCode, disposition: status.analysisDisposition,
    }));
    const { analysis } = await result.json();
    assert.equal(analysis.provider, 'spark');
    assert.ok(Number.isFinite(analysis.overallScore));
    console.log(JSON.stringify({ status: status.status, speakers: new Set(segments.map(segment => segment.speaker)).size,
      segments: segments.length, provider: analysis.provider, model: analysis.model, score: analysis.overallScore,
      llmMs: Math.round(performance.now() - llmStarted) }));
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

void main().then(() => process.exit(0), (error) => {
  console.error(JSON.stringify({ checkpoint, error: error.message, code: error.cause?.code ?? error.code }));
  process.exit(1);
});
