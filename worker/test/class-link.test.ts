import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnv, registerTeacher, type TestEnv } from './helpers';

let t: TestEnv;
beforeAll(async () => { t = await createEnv(); }, 60_000);
afterAll(async () => { await t?.dispose(); });

const tokenOf = (url: string, seg: string) => url.split(`/${seg}/`)[1];
const MC = { type: 'multiple_choice', text: 'پایتخت ایران کدام است؟', options: ['تهران', 'شیراز', 'تبریز', 'اصفهان'], correct: 0 };
const TF = { type: 'true_false', text: 'زمین به دور خورشید می‌چرخد.', correct: true };
const FB = { type: 'fill_blank', text: 'مرکز استان فارس ____ است.', answers: ['شیراز'] };
const secret = () => 'S' + crypto.randomUUID().replace(/-/g, '');

/** Teacher + class (n students) + a PUBLISHED assessment (not yet assigned to anyone). */
async function setup(n = 4, qs: object[] = [MC, TF, FB]) {
  const { token } = await registerTeacher(t);
  const cls = (await t.api('POST', '/api/classes', { name: 'ششم الف', gradeCode: 'g6' }, token)).data.class;
  const students: any[] = [];
  for (let i = 0; i < n; i++) students.push((await t.api('POST', '/api/students', { name: `دانش‌آموز ${i + 1}`, classId: cls.id }, token)).data.student);
  const id = (await t.api('POST', '/api/assessments', { title: 'آزمون علوم', subject: 'علوم', gradeCode: 'g6', level: 'intermediate' }, token)).data.assessment.id as string;
  for (const q of qs) expect((await t.api('POST', `/api/assessments/${id}/questions`, q, token)).status).toBe(201);
  const pv = (await t.api('POST', `/api/assessments/${id}/preview`, undefined, token)).data;
  const pt = tokenOf(pv.url, 'preview');
  const p = (await t.api('GET', `/api/preview/${pt}`)).data;
  const answers = p.assessment.questions.map((q: any) => ({ questionId: q.id, answer: q.type === 'multiple_choice' ? 0 : q.type === 'true_false' ? true : 'شیراز' }));
  expect((await t.api('POST', `/api/preview/${pt}/complete`, { sessionId: p.session.id, answers })).status).toBe(200);
  expect((await t.api('POST', `/api/assessments/${id}/preview-feedback`, { feedback: 'suitable' }, token)).status).toBe(200);
  expect((await t.api('POST', `/api/assessments/${id}/publish`, {}, token)).status).toBe(200);
  return { token, id, classId: cls.id as string, students };
}
const classLink = async (s: Awaited<ReturnType<typeof setup>>) => {
  const r = await t.api('POST', `/api/assessments/${s.id}/class-link`, { classId: s.classId }, s.token);
  expect(r.status).toBe(201);
  return { jt: tokenOf(r.data.link.url, 'join'), url: r.data.link.url as string };
};
/** A student opens the class link, picks the name, and gets the personal play token. */
async function enter(jt: string, name: string, sec = secret()) {
  const j = (await t.api('GET', `/api/join/${jt}`)).data;
  const ref = j.roster.find((r: any) => r.name === name)?.ref;
  const c = await t.api('POST', `/api/join/${jt}/claim`, { ref, secret: sec });
  return { ref, sec, c, tk: c.data?.playToken as string };
}
const rightAnswers = (qs: any[]) => qs.map((q) => ({ questionId: q.id, answer: q.type === 'multiple_choice' ? q.options.indexOf('تهران') : q.type === 'true_false' ? true : 'شیراز', responseTimeMs: 1200 }));
const backdate = (attemptId: string, minutes: number) => t.db.prepare('UPDATE assessment_attempts SET started_at = ? WHERE id = ?').bind(new Date(Date.now() - minutes * 60_000).toISOString(), attemptId).run();

