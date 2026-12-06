import type { Env } from '../env';
import { gradeAnswer, percentOf, studentView, type StoredQuestion } from '../assessments/grading';
import { answerSubmitSchema, answerSaveSchema } from '../assessments/schemas';
import { attemptDeadline, GRACE_MS, orderQuestions, shownOptions, unshuffleAnswer, windowState } from '../assessments/delivery';
import { loadQuestions, previewSummary } from './assessments';
import { PREVIEW_TTL_MS } from '../services/preview';
import { HttpError, json, readJson } from '../utils/http';
import { newId, nowIso, TOKEN_RE } from '../utils/ids';
import { rateLimit, rateLimitIp } from '../utils/ratelimit';
import { parse } from '../validation/schemas';

/** Student side + teacher preview of Teacher Assessments. They share the URLs of activities (/play/{token}, /preview/{token}):
 *  every handler returns `null` when the token is not an assessment token, and the caller then falls through to the activity code.
 *
 *  v1.5: the server owns the clock. Every attempt has a deadline (time limit and/or closing time, plus the teacher's extra minutes);
 *  answers are autosaved on the server, so a student who runs out of time is graded from the last autosave, never from a late submit. */

export interface Row {
  ast_id: string; student_id: string; ast_status: string; assessment_id: string; a_status: string; version: number; title: string; subject: string | null; description: string | null; suggested_minutes: number | null;
  extra_minutes: number; time_limit_minutes: number | null; opens_at: string | null; closes_at: string | null; shuffle_questions: number; shuffle_options: number; forward_only: number;
}
export const ROW_COLS = `x.id AS ast_id, x.student_id, x.status AS ast_status, x.assessment_id, x.extra_minutes, a.status AS a_status, a.version, a.title, a.subject, a.description, a.suggested_minutes,
  a.time_limit_minutes, a.opens_at, a.closes_at, a.shuffle_questions, a.shuffle_options, a.forward_only`;
async function byToken(env: Env, token: string): Promise<Row | null> {
  if (!TOKEN_RE.test(token)) return null;
  return env.DB.prepare(`SELECT ${ROW_COLS} FROM assessment_students x JOIN assessments a ON a.id = x.assessment_id WHERE x.token = ?`).bind(token).first<Row>();
}
const payloadOf = (row: { title: string; subject: string | null; description?: string | null; suggested_minutes: number | null; time_limit_minutes?: number | null }, qs: StoredQuestion[], attemptId?: string, shuffleOptions = false) => ({
  title: row.title, subject: row.subject ?? null, description: row.description ?? null, questionCount: qs.length, suggestedMinutes: row.suggested_minutes ?? null, timeLimitMinutes: row.time_limit_minutes ?? null,
  questions: qs.map((q) => (attemptId && q.options ? { ...studentView(q), options: shownOptions(q, attemptId, shuffleOptions) } : studentView(q))),
});

interface AttemptRow { id: string; status: string; started_at: string }
const clampMs = (v: number | undefined, lo: number, hi: number) => (v === undefined || !Number.isFinite(v) ? null : Math.max(lo, Math.min(hi, Math.round(v))));
type Given = { questionId: string; answer?: unknown; responseTimeMs?: number; answeredAt?: number };

