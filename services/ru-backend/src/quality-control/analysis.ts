import { z } from 'zod';
import { QcError, type DialogContext, type DialogTranscript, type QualityClass } from './types';

export const ANALYSIS_SCHEMA_VERSION = '1.2';
export const SCORECARD_VERSION = '1.0';
export const criterionKeys = ['greeting', 'politeness', 'needsDiscovery', 'productKnowledge', 'objectionHandling', 'closing', 'scriptCompliance'] as const;

const text = z.string().trim().min(1).max(4000);
const criterionSchema = z.strictObject({
  score: z.number().min(0).max(10),
  maxScore: z.literal(10),
  status: z.enum(['good', 'neutral', 'needs_improvement', 'not_applicable']),
  comment: text,
});
const evidenceSchema = z.strictObject({
  segmentIndex: z.number().int().nonnegative().describe('Zero-based index of the source transcript segment.'),
  quote: z.string().trim().min(1).max(1500).describe('One contiguous character-for-character substring copied from that segment text, without added quotation marks.'),
});
const findingSchema = z.strictObject({
  type: z.string().trim().min(1).max(100),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  description: text,
  evidence: z.array(evidenceSchema).max(8),
});

// The same schema drives provider JSON constraints and server-side validation.
export const dialogAnalysisSchema = z.strictObject({
  schemaVersion: z.literal(ANALYSIS_SCHEMA_VERSION),
  boundaries: z.strictObject({
    start: z.enum(['starts_here', 'continues_previous', 'unknown']),
    end: z.enum(['ends_here', 'continues_next', 'unknown']),
    confidence: z.enum(['high', 'medium', 'low']),
    explanation: text,
  }),
  summary: z.strictObject({ short: z.string().trim().min(1).max(1500), customerIntent: text, outcome: text }),
  quality: z.strictObject({
    overallScore: z.number().min(0).max(100),
    criteria: z.strictObject({
      greeting: criterionSchema,
      politeness: criterionSchema,
      needsDiscovery: criterionSchema,
      productKnowledge: criterionSchema,
      objectionHandling: criterionSchema,
      closing: criterionSchema,
      scriptCompliance: criterionSchema,
    }),
  }),
  customer: z.strictObject({
    sentiment: z.enum(['positive', 'neutral', 'negative', 'unknown']),
    satisfaction: z.enum(['satisfied', 'neutral', 'dissatisfied', 'unknown']),
  }),
  dialog: z.strictObject({
    hasConflict: z.boolean(), hasComplaint: z.boolean(), hasObjection: z.boolean(), saleIntentDetected: z.boolean(),
    upsellDetected: z.boolean(), crossSellDetected: z.boolean(), purchaseCompleted: z.boolean(),
  }),
  strengths: z.array(text).max(30),
  problems: z.array(findingSchema).max(30),
  violations: z.array(findingSchema).max(30),
  recommendations: z.array(text).max(30),
});

export type DialogAnalysis = z.infer<typeof dialogAnalysisSchema>;
export const dialogAnalysisJsonSchema = z.toJSONSchema(dialogAnalysisSchema, { target: 'draft-7' });
const claimKeys = Object.keys(dialogAnalysisSchema.shape.dialog.shape) as Array<keyof DialogAnalysis['dialog']>;
const claimEvidenceSchema = z.strictObject(Object.fromEntries(claimKeys.map(key => [key, z.array(evidenceSchema).max(3)])) as
  Record<keyof DialogAnalysis['dialog'], z.ZodArray<typeof evidenceSchema>>);
const evidencedAnalysisSchema = dialogAnalysisSchema.extend({ claimEvidence: claimEvidenceSchema });
export const evidencedAnalysisJsonSchema = z.toJSONSchema(evidencedAnalysisSchema, { target: 'draft-7' });
const sparkAnalysisSchema = evidencedAnalysisSchema.extend({
  fragmentEvidence: z.strictObject({
    customer: z.array(evidenceSchema).max(1),
    seller: z.array(evidenceSchema).max(1),
    criteria: z.strictObject(Object.fromEntries(criterionKeys.map(key => [key, z.array(evidenceSchema).max(1)])) as
      Record<(typeof criterionKeys)[number], z.ZodArray<typeof evidenceSchema>>),
  }),
});
export const sparkAnalysisJsonSchema = z.toJSONSchema(sparkAnalysisSchema, { target: 'draft-7' });
export const DEFAULT_QUALITY_THRESHOLDS: Readonly<{ good: number; neutral: number }> = Object.freeze({ good: 80, neutral: 60 });

