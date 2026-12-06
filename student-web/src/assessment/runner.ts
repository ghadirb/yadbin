import type { KvStore } from '../storage/kv';
import type { PlayApi } from '../sync/api';
import { autoRetry, flushPending, submitResult } from '../sync/sync';

/** Student side of a Teacher Assessment (آزمون معلم). Separate from the cognitive games: no scoring, no adaptive engine. */
export interface AQuestion { id: string; type: 'multiple_choice' | 'true_false' | 'fill_blank'; text: string; options?: string[] }
export interface AssessmentInfo { title: string; subject: string | null; description: string | null; questionCount: number; suggestedMinutes: number | null; timeLimitMinutes?: number | null; questions: AQuestion[] }
/** v1.5: the SERVER decides the deadline; the phone only shows a countdown. */
export interface AssessmentTiming { serverNow: string; deadlineAt: string | null; limitMinutes: number | null }
export interface DraftAnswer { questionId: string; answer?: unknown; responseTimeMs?: number; answeredAt?: number }
export interface AssessmentPayload { kind: 'teacher_assessment'; status: string; session: { id: string; startedAt: string }; assessment: AssessmentInfo; summary?: any; preview?: boolean; timing?: AssessmentTiming; rules?: { forwardOnly?: boolean }; draft?: DraftAnswer[] | null }
export interface GivenAnswer { answer?: unknown; responseTimeMs: number; answeredAt?: number }
export interface AssessmentState {
  kind: 'assessment'; sessionId: string; assessment: AssessmentInfo; index: number; answers: Record<string, GivenAnswer>;
  startedAtMs: number; activeMs: number; finished: boolean; preview?: boolean;
  /** Deadline on THIS device's clock (server deadline − server now + local now). null/undefined = untimed. */
  deadlineAtMs?: number | null; forwardOnly?: boolean; focusLosses?: number; hiddenMs?: number; timedOut?: boolean;
}
export interface PreviewResult { total: number; correct: number; unanswered: number; percent: number; items: { questionId: string; position: number; answered: boolean; isCorrect: boolean; correctAnswer: unknown; explanation: string | null; sourceReference?: string | null }[] }

export interface AssessmentUi {
  intro(a: AssessmentInfo, preview: boolean, timing?: { deadlineAtMs: number | null; now: () => number }): Promise<void>;
  /** Shows one question; resolves with the answer (undefined = left empty) and the direction the child chose. */
  /** `deadlineAtMs` (device clock): the screen shows a countdown and resolves with direction 'timeup' when it reaches zero. */
  ask(q: AQuestion, info: { index: number; total: number; previous?: unknown; isLast: boolean; canGoBack: boolean; deadlineAtMs?: number | null; now?: () => number }): Promise<{ answer?: unknown; direction: 'next' | 'back' | 'timeup' }>;
  end(kind: 'sent' | 'saved' | 'already' | 'timeup'): void;
  /** Teacher preview only: simulated result with the key and explanations. */
  previewEnd?(result: PreviewResult | null, questions: AQuestion[]): void;
}
export interface AssessmentDeps { token: string; api: PlayApi; store: KvStore; ui: AssessmentUi; now?: () => number; retryIntervalMs?: number; preview?: boolean }

export const assessmentStateKey = (t: string) => `session:${t}`;
export const isAssessmentState = (s: unknown): s is AssessmentState => !!s && (s as any).kind === 'assessment';

/** Puts the server's timing / rules on the state, converted to this device's clock. Called on every (re)load, so the server always wins. */
export function applyTiming(s: AssessmentState, d: AssessmentPayload, now: number): void {
  if (d.timing) {
    const dl = d.timing.deadlineAt ? Date.parse(d.timing.deadlineAt) : NaN, sn = Date.parse(d.timing.serverNow);
    s.deadlineAtMs = Number.isFinite(dl) && Number.isFinite(sn) ? now + (dl - sn) : null;
  }
  if (d.rules) s.forwardOnly = !!d.rules.forwardOnly;
}

export function freshAssessment(d: AssessmentPayload, now: number): AssessmentState {
  const s: AssessmentState = { kind: 'assessment', sessionId: d.session.id, assessment: d.assessment, index: 0, answers: {}, startedAtMs: now, activeMs: 0, finished: false, focusLosses: 0, hiddenMs: 0, ...(d.preview ? { preview: true } : {}) };
  applyTiming(s, d, now);
  // A page that was closed and reopened on another device: continue from what the server already saved.
  if (Array.isArray(d.draft)) {
    const known = new Set(d.assessment.questions.map((q) => q.id));
    for (const a of d.draft) if (known.has(a.questionId) && a.answer !== undefined && a.answer !== null) s.answers[a.questionId] = { answer: a.answer, responseTimeMs: a.responseTimeMs ?? 0, answeredAt: a.answeredAt };
    const first = d.assessment.questions.findIndex((q) => !s.answers[q.id]);
    s.index = first === -1 ? Math.max(0, d.assessment.questions.length - 1) : first;
  }
  return s;
}

