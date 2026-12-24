/**
 * The sample feed for `?view=window` (telefon A): the same four posts the before shots carry
 * (a design report from Dec 5, a Priority needs-yes in #growth, a release note with a file in
 * #engineering, a routine digest in #growth), three channels, an unread summary. Invented names.
 */
const day = (d: number, h: number, m: number) => {
  const x = new Date();
  x.setDate(x.getDate() + d);
  x.setHours(h, m, 0, 0);
  return x.toISOString();
};

const superAuthor = { kind: 'super', slug: 'super', name: 'Super Agent' };
const base = { project: 'orchard', source: 'post', files: [], replies: [], handed: [], said: [], channelArchived: false };

export const channels = [
  { id: 'engineering', name: 'engineering', purpose: 'Releases and builds', archived: false, unread: 0 },
  { id: 'design', name: 'design', purpose: 'Screens and research', archived: false, unread: 0 },
  { id: 'growth', name: 'growth', purpose: 'Funnels and prices', archived: false, unread: 2 },
];

export const posts = [
  {
    ...base, ref: 'orchard:p-scout', author: { kind: 'member', slug: 'scout', name: 'Scout', face: { shape: 5, tone: 'coral' } },
    title: 'Onboarding screens: three places people drop off',
    body: 'Step 2 (pick a plan), step 4 (permissions) and the empty home screen lose the most people. Screens and numbers in the board.',
    priority: 'normal', postKind: 'report', channel: 'design', at: day(-2, 20, 39), unread: false, last: day(-2, 20, 39), lastId: 'e1',
  },
  {
    ...base, ref: 'orchard:p-onboard', author: superAuthor,
    title: 'Ship the new onboarding to 10% of new users?',
    body: 'The three drop-off fixes are in. A 10% rollout for a week tells us if step 4 holds.',
    priority: 'normal', postKind: 'needs-yes', channel: 'design', at: day(-1, 11, 5), unread: false, last: day(-1, 11, 5), lastId: 'e5',
  },
  {
    ...base, ref: 'orchard:p-price', author: superAuthor,
    title: 'Raise the trial price to 9.99 in two markets?',
    body: 'The test ran 14 days: conversion held (-0.4 pt), revenue per visitor +11%. Yes or no is on your agenda card.',
    priority: 'priority', postKind: 'needs-yes', channel: 'growth', at: day(0, 17, 39), unread: true, last: day(0, 17, 39), lastId: 'e2',
  },
  {
    ...base, ref: 'orchard:p-release', author: superAuthor,
    title: 'Release 0.9 is out: offline sync and faster search',
    body: 'Shipped to all users at 10:05. Offline sync for lists, search answers in under 200 ms. Notes attached.',
    files: ['knowledge/release-0-9-notes.md'],
    priority: 'normal', postKind: 'announcement', channel: 'engineering', at: day(0, 19, 59), unread: false, last: day(0, 19, 59), lastId: 'e3',
  },
  {
    ...base, ref: 'orchard:p-digest', author: { kind: 'member', slug: 'nightly-digest', name: 'Nightly digest', face: { shape: 5, tone: 'indigo' } },
    title: 'Nightly digest: 12 signups, 2 refunds',
    body: '- 12 new signups overnight\n- 2 refunds, both annual',
    priority: 'normal', postKind: 'routine', channel: 'growth', at: day(0, 20, 39), unread: true, last: day(0, 20, 39), lastId: 'e4',
  },
  // threads-sohbet-listesi: his own post that tagged Scout and got an answer (unread: the answer
  // is the news), then a new Scout report, so Scout's conversation opens at an "N unread" divider.
  {
    ...base, ref: 'orchard:p-ask', author: { kind: 'owner', slug: '_owner', name: 'Kerem Çınar' },
    title: '', titleInBody: true, body: '@scout can you check step 4 again after the fix?',
    handed: [{ id: 'h1', target: 'member:orchard/scout', intent: 'job', at: day(0, 8, 40), state: 'answered', events: [] }],
    replies: [{ ref: 'orchard:p-ask', project: 'orchard', author: { kind: 'member', slug: 'scout', name: 'Scout', face: { shape: 5, tone: 'coral' } }, id: 'r1', at: day(0, 9, 2), text: 'On it. Numbers by noon.', entries: [] }],
    priority: 'normal', postKind: null, channel: 'design', at: day(0, 8, 40), unread: true, last: day(0, 9, 2), lastId: 'r1',
  },
  {
    ...base, ref: 'orchard:p-step4', author: { kind: 'member', slug: 'scout', name: 'Scout', face: { shape: 5, tone: 'coral' } },
    title: 'Step 4 now holds 81% of people',
    body: 'Up from 64% before the permissions fix. Step 2 is the biggest drop now (29%).',
    priority: 'normal', postKind: 'report', channel: 'design', at: day(0, 12, 4), unread: true, last: day(0, 12, 4), lastId: 'e6',
  },
];

