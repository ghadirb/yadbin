import { makeRng, shuffle } from '../utils/rng';
import type { StoredQuestion } from './grading';

/** Time rules + anti-cheat helpers for Teacher Assessments. Pure functions (no I/O). The SERVER clock is the only clock that counts. */

/** Network latency allowance on the final submit. Anything later than deadline + grace is graded from the last autosave instead. */
export const GRACE_MS = 20_000;

export interface Delivery { time_limit_minutes: number | null; opens_at: string | null; closes_at: string | null; shuffle_questions: number; shuffle_options: number; forward_only: number }

/** The moment this student's attempt ends: the earlier of «started + limit» and «closes_at», each plus the teacher's per-student extra time. null = untimed. */
export function attemptDeadline(a: Pick<Delivery, 'time_limit_minutes' | 'closes_at'>, extraMinutes: number, startedAtMs: number): number | null {
  const extra = Math.max(0, extraMinutes || 0) * 60_000, c: number[] = [];
  if (a.time_limit_minutes) c.push(startedAtMs + a.time_limit_minutes * 60_000 + extra);
  if (a.closes_at) { const t = Date.parse(a.closes_at); if (Number.isFinite(t)) c.push(t + extra); }
  return c.length ? Math.min(...c) : null;
}

export type Window = 'open' | 'not_open' | 'closed';
export function windowState(a: Pick<Delivery, 'opens_at' | 'closes_at'>, nowMs: number): Window {
  const o = a.opens_at ? Date.parse(a.opens_at) : NaN, c = a.closes_at ? Date.parse(a.closes_at) : NaN;
  if (Number.isFinite(o) && nowMs < o) return 'not_open';
  if (Number.isFinite(c) && nowMs > c) return 'closed';
  return 'open';
}

/** Question order for one attempt. Seeded by the attempt id → a refresh / resume shows exactly the same order. */
export function orderQuestions(qs: StoredQuestion[], attemptId: string, doShuffle: boolean): StoredQuestion[] {
  return doShuffle ? shuffle(qs, makeRng(`q:${attemptId}`)) : qs;
}
/** perm[shownIndex] = originalIndex. Identity when options are not shuffled. */
export function optionPerm(attemptId: string, questionId: string, doShuffle: boolean, n = 4): number[] {
  const id = Array.from({ length: n }, (_, i) => i);
  return doShuffle ? shuffle(id, makeRng(`o:${attemptId}:${questionId}`)) : id;
}
/** What the student sees (options possibly permuted). The key never leaves the server. */
export function shownOptions(q: StoredQuestion, attemptId: string, doShuffle: boolean): string[] | null {
  if (!q.options) return null;
  const p = optionPerm(attemptId, q.id, doShuffle, q.options.length);
  return p.map((orig) => q.options![orig]);
}
/** Maps the answer a student gave (index of the SHOWN option) back to the stored option index. Non-numbers / out of range are left alone (graded as unanswered). */
export function unshuffleAnswer(q: StoredQuestion, attemptId: string, doShuffle: boolean, raw: unknown): unknown {
  if (q.type !== 'multiple_choice' || !doShuffle || typeof raw !== 'number' || !Number.isInteger(raw)) return raw;
  const p = optionPerm(attemptId, q.id, true, q.options?.length ?? 4);
  return raw >= 0 && raw < p.length ? p[raw] : raw;
}

export const sha256Hex = async (s: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