const hasAnswer = (v: unknown) => v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');

const answersPayload = (s: AssessmentState) => s.assessment.questions.filter((q) => hasAnswer(s.answers[q.id]?.answer))
  .map((q) => ({ questionId: q.id, answer: s.answers[q.id].answer, responseTimeMs: Math.round(s.answers[q.id].responseTimeMs), answeredAt: s.answers[q.id].answeredAt }));

/** Counts every time the child leaves this page (tab switch, another app, lock screen). Only a signal for the teacher; it never changes a score. */
function trackFocus(s: AssessmentState, now: () => number): () => void {
  if (typeof document === 'undefined') return () => {};
  let hiddenAt: number | null = document.visibilityState === 'hidden' ? now() : null;
  const onChange = () => {
    if (document.visibilityState === 'hidden') { hiddenAt = now(); return; }
    if (hiddenAt !== null) { s.focusLosses = (s.focusLosses ?? 0) + 1; s.hiddenMs = (s.hiddenMs ?? 0) + Math.max(0, now() - hiddenAt); hiddenAt = null; }
  };
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

/** Runs (or resumes) the assessment. Every step is persisted on the device AND autosaved on the server,
 *  so refresh / closing the tab / losing the network never loses answers, and a child who runs out of time is still graded fairly. */
export async function runAssessment(d: AssessmentDeps, s: AssessmentState): Promise<'finished' | 'error'> {
  const { token, api, store, ui } = d;
  const now = d.now ?? Date.now;
  const isPreview = !!(d.preview || s.preview);
  const save = () => store.set(assessmentStateKey(token), s);
  const qs = s.assessment.questions;
  const timed = () => (s.deadlineAtMs ?? null) !== null;
  const stopFocus = isPreview ? () => {} : trackFocus(s, now);
  const autosave = () => { if (!isPreview && api.save) void api.save(token, { sessionId: s.sessionId, answers: answersPayload(s), focusLosses: s.focusLosses ?? 0, hiddenMs: Math.round(s.hiddenMs ?? 0) }).catch(() => {}); };

  try {
    if (s.index === 0 && Object.keys(s.answers).length === 0) await ui.intro(s.assessment, isPreview, { deadlineAtMs: s.deadlineAtMs ?? null, now });

    while (s.index < qs.length) {
      if (timed() && now() >= (s.deadlineAtMs as number)) { s.timedOut = true; break; }
      const q = qs[s.index];
      const prev = s.answers[q.id];
      const t0 = now();
      const r = await ui.ask(q, { index: s.index, total: qs.length, previous: prev?.answer, isLast: s.index === qs.length - 1, canGoBack: s.index > 0 && !s.forwardOnly, deadlineAtMs: s.deadlineAtMs ?? null, now });
      const spent = now() - t0;
      s.activeMs += spent;
      if (hasAnswer(r.answer)) s.answers[q.id] = { answer: r.answer, responseTimeMs: (prev?.responseTimeMs ?? 0) + spent, answeredAt: now() };
      else delete s.answers[q.id]; // left empty → counted as unanswered by the server
      if (r.direction === 'timeup') { s.timedOut = true; await save(); autosave(); break; }
      s.index = r.direction === 'back' ? Math.max(0, s.index - 1) : s.index + 1;
      await save(); // resume point after every step
      autosave();
    }
  } finally { stopFocus(); }

  s.finished = true; await save();
  const payload = { sessionId: s.sessionId, durationMs: Math.min(Math.round(s.activeMs), 4 * 3600_000), answers: answersPayload(s), focusLosses: s.focusLosses ?? 0, hiddenMs: Math.round(s.hiddenMs ?? 0) };

  if (isPreview) { // teacher preview: nothing is stored on the device queue; show the simulated result
    const res = await api.complete(token, payload);
    ui.previewEnd?.(res.kind === 'ok' ? (res.data?.result ?? null) : null, qs);
    if (!ui.previewEnd) ui.end('sent');
    await store.del(assessmentStateKey(token));
    return 'finished';
  }
  const outcome = await submitResult(token, payload, api, store); // written to the device BEFORE the network call; the server is idempotent
  const sentKind = s.timedOut ? 'timeup' : 'sent';
  if (outcome === 'saved_locally') { ui.end('saved'); autoRetry(token, api, store, () => ui.end(sentKind), d.retryIntervalMs); }
  else ui.end(outcome === 'sent' ? sentKind : 'already');
  return 'finished';
}

export { flushPending };
