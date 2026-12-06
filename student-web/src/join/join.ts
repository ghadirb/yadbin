import { bigButton, clear, h } from '../components/dom';
import type { PlayApi } from '../sync/api';

/** The class-wide link (/join/{token}). The teacher sends ONE address to the group; each student finds their own name,
 *  confirms it, and is taken to their personal exam page (/play/{token}). The server lets one device claim a name,
 *  so a classmate cannot open (or re-take) someone else's exam. */

const fa = (n: number | string) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]);
export interface JoinStore { get(key: string): string | null; set(key: string, value: string): void; del(key: string): void }
export const browserJoinStore = (): JoinStore => ({
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode: the student just picks the name again */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
});
export interface JoinDeps { token: string; api: PlayApi; root: HTMLElement; store: JoinStore; go: (path: string) => void; randomSecret?: () => string }
interface Saved { ref: string; secret: string }
const keyOf = (t: string) => `yadbin.join.${t}`;
export const newSecret = (): string => { const b = new Uint8Array(16); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); };

const normalize = (s: string) => s.replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\u200d]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const card = (...kids: (Node | string | null | undefined | false)[]) => h('section', { class: 'card center', 'data-join': 'card' }, ...kids);
const message = (root: HTMLElement, icon: string, lines: string[], retry?: () => void) => {
  clear(root);
  const c = h('section', { class: 'card center', role: 'alert', 'data-join': 'message' }, h('h2', {}, icon), ...lines.map((l) => h('p', {}, l)));
  if (retry) c.append(bigButton('تلاش دوباره', retry, 'primary'));
  root.append(c);
};
const when = (iso: string | null) => { if (!iso) return ''; try { return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)); } catch { return ''; } };

export async function runJoin(d: JoinDeps): Promise<'redirected' | 'shown' | 'error'> {
  const { token, api, root, store, go } = d;
  if (!api.getJoin || !api.claim) { message(root, '🔗', ['این لینک در این نسخه باز نمی‌شود. صفحه را دوباره باز کنید.']); return 'error'; }

  // A device that already picked its name goes straight back to its exam (the server confirms the claim is still valid).
  const raw = store.get(keyOf(token));
  if (raw) {
    let saved: Saved | null = null; try { saved = JSON.parse(raw) as Saved; } catch { /* corrupt → ignore */ }
    if (saved?.ref && saved.secret) {
      const r = await api.claim(token, { ref: saved.ref, secret: saved.secret, resume: true });
      if (r.kind === 'ok' && r.data?.playToken) { go(`/play/${r.data.playToken}`); return 'redirected'; }
      if (r.kind === 'network') { message(root, '📶', ['اتصال اینترنت قطع شد. لطفاً دوباره تلاش کنید.'], () => void runJoin(d)); return 'error'; }
      store.del(keyOf(token)); // the teacher released the name / reset the exam → choose again
    }
  }

  let r = await api.getJoin(token);
  for (let i = 1; i < 3 && r.kind === 'network'; i++) { await new Promise((res) => setTimeout(res, 600 * i)); r = await api.getJoin(token); }
  if (r.kind === 'network') { message(root, '📶', ['اتصال اینترنت قطع شد. لطفاً دوباره تلاش کنید.'], () => void runJoin(d)); return 'error'; }
  if (r.kind === 'http') { message(root, r.status === 404 ? '🔗' : '⏳', [r.message || 'این لینک معتبر نیست.']); return 'error'; }
  const data = r.data;
  if (!data?.roster || !data?.assessment) { message(root, '🔗', ['مشکلی پیش آمد. صفحه را دوباره باز کنید.']); return 'error'; }

  const a = data.assessment as { title: string; subject: string | null; questionCount: number; timeLimitMinutes: number | null };
  const header = [
    h('h1', {}, a.title),
    a.subject ? h('p', { class: 'end-line' }, `درس: ${a.subject}`) : null,
    h('p', { class: 'end-line' }, `تعداد سؤال: ${fa(a.questionCount)}${a.timeLimitMinutes ? ` — زمان: ${fa(a.timeLimitMinutes)} دقیقه` : ''}`),
  ];
  if (data.window === 'not_open') { clear(root); root.append(card(...header, h('p', {}, `این آزمون هنوز شروع نشده است.${data.opensAt ? ` زمان شروع: ${when(data.opensAt)}` : ''}`), bigButton('بررسی دوباره', () => void runJoin(d), 'primary'))); return 'shown'; }
  if (data.window === 'closed') { clear(root); root.append(card(...header, h('p', {}, 'زمان این آزمون تمام شده است.'))); return 'shown'; }

  const roster = data.roster as { ref: string; name: string; state: 'free' | 'taken' | 'done' }[];
  const list = h('div', { class: 'roster', 'data-roster': '1' });
  const search = h('input', { class: 'join-search', type: 'search', placeholder: 'نام خودت را پیدا کن…', 'aria-label': 'جستجوی نام', autocomplete: 'off', 'data-join-search': '1' });

  const confirm = (p: { ref: string; name: string }) => {
    clear(root);
    const yes = bigButton('بله، شروع آزمون', async () => {
      yes.disabled = true;
      const secret = (d.randomSecret ?? newSecret)();
      const c = await api.claim!(token, { ref: p.ref, secret });
      if (c.kind === 'ok' && c.data?.playToken) { store.set(keyOf(token), JSON.stringify({ ref: p.ref, secret } satisfies Saved)); go(`/play/${c.data.playToken}`); return; }
      yes.disabled = false;
      if (c.kind === 'network') { alert_(root, 'اتصال اینترنت قطع شد. دوباره تلاش کن.'); return; }
      if (c.kind === 'http' && c.status === 409) { void runJoin({ ...d, store: { ...store, get: () => null } }).then(() => alert_(root, c.message)); return; }
      alert_(root, c.kind === 'http' ? c.message : 'مشکلی پیش آمد.');
    }, 'primary');
    root.append(card(
      h('h2', {}, `تو «${p.name}» هستی؟`),
      h('p', {}, 'با زدن «بله» آزمون شروع می‌شود' + (a.timeLimitMinutes ? ` و ${fa(a.timeLimitMinutes)} دقیقه زمان داری که از همین لحظه شمرده می‌شود.` : '.')),
      yes, bigButton('نه، برگرد', () => void runJoin({ ...d, store: { ...store, get: () => null } }))));
  };
  const paint = () => {
    const q = normalize(search.value);
    list.replaceChildren(...roster.filter((p) => !q || normalize(p.name).includes(q)).map((p) =>
      h('button', { class: 'option text', type: 'button', 'data-ref': p.ref, 'data-state': p.state, disabled: p.state !== 'free', onclick: () => confirm(p) },
        h('span', {}, p.name), p.state === 'free' ? null : h('span', { class: 'tag' }, p.state === 'done' ? 'انجام شد' : 'انتخاب شده'))));
    if (!list.childNodes.length) list.append(h('p', { class: 'end-line' }, 'نامی پیدا نشد.'));
  };
  search.addEventListener('input', paint); paint();
  clear(root);
  root.append(h('section', { class: 'card', 'data-join': 'roster' }, ...header, h('p', {}, 'اسم خودت را پیدا کن و روی آن بزن.'), search, list,
    h('p', { class: 'end-line' }, 'اسمت را نمی‌بینی یا کسی اسم تو را زده؟ به معلم بگو.')));
  return 'shown';
}
const alert_ = (root: HTMLElement, text: string) => { root.querySelector('[data-join-alert]')?.remove(); root.append(h('p', { class: 'banner', role: 'alert', 'data-join-alert': '1' }, text)); };
