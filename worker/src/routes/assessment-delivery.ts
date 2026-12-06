import type { Env } from '../env';
import { getOwnedClass, getOwnedStudent } from '../db/queries';
import { attemptDeadline, sha256Hex, windowState } from '../assessments/delivery';
import { assessmentSettingsSchema, claimSchema, classLinkSchema, extendSchema } from '../assessments/schemas';
import { playBaseUrl } from '../config/urls';
import { finalizeExpired } from './assessment-play';
import { getOwnedAssessment, loadQuestions, settingsDto } from './assessments';
import { HttpError, json, notFound, readJson } from '../utils/http';
import { newId, newPlayToken, nowIso, TOKEN_RE } from '../utils/ids';
import { rateLimit, rateLimitIp } from '../utils/ratelimit';
import { parse } from '../validation/schemas';

/** v1.5 — one link for the whole class (/join/{token}), time control and per-student teacher actions.
 *  The class link only HANDS OUT the same personal links (/play/{token}) that the one-by-one flow uses; grading, results and
 *  reports are untouched. A name can be claimed by one device only, so a student cannot take (and re-take) someone else's exam. */

const joinUrl = (env: Env, token: string) => `${playBaseUrl(env)}/join/${token}`;

// ───────────────────────── teacher: time & anti-cheat settings ─────────────────────────

export async function updateSettings(req: Request, env: Env, teacherId: string, id: string) {
  const a = await getOwnedAssessment(env.DB, teacherId, id);
  if (a.status === 'archived') throw new HttpError(409, 'assessment_archived', 'این آزمون آرشیو شده است.');
  const b = parse(assessmentSettingsSchema, await readJson(req));
  const k = <T,>(v: T | undefined, o: T) => (v === undefined ? o : v);
  const opens = k(b.opensAt, a.opens_at ?? null), closes = k(b.closesAt, a.closes_at ?? null);
  if (opens && closes && Date.parse(closes) <= Date.parse(opens)) throw new HttpError(400, 'validation_error', 'زمان پایان باید بعد از زمان شروع باشد.');
  await env.DB.prepare('UPDATE assessments SET time_limit_minutes=?, opens_at=?, closes_at=?, shuffle_questions=?, shuffle_options=?, forward_only=?, updated_at=? WHERE id=? AND teacher_id=?')
    .bind(k(b.timeLimitMinutes, a.time_limit_minutes ?? null), opens ? new Date(opens).toISOString() : null, closes ? new Date(closes).toISOString() : null,
      (k(b.shuffleQuestions, !!a.shuffle_questions) ? 1 : 0), (k(b.shuffleOptions, !!a.shuffle_options) ? 1 : 0), (k(b.forwardOnly, !!a.forward_only) ? 1 : 0), nowIso(), id, teacherId).run();
  return json({ settings: settingsDto(await getOwnedAssessment(env.DB, teacherId, id)) });
}

// ───────────────────────── teacher: class link ─────────────────────────

/** Makes sure every ACTIVE student of the class has a personal row for this assessment (new students are picked up later too). */
async function syncRoster(env: Env, assessmentId: string, classId: string, teacherId: string): Promise<void> {
  const missing = await env.DB.prepare(
    `SELECT s.id FROM class_students cs JOIN students s ON s.id = cs.student_id
      WHERE cs.class_id = ?1 AND cs.removed_at IS NULL AND s.teacher_id = ?2 AND NOT EXISTS (SELECT 1 FROM assessment_students x WHERE x.assessment_id = ?3 AND x.student_id = s.id)`,
  ).bind(classId, teacherId, assessmentId).all<{ id: string }>();
  const now = nowIso();
  for (let i = 0; i < missing.results.length; i += 50)
    await env.DB.batch(missing.results.slice(i, i + 50).map((s) =>
      env.DB.prepare('INSERT OR IGNORE INTO assessment_students (id,assessment_id,student_id,class_id,token,status,assigned_at) VALUES (?,?,?,?,?,?,?)').bind(newId(), assessmentId, s.id, classId, newPlayToken(), 'pending', now)));
}

const linkDto = (env: Env, l: any) => ({ classId: l.class_id, className: l.class_name ?? null, token: l.token, url: joinUrl(env, l.token), active: !!l.active, createdAt: l.created_at });

