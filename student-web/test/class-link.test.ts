// Class link (/join/{token}), timed exams, autosave, focus tracking — the REAL student code against the REAL Worker.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createEnv, registerTeacher, type TestEnv } from '../../worker/test/helpers';
import { runSession, type GameUi } from '../src/session/controller';
import type { AQuestion, AssessmentUi } from '../src/assessment/runner';
import { createAssessmentUi } from '../src/assessment/screens';
import { runJoin, type JoinStore } from '../src/join/join';
import { joinTokenFromPath } from '../src/play/router';
import { MemoryKv } from '../src/storage/kv';
import type { PlayApi } from '../src/sync/api';
import { JSDOM } from 'jsdom';

// The Worker test helpers need a plain Node environment (esbuild breaks under the jsdom vitest environment),
// so the DOM is installed by hand, after the imports above have loaded.
const dom = new JSDOM('<!doctype html><html><body></body></html>');
Object.assign(globalThis, { document: dom.window.document, Event: dom.window.Event });

let t: TestEnv;
beforeAll(async () => { t = await createEnv(); }, 60000);
afterAll(async () => { await t?.dispose(); });

const wrap = async (method: string, path: string, body?: unknown) => {
  const r = await t.api(method, path, body);
  return r.status < 300 ? { kind: 'ok' as const, data: r.data } : { kind: 'http' as const, status: r.status, error: r.data?.error, message: r.data?.message };
};
const api = (saves?: unknown[]): PlayApi => ({
  getPlay: (tk) => wrap('GET', `/api/play/${tk}`),
  complete: (tk, p) => wrap('POST', `/api/play/${tk}/complete`, p),
  save: (tk, p) => { saves?.push(p); return wrap('POST', `/api/play/${tk}/save`, p); },
  getJoin: (tk) => wrap('GET', `/api/join/${tk}`),
  claim: (tk, p) => wrap('POST', `/api/join/${tk}/claim`, p),
});
const noGameUi: GameUi = { async welcome() {}, async tutorial() {}, async playQuestion() { throw new Error('no game'); }, end() {}, error(k, m) { throw new Error(`ui.error ${k} ${m}`); } };
const memJoinStore = (): JoinStore & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), del: (k) => void m.delete(k) }; };

const Q = [
  { type: 'multiple_choice', text: 'پایتخت ایران؟', options: ['تهران', 'شیراز', 'تبریز', 'اصفهان'], correct: 0 },
  { type: 'true_false', text: 'زمین گرد است.', correct: true },
  { type: 'fill_blank', text: 'مرکز فارس ____', answers: ['شیراز'] },
];
async function setup(names = ['علی رضایی', 'مریم احمدی', 'زهرا کریمی'], settings: object = {}) {
  const { token } = await registerTeacher(t);
  const cls = (await t.api('POST', '/api/classes', { name: 'ششم الف', gradeCode: 'g6' }, token)).data.class;
  for (const n of names) await t.api('POST', '/api/students', { name: n, classId: cls.id }, token);
  const id = (await t.api('POST', '/api/assessments', { title: 'علوم', subject: 'علوم', gradeCode: 'g6', level: 'intermediate' }, token)).data.assessment.id as string;
  for (const q of Q) await t.api('POST', `/api/assessments/${id}/questions`, q, token);
  const pt = (await t.api('POST', `/api/assessments/${id}/preview`, undefined, token)).data.url.split('/preview/')[1];
  const p = (await t.api('GET', `/api/preview/${pt}`)).data;
  await t.api('POST', `/api/preview/${pt}/complete`, { sessionId: p.session.id, answers: p.assessment.questions.map((q: any) => ({ questionId: q.id, answer: q.type === 'multiple_choice' ? 0 : q.type === 'true_false' ? true : 'شیراز' })) });
  await t.api('POST', `/api/assessments/${id}/preview-feedback`, { feedback: 'suitable' }, token);
  expect((await t.api('POST', `/api/assessments/${id}/publish`, {}, token)).status).toBe(200);
  if (Object.keys(settings).length) expect((await t.api('PUT', `/api/assessments/${id}/settings`, settings, token)).status).toBe(200);
  const link = (await t.api('POST', `/api/assessments/${id}/class-link`, { classId: cls.id }, token)).data.link;
  return { token, id, classId: cls.id as string, jt: link.url.split('/join/')[1] as string };
}
const claim = async (jt: string, name: string) => {
  const j = (await t.api('GET', `/api/join/${jt}`)).data;
  const c = await t.api('POST', `/api/join/${jt}/claim`, { ref: j.roster.find((r: any) => r.name === name).ref, secret: 'k'.repeat(32) });
  return c.data.playToken as string;
};
/** A scripted child answering by the TEXT of the shown option, so shuffling cannot hide a mapping bug. */
const answerFor = (q: AQuestion) => q.type === 'multiple_choice' ? q.options!.indexOf('تهران') : q.type === 'true_false' ? true : 'شیراز';
const child = (log: { asked: AQuestion[]; ended?: string; back: boolean[]; deadlines: (number | null | undefined)[] } = { asked: [], back: [], deadlines: [] }, hook?: (q: AQuestion, i: number) => 'timeup' | undefined) => ({
  log,
  ui: {
    async intro() {},
    async ask(q: AQuestion, info: any) { log.asked.push(q); log.back.push(info.canGoBack); log.deadlines.push(info.deadlineAtMs); return hook?.(q, info.index) === 'timeup' ? { answer: undefined, direction: 'timeup' as const } : { answer: answerFor(q), direction: 'next' as const }; },
    end(k: string) { log.ended = k; },
  } as AssessmentUi,
});

