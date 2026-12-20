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
const all: typeof posts = LONG ? [...OLDER, ...posts, ...NEWER] : [...posts];

// `?long=1` keeps what he read (the server's truth), and `window.__addUnread()` posts six more
// unread ones to #design: Threads re-opened then shows a cached, all-read feed before the fresh one.
const readTo = new Map<string, string>();
export function markRead(body: string): void {
  if (!LONG) return;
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
  const post = posts.find((p) => p.ref === ref);
  if (!post) return null;
  return { post, entries: [{ id: post.lastId, runId: 'r', kind: 'agent', at: post.at, text: post.body, via: 'post' }], replies: [], handed: [] };
}

export const unread = { count: 2, priority: true, channels };