/** Grades and stores ONE result for the attempt (idempotent: the result row is keyed by attempt id). Returns false when another submission won the race. */
async function storeResult(env: Env, row: Row, attempt: AttemptRow, qs: StoredQuestion[], givenList: Given[], o: { durationMs?: number; timedOut: boolean; focusLosses?: number; hiddenMs?: number }): Promise<boolean> {
  const given = new Map<string, Given>();
  for (const a of givenList) if (!given.has(a.questionId)) given.set(a.questionId, a); // first answer per question wins; unknown ids are ignored below
  const now = nowIso(), startMs = Date.parse(attempt.started_at), nowMs = Date.now();
  let correct = 0, unanswered = 0;
  const stmts: D1PreparedStatement[] = [];
  for (const q of qs) {
    const a = given.get(q.id);
    const g = gradeAnswer(q, a?.answer);
    if (!g.answered) unanswered++; else if (g.correct) correct++;
    const at = a?.answeredAt !== undefined && a.answeredAt >= startMs - 1000 && a.answeredAt <= nowMs + 1000 ? new Date(a.answeredAt).toISOString() : now; // clock-skew safe
    stmts.push(env.DB.prepare(
      `INSERT OR IGNORE INTO assessment_answers (attempt_id, assessment_id, assessment_version, question_id, selected_answer, answer_text, is_correct, response_time_ms, answered_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    ).bind(attempt.id, row.assessment_id, row.version, q.id, g.selected, g.text, g.answered && g.correct ? 1 : 0, g.answered ? clampMs(a?.responseTimeMs, 0, 3600_000) : null, g.answered ? at : null));
  }
  const res = await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO assessment_results (attempt_id, total, correct, unanswered, percent, duration_ms, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(attempt.id, qs.length, correct, unanswered, percentOf(correct, qs.length), clampMs(o.durationMs, 0, 4 * 3600_000), now),
    ...stmts,
    env.DB.prepare("UPDATE assessment_attempts SET status = 'completed', completed_at = ?, timed_out = ?, focus_losses = MAX(focus_losses, ?), hidden_ms = MAX(hidden_ms, ?) WHERE id = ? AND status != 'completed'")
      .bind(now, o.timedOut ? 1 : 0, o.focusLosses ?? 0, o.hiddenMs ?? 0, attempt.id),
    env.DB.prepare("UPDATE assessment_students SET status = 'completed', completed_at = ? WHERE id = ? AND status != 'completed'").bind(now, row.ast_id),
    env.DB.prepare('DELETE FROM assessment_drafts WHERE attempt_id = ?').bind(attempt.id),
  ]);
  return (res[0].meta?.changes ?? 0) > 0;
}

/** The answers autosaved so far, mapped back to stored option numbers. */
async function draftGiven(env: Env, row: Row, attemptId: string, qs: StoredQuestion[]): Promise<Given[]> {
  const d = await env.DB.prepare('SELECT answers_json FROM assessment_drafts WHERE attempt_id = ?').bind(attemptId).first<{ answers_json: string }>();
  if (!d) return [];
  try { return mapShown(JSON.parse(d.answers_json) as Given[], qs, attemptId, !!row.shuffle_options); } catch { return []; }
}
const mapShown = (list: Given[], qs: StoredQuestion[], attemptId: string, shuf: boolean): Given[] => {
  const byId = new Map(qs.map((q) => [q.id, q]));
  return list.map((a) => { const q = byId.get(a.questionId); return q ? { ...a, answer: unshuffleAnswer(q, attemptId, shuf, a.answer) } : a; });
};

/** Time is up and nothing was submitted: grade the last autosave (empty = 0 answered). Safe to call repeatedly. */
export async function finalizeAttempt(env: Env, row: Row, attempt: AttemptRow): Promise<void> {
  const qs = await loadQuestions(env.DB, row.assessment_id);
  const g = await draftGiven(env, row, attempt.id, qs);
  await storeResult(env, row, attempt, qs, g, { timedOut: true, durationMs: Math.max(0, Date.now() - Date.parse(attempt.started_at)) });
}

/** Lazily closes every attempt of an assessment whose deadline has passed (the student's phone may be gone). Called before the teacher reads results. */
export async function finalizeExpired(env: Env, assessmentId: string, onlyStudentId?: string): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT ${ROW_COLS}, t.id AS attempt_id, t.started_at, t.status AS attempt_status FROM assessment_students x JOIN assessments a ON a.id = x.assessment_id
       JOIN assessment_attempts t ON t.assessment_student_id = x.id WHERE x.assessment_id = ? AND t.status = 'started' ${onlyStudentId ? 'AND x.student_id = ?' : ''}`,
  ).bind(...(onlyStudentId ? [assessmentId, onlyStudentId] : [assessmentId])).all<Row & { attempt_id: string; started_at: string }>();
  let n = 0;
  for (const r of results) {
    const dl = attemptDeadline(r, r.extra_minutes, Date.parse(r.started_at));
    if (dl !== null && Date.now() > dl + GRACE_MS) { await finalizeAttempt(env, r, { id: r.attempt_id, status: 'started', started_at: r.started_at }); n++; }
  }
  return n;
}

/** Returns only what the child needs: no correct answers, no explanations, no names, no ids of teacher/class/student. */
export async function getPlay(env: Env, token: string, req?: Request): Promise<Response | null> {
  const row = await byToken(env, token);
  if (!row) return null;
  if (req) await rateLimitIp(env, req, 'play', 600, 60);
  await rateLimit(env, `play:token:${token}`, 200, 3600);
  if (row.ast_status === 'completed') {
    const t = await env.DB.prepare('SELECT timed_out FROM assessment_attempts WHERE assessment_student_id = ?').bind(row.ast_id).first<{ timed_out: number }>();
    return json({ kind: 'teacher_assessment', status: 'completed', timedOut: !!t?.timed_out, message: t?.timed_out ? 'زمان آزمون تمام شد و پاسخ‌هایت برای معلم ثبت شد.' : 'این آزمون قبلاً انجام شده است.' });
  }
  // an archived assessment cannot be started, but a child who already started it may still finish (their answers must not be lost)
  if (row.a_status === 'archived' && row.ast_status !== 'started') throw new HttpError(410, 'canceled', 'این آزمون دیگر فعال نیست.');
  if (row.a_status !== 'published' && row.a_status !== 'archived') throw new HttpError(403, 'not_published', 'این آزمون هنوز منتشر نشده است.');

  const nowMs = Date.now(), now = new Date(nowMs).toISOString();
  let attempt = await env.DB.prepare('SELECT id, status, started_at FROM assessment_attempts WHERE assessment_student_id = ?').bind(row.ast_id).first<AttemptRow>();
  let created = false;
  if (!attempt) {
    const w = windowState(row, nowMs);
    if (w === 'not_open') throw new HttpError(403, 'not_open', 'زمان شروع این آزمون هنوز نرسیده است.', { opensAt: row.opens_at });
    if (w === 'closed') throw new HttpError(410, 'closed', 'زمان این آزمون تمام شده است.');
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO assessment_attempts (id, assessment_student_id, assessment_id, assessment_version, started_at, status) VALUES (?,?,?,?,?,?)').bind(newId(), row.ast_id, row.assessment_id, row.version, now, 'started'),
      env.DB.prepare("UPDATE assessment_students SET status = 'started', started_at = ? WHERE id = ? AND status = 'pending'").bind(now, row.ast_id),
    ]);
    attempt = await env.DB.prepare('SELECT id, status, started_at FROM assessment_attempts WHERE assessment_student_id = ?').bind(row.ast_id).first<AttemptRow>();
    created = !!attempt && attempt.started_at === now;
  }
  if (!attempt) throw new HttpError(500, 'session_error', 'خطا در شروع آزمون.');

  const deadline = attemptDeadline(row, row.extra_minutes, Date.parse(attempt.started_at));
  if (deadline !== null && nowMs > deadline + GRACE_MS) { // time is over and the child never submitted
    await finalizeAttempt(env, row, attempt);
    return json({ kind: 'teacher_assessment', status: 'completed', timedOut: true, message: 'زمان آزمون تمام شد و پاسخ‌هایت برای معلم ثبت شد.' });
  }
  const qs = orderQuestions(await loadQuestions(env.DB, row.assessment_id), attempt.id, !!row.shuffle_questions); // a published version is immutable → refresh gives the same questions in the same order
  const draft = created ? null : await env.DB.prepare('SELECT answers_json FROM assessment_drafts WHERE attempt_id = ?').bind(attempt.id).first<{ answers_json: string }>();
  let draftAnswers: unknown = null; try { draftAnswers = draft ? JSON.parse(draft.answers_json) : null; } catch { /* ignore a corrupt draft */ }
  return json({
    kind: 'teacher_assessment', status: created ? 'ready' : 'resume', session: { id: attempt.id, startedAt: attempt.started_at },
    assessment: payloadOf(row, qs, attempt.id, !!row.shuffle_options),
    timing: { serverNow: now, deadlineAt: deadline === null ? null : new Date(deadline).toISOString(), limitMinutes: row.time_limit_minutes ?? null },
    rules: { forwardOnly: !!row.forward_only },
    draft: draftAnswers,
  });
}