describe('router', () => {
  it('/join/{token} is recognised; /play and junk are not', () => {
    expect(joinTokenFromPath('/join/ABCDEFGH23456789')).toBe('ABCDEFGH23456789');
    expect(joinTokenFromPath('/join/abcdefgh23456789/')).toBe('ABCDEFGH23456789');
    expect(joinTokenFromPath('/play/ABCDEFGH23456789')).toBeNull();
    expect(joinTokenFromPath('/join/x')).toBeNull();
  });
});

describe('Join page (class link)', () => {
  it('shows the class list, filters by name, confirms, claims and goes to the personal page; coming back resumes', async () => {
    const s = await setup();
    const root = document.createElement('div'); document.body.append(root);
    const store = memJoinStore(); const went: string[] = [];
    const deps = { token: s.jt, api: api(), root, store, go: (p: string) => void went.push(p) };
    expect(await runJoin(deps)).toBe('shown');
    expect(root.textContent).toContain('علوم');
    expect(root.querySelectorAll('[data-ref]').length).toBe(3);
    const search = root.querySelector('[data-join-search]') as HTMLInputElement;
    search.value = 'مريم'; search.dispatchEvent(new Event('input')); // Arabic ي typed → still finds «مریم»
    expect(root.querySelectorAll('[data-ref]').length).toBe(1);
    (root.querySelector('[data-ref]') as HTMLElement).click();
    expect(root.textContent).toContain('هستی');          // confirmation step: "تو «مریم احمدی» هستی؟"
    expect(root.textContent).toContain('مریم احمدی');
    const yes = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('بله'))!;
    yes.click(); await vi.waitFor(() => expect(went.length).toBe(1));
    expect(went[0]).toMatch(/^\/play\/[A-Z2-9]{16}$/);
    // the exam page works with that token
    expect((await t.api('GET', went[0].replace('/play/', '/api/play/'))).data.status).toBe('ready');
    // the same device opens the link again → goes straight back
    went.length = 0;
    expect(await runJoin({ ...deps, root: document.createElement('div') })).toBe('redirected');
    expect(went[0]).toMatch(/^\/play\//);
  });

  it('another device cannot take a name that is already taken, and the list tells which names are taken / done', async () => {
    const s = await setup();
    await claim(s.jt, 'علی رضایی');
    const root = document.createElement('div'); document.body.append(root); const went: string[] = [];
    await runJoin({ token: s.jt, api: api(), root, store: memJoinStore(), go: (p) => void went.push(p) });
    const taken = root.querySelector('[data-state="taken"]') as HTMLButtonElement;
    expect(taken.disabled).toBe(true); expect(taken.textContent).toContain('علی رضایی'); expect(taken.textContent).toContain('انتخاب شده');
    taken.click(); expect(went).toEqual([]);
  });

  it('a name taken in the meantime (race) shows a clear message, not a broken page', async () => {
    const s = await setup();
    const root = document.createElement('div'); document.body.append(root); const went: string[] = [];
    await runJoin({ token: s.jt, api: api(), root, store: memJoinStore(), go: (p) => void went.push(p) });
    const btn = [...root.querySelectorAll('[data-ref]')].find((b) => b.textContent?.includes('زهرا')) as HTMLElement;
    await claim(s.jt, 'زهرا کریمی'); // someone else is faster
    btn.click();
    [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('بله'))!.click();
    await vi.waitFor(() => expect(root.querySelector('[data-join-alert]')).toBeTruthy());
    expect(root.querySelector('[data-join-alert]')!.textContent).toContain('قبلاً انتخاب شده');
    expect(went).toEqual([]);
  });

  it('before the opening time and after the closing time the page says so and offers no names', async () => {
    const s = await setup();
    await t.api('PUT', `/api/assessments/${s.id}/settings`, { opensAt: new Date(Date.now() + 3600_000).toISOString() }, s.token);
    const root = document.createElement('div'); document.body.append(root);
    await runJoin({ token: s.jt, api: api(), root, store: memJoinStore(), go: () => {} });
    expect(root.textContent).toContain('هنوز شروع نشده'); expect(root.querySelector('[data-ref]')).toBeNull();
    await t.api('PUT', `/api/assessments/${s.id}/settings`, { opensAt: null, closesAt: new Date(Date.now() - 1000).toISOString() }, s.token);
    const root2 = document.createElement('div'); document.body.append(root2);
    await runJoin({ token: s.jt, api: api(), root: root2, store: memJoinStore(), go: () => {} });
    expect(root2.textContent).toContain('تمام شده'); expect(root2.querySelector('[data-ref]')).toBeNull();
  });

  it('an invalid or switched-off link shows a message', async () => {
    const root = document.createElement('div'); document.body.append(root);
    expect(await runJoin({ token: 'AAAAAAAAAAAAAAAA', api: api(), root, store: memJoinStore(), go: () => {} })).toBe('error');
    expect(root.textContent).toContain('معتبر نیست');
    const s = await setup();
    await t.api('PUT', `/api/assessments/${s.id}/class-link/${s.classId}`, { active: false }, s.token);
    const r2 = document.createElement('div'); document.body.append(r2);
    expect(await runJoin({ token: s.jt, api: api(), root: r2, store: memJoinStore(), go: () => {} })).toBe('error');
    expect(r2.textContent).toContain('فعال نیست');
  });

  it('a released name sends a returning device back to the list instead of a dead end', async () => {
    const s = await setup();
    const store = memJoinStore(); const root = document.createElement('div'); document.body.append(root); const went: string[] = [];
    await runJoin({ token: s.jt, api: api(), root, store, go: (p) => void went.push(p) });
    (root.querySelector('[data-ref]') as HTMLElement).click();
    [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('بله'))!.click();
    await vi.waitFor(() => expect(went.length).toBe(1));
    for (const st of (await t.api('GET', `/api/classes/${s.classId}`, undefined, s.token)).data.students) // the teacher resets (the roster is sorted by name, so reset all)
      await t.api('POST', `/api/assessments/${s.id}/students/${st.id}/reset`, undefined, s.token);
    const r2 = document.createElement('div'); document.body.append(r2); went.length = 0;
    expect(await runJoin({ token: s.jt, api: api(), root: r2, store, go: (p) => void went.push(p) })).toBe('shown');
    expect(went).toEqual([]); expect(r2.querySelectorAll('[data-ref]').length).toBe(3);
  });
});