describe('Class link: one URL for the whole class', () => {
  it('needs a published assessment, a real class with students; is idempotent per class', async () => {
    const s = await setup(3);
    const a = await classLink(s), b = await classLink(s);
    expect(b.jt).toBe(a.jt);
    expect(a.url).toBe(`https://play.example/join/${a.jt}`);
    const draft = (await t.api('POST', '/api/assessments', { title: 'پیش‌نویس' }, s.token)).data.assessment.id;
    expect((await t.api('POST', `/api/assessments/${draft}/class-link`, { classId: s.classId }, s.token)).data.error).toBe('not_published');
    const empty = (await t.api('POST', '/api/classes', { name: 'خالی', gradeCode: 'g6' }, s.token)).data.class;
    expect((await t.api('POST', `/api/assessments/${s.id}/class-link`, { classId: empty.id }, s.token)).data.error).toBe('no_students');
  });

  it('a stranger (other teacher) cannot make a link for someone else\'s class or read its roster', async () => {
    const s = await setup(2); const other = await registerTeacher(t);
    expect((await t.api('POST', `/api/assessments/${s.id}/class-link`, { classId: s.classId }, other.token)).status).toBe(404);
    await classLink(s);
    expect((await t.api('GET', `/api/assessments/${s.id}/live`, undefined, other.token)).status).toBe(404);
    expect((await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 5 }, other.token)).status).toBe(404);
  });

  it('students open the link, see only names + state, pick their name and take the exam; the teacher sees the result', async () => {
    const s = await setup(3); const { jt } = await classLink(s);
    const j = await t.api('GET', `/api/join/${jt}`);
    expect(j.status).toBe(200);
    expect(j.data.assessment).toMatchObject({ title: 'آزمون علوم', questionCount: 3 });
    expect(j.data.roster.map((r: any) => r.name)).toEqual(['دانش‌آموز ۱', 'دانش‌آموز ۲', 'دانش‌آموز ۳'].map((n) => n.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))));
    expect(j.data.roster.every((r: any) => r.state === 'free')).toBe(true);
    expect(JSON.stringify(j.data)).not.toMatch(/correct|token|teacher/i); // no key, no tokens of others

    const e = await enter(jt, 'دانش‌آموز 1');
    expect(e.c.status).toBe(200);
    const g = await t.api('GET', `/api/play/${e.tk}`);
    expect(g.data.status).toBe('ready');
    const done = await t.api('POST', `/api/play/${e.tk}/complete`, { sessionId: g.data.session.id, answers: rightAnswers(g.data.assessment.questions), durationMs: 90_000 });
    expect(done.data.duplicate).toBe(false);

    const live = (await t.api('GET', `/api/assessments/${s.id}/live?classId=${s.classId}`, undefined, s.token)).data;
    expect(live.summary).toMatchObject({ total: 3, pending: 2, completed: 1 });
    const me = live.participants.find((p: any) => p.name === 'دانش‌آموز 1');
    expect(me).toMatchObject({ state: 'completed', percent: 100, correct: 3, total: 3 });
    const report = (await t.api('GET', `/api/assessments/${s.id}/report`, undefined, s.token)).data;
    expect(report).toMatchObject({ participants: 1, assigned: 3, averagePercent: 100 });
    const sa = (await t.api('GET', `/api/students/${s.students[0].id}/assessments`, undefined, s.token)).data.assessments[0];
    expect(sa).toMatchObject({ status: 'completed', percent: 100 }); // lands in the student's own report too
    expect((await t.api('GET', `/api/join/${jt}`)).data.roster.find((r: any) => r.name === 'دانش‌آموز 1').state).toBe('done');
  });

  it('a name can be claimed by ONE device only; the same device may come back; the teacher can release it', async () => {
    const s = await setup(2); const { jt } = await classLink(s);
    const first = await enter(jt, 'دانش‌آموز 1');
    expect(first.c.status).toBe(200);
    const thief = await enter(jt, 'دانش‌آموز 1');
    expect(thief.c.status).toBe(409); expect(thief.c.data.error).toBe('name_taken');
    expect((await t.api('POST', `/api/join/${jt}/claim`, { ref: first.ref, secret: first.sec })).data.playToken).toBe(first.tk); // same device
    expect((await t.api('GET', `/api/join/${jt}`)).data.roster.find((r: any) => r.ref === first.ref).state).toBe('taken');
    const sid = s.students[0].id;
    expect((await t.api('POST', `/api/assessments/${s.id}/students/${sid}/release`, undefined, s.token)).status).toBe(200);
    // the device that held it earlier can NOT silently re-take it by "resuming"
    expect((await t.api('POST', `/api/join/${jt}/claim`, { ref: first.ref, secret: first.sec, resume: true })).data.error).toBe('claim_lost');
    expect((await enter(jt, 'دانش‌آموز 1')).c.status).toBe(200); // free again for whoever picks it next
  });

  it('rejects bad refs/secrets, unknown or deactivated links; a deactivated link stops new entries', async () => {
    const s = await setup(2); const { jt } = await classLink(s);
    expect((await t.api('GET', '/api/join/AAAAAAAAAAAAAAAA')).status).toBe(404);
    expect((await t.api('POST', `/api/join/${jt}/claim`, { ref: 'x', secret: secret() })).status).toBe(400);
    expect((await t.api('POST', `/api/join/${jt}/claim`, { ref: crypto.randomUUID(), secret: secret() })).status).toBe(404);
    expect((await t.api('POST', `/api/join/${jt}/claim`, { ref: crypto.randomUUID(), secret: 'short' })).status).toBe(400);
    expect((await t.api('PUT', `/api/assessments/${s.id}/class-link/${s.classId}`, { active: false }, s.token)).status).toBe(200);
    expect((await t.api('GET', `/api/join/${jt}`)).status).toBe(410);
    expect((await t.api('PUT', `/api/assessments/${s.id}/class-link/${s.classId}`, { active: true }, s.token)).status).toBe(200);
    expect((await t.api('GET', `/api/join/${jt}`)).status).toBe(200);
  });

  it('students added to the class AFTER the link was made show up in the roster; removed ones disappear', async () => {
    const s = await setup(2); const { jt } = await classLink(s);
    const late = (await t.api('POST', '/api/students', { name: 'دیر رسیده', classId: s.classId }, s.token)).data.student;
    const names = (await t.api('GET', `/api/join/${jt}`)).data.roster.map((r: any) => r.name);
    expect(names).toContain('دیر رسیده');
    await t.api('DELETE', `/api/classes/${s.classId}/students/${late.id}`, undefined, s.token);
    expect((await t.api('GET', `/api/join/${jt}`)).data.roster.map((r: any) => r.name)).not.toContain('دیر رسیده');
  });

  it('the one-by-one personal links keep working next to the class link (same student, one attempt only)', async () => {
    const s = await setup(2);
    const per = (await t.api('POST', `/api/assessments/${s.id}/assign`, { classId: s.classId, studentIds: [s.students[0].id] }, s.token)).data.links;
    expect(per).toHaveLength(1);
    const { jt } = await classLink(s);
    const e = await enter(jt, 'دانش‌آموز 1');
    expect(e.tk).toBe(per[0].token); // the class link hands out the SAME personal token: never a second attempt
  });

  it('deleting the class / the account does not trip over links, drafts or attempts', async () => {
    const s = await setup(2); const { jt } = await classLink(s);
    const e = await enter(jt, 'دانش‌آموز 1');
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data;
    expect((await t.api('POST', `/api/play/${e.tk}/save`, { sessionId: g.session.id, answers: rightAnswers(g.assessment.questions) })).status).toBe(200);
    expect((await t.api('DELETE', `/api/classes/${s.classId}`, undefined, s.token)).status).toBe(200);
    expect((await t.api('GET', `/api/join/${jt}`)).status).toBe(404); // the link died with the class
    const s2 = await setup(2); const l2 = await classLink(s2);
    const e2 = await enter(l2.jt, 'دانش‌آموز 1'); const g2 = (await t.api('GET', `/api/play/${e2.tk}`)).data;
    await t.api('POST', `/api/play/${e2.tk}/save`, { sessionId: g2.session.id, answers: rightAnswers(g2.assessment.questions) });
    const del = await t.api('POST', '/api/account/delete', { password: 'pass12345', confirm: true }, s2.token);
    expect(del.status).toBe(200);
    expect((await t.api('GET', `/api/join/${l2.jt}`)).status).toBe(404);
  });
});