/** Autosave of the answers so far (+ focus-loss counters). The server rejects it after the deadline and grades what it already has. */
export async function savePlay(req: Request, env: Env, token: string): Promise<Response | null> {
  const row = await byToken(env, token);
  if (!row) return null;
  await rateLimitIp(env, req, 'play', 600, 60);
  await rateLimit(env, `save:token:${token}`, 900, 3600);
  const body = parse(answerSaveSchema, await readJson(req));
  const attempt = await env.DB.prepare('SELECT id, status, started_at FROM assessment_attempts WHERE id = ? AND assessment_student_id = ?').bind(body.sessionId, row.ast_id).first<AttemptRow>();
  if (!attempt) throw new HttpError(404, 'invalid_session', 'جلسه معتبر نیست.');
  if (attempt.status === 'completed') return json({ ok: true, completed: true });
  const deadline = attemptDeadline(row, row.extra_minutes, Date.parse(attempt.started_at));
  if (deadline !== null && Date.now() > deadline + GRACE_MS) { await finalizeAttempt(env, row, attempt); return json({ ok: true, completed: true, timedOut: true }); }
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO assessment_drafts (attempt_id, answers_json, updated_at) VALUES (?,?,?) ON CONFLICT(attempt_id) DO UPDATE SET answers_json = excluded.answers_json, updated_at = excluded.updated_at')
      .bind(attempt.id, JSON.stringify(body.answers.map((a) => ({ questionId: a.questionId, answer: a.answer, responseTimeMs: a.responseTimeMs, answeredAt: a.answeredAt }))), now),
    env.DB.prepare('UPDATE assessment_attempts SET focus_losses = MAX(focus_losses, ?), hidden_ms = MAX(hidden_ms, ?) WHERE id = ?').bind(body.focusLosses ?? 0, clampMs(body.hiddenMs, 0, 8 * 3600_000) ?? 0, attempt.id),
  ]);
  return json({ ok: true, serverNow: now, deadlineAt: deadline === null ? null : new Date(deadline).toISOString() });
}