export function classifyQuality(score: number, thresholds = DEFAULT_QUALITY_THRESHOLDS): QualityClass {
  if (!Number.isFinite(score) || score < 0 || score > 100) throw new QcError('INVALID_SCORE', 'Quality score must be between 0 and 100.');
  if (!Number.isFinite(thresholds.good) || !Number.isFinite(thresholds.neutral) || thresholds.neutral < 0 || thresholds.good > 100 || thresholds.neutral >= thresholds.good) {
    throw new QcError('INVALID_THRESHOLDS', 'Quality thresholds must satisfy 0 <= neutral < good <= 100.');
  }
  return score >= thresholds.good ? 'good' : score >= thresholds.neutral ? 'neutral' : 'bad';
}

export function calculateOverallScore(criteria: DialogAnalysis['quality']['criteria']): number {
  let sum = 0;
  let maximum = 0;
  for (const key of criterionKeys) {
    const parsed = criterionSchema.safeParse(criteria[key]);
    if (!parsed.success) throw new QcError('INVALID_SCORE', 'A criterion score is invalid.');
    if (parsed.data.status === 'not_applicable' && parsed.data.score === 0) continue;
    const expected = parsed.data.score >= 8 ? 'good' : parsed.data.score >= 6 ? 'neutral' : 'needs_improvement';
    // The numeric score is authoritative. Provider-generated labels are only a
    // display convenience and are canonicalized here to avoid a full LLM retry
    // for a mechanically derivable value.
    criteria[key].status = expected;
    sum += parsed.data.score;
    maximum += parsed.data.maxScore;
  }
  if (!maximum) throw new QcError('INVALID_SCORE', 'At least one criterion must be applicable.');
  return Math.round((sum / maximum) * 10000) / 100;
}

function normalizeEvidence(value: string): string {
  return value.normalize('NFC').toLocaleLowerCase('ru-RU').replace(/[‐‑‒–—]/gu, '-').replace(/\s*-\s*/gu, '-').replace(/\s+/gu, ' ').trim();
}

function trimAddedOuterQuotes(value: string): string {
  const pairs: ReadonlyArray<readonly [string, string]> = [['"', '"'], ["'", "'"], ['«', '»'], ['“', '”'], ['„', '“']];
  let result = value.trim();
  for (const [open, close] of pairs) {
    if (result.startsWith(open) && result.endsWith(close) && result.length > open.length + close.length) {
      result = result.slice(open.length, -close.length).trim();
      break;
    }
  }
  return result;
}

const hasEvidence = (evidence: z.infer<typeof evidenceSchema>, transcript: DialogTranscript) => {
  const segment = transcript.segments[evidence.segmentIndex];
  const quote = normalizeEvidence(trimAddedOuterQuotes(evidence.quote));
  return Boolean(segment && quote && normalizeEvidence(segment.text).includes(quote));
};

export function validateEvidencedAnalysis(value: unknown, transcript: DialogTranscript, context: DialogContext) {
  const parsed = evidencedAnalysisSchema.safeParse(value);
  if (!parsed.success) throw new QcError('ANALYSIS_SCHEMA_INVALID', 'The analysis did not match the required response schema.', 502, true);
  const { claimEvidence, ...analysis } = parsed.data;
  for (const key of claimKeys) {
    claimEvidence[key] = analysis.dialog[key] ? claimEvidence[key].filter(evidence => hasEvidence(evidence, transcript)) : [];
    if (!claimEvidence[key].length) analysis.dialog[key] = false;
  }
  for (const field of ['problems', 'violations'] as const) {
    analysis[field] = analysis[field].map(finding => ({ ...finding,
      evidence: finding.evidence.filter(evidence => hasEvidence(evidence, transcript)),
    })).filter(finding => finding.evidence.length > 0);
  }
  return { analysis: validateAnalysis(analysis, transcript, context, true), claimEvidence };
}