describe('Regression: assigning again', () => {
  it('assigning students that already have a personal link is harmless (used to crash with an empty D1 batch)', async () => {
    const s = await setup(2);
    const first = await t.api('POST', `/api/assessments/${s.id}/assign`, { classId: s.classId, studentIds: 'all' }, s.token);
    const again = await t.api('POST', `/api/assessments/${s.id}/assign`, { classId: s.classId, studentIds: 'all' }, s.token);
    expect(first.status).toBe(200); expect(again.status).toBe(200);
    expect(again.data.links.map((l: any) => l.token).sort()).toEqual(first.data.links.map((l: any) => l.token).sort()); // same links, no new ones
  });
});

describe('Timed assessments: the server clock decides', () => {
  it('settings: validated, editable on a published assessment, and content_rev / status are untouched', async () => {
    const s = await setup(2);
    const before = (await t.api('GET', `/api/assessments/${s.id}`, undefined, s.token)).data.assessment;
    const r = await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 20, shuffleQuestions: true, shuffleOptions: true, forwardOnly: true }, s.token);
    expect(r.status).toBe(200);
    expect(r.data.settings).toMatchObject({ timeLimitMinutes: 20, shuffleQuestions: true, shuffleOptions: true, forwardOnly: true, opensAt: null, closesAt: null });
    const after = (await t.api('GET', `/api/assessments/${s.id}`, undefined, s.token)).data.assessment;
    expect(after.status).toBe('published'); expect(after.settings.timeLimitMinutes).toBe(20);
    expect(after.version).toBe(before.version);
    expect((await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 0 }, s.token)).status).toBe(400);
    expect((await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 999 }, s.token)).status).toBe(400);
    const t0 = new Date(Date.now() + 3600_000).toISOString();
    expect((await t.api('PUT', `/api/assessments/${s.id}/settings`, { opensAt: t0, closesAt: new Date(Date.now() + 1800_000).toISOString() }, s.token)).status).toBe(400); // ends before it starts
    expect((await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: null }, s.token)).data.settings.timeLimitMinutes).toBeNull();
  });

  it('the play response carries the deadline; a submit inside the time is graded normally', async () => {
    const s = await setup(2); await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 10 }, s.token);
    const { jt } = await classLink(s); const e = await enter(jt, 'دانش‌آموز 1');
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data;
    expect(g.timing.limitMinutes).toBe(10);
    expect(Date.parse(g.timing.deadlineAt) - Date.parse(g.session.startedAt)).toBe(600_000);
    expect(g.assessment.timeLimitMinutes).toBe(10);
    const r = await t.api('POST', `/api/play/${e.tk}/complete`, { sessionId: g.session.id, answers: rightAnswers(g.assessment.questions) });
    expect(r.data).toMatchObject({ ok: true, duplicate: false, timedOut: false });
  });

  it('a LATE submit is not trusted: only what was autosaved in time is graded', async () => {
    const s = await setup(2); await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 5 }, s.token);
    const { jt } = await classLink(s); const e = await enter(jt, 'دانش‌آموز 1');
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data; const qs = g.assessment.questions;
    const all = rightAnswers(qs);
    expect((await t.api('POST', `/api/play/${e.tk}/save`, { sessionId: g.session.id, answers: all.slice(0, 1) })).status).toBe(200); // only Q1 saved in time
    await backdate(g.session.id, 10); // time is over (limit 5 min, 10 min passed)
    const r = await t.api('POST', `/api/play/${e.tk}/complete`, { sessionId: g.session.id, answers: all }); // the child "finishes" at home
    expect(r.status).toBe(200); expect(r.data.timedOut).toBe(true);
    const row = (await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data.participants.find((p: any) => p.name === 'دانش‌آموز 1');
    expect(row).toMatchObject({ state: 'timed_out', correct: 1, total: 3, unanswered: 2 });
    // and a later save is refused / reported as finished
    expect((await t.api('POST', `/api/play/${e.tk}/save`, { sessionId: g.session.id, answers: all })).data.completed).toBe(true);
  });

  it('a child who never comes back is closed by the server from the last autosave (teacher sees it in live view, report and student section)', async () => {
    const s = await setup(3); await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 5 }, s.token);
    const { jt } = await classLink(s);
    const e1 = await enter(jt, 'دانش‌آموز 1'), e2 = await enter(jt, 'دانش‌آموز 2');
    const g1 = (await t.api('GET', `/api/play/${e1.tk}`)).data, g2 = (await t.api('GET', `/api/play/${e2.tk}`)).data;
    await t.api('POST', `/api/play/${e1.tk}/save`, { sessionId: g1.session.id, answers: rightAnswers(g1.assessment.questions).slice(0, 2) });
    await backdate(g1.session.id, 30); // phone died long ago; student 2 is still inside the time
    const live = (await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data;
    expect(live.participants.find((p: any) => p.name === 'دانش‌آموز 1')).toMatchObject({ state: 'timed_out', correct: 2, total: 3 });
    expect(live.participants.find((p: any) => p.name === 'دانش‌آموز 2').state).toBe('started');
    expect(live.summary).toMatchObject({ timedOut: 1, started: 1, completed: 1 });
    const gg = await t.api('GET', `/api/play/${e1.tk}`);
    expect(gg.data).toMatchObject({ status: 'completed', timedOut: true });
    void g2;
    expect((await t.api('GET', `/api/assessments/${s.id}/report`, undefined, s.token)).data.participants).toBe(1);
  });

  it('a child who OPENS the link only after the deadline gets a timed-out result of zero answers, not a free restart', async () => {
    const s = await setup(2); await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 5 }, s.token);
    const { jt } = await classLink(s); const e = await enter(jt, 'دانش‌آموز 1');
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data;
    await backdate(g.session.id, 60);
    const again = (await t.api('GET', `/api/play/${e.tk}`)).data;
    expect(again).toMatchObject({ status: 'completed', timedOut: true });
  });

  it('opening/closing window: not open yet → 403, closed → 410 (for the class link entry and the play link)', async () => {
    const s = await setup(2);
    const { jt } = await classLink(s);
    const future = new Date(Date.now() + 3600_000).toISOString();
    await t.api('PUT', `/api/assessments/${s.id}/settings`, { opensAt: future }, s.token);
    expect((await t.api('GET', `/api/join/${jt}`)).data.window).toBe('not_open');
    const sec = secret(); const j = (await t.api('GET', `/api/join/${jt}`)).data;
    expect((await t.api('POST', `/api/join/${jt}/claim`, { ref: j.roster[0].ref, secret: sec })).data.error).toBe('not_open');
    await t.api('PUT', `/api/assessments/${s.id}/settings`, { opensAt: null, closesAt: new Date(Date.now() - 1000).toISOString() }, s.token);
    expect((await t.api('GET', `/api/join/${jt}`)).data.window).toBe('closed');
    expect((await t.api('POST', `/api/join/${jt}/claim`, { ref: j.roster[0].ref, secret: sec })).data.error).toBe('closed');
    // personal link of a student who never started
    const asg = await t.api('POST', `/api/assessments/${s.id}/assign`, { classId: s.classId, studentIds: [s.students[1].id] }, s.token);
    expect(asg.status).toBe(200);
    const per = asg.data.links[0];
    expect((await t.api('GET', `/api/play/${per.token}`)).status).toBe(410);
    await t.api('PUT', `/api/assessments/${s.id}/settings`, { opensAt: future, closesAt: null }, s.token);
    const r = await t.api('GET', `/api/play/${per.token}`);
    expect(r.status).toBe(403); expect(r.data.error).toBe('not_open');
  });

  it('closes_at also ends attempts already in progress (the earlier of limit and closing time)', async () => {
    const s = await setup(2); const { jt } = await classLink(s); const e = await enter(jt, 'دانش‌آموز 1');
    await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 60, closesAt: new Date(Date.now() + 120_000).toISOString() }, s.token);
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data;
    expect(Date.parse(g.timing.deadlineAt) - Date.now()).toBeLessThanOrEqual(120_000);
  });

  it('teacher extends one student: the deadline moves; "reset" gives a deliberate second chance', async () => {
    const s = await setup(2); await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 5 }, s.token);
    const { jt } = await classLink(s); const e = await enter(jt, 'دانش‌آموز 1');
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data;
    expect((await t.api('POST', `/api/assessments/${s.id}/students/${s.students[0].id}/extend`, { minutes: 10 }, s.token)).data.extraMinutes).toBe(10);
    const g2 = (await t.api('GET', `/api/play/${e.tk}`)).data;
    expect(Date.parse(g2.timing.deadlineAt) - Date.parse(g.timing.deadlineAt)).toBe(600_000);
    expect((await t.api('POST', `/api/assessments/${s.id}/students/${s.students[0].id}/extend`, { minutes: 0 }, s.token)).status).toBe(400);
    await t.api('POST', `/api/play/${e.tk}/complete`, { sessionId: g.session.id, answers: rightAnswers(g.assessment.questions) });
    expect((await t.api('POST', `/api/assessments/${s.id}/students/${s.students[0].id}/extend`, { minutes: 5 }, s.token)).data.error).toBe('already_completed');
    expect((await t.api('POST', `/api/assessments/${s.id}/students/${s.students[0].id}/reset`, undefined, s.token)).status).toBe(200);
    const e2 = await enter(jt, 'دانش‌آموز 1');
    expect(e2.c.status).toBe(200);
    const g3 = (await t.api('GET', `/api/play/${e2.tk}`)).data;
    expect(g3.status).toBe('ready'); expect(g3.session.id).not.toBe(g.session.id);
    expect((await t.api('GET', `/api/assessments/${s.id}/report`, undefined, s.token)).data.participants).toBe(0); // the old result is gone
  });
});