/** Grades on the server (the client never sees the key). Idempotent: one result per attempt; re-sending (retry, double tap, reconnect) is harmless. */
export async function completePlay(req: Request, env: Env, token: string): Promise<Response | null> {
  const row = await byToken(env, token);
  if (!row) return null;
  await rateLimitIp(env, req, 'play', 600, 60);
  await rateLimit(env, `complete:token:${token}`, 60, 3600);
  const body = parse(answerSubmitSchema, await readJson(req));
  const attempt = await env.DB.prepare('SELECT id, status, started_at FROM assessment_attempts WHERE id = ? AND assessment_student_id = ?').bind(body.sessionId, row.ast_id).first<AttemptRow>();
  if (!attempt) throw new HttpError(404, 'invalid_session', 'جلسه معتبر نیست.');
  const dup = { ok: true, kind: 'teacher_assessment', duplicate: true, message: 'این آزمون قبلاً ارسال شده است.' };
  if (attempt.status === 'completed') return json(dup);

  const qs = await loadQuestions(env.DB, row.assessment_id);
  const deadline = attemptDeadline(row, row.extra_minutes, Date.parse(attempt.started_at));
  const late = deadline !== null && Date.now() > deadline + GRACE_MS;
  // A submit that arrives after the deadline is NOT trusted: the grade comes from the last autosave made in time.
  const list = late ? await draftGiven(env, row, attempt.id, qs) : mapShown(body.answers, qs, attempt.id, !!row.shuffle_options);
  if (!late && qs.length && body.answers.length === 0) throw new HttpError(422, 'no_valid_events', 'نتیجه معتبر نیست.');
  const inserted = await storeResult(env, row, attempt, qs, list, { durationMs: body.durationMs, timedOut: late, focusLosses: body.focusLosses, hiddenMs: body.hiddenMs });
  if (!inserted) return json(dup); // lost a race with an identical submission: the stored result stays
  // Neutral message: the product shows children no score or comparison. The teacher sees the result.
  return json({ ok: true, kind: 'teacher_assessment', duplicate: false, timedOut: late, message: late ? 'زمان آزمون تمام شده بود؛ پاسخ‌هایی که قبلاً ذخیره شده بود ثبت شد.' : 'آزمون ارسال شد. دستت درد نکند!' });
}