export function validateSparkAnalysis(value: unknown, transcript: DialogTranscript, context: DialogContext) {
  const parsed = sparkAnalysisSchema.safeParse(value);
  if (!parsed.success) throw new QcError('ANALYSIS_SCHEMA_INVALID', 'The analysis did not match the required response schema.', 502, true);
  const { fragmentEvidence, ...base } = parsed.data;
  const result = validateEvidencedAnalysis(base, transcript, context);
  const [customer] = fragmentEvidence.customer;
  const [seller] = fragmentEvidence.seller;
  if (!customer || !seller || !hasEvidence(customer, transcript) || !hasEvidence(seller, transcript)) return result;

  const customerSpeaker = transcript.segments[customer.segmentIndex].speaker;
  const sellerSpeaker = transcript.segments[seller.segmentIndex].speaker;
  // A speaker number in a neighboring recording is a different diarization label space.
  const anchorSpeaker = /^(?:0:)?speaker_[0-9]+$/u;
  if (!anchorSpeaker.test(customerSpeaker) || !anchorSpeaker.test(sellerSpeaker) || customerSpeaker === sellerSpeaker ||
      customer.quote.replace(/[^\p{L}\p{N}]/gu, '').length < 5 || seller.quote.replace(/[^\p{L}\p{N}]/gu, '').length < 5 ||
      Math.abs(customer.segmentIndex - seller.segmentIndex) > 5) return result;

  const criteria = Object.fromEntries(criterionKeys.flatMap(key => {
    const [evidence] = fragmentEvidence.criteria[key];
    return evidence && hasEvidence(evidence, transcript) && transcript.segments[evidence.segmentIndex].speaker === sellerSpeaker
      ? [[key, evidence]] : [];
  })) as Partial<Record<(typeof criterionKeys)[number], z.infer<typeof evidenceSchema>>>;
  return { ...result, fragmentEvidence: { customer, seller, criteria } };
}

export function validateAnalysis(value: unknown, transcript?: DialogTranscript, context?: DialogContext, allowUnscorable = false): DialogAnalysis {
  const parsed = dialogAnalysisSchema.safeParse(value);
  if (!parsed.success) throw new QcError('ANALYSIS_SCHEMA_INVALID', 'The analysis did not match the required response schema.', 502, true);
  const analysis = parsed.data;
  if (context && ((!context.previous && analysis.boundaries.start === 'continues_previous') ||
      (!context.next && analysis.boundaries.end === 'continues_next'))) {
    if (!context.previous && analysis.boundaries.start === 'continues_previous') analysis.boundaries.start = 'unknown';
    if (!context.next && analysis.boundaries.end === 'continues_next') analysis.boundaries.end = 'unknown';
    analysis.boundaries.confidence = 'low';
    analysis.boundaries.explanation = `Соседняя расшифровка недоступна; продолжение диалога не подтверждено. ${analysis.boundaries.explanation}`.slice(0, 4000);
  }
  // A technical segment boundary is not evidence that a seller failed to
  // greet/close. Exclude unobservable criteria even if the model scores them.
  for (const [key, observable] of [
    ['greeting', analysis.boundaries.start === 'starts_here'],
    ['closing', analysis.boundaries.end === 'ends_here'],
  ] as const) {
    if (!observable) {
      analysis.quality.criteria[key] = { score: 0, maxScore: 10, status: 'not_applicable',
        comment: `Граница диалога вне записи или не определена. ${analysis.boundaries.explanation}`.slice(0, 4000) };
    }
  }
  if (transcript) {
    for (const finding of [...analysis.problems, ...analysis.violations]) {
      for (const evidence of finding.evidence) {
        if (!hasEvidence(evidence, transcript)) {
          throw new QcError('ANALYSIS_EVIDENCE_INVALID', 'The analysis contains evidence absent from its referenced transcript segment.', 502, true);
        }
      }
    }
  }
  if (allowUnscorable && Object.values(analysis.quality.criteria).every(criterion => criterion.status === 'not_applicable' && criterion.score === 0)) {
    analysis.quality.overallScore = 0;
    return analysis;
  }
  try { analysis.quality.overallScore = calculateOverallScore(analysis.quality.criteria); }
  catch { throw new QcError('ANALYSIS_SCORE_INVALID', 'The analysis contains inconsistent criterion scores.', 502, true); }
  return analysis;
}