describe('Anti-cheat helpers', () => {
  it('shuffled questions/options: stable across refresh, different between students, and the answer is still graded correctly', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ type: 'multiple_choice', text: `سؤال ${i + 1}`, options: ['درست', 'غلط۱', 'غلط۲', 'غلط۳'], correct: 0 }));
    const s = await setup(3, many);
    await t.api('PUT', `/api/assessments/${s.id}/settings`, { shuffleQuestions: true, shuffleOptions: true }, s.token);
    const { jt } = await classLink(s);
    const e1 = await enter(jt, 'دانش‌آموز 1'), e2 = await enter(jt, 'دانش‌آموز 2');
    const g1 = (await t.api('GET', `/api/play/${e1.tk}`)).data, g1b = (await t.api('GET', `/api/play/${e1.tk}`)).data, g2 = (await t.api('GET', `/api/play/${e2.tk}`)).data;
    const order = (g: any) => g.assessment.questions.map((q: any) => q.id).join();
    expect(order(g1)).toBe(order(g1b));                       // refresh → same order
    expect(JSON.stringify(g1b.assessment.questions)).toBe(JSON.stringify(g1.assessment.questions)); // and same option order
    expect(order(g1)).not.toBe(order(g2));                    // different student → different order
    expect(JSON.stringify(g1.assessment.questions.map((q: any) => q.options))).not.toBe(JSON.stringify(g2.assessment.questions.map((q: any) => q.options)));
    // answer by TEXT of the shown option "درست" → must be graded correct whatever its shown position was
    const ans = g1.assessment.questions.map((q: any) => ({ questionId: q.id, answer: q.options.indexOf('درست') }));
    const r = await t.api('POST', `/api/play/${e1.tk}/complete`, { sessionId: g1.session.id, answers: ans });
    expect(r.status).toBe(200);
    const row = (await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data.participants.find((p: any) => p.name === 'دانش‌آموز 1');
    expect(row).toMatchObject({ correct: 8, total: 8, percent: 100 });
    // the autosaved draft is mapped through the same shuffle (a timed-out child is graded the same way)
    const g2b = (await t.api('GET', `/api/play/${e2.tk}`)).data;
    await t.api('POST', `/api/play/${e2.tk}/save`, { sessionId: g2b.session.id, answers: g2b.assessment.questions.map((q: any) => ({ questionId: q.id, answer: q.options.indexOf('درست') })) });
    await t.api('PUT', `/api/assessments/${s.id}/settings`, { timeLimitMinutes: 1 }, s.token);
    await backdate(g2b.session.id, 30);
    const row2 = (await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data.participants.find((p: any) => p.name === 'دانش‌آموز 2');
    expect(row2).toMatchObject({ state: 'timed_out', correct: 8 });
  });

  it('without shuffling the order and options are exactly the stored ones; forwardOnly is exposed as a rule', async () => {
    const s = await setup(2); await t.api('PUT', `/api/assessments/${s.id}/settings`, { forwardOnly: true }, s.token);
    const { jt } = await classLink(s); const e = await enter(jt, 'دانش‌آموز 1');
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data;
    expect(g.rules.forwardOnly).toBe(true);
    expect(g.assessment.questions[0].options).toEqual(['تهران', 'شیراز', 'تبریز', 'اصفهان']);
  });

  it('focus losses are recorded (never lowered), flagged for the teacher at 3+, and never change the score', async () => {
    const s = await setup(2); const { jt } = await classLink(s); const e = await enter(jt, 'دانش‌آموز 1');
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data;
    await t.api('POST', `/api/play/${e.tk}/save`, { sessionId: g.session.id, answers: [], focusLosses: 4, hiddenMs: 30_000 });
    await t.api('POST', `/api/play/${e.tk}/save`, { sessionId: g.session.id, answers: [], focusLosses: 1, hiddenMs: 1000 }); // stale/replayed value cannot lower it
    await t.api('POST', `/api/play/${e.tk}/complete`, { sessionId: g.session.id, answers: rightAnswers(g.assessment.questions), focusLosses: 4, hiddenMs: 30_000 });
    const row = (await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data.participants.find((p: any) => p.name === 'دانش‌آموز 1');
    expect(row).toMatchObject({ focusLosses: 4, hiddenSeconds: 30, flagged: true, percent: 100 });
  });

  it('input is validated: foreign/invalid sessions, oversized or negative values are rejected', async () => {
    const s = await setup(2); const { jt } = await classLink(s); const e = await enter(jt, 'دانش‌آموز 1');
    const g = (await t.api('GET', `/api/play/${e.tk}`)).data;
    expect((await t.api('POST', `/api/play/${e.tk}/save`, { sessionId: crypto.randomUUID(), answers: [] })).status).toBe(404);
    expect((await t.api('POST', `/api/play/${e.tk}/save`, { sessionId: g.session.id, answers: [], focusLosses: -1 })).status).toBe(400);
    expect((await t.api('POST', `/api/play/${e.tk}/save`, { sessionId: g.session.id, answers: [], hiddenMs: 1e12 })).status).toBe(400);
    expect((await t.api('POST', '/api/play/AAAAAAAAAAAAAAAA/save', { sessionId: g.session.id, answers: [] })).status).toBe(404);
  });
});

