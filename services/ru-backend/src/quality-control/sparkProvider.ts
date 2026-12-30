import { ProxyAgent } from 'undici';
import { z } from 'zod';
import { analyzeStructuredDialog, boundedJson } from './providers';
import { QcError, type DialogContext, type DialogTranscript, type LlmAnalysisProvider, type SttProvider } from './types';

type SparkConnection = { baseUrl: string; apiKey: string; proxyUrl?: string };
const transientStatuses = new Set([408, 429, 502, 503, 504]);
const transcriptSchema = z.object({
  model: z.string().min(1).max(256),
  duration: z.number().positive(),
  language: z.literal('ru'),
  segments: z.array(z.object({
    start: z.number().nonnegative(),
    end: z.number().positive(),
    speaker: z.string().regex(/^(speaker_[0-9]+|unknown)$/),
    text: z.string().trim().min(1),
  })).max(10000),
}).refine(({ segments, duration }) => segments.every(({ start, end }, index) =>
  start < end && end <= duration + 0.02 && (index === 0 || start >= segments[index - 1].start)));

export class SparkTransport {
  private readonly proxy?: ProxyAgent;

  constructor(private readonly config: SparkConnection, private readonly request: typeof fetch = fetch) {
    if (config.proxyUrl) this.proxy = new ProxyAgent(config.proxyUrl);
  }

  async json(resource: 'ready' | 'stt' | 'llm', timeoutMs: number, type?: string, body?: BodyInit): Promise<unknown> {
    try {
      const request = {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${this.config.apiKey}`, ...(type ? { 'Content-Type': type } : {}) },
        body,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error' as const,
        dispatcher: this.proxy,
      };
      const response = await this.request(`${this.config.baseUrl.replace(/\/+$/u, '')}/${resource}`, request);
      if (!response.ok) {
        if (response.status === 500) {
          const error = await boundedJson(response, 2048, 'SPARK').catch(() => null) as { code?: string } | null;
          if (error?.code === 'LLM_PROCESSING_TIMEOUT' || error?.code === 'WHISPER_TIMEOUT') {
            throw new QcError('SPARK_PROCESSING_TIMEOUT', 'Local inference exceeded the processing deadline.', 502, true);
          }
          throw new QcError('SPARK_RESPONSE_ERROR', 'The local inference service failed to process the job.', 502, true);
        }
        await response.body?.cancel();
        if (transientStatuses.has(response.status)) {
          throw new QcError('SPARK_UNAVAILABLE', 'The local inference service is temporarily unavailable.', 503, true);
        }
        if (response.status === 401 || response.status === 403) {
          throw new QcError('SPARK_AUTH_ERROR', 'The local inference service rejected its credentials.', 502);
        }
        if ([400, 413, 415, 422].includes(response.status)) {
          throw new QcError('SPARK_INPUT_INVALID', 'The local inference service rejected the job input.', 422);
        }
        throw new QcError('SPARK_RESPONSE_ERROR', 'The local inference service failed to process the job.', 502, response.status >= 500);
      }
      return await boundedJson(response, 4 * 1024 * 1024, 'SPARK');
    } catch (error) {
      if (error instanceof QcError) throw error;
      throw new QcError('SPARK_UNAVAILABLE', 'The local inference service could not be reached in time.', 503, true);
    }
  }
}

export class SparkSttProvider implements SttProvider {
  constructor(private readonly transport: SparkTransport, private readonly timeoutMs: number) {}

  async transcribe(input: Parameters<SttProvider['transcribe']>[0]) {
    const started = Date.now();
    const result = await this.transport.json('stt', this.timeoutMs, input.mimeType, new Uint8Array(input.audio));
    const parsed = transcriptSchema.safeParse(result);
    if (!parsed.success) throw new QcError('SPARK_RESPONSE_INVALID', 'The local transcript is invalid.', 502, true);
    const { model, ...transcript } = parsed.data;
    if (!transcript.segments.length) throw new QcError('SPARK_EMPTY_TRANSCRIPT', 'No speech was recognized in the audio.', 422);
    return {
      transcript: { sessionId: input.sessionId, ...transcript },
      metadata: { provider: 'spark', model, latencyMs: Date.now() - started },
    };
  }
}

export class SparkAnalysisProvider implements LlmAnalysisProvider {
  constructor(private readonly transport: SparkTransport, private readonly config: {
    model: string; timeoutMs: number; maxTranscriptChars: number; maxTokens: number; requireClaimEvidence: boolean;
  }) {}

  analyzeDialog(transcript: DialogTranscript, context?: DialogContext) {
    return analyzeStructuredDialog(this.config, 'spark', transcript, context,
      (payload) => this.transport.json('llm', this.config.timeoutMs, 'application/json', JSON.stringify(payload)));
  }
}