// ───────────────────────── teacher preview ─────────────────────────

interface PRow { id: string; assessment_id: string; token: string; status: string; started_at: string; content_rev: number; title: string; subject: string | null; description: string | null; suggested_minutes: number | null; grade_code: string | null; level: string | null; a_rev: number }
async function previewByToken(env: Env, token: string): Promise<PRow | null> {
  if (!TOKEN_RE.test(token)) return null;
  const row = await env.DB.prepare(
    `SELECT p.id, p.assessment_id, p.token, p.status, p.started_at, p.content_rev, a.title, a.subject, a.description, a.suggested_minutes, a.grade_code, a.level, a.content_rev AS a_rev
       FROM assessment_preview_sessions p JOIN assessments a ON a.id = p.assessment_id WHERE p.token = ?`,
  ).bind(token).first<PRow>();
  if (!row) return null;
  if (Date.parse(row.started_at) + PREVIEW_TTL_MS < Date.now()) throw new HttpError(410, 'expired', 'این لینک آزمایش منقضی شده است. دوباره «آزمایش آزمون» را بزنید.');
  return row;
}

/** Same questions, same order, same screens a student gets. Creates NO student, attempt, answer or result. */
export async function getPreview(env: Env, token: string, req?: Request): Promise<Response | null> {
  const row = await previewByToken(env, token);
  if (!row) return null;
  if (req) await rateLimitIp(env, req, 'preview', 120, 60);
  await rateLimit(env, `preview:token:${token}`, 120, 3600);
  if (row.status === 'completed') return json({ kind: 'teacher_assessment', status: 'completed', preview: true, message: 'آزمایش قبلاً انجام شده است.' });
  const qs = await loadQuestions(env.DB, row.assessment_id);
  return json({
    kind: 'teacher_assessment', status: 'ready', preview: true, session: { id: row.id, startedAt: row.started_at }, assessment: payloadOf(row, qs),
    summary: previewSummary(row, qs.length),
  });
}

/** Simulated result for the TEACHER (with the key and explanations). Only the preview session row is touched. */
export async function completePreview(req: Request, env: Env, token: string): Promise<Response | null> {
  const row = await previewByToken(env, token);
  if (!row) return null;
  const body = parse(answerSubmitSchema, await readJson(req));
  if (body.sessionId !== row.id) throw new HttpError(404, 'invalid_session', 'جلسه معتبر نیست.');
  if (row.status === 'completed') return json({ ok: true, preview: true, duplicate: true });
  const qs = await loadQuestions(env.DB, row.assessment_id);
  const given = new Map(body.answers.map((a) => [a.questionId, a]));
  let correct = 0, unanswered = 0;
  const items = qs.map((q) => {
    const g = gradeAnswer(q, given.get(q.id)?.answer);
    if (!g.answered) unanswered++; else if (g.correct) correct++;
    return { questionId: q.id, position: q.position, answered: g.answered, isCorrect: g.answered && g.correct, correctAnswer: q.type === 'fill_blank' ? (q.correct as string[]).join(' / ') : q.correct, explanation: q.explanation, sourceReference: q.sourceReference ?? null };
  });
  // Only valid for the revision that ran: if the teacher edited in the meantime the session row is gone and nothing is marked.
  await env.DB.prepare("UPDATE assessment_preview_sessions SET status = 'completed', completed_at = ? WHERE id = ? AND status = 'started' AND content_rev = (SELECT content_rev FROM assessments WHERE id = ?)").bind(nowIso(), row.id, row.assessment_id).run();
  return json({ ok: true, preview: true, duplicate: false, result: { total: qs.length, correct, unanswered, percent: percentOf(correct, qs.length), items } });
}