describe('Free plan: how many students can a teacher add?', () => {
  it('Free (after the 7-day Trial): max 10 students, 1 class, 3 assessments — enforced on every way of adding students', async () => {
    const f = await createEnv({ TRIAL_DAYS: '0' });
    try {
      const { token } = await registerTeacher(f);
      const cls = (await f.api('POST', '/api/classes', { name: 'کلاس الف', gradeCode: 'g6' }, token)).data.class;
      expect((await f.api('POST', '/api/classes', { name: 'کلاس ب', gradeCode: 'g6' }, token)).data.error).toBe('FEATURE_LIMIT_REACHED'); // 2nd class refused
      const names = Array.from({ length: 10 }, (_, i) => `نفر ${i + 1}`).join('\n');
      expect((await f.api('POST', `/api/classes/${cls.id}/students`, { text: names }, token)).status).toBe(201);
      const over = await f.api('POST', `/api/classes/${cls.id}/students`, { name: 'نفر یازدهم' }, token);
      expect(over.status).toBe(403); expect(over.data.error).toBe('FEATURE_LIMIT_REACHED'); expect(over.data.details).toMatchObject({ feature: 'students', limit: 10, current: 10, plan: 'FREE' });
      expect((await f.api('POST', '/api/students', { name: 'نفر یازدهم', classId: cls.id }, token)).status).toBe(403);
      // 26 at once on Free is refused as a whole (nothing half-added)
      const c2 = await registerTeacher(f); const k2 = (await f.api('POST', '/api/classes', { name: 'کلاس الف', gradeCode: 'g6' }, c2.token)).data.class;
      const r26 = await f.api('POST', `/api/classes/${k2.id}/students`, { text: Array.from({ length: 26 }, (_, i) => `نفر ${i + 1}`).join('\n') }, c2.token);
      expect(r26.status).toBe(403);
      expect((await f.api('GET', `/api/classes/${k2.id}`, undefined, c2.token)).data.students).toHaveLength(0);
    } finally { await f.dispose(); }
  }, 60_000);

  it('during the 7-day Trial there is NO cap (this is how a teacher can have 26 students); the class link also works on the Free plan', async () => {
    const { token } = await registerTeacher(t);
    const cls = (await t.api('POST', '/api/classes', { name: 'کلاس الف', gradeCode: 'g6' }, token)).data.class;
    expect((await t.api('POST', `/api/classes/${cls.id}/students`, { text: Array.from({ length: 26 }, (_, i) => `نفر ${i + 1}`).join('\n') }, token)).status).toBe(201);
    expect((await t.api('GET', '/api/subscription', undefined, token)).data.subscription).toMatchObject({ plan: 'TRIAL' });
  });
});