/** POST /assessments/:id/class-link {classId} — idempotent: the same class always gets the same link. */
export async function createClassLink(req: Request, env: Env, teacherId: string, id: string) {
  const a = await getOwnedAssessment(env.DB, teacherId, id);
  const { classId } = parse(classLinkSchema, await readJson(req));
  if (a.status !== 'published') throw new HttpError(409, 'not_published', 'ابتدا آزمون را منتشر کنید.');
  const cls = await getOwnedClass(env.DB, teacherId, classId);
  if (cls.archived_at) throw new HttpError(409, 'class_archived', 'این کلاس آرشیو شده است. ابتدا آن را از آرشیو خارج کنید.');
  const has = await env.DB.prepare('SELECT 1 AS x FROM class_students WHERE class_id = ? AND removed_at IS NULL LIMIT 1').bind(classId).first();
  if (!has) throw new HttpError(400, 'no_students', 'این کلاس دانش‌آموزی ندارد.');
  await syncRoster(env, id, classId, teacherId);
  let l = await env.DB.prepare('SELECT * FROM assessment_class_links WHERE assessment_id = ? AND class_id = ?').bind(id, classId).first<any>();
  if (!l) {
    await env.DB.prepare('INSERT OR IGNORE INTO assessment_class_links (id,assessment_id,class_id,token,active,created_at) VALUES (?,?,?,?,1,?)').bind(newId(), id, classId, newPlayToken(), nowIso()).run();
    l = await env.DB.prepare('SELECT * FROM assessment_class_links WHERE assessment_id = ? AND class_id = ?').bind(id, classId).first<any>();
  }
  return json({ link: { ...linkDto(env, { ...l, class_name: cls.name }) }, settings: settingsDto(a) }, 201);
}

export async function listClassLinks(env: Env, teacherId: string, id: string) {
  await getOwnedAssessment(env.DB, teacherId, id);
  const { results } = await env.DB.prepare('SELECT l.*, c.name AS class_name FROM assessment_class_links l JOIN classes c ON c.id = l.class_id WHERE l.assessment_id = ? AND c.teacher_id = ? ORDER BY l.created_at').bind(id, teacherId).all<any>();
  return json({ links: results.map((l) => linkDto(env, l)) });
}

export async function setClassLinkActive(req: Request, env: Env, teacherId: string, id: string, classId: string) {
  await getOwnedAssessment(env.DB, teacherId, id);
  await getOwnedClass(env.DB, teacherId, classId);
  const b = (await readJson(req)) as { active?: unknown };
  if (typeof b.active !== 'boolean') throw new HttpError(400, 'validation_error', 'وضعیت لینک معتبر نیست.');
  const r = await env.DB.prepare('UPDATE assessment_class_links SET active = ? WHERE assessment_id = ? AND class_id = ?').bind(b.active ? 1 : 0, id, classId).run();
  if (!(r.meta.changes ?? 0)) throw notFound('لینک کلاسی برای این آزمون ساخته نشده است.');
  return json({ ok: true, active: b.active });
}

// ───────────────────────── teacher: live roster + per-student actions ─────────────────────────

export const FOCUS_FLAG = 3; // this many tab/app switches get a visible flag; it never changes a score by itself

/** Who joined / is working / finished (names are shown to the teacher only; no ranking, alphabetical). Closes expired attempts first. */
export async function liveRoster(req: Request, env: Env, teacherId: string, id: string) {
  const a = await getOwnedAssessment(env.DB, teacherId, id);
  const classId = new URL(req.url).searchParams.get('classId');
  if (classId) { await getOwnedClass(env.DB, teacherId, classId); await syncRoster(env, id, classId, teacherId); }
  await finalizeExpired(env, id);
  const { results } = await env.DB.prepare(
    `SELECT x.id AS ast_id, x.student_id, x.class_id, x.status, x.claimed_at, x.extra_minutes, s.display_name,
            t.started_at, t.completed_at, t.focus_losses, t.hidden_ms, t.timed_out, r.correct, r.total, r.unanswered, r.percent, r.duration_ms
       FROM assessment_students x JOIN students s ON s.id = x.student_id
       LEFT JOIN assessment_attempts t ON t.assessment_student_id = x.id LEFT JOIN assessment_results r ON r.attempt_id = t.id
      WHERE x.assessment_id = ? ${classId ? 'AND x.class_id = ?' : ''} AND s.teacher_id = ?
      ORDER BY s.display_name`,
  ).bind(...(classId ? [id, classId, teacherId] : [id, teacherId])).all<any>();
  const stateOf = (r: any) => (r.status === 'completed' ? (r.timed_out ? 'timed_out' : 'completed') : r.status === 'started' ? 'started' : r.claimed_at ? 'joined' : 'pending');
  const labels: Record<string, string> = { pending: 'هنوز وارد نشده', joined: 'نام را انتخاب کرده', started: 'در حال انجام', completed: 'تحویل داده', timed_out: 'زمان تمام شد' };
  const rows = results.map((r) => {
    const st = stateOf(r), done = r.status === 'completed' && r.total != null;
    const dl = r.started_at ? attemptDeadline(a, r.extra_minutes, Date.parse(r.started_at)) : null;
    return {
      studentId: r.student_id, classId: r.class_id, name: r.display_name, state: st, stateLabel: labels[st], claimed: !!r.claimed_at,
      startedAt: r.started_at ?? null, completedAt: r.completed_at ?? null, deadlineAt: dl === null ? null : new Date(dl).toISOString(), extraMinutes: r.extra_minutes,
      correct: done ? r.correct : null, total: done ? r.total : null, unanswered: done ? r.unanswered : null, percent: done ? r.percent : null,
      minutes: done && r.duration_ms != null ? Math.max(1, Math.round(r.duration_ms / 60000)) : null,
      focusLosses: r.focus_losses ?? 0, hiddenSeconds: Math.round((r.hidden_ms ?? 0) / 1000), flagged: (r.focus_losses ?? 0) >= FOCUS_FLAG,
    };
  });
  const count = (s: string) => rows.filter((r) => r.state === s).length;
  return json({
    assessment: { id: a.id, title: a.title, status: a.status, settings: settingsDto(a), serverNow: nowIso(), window: windowState(a, Date.now()) },
    summary: { total: rows.length, pending: count('pending'), joined: count('joined'), started: count('started'), completed: count('completed') + count('timed_out'), timedOut: count('timed_out') },
    participants: rows,
    notice: 'این فهرست برای پیگیری تحویل آزمون است؛ رتبه‌بندی یا مقایسهٔ دانش‌آموزان نمایش داده نمی‌شود. تعداد خروج از صفحه فقط یک نشانه است و نمره را تغییر نمی‌دهد.',
  });
}

