import type { AnalysisResult, DialogTranscript } from './types';
import { calculateOverallScore, criterionKeys } from './analysis';

export type DialogPiece = { transcriptId: string; startedAt: string; transcript: DialogTranscript };
export type DialogSource = { sessionId: string; segmentIndex: number; start: number | null; end: number | null };

const normalized = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const caption = /(?:субтитры\s+(?:делал|сделал)|dimatorzok|продолжение\s+следует)/iu;

export function assembleDialog(pieces: DialogPiece[]) {
  const first = pieces[0].transcript;
  const origin = Date.parse(pieces[0].startedAt);
  const segments: DialogTranscript['segments'] = [];
  const sources: DialogSource[] = [];
  for (const [part, piece] of pieces.entries()) {
    const offset = (Date.parse(piece.startedAt) - origin) / 1000;
    const earlier = segments.slice(-20);
    for (const [segmentIndex, segment] of piece.transcript.segments.entries()) {
      if (caption.test(segment.text)) continue;
      const start = segment.start === null ? null : offset + segment.start;
      const end = segment.end === null ? null : offset + segment.end;
      const phrase = normalized(segment.text);
      if (start !== null && end !== null && earlier.some(prior => prior.start !== null && prior.end !== null &&
        prior.start <= end + 0.5 && prior.end + 0.5 >= start && normalized(prior.text) === phrase)) continue;
      segments.push({ ...segment, start, end, speaker: `${part}:${segment.speaker}` });
      sources.push({ sessionId: piece.transcript.sessionId, segmentIndex, start: segment.start, end: segment.end });
    }
  }
  return { transcript: { ...first, segments }, sources, pieces };
}

export type DialogAssembly = ReturnType<typeof assembleDialog>;

export function hasUsableSpeech(transcript: DialogTranscript): boolean {
  const language = transcript.language?.toLowerCase().split(/[-_]/u)[0];
  if (language && language !== 'ru') return false;
  const letters = transcript.segments.map(segment => segment.text).join(' ').match(/\p{Script=Cyrillic}/gu);
  return (letters?.length ?? 0) > 20;
}

export function isScorableDialog(result: AnalysisResult): boolean {
  const { boundaries, dialog, problems, violations, quality } = result.analysis;
  return boundaries.start === 'starts_here' && boundaries.end === 'ends_here' && boundaries.confidence !== 'low' &&
    Object.values(quality.criteria).some(criterion => criterion.status !== 'not_applicable') &&
    (dialog.saleIntentDetected || dialog.purchaseCompleted ||
      ((dialog.hasComplaint || dialog.hasConflict) && [...problems, ...violations].some(finding => finding.evidence.length > 0)));
}

export function scoreObservableFragment(result: AnalysisResult): AnalysisResult | null {
  if (!result.fragmentEvidence) return null;
  const criteria = { ...result.analysis.quality.criteria };
  for (const key of criterionKeys) {
    if (key !== 'scriptCompliance' && result.fragmentEvidence.criteria[key] && criteria[key].status !== 'not_applicable') {
      criteria[key] = { ...criteria[key] };
    } else {
      criteria[key] = { score: 0, maxScore: 10, status: 'not_applicable', comment: 'В этом фрагменте нет подтверждённой реплики для оценки критерия.' };
    }
  }
  if (Object.values(criteria).every(criterion => criterion.status === 'not_applicable')) return null;
  return { ...result, scoreScope: 'fragment', analysis: { ...result.analysis,
    quality: { criteria, overallScore: calculateOverallScore(criteria) } } };
}