// `?long=1` (threads-okunmamis-kaydirma): ten older, read posts in #design and All, so the first
// unread post sits far above the newest end and an opening must land on it, not at the bottom.
const LONG = typeof location !== 'undefined' && new URLSearchParams(location.search).get('long') === '1';
const OLDER = [
  'Funnel review: week 48', 'Paywall copy test, round two', 'Icon set for the home screen', 'Search latency after the cache',
  'Support tickets this week', 'Onboarding video storyboard', 'Price page heatmap', 'Retention cohort: November',
  'Push opt-in by country', 'Empty-state illustrations',
].map((title, i) => ({
  ...base, ref: `orchard:p-old${i}`, author: superAuthor, title,
  body: 'Read earlier. Numbers and screens are in the board; nothing waits on you here.\n\n- one\n- two\n- three',
  priority: 'normal', postKind: 'report', channel: 'design', at: day(-3, 8 + i, 0), unread: false, last: day(-3, 8 + i, 0), lastId: `o${i}`,
}));
// …and six newer unread ones, so the unread block is taller than a screen: an opening at the
// bottom would hide the "New" line.
const NEWER = ['Step 2: plan picker copy', 'Step 2: price anchor test', 'Permissions prompt timing', 'Home empty state v2', 'Onboarding video cut', 'Week 51 funnel'].map((title, i) => ({
  ...base, ref: `orchard:p-new${i}`, author: superAuthor, title,
  body: 'New since you looked. A short note with the numbers.\n\n- first point\n- second point\n- third point',
  priority: 'normal', postKind: 'report', channel: 'design', at: day(0, 13 + i, 0), unread: true, last: day(0, 13 + i, 0), lastId: `n${i}`,
}));

// `?ask=two` (owner 23 Dec): one agent's two routines each asked him something, three days apart.
const flag = (k: string) => (typeof location === 'undefined' ? null : new URLSearchParams(location.search).get(k));
const doc = (slug: string) => ({ kind: 'run', slug, name: 'Doc', agent: 'doc', face: { shape: 3, tone: 'teal' } });
const QUESTIONS = flag('ask') === 'two' ? [
  { ...base, source: 'run', ref: 'orchard:p-morning', author: doc('doc-morning'), title: 'Fixes are stuck: target beta?', body: 'Sixteen fixes wait. Should they go to beta?',
    priority: 'normal', postKind: 'needs-yes', channel: null, at: day(-3, 8, 12), unread: false, last: day(-3, 8, 12), lastId: 'q1' },
  { ...base, source: 'run', ref: 'orchard:p-night', author: doc('doc-night'), title: 'The judge is 1.8 s faster', body: 'The patch is ready. Take it into beta?',
    priority: 'normal', postKind: 'needs-yes', channel: null, at: day(0, 1, 50), unread: true, last: day(0, 1, 50), lastId: 'q2' },
] : [];