async function ownedRow(env: Env, teacherId: string, id: string, studentId: string) {
  await getOwnedAssessment(env.DB, teacherId, id);
  await getOwnedStudent(env.DB, teacherId, studentId);
  const x = await env.DB.prepare('SELECT * FROM assessment_students WHERE assessment_id = ? AND student_id = ?').bind(id, studentId).first<any>();
  if (!x) throw notFound('این دانش‌آموز برای این آزمون تعریف نشده است.');
  return x;
}

/** Extra minutes for ONE student (late start, a slow device, special needs). Teacher decides; the deadline moves on the server. */
export async function extendStudent(req: Request, env: Env, teacherId: string, id: string, studentId: string) {
  const x = await ownedRow(env, teacherId, id, studentId);
  const { minutes } = parse(extendSchema, await readJson(req));
  if (x.status === 'completed') throw new HttpError(409, 'already_completed', 'این دانش‌آموز آزمون را تحویل داده است. برای فرصت دوباره، «شروع دوباره» را بزنید.');
  const total = Math.min(240, (x.extra_minutes ?? 0) + minutes);
  await env.DB.prepare('UPDATE assessment_students SET extra_minutes = ? WHERE id = ?').bind(total, x.id).run();
  return json({ ok: true, extraMinutes: total });
}

/** Frees a name that was picked by mistake (or by a prankster) — only while no attempt was started. */
export async function releaseName(env: Env, teacherId: string, id: string, studentId: string) {
  const x = await ownedRow(env, teacherId, id, studentId);
  if (x.status !== 'pending') throw new HttpError(409, 'already_started', 'این دانش‌آموز آزمون را شروع کرده است. برای آزاد کردن نام، «شروع دوباره» را بزنید.');
  await env.DB.prepare('UPDATE assessment_students SET claim_hash = NULL, claimed_at = NULL WHERE id = ?').bind(x.id).run();
  return json({ ok: true });
}