describe('Timed assessment in the student app', () => {
  it('gets the deadline from the server, autosaves after every step, and sends focus data with the result', async () => {
    const s = await setup(undefined, { timeLimitMinutes: 15 }); const tk = await claim(s.jt, 'علی رضایی');
    const saves: any[] = []; const c = child();
    expect(await runSession({ token: tk, api: api(saves), store: new MemoryKv(), ui: noGameUi, assessmentUi: c.ui })).toBe('finished');
    expect(c.log.ended).toBe('sent');
    const dl = c.log.deadlines[0] as number; expect(dl).toBeGreaterThan(Date.now() + 14 * 60_000); expect(dl).toBeLessThanOrEqual(Date.now() + 15 * 60_000 + 5000);
    expect(saves.length).toBe(3); expect(saves[2].answers).toHaveLength(3); expect(saves[0]).toMatchObject({ focusLosses: 0 });
    const live = (await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data.participants.find((p: any) => p.name === 'علی رضایی');
    expect(live).toMatchObject({ state: 'completed', percent: 100 });
  });

  it("'timeup' from the screen stops the exam and still delivers the answers given so far (ends with the time-up message)", async () => {
    const s = await setup(undefined, { timeLimitMinutes: 15 }); const tk = await claim(s.jt, 'علی رضایی');
    const c = child(undefined, (_q, i) => (i === 2 ? 'timeup' : undefined));
    expect(await runSession({ token: tk, api: api(), store: new MemoryKv(), ui: noGameUi, assessmentUi: c.ui })).toBe('finished');
    expect(c.log.ended).toBe('timeup');
    const row = (await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data.participants.find((p: any) => p.name === 'علی رضایی');
    expect(row).toMatchObject({ state: 'completed', correct: 2, total: 3, unanswered: 1 });
  });

  it('closing the tab loses nothing: another device continues from the server autosave', async () => {
    const s = await setup(undefined, { timeLimitMinutes: 15 }); const tk = await claim(s.jt, 'علی رضایی');
    const quit = child(); const ask = quit.ui.ask.bind(quit.ui);
    quit.ui.ask = async (q, info) => { if (info.index === 2) throw new Error('phone died'); return ask(q, info); };
    await expect(runSession({ token: tk, api: api(), store: new MemoryKv(), ui: noGameUi, assessmentUi: quit.ui })).rejects.toThrow('phone died');
    await vi.waitFor(async () => { // autosave is fire-and-forget: wait until BOTH answered questions reached the server
      const d = await t.db.prepare('SELECT answers_json FROM assessment_drafts').first<{ answers_json: string }>();
      expect(d ? JSON.parse(d.answers_json).length : 0).toBe(2);
    });
    const other = child(); // a different device: EMPTY local storage
    expect(await runSession({ token: tk, api: api(), store: new MemoryKv(), ui: noGameUi, assessmentUi: other.ui })).toBe('finished');
    expect(other.log.asked.length).toBe(1);                      // only the last, unanswered question
    expect((await t.api('GET', `/api/assessments/${s.id}/report`, undefined, s.token)).data).toMatchObject({ participants: 1, averagePercent: 100 });
  });

  it("forward-only mode hides «قبلی»; shuffled exams are still graded right through the real app", async () => {
    const s = await setup(undefined, { forwardOnly: true, shuffleQuestions: true, shuffleOptions: true }); const tk = await claim(s.jt, 'علی رضایی');
    const c = child();
    await runSession({ token: tk, api: api(), store: new MemoryKv(), ui: noGameUi, assessmentUi: c.ui });
    expect(c.log.back.every((b) => b === false)).toBe(true);
    expect((await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data.participants.find((p: any) => p.name === 'علی رضایی')).toMatchObject({ percent: 100 });
  });

  it('a link opened after the deadline shows the time-up end screen (no restart)', async () => {
    const s = await setup(undefined, { timeLimitMinutes: 5 }); const tk = await claim(s.jt, 'علی رضایی');
    const g = (await t.api('GET', `/api/play/${tk}`)).data;
    await t.db.prepare('UPDATE assessment_attempts SET started_at = ? WHERE id = ?').bind(new Date(Date.now() - 3600_000).toISOString(), g.session.id).run();
    const c = child();
    expect(await runSession({ token: tk, api: api(), store: new MemoryKv(), ui: noGameUi, assessmentUi: c.ui })).toBe('already_done');
    expect(c.log.ended).toBe('timeup'); expect(c.log.asked).toEqual([]);
  });

  it('leaving the page is counted (visibilitychange) and reported to the teacher', async () => {
    const s = await setup(undefined, { timeLimitMinutes: 15 }); const tk = await claim(s.jt, 'علی رضایی');
    const hide = (hidden: boolean) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') }); document.dispatchEvent(new Event('visibilitychange')); };
    const c = child(); const ask = c.ui.ask.bind(c.ui);
    c.ui.ask = async (q, info) => { if (info.index === 1) { hide(true); hide(false); hide(true); hide(false); hide(true); hide(false); } return ask(q, info); };
    await runSession({ token: tk, api: api(), store: new MemoryKv(), ui: noGameUi, assessmentUi: c.ui });
    hide(false);
    const row = (await t.api('GET', `/api/assessments/${s.id}/live`, undefined, s.token)).data.participants.find((p: any) => p.name === 'علی رضایی');
    expect(row).toMatchObject({ focusLosses: 3, flagged: true, percent: 100 });
  });
});

describe('Countdown on the question screen', () => {
  it('shows mm:ss, turns red in the last minute and resolves with «timeup» at zero, keeping the typed answer', async () => {
    vi.useFakeTimers();
    try {
      let clock = 1_000_000;
      const root = document.createElement('div'); document.body.append(root);
      const ui = createAssessmentUi(root);
      const p = ui.ask({ id: 'q1', type: 'fill_blank', text: 'x' }, { index: 0, total: 1, isLast: true, canGoBack: false, deadlineAtMs: clock + 90_000, now: () => clock });
      expect(root.querySelector('[data-timer]')!.textContent).toContain('۰۱:۳۰');
      const input = root.querySelector('input') as HTMLInputElement; input.value = 'شیراز'; input.dispatchEvent(new Event('input'));
      clock += 40_000; vi.advanceTimersByTime(600);
      expect(root.querySelector('[data-timer]')!.classList.contains('low')).toBe(true);
      clock += 60_000; vi.advanceTimersByTime(600);
      expect(await p).toEqual({ answer: 'شیراز', direction: 'timeup' });
    } finally { vi.useRealTimers(); }
  });
  it('an untimed question has no timer', async () => {
    const root = document.createElement('div'); document.body.append(root);
    const ui = createAssessmentUi(root);
    void ui.ask({ id: 'q1', type: 'true_false', text: 'x' }, { index: 0, total: 1, isLast: true, canGoBack: false });
    expect(root.querySelector('[data-timer]')).toBeNull();
  });
});