// `?slack=1` (threads-telefon-slack): two more channels, an old post nobody answered (its words try
// the Turkish search), a 30-line post, two unread posts taller than the screen, an unread post with
// no channel (an agent's own badge). `?many=1`: 300 full posts, for the time to open them.
const SLACK = flag('slack') === '1';
const lines = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w} line ${i + 1} of ${n}: a full sentence, so a row takes the room a real report takes on a phone.`).join('\n\n');
const atlas = { kind: 'member', slug: 'atlas', name: 'Atlas', face: { shape: 2, tone: 'teal' } };
const EXTRA = SLACK ? [
  { ...base, ref: 'orchard:p-kaldi', author: atlas, title: 'İstanbul deposu', body: `${'Eski not, burada durur. '.repeat(12)}Raftaki ürünlerden üçü **kaldı**, IŞIK bandı yarın gelir.`,
    priority: 'normal', postKind: 'report', channel: 'pulse', at: day(-9, 9, 15), unread: false, last: day(-9, 9, 15), lastId: 'k1' },
  { ...base, ref: 'orchard:p-thirty', author: atlas, title: 'Thirty lines', body: Array.from({ length: 30 }, (_, i) => `- point ${i + 1}`).join('\n'),
    priority: 'normal', postKind: 'report', channel: 'pulse', at: day(-1, 9, 0), unread: false, last: day(-1, 9, 0), lastId: 'k2' },
  { ...base, ref: 'orchard:p-tall2', author: atlas, title: 'A tall one', body: lines(15, 'Tall'),
    priority: 'normal', postKind: 'report', channel: 'pulse', at: day(0, 6, 0), unread: true, last: day(0, 6, 0), lastId: 'k3' },
  { ...base, ref: 'orchard:p-tall5', author: atlas, title: 'A very tall one', body: lines(40, 'Taller'),
    priority: 'normal', postKind: 'report', channel: 'pulse', at: day(0, 6, 30), unread: true, last: day(0, 6, 30), lastId: 'k4' },
  { ...base, ref: 'orchard:p-dm', author: atlas, title: 'Only for you', body: 'No channel fits this one.',
    priority: 'normal', postKind: 'report', channel: null, at: day(0, 7, 0), unread: true, last: day(0, 7, 0), lastId: 'k5' },
  ...(flag('many') === '1' ? Array.from({ length: 300 }, (_, i) => ({ ...base, ref: `orchard:p-many${i}`, author: i % 3 ? atlas : superAuthor, title: `Daily report ${i + 1}`, body: `${lines(4, 'Report')}\n\n- one\n- two\n- three`,
    priority: 'normal', postKind: 'report', channel: 'support', at: day(-40 + Math.floor(i / 10), 8 + (i % 10), 0), unread: false, last: day(-40 + Math.floor(i / 10), 8 + (i % 10), 0), lastId: `y${i}` })) : []),
] : [];
// His phone's question that says what Yes and No bring, with its report (the other one says neither).
if (SLACK) Object.assign(posts.find((p) => p.ref === 'orchard:p-price')!, {
  body: 'The test ran 14 days: conversion held (-0.4 pt), revenue per visitor +11%.\n\nYes: 9.99 goes live in both markets.\nNo: the price goes back tomorrow at 09:00.',
  files: ['knowledge/price-test.html'],
});
if (SLACK) channels.push({ id: 'pulse', name: 'pulse', purpose: 'Pulse notes', archived: false, unread: 0 }, { id: 'support', name: 'support', purpose: '', archived: false, unread: 0 });
export function addChannel(name: string) { const c = { id: name, name, purpose: '', archived: false, unread: 0 }; channels.push(c); return c; }
const all = (flag('ask') === 'two'
  ? [...posts.filter((p) => p.postKind !== 'needs-yes'), ...QUESTIONS]
  : LONG ? [...OLDER, ...posts, ...NEWER] : [...EXTRA, ...posts]) as typeof posts;

// `?live=1`: the stub keeps what he does, as the server would: a reply lands under its post, a
// channel message becomes his post with its hand-offs, a read stays read, the counts follow.
export const LIVE = flag('live') === '1';
let said = 0;
export function say(body: { ref?: string; channel?: string | null; text: string; mentions?: { target: string; intent: string }[] }): void {
  if (!LIVE) return;
  const at = new Date().toISOString();
  const id = `z${String(++said).padStart(4, '0')}`;
  const i = all.findIndex((p) => p.ref === body.ref);
  if (i >= 0) {
    // Handed to the post's author, as the server does (a run's post resumes its run instead).
    const p = all[i]! as unknown as { source: string; author: { kind: string; slug: string }; handed: unknown[] };
    const handed = p.source === 'post' && p.author.kind !== 'owner'
      ? [...p.handed, { id, target: p.author.kind === 'super' ? 'super:orchard' : `member:orchard/${p.author.slug}`, intent: 'job', at, state: 'sent', events: [] }] : p.handed;
    all[i] = { ...all[i], handed, said: [...all[i].said, { kind: 'owner', at, text: body.text, ...(handed !== p.handed ? { handoffs: [{ id }] } : {}) }], last: at, lastId: id } as never;
    return;
  }
  all.push({
    ...base, ref: `orchard:mine-${id}`, author: { kind: 'owner', slug: '_owner', name: 'Kerem Çınar' }, title: body.text, titleInBody: true, body: body.text,
    handed: (body.mentions ?? []).map((m, k) => ({ id: `${id}-${k}`, target: m.target, intent: m.intent, at, state: 'sent', events: [] })),
    priority: 'normal', postKind: null, channel: body.channel ?? null, at, unread: false, last: at, lastId: id,
  } as never);
}

// `?long=1` keeps what he read (the server's truth), and `window.__addUnread()` posts six more
// unread ones to #design: Threads re-opened then shows a cached, all-read feed before the fresh one.
const readTo = new Map<string, string>();
export function markRead(body: string): void {
  if (!LONG && !LIVE) return;
  try { for (const i of (JSON.parse(body) as { items?: { ref: string; lastId: string }[] }).items ?? []) readTo.set(i.ref, i.lastId); } catch { /* not ours */ }
}
let added = 0;
export function addUnread(): void {
  const round = added++;
  all.push(...['Checkout copy, round three', 'Plan page: annual first', 'Paywall timer test', 'Push at day 3', 'Referral card', 'Week 52 funnel'].map((title, i) => ({
    ...base, ref: `orchard:p-late${round}-${i}`, author: superAuthor, title,
    body: 'Posted after you read the channel.\n\n- first point\n- second point\n- third point',
    priority: 'normal', postKind: 'report', channel: 'design', at: day(0, 19, 10 + round * 6 + i), unread: true, last: day(0, 19, 10 + round * 6 + i), lastId: `l${round}-${i}`,
  })));
}

/** `window.__addAtlas()`: Atlas posts again, newer than everything it wrote (`?slack=1`). */
export function addAtlas(): void {
  all.push({ ...base, ref: 'orchard:p-atlas-late', author: atlas, title: 'A newer question', body: 'Written while you were typing.',
    priority: 'normal', postKind: 'report', channel: null, at: day(0, 23, 0), unread: true, last: day(0, 23, 0), lastId: 'k9' } as never);
}

/** Coach, an agent of no one project: its n-th post, in `project`. */
export function addCoach(n: number, project: string): void {
  const at = day(0, 22, n);
  all.push({ ...base, project, ref: `${project}:p-coach-${n}`, author: { kind: 'global', slug: 'coach', name: 'Coach' }, title: `Coach post ${n}`, body: `Written in ${project}.`,
    priority: 'normal', postKind: 'report', channel: null, at, unread: false, last: at, lastId: `c${n}` } as never);
}

/** Every post of one agent leaves the feed: it has no row any more. */
export function dropAgent(slug: string): void {
  for (let i = all.length - 1; i >= 0; i--) if ((all[i]!.author as { slug?: string }).slug === slug) all.splice(i, 1);
}

export function feedFor(search: URLSearchParams) {
  const ch = search.get('channel');
  const unread = search.get('unread') === '1';
  const live = all.map((p) => (p.unread && readTo.has(p.ref) && readTo.get(p.ref)! >= p.lastId ? { ...p, unread: false } : p));
  return {
    posts: live.filter((p) => (!ch || p.channel === ch) && (!unread || p.unread)),
    failed: [],
  };
}

export function detailFor(ref: string) {
  const post = (LIVE ? feedFor(new URLSearchParams()).posts : posts).find((p) => p.ref === ref);
  if (!post) return null;
  const his = (LIVE ? post.said as { kind: string; at: string; text: string; handoffs?: unknown[] }[] : []).map((s, i) => ({ id: `zz${i}`, runId: 'r', kind: s.kind === 'owner' ? 'user' : 'agent', at: s.at, text: s.text, via: 'dashboard', ...(s.handoffs ? { handoffs: s.handoffs } : {}) }));
  return { post, entries: [{ id: LIVE ? 'a' : post.lastId, runId: 'r', kind: post.author.kind === 'owner' ? 'user' : 'agent', at: post.at, text: post.body, via: 'post' }, ...his], replies: LIVE ? post.replies : [], handed: LIVE ? post.handed : [] };
}

export const unread = { count: 2, priority: true, channels };
/** The counts: as fixed above, or (`?live=1`) from the feed itself, one rule as on the server. */
export function unreadNow() {
  if (!LIVE) return unread;
  const open = feedFor(new URLSearchParams()).posts.filter((p) => p.unread);
  return { count: open.length, priority: open.some((p) => p.priority === 'priority'), channels: channels.map((c) => ({ ...c, unread: open.filter((p) => p.channel === c.id).length })) };
}