/** Full reset: erases this student's attempt, answers and result for this assessment and frees the name (a deliberate second chance). */
export async function resetStudent(env: Env, teacherId: string, id: string, studentId: string) {
  const x = await ownedRow(env, teacherId, id, studentId);
  const att = '(SELECT id FROM assessment_attempts WHERE assessment_student_id = ?)';
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM assessment_drafts WHERE attempt_id IN ${att}`).bind(x.id),
    env.DB.prepare(`DELETE FROM assessment_answers WHERE attempt_id IN ${att}`).bind(x.id),
    env.DB.prepare(`DELETE FROM assessment_results WHERE attempt_id IN ${att}`).bind(x.id),
    env.DB.prepare('DELETE FROM assessment_attempts WHERE assessment_student_id = ?').bind(x.id),
    env.DB.prepare("UPDATE assessment_students SET status='pending', started_at=NULL, completed_at=NULL, claim_hash=NULL, claimed_at=NULL, extra_minutes=0 WHERE id = ?").bind(x.id),
  ]);
  return json({ ok: true });
}

// ───────────────────────── public: the class link ─────────────────────────

async function linkByToken(env: Env, token: string) {
  if (!TOKEN_RE.test(token)) return null;
  return env.DB.prepare(
    `SELECT l.id, l.assessment_id, l.class_id, l.active, a.teacher_id, a.status, a.title, a.subject, a.description, a.suggested_minutes, a.time_limit_minutes, a.opens_at, a.closes_at, a.forward_only
       FROM assessment_class_links l JOIN assessments a ON a.id = l.assessment_id WHERE l.token = ?`,
  ).bind(token).first<any>();
}

/** GET /api/join/:token — the page a student opens: the assessment's title and the NAMES of the class (no ids that matter outside this exam). */
export async function getJoin(env: Env, token: string, req?: Request): Promise<Response> {
  const l = await linkByToken(env, token);
  if (!l) throw notFound('این لینک معتبر نیست.');
  if (req) await rateLimitIp(env, req, 'join', 300, 60);
  await rateLimit(env, `join:token:${token}`, 1500, 3600);
  if (!l.active || l.status === 'archived') throw new HttpError(410, 'closed', 'این لینک دیگر فعال نیست.');
  if (l.status !== 'published') throw new HttpError(403, 'not_published', 'این آزمون هنوز منتشر نشده است.');
  const w = windowState(l, Date.now());
  await syncRoster(env, l.assessment_id, l.class_id, l.teacher_id);
  const { results } = await env.DB.prepare(
    `SELECT x.id AS ref, x.status, x.claimed_at, s.display_name FROM assessment_students x JOIN students s ON s.id = x.student_id
      JOIN class_students cs ON cs.student_id = x.student_id AND cs.class_id = x.class_id AND cs.removed_at IS NULL
      WHERE x.assessment_id = ? AND x.class_id = ? ORDER BY s.display_name`,
  ).bind(l.assessment_id, l.class_id).all<any>();
  const qn = (await loadQuestions(env.DB, l.assessment_id)).length;
  return json({
    kind: 'class_link', window: w, serverNow: nowIso(), opensAt: l.opens_at ?? null, closesAt: l.closes_at ?? null,
    assessment: { title: l.title, subject: l.subject ?? null, description: l.description ?? null, questionCount: qn, timeLimitMinutes: l.time_limit_minutes ?? null, suggestedMinutes: l.suggested_minutes ?? null },
    roster: results.map((r) => ({ ref: r.ref, name: r.display_name, state: r.status === 'completed' ? 'done' : r.claimed_at ? 'taken' : 'free' })),
  });
}

/** POST /api/join/:token/claim {ref, secret} — «I am this student». First device wins; the same device may come back; others get 409. */
export async function claimJoin(req: Request, env: Env, token: string): Promise<Response> {
  const l = await linkByToken(env, token);
  if (!l) throw notFound('این لینک معتبر نیست.');
  // a whole school can share ONE public IP; the per-link limit below still stops floods
  await rateLimitIp(env, req, 'join-claim', 150, 600);
  await rateLimit(env, `join-claim:token:${token}`, 600, 3600);
  if (!l.active || l.status === 'archived') throw new HttpError(410, 'closed', 'این لینک دیگر فعال نیست.');
  if (l.status !== 'published') throw new HttpError(403, 'not_published', 'این آزمون هنوز منتشر نشده است.');
  const b = parse(claimSchema, await readJson(req));
  const x = await env.DB.prepare('SELECT id, status, token, claim_hash FROM assessment_students WHERE id = ? AND assessment_id = ? AND class_id = ?').bind(b.ref, l.assessment_id, l.class_id).first<any>();
  if (!x) throw notFound('این نام در فهرست کلاس نیست.');
  const hash = await sha256Hex(b.secret);
  if (x.claim_hash && x.claim_hash === hash) return json({ ok: true, playToken: x.token, status: x.status }); // same device coming back
  if (b.resume) throw new HttpError(409, 'claim_lost', 'نام تو آزاد شده است. دوباره نامت را انتخاب کن.'); // a returning device never re-takes a name the teacher released
  if (x.status === 'completed') throw new HttpError(409, 'already_done', 'این آزمون با این نام قبلاً تحویل داده شده است.');
  if (windowState(l, Date.now()) !== 'open' && x.status === 'pending') {
    const w = windowState(l, Date.now());
    throw new HttpError(w === 'closed' ? 410 : 403, w === 'closed' ? 'closed' : 'not_open', w === 'closed' ? 'زمان این آزمون تمام شده است.' : 'زمان شروع این آزمون هنوز نرسیده است.', { opensAt: l.opens_at ?? null });
  }
  const r = await env.DB.prepare('UPDATE assessment_students SET claim_hash = ?, claimed_at = ? WHERE id = ? AND claim_hash IS NULL').bind(hash, nowIso(), x.id).run();
  if (!(r.meta.changes ?? 0)) throw new HttpError(409, 'name_taken', 'این نام قبلاً انتخاب شده است. اگر اشتباه شده یا خودت هستی، از معلم بخواه آن را آزاد کند.');
  return json({ ok: true, playToken: x.token, status: x.status });
}
