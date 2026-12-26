/**
 * One record per message he sends from a Threads box (threads-telefon-slack, last round): written
 * before the send, kept on this device, gone only when the server says it has it. So a message that
 * did not go is there after he left the box and after the window reloaded, and one that went never
 * comes back. What he writes meanwhile, and the post he began it under, are never touched by it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
}));

/** The browser's store: it outlives a reload, the page's memory does not. */
const disk = new Map<string, string>();
let full = false;
vi.stubGlobal('localStorage', {
  get length() { return disk.size; },
  key: (i: number) => [...disk.keys()][i] ?? null,
  getItem: (k: string) => disk.get(k) ?? null,
  setItem: (k: string, v: string) => { if (full) throw new Error('QuotaExceededError'); disk.set(k, v); },
  removeItem: (k: string) => { disk.delete(k); },
});

const load = async () => ({
  ...(await import('../../dashboard/src/components/agents/agentsChannelHost.js')),
  ...(await import('../../dashboard/src/lib/voice/pendingVoice.js')),
  ...(await import('../../dashboard/src/lib/unsentText.js')),
  ...(await import('../../dashboard/src/components/sleepy/chat/composerScratch.js')),
  ...(await import('../../dashboard/src/components/threads/threadOutbox.js')),
});
let m: Awaited<ReturnType<typeof load>>;
/** The window reloads: every module starts again, the browser's store stays. */
const reload = async () => { vi.resetModules(); m = await load(); };

const src = (f: string) => readFileSync(join(__dirname, '../../dashboard/src/components/threads', f), 'utf8');
const BOX = 'threads-dm:atlas';
const UNDER_A = { ref: 'orchard:post-a' };
const FREE = { take: false, press: false };
const msg = (text: string) => ({ text, place: UNDER_A, where: 'Atlas', about: 'Post A', intent: 'job' as const, mentions: [] });

/** One mount of the box's host. */
function mount(onDraft?: (text: string) => void, send: (text: string) => void | boolean = () => {}) {
  let out!: ReturnType<typeof m.useAgentThreadHost>;
  renderToStaticMarkup(createElement(() => { out = m.useAgentThreadHost({ slug: 'threads', title: 'Atlas', runId: BOX }, send, [], { scratchId: BOX, onDraft }); return null; }));
  return out;
}

beforeEach(async () => { disk.clear(); full = false; await reload(); });

describe('a message on its way has one record', () => {
  it('did not go, he left, the window reloaded: it is still there, whole, and said', async () => {
    const id = m.sendStarted(BOX, msg('Ship it on Friday'));
    m.sendFailed(id, 'threads.say.failed');
    await reload();
    expect(m.readFailed(BOX)).toMatchObject([{ id, text: 'Ship it on Friday', place: UNDER_A, about: 'Post A', intent: 'job', why: 'threads.say.failed' }]);
    expect(m.readUnsent()).toEqual([{ id: BOX, where: 'Atlas', place: UNDER_A, text: 'Ship it on Friday' }]);
  });
  it('the window reloaded while it was on its way: shown as not sent, and goes again under the same id', async () => {
    const id = m.sendStarted(BOX, msg('Ship it on Friday'));
    await reload();
    expect(m.readFailed(BOX)).toMatchObject([{ id, state: 'failed' }]);
    expect(m.sendAgain(id)).toMatchObject({ id, text: 'Ship it on Friday', place: UNDER_A });
    // One press sends once: it is on its way now.
    expect(m.sendAgain(id)).toBeNull();
    expect(m.readFailed(BOX)).toEqual([]);
  });
  it('the server has it: nothing of it is left, in this window or after a reload', async () => {
    const id = m.sendStarted(BOX, msg('Ship it on Friday'));
    m.sendLanded(id);
    expect(m.readFailed(BOX)).toEqual([]);
    await reload();
    expect(m.readFailed(BOX)).toEqual([]);
    expect(m.readUnsent()).toEqual([]);
    expect(disk.size).toBe(0);
  });
  it('two that did not go stay two, in the order he sent them; Remove takes one', () => {
    const [a, b] = [m.sendStarted(BOX, msg('first')), m.sendStarted(BOX, msg('second'))];
    m.sendFailed(b, 'threads.say.failed');
    m.sendFailed(a, 'threads.say.failed');
    expect(m.readFailed(BOX).map((x) => x.text)).toEqual(['first', 'second']);
    m.dropMessage(a);
    expect(m.readFailed(BOX).map((x) => x.text)).toEqual(['second']);
  });
  it('a damaged record is skipped, never a crash', async () => {
    disk.set('dreamcontext:threads-out:bad', '{"text":');
    disk.set('dreamcontext:threads-out:odd', '{"id":"odd"}');
    await reload();
    expect(m.readUnsent()).toEqual([]);
  });
  it('a reload the window starts itself waits while one is on its way, or the store is full', () => {
    const id = m.sendStarted(BOX, msg('Ship it'));
    expect(m.hasUnsentText()).toBe(true);
    m.sendFailed(id, 'threads.say.failed');
    expect(m.hasUnsentText()).toBe(false); // kept on this device: a reload loses nothing
    m.dropMessage(id);
    full = true;
    m.sendFailed(m.sendStarted(BOX, msg('Kept in memory only')), 'threads.say.failed');
    expect(m.hasUnsentText()).toBe(true);
  });
  it('the window says it until he has looked at the box, whichever box it was', () => {
    m.sendFailed(m.sendStarted(BOX, msg('Ship it')), 'threads.say.failed');
    m.unsentShown(BOX);
    expect(m.readUnsent()).toEqual([]);
    expect(m.readFailed(BOX)).toHaveLength(1);
  });
  it('he closed the line: a reload does not say it again, the message still waits, a new failure is said', async () => {
    const id = m.sendStarted(BOX, msg('Ship it'));
    m.sendFailed(id, 'threads.say.failed');
    m.unsentClosed(BOX);
    expect(m.readUnsent()).toEqual([]);
    await reload();
    expect(m.readUnsent()).toEqual([]);
    expect(m.readFailed(BOX)).toMatchObject([{ id, text: 'Ship it' }]);
    m.sendAgain(id);
    m.sendFailed(id, 'threads.say.failed');
    expect(m.readUnsent().map((u) => u.id)).toEqual([BOX]);
  });
  it('every box sends by the promise and with the record\'s id', () => {
    const box = src('ThreadSendBox.tsx');
    expect(box).not.toMatch(/say\.mutate\(/);
    expect(box).toMatch(/say\.mutateAsync\(\{ \.\.\.m\.place, sayId: m\.id,/);
  });
});

describe('what a box holds', () => {
  it('says each change of its words: typed, sent, put back', () => {
    const seen: string[] = [];
    const box = mount((t) => seen.push(t));
    box.host.syncDraft('half a thought');
    box.host.send('half a thought');
    box.host.syncDraft('');
    box.restoreLastSent();
    expect(seen).toEqual(['half a thought', '', 'half a thought']);
  });
  it('a voice note still waiting is handed to the next box, the window says so and does not reload itself', () => {
    const first = mount();
    m.publishPendingVoice(first.host, [{ id: 'v1', audio: { ms: 900 }, status: 'transcribing', at: 1, retryable: true } as never], null);
    m.voiceLeftBehind(BOX, 'Atlas', UNDER_A);
    expect(m.hasUnsentText()).toBe(true);
    expect(m.readPendingVoice(mount().host)).toMatchObject([{ id: 'v1', status: 'failed' }]);
    expect(m.readUnsent().map((u) => u.id)).toEqual([BOX]);
  });
  it('its draft has one home, whatever project its post is in', () => {
    const composer = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/chat/Composer.tsx'), 'utf8');
    expect(src('ThreadSendBox.tsx')).toMatch(/draftHome: null/);
    expect(composer).toMatch(/const draftHome = session\.draftHome === undefined \? vault : session\.draftHome;/);
    expect(composer).not.toMatch(/(persistDraft|readDraft|subscribeDraft)\(vault,/);
  });
});

describe("an agent's box may move to a newer post only at rest (`boxAtRest`)", () => {
  it('each thing of his holds it: words, a chip, a voice note, a send, a take, a finger', () => {
    const { host } = mount();
    const rest = (hand = FREE) => m.boxAtRest(BOX, host, hand);
    expect(rest()).toBe(true);
    expect(rest({ take: true, press: false })).toBe(false);
    expect(rest({ take: false, press: true })).toBe(false);
    host.syncDraft('Yes');
    expect(rest()).toBe(false);
    host.syncDraft('');
    m.addAttachments(BOX, [{ id: 'f1', kind: 'file', name: 'a.md', path: '/a.md' }]);
    expect(rest()).toBe(false);
    m.removeAttachment(BOX, 'f1');
    m.addPendingVoice(host, { id: 'v2', audio: { ms: 900 }, status: 'transcribing', at: 1, retryable: true } as never);
    expect(rest()).toBe(false);
    m.dropPendingVoice(host, 'v2');
    const id = m.sendStarted(BOX, msg('Yes'));
    expect(rest()).toBe(false);
    m.sendLanded(id);
    expect(rest()).toBe(true);
  });
  it('the composer hands over in one tick: a message waiting for its voice chip, a take that became a bubble', () => {
    const composer = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/chat/Composer.tsx'), 'utf8');
    const hold = composer.slice(composer.indexOf('const holdIfVoicePending'), composer.indexOf('const commit = (mode'));
    expect(hold.indexOf('addPendingVoice(session, waits)')).toBeGreaterThan(-1);
    expect(hold.indexOf('addPendingVoice(session, waits)')).toBeLessThan(hold.indexOf('session.syncDraft(left)'));
    // Effects of one component run in order: the bubble is published before the take lets go.
    expect(composer.indexOf('publishPendingVoice(session, items')).toBeLessThan(composer.indexOf('session.holdsTake?.(holdsTake)'));
  });
  it('the conversation moves its box in one place, and only when the box says it is at rest', () => {
    const chat = src('PhoneThreadsChat.tsx');
    expect(chat).toMatch(/next=\{newest\?\.ref\} onRest=\{onRest\}/);
    expect(chat.match(/setPost\(/g)).toHaveLength(2); // the first post of all, and `onRest`
    expect(src('ThreadSendBox.tsx')).toMatch(/if \(boxAtRest\(scratchId, host, handRef\.current\)\) onRestRef\.current\?\.\(\);/);
  });
});

/**
 * The owner's rule (24 Dec): a written answer stays with the post its first letter was written
 * for. A message takes only its own words with it; what he wrote and where it goes stay as they
 * are whether the message goes or not.
 */
describe('he writes while a message of his is on its way', () => {
  const speak = (box: ReturnType<typeof mount>) => {
    box.host.syncDraft('Yes to the first');
    box.host.sendApart!('Spoken');
    return m.sendStarted(BOX, msg('Spoken'));
  };
  it('it goes: only its own words leave, and a newer post never takes the box', () => {
    const box = mount();
    const free: boolean[] = [];
    const off = m.subscribeOutbox(() => free.push(m.boxAtRest(BOX, box.host, FREE)));
    m.sendLanded(speak(box)); // the feed is read again here: a newer post may come in with it
    off();
    expect(free.length).toBeGreaterThan(1);
    expect(free).not.toContain(true);
    expect(box.host.getModel()).toMatchObject({ draft: 'Yes to the first', draftEpoch: 0 });
  });
  it('it does not go: his draft is untouched, the message waits apart with its own post', () => {
    const box = mount();
    m.sendFailed(speak(box), 'threads.say.failed');
    expect(m.threadBucketDraft(BOX)).toBe('Yes to the first');
    expect(box.host.getModel()).toMatchObject({ draft: 'Yes to the first', draftEpoch: 0 });
    expect(m.boxAtRest(BOX, box.host, FREE)).toBe(false);
    expect(m.readFailed(BOX)).toMatchObject([{ text: 'Spoken', place: UNDER_A }]);
  });
  it('a box refuses it on the spot: false, so the composer keeps its bubble and his draft', () => {
    const box = mount(undefined, () => false);
    box.host.syncDraft('Yes to the first');
    expect(box.host.sendApart!('Spoken')).toBe(false);
    expect(box.host.send('Yes to the first')).toBe(false);
    expect(m.threadBucketDraft(BOX)).toBe('Yes to the first');
  });
  it('words a host puts back come ahead of what he wrote since, never over it', () => {
    const box = mount();
    box.host.syncDraft('Yes to the first');
    box.host.sendApart!('Spoken');
    box.restoreLastSent();
    expect(box.host.getModel()).toMatchObject({ draft: 'Spoken\n\nYes to the first', draftEpoch: 1 });
  });
  it('only the field writes the bucket: no send clears it, in either host', () => {
    const host = readFileSync(join(__dirname, '../../dashboard/src/components/agents/agentsChannelHost.ts'), 'utf8');
    expect(host).not.toMatch(/keep\(''\)|draft\.current = '';/);
    const composer = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/chat/Composer.tsx'), 'utf8');
    expect(composer).toMatch(/voiceOnly && session\.sendApart \? session\.sendApart\(message\) : session\.send\(message\)/);
  });
  it('the conversation always says which post the box writes to', () => {
    const chat = src('PhoneThreadsChat.tsx');
    expect(chat).toMatch(/<p className="th-note th-answering" data-testid="threads-chat-answering">/);
    expect(chat).not.toMatch(/target\.ref !== newest\.ref && \(/);
  });
});

it('a send with no signal fails at once', () => {
  expect(src('../../hooks/useThreads.ts')).toMatch(/mutationFn: threadsWrite\.say,[\s\S]{0,140}networkMode: 'always'/);
});

describe('what he sent is on screen at once (owner 2026-12-26)', () => {
  const drawn = (kept: string[], place = UNDER_A) => m.stillGoing(m.goingFor(m.readGoing(), place), new Set(kept)).map((g) => g.text);
  it('drawn from the send until the server\'s copy is there: never a gap, never twice', () => {
    const id = m.sendStarted(BOX, msg('Ship it on Friday'));
    expect(drawn([])).toEqual(['Ship it on Friday']);
    // The copy can be there before the answer is.
    expect(drawn([id])).toEqual([]);
    m.sendLanded(id);
    expect(drawn([])).toEqual(['Ship it on Friday']);
    expect(drawn([id])).toEqual([]);
    expect(disk.size).toBe(0);
  });
  it('the same word twice is two messages; one failing never hides or doubles the other', () => {
    const [a, b] = [m.sendStarted(BOX, msg('yes')), m.sendStarted(BOX, msg('yes'))];
    expect(drawn([])).toHaveLength(2);
    m.sendFailed(a, 'threads.say.failed');
    m.sendLanded(b);
    expect(drawn([b])).toEqual([]);
    m.sendAgain(a);
    expect(drawn([b])).toEqual(['yes']);
    expect(drawn([a, b])).toEqual([]);
  });
  it('one that did not go leaves this row for the one with why and Try again', () => {
    const id = m.sendStarted(BOX, msg('Ship it'));
    m.sendFailed(id, 'threads.say.failed');
    expect(drawn([])).toEqual([]);
    expect(m.readFailed(BOX)).toHaveLength(1);
  });
  it('one whose answer was lost, though the server has it, is not said to have failed', () => {
    const [a, b] = [m.sendStarted(BOX, msg('Ship it')), m.sendStarted(BOX, msg('And the tablet'))];
    // The copy came first: the one on its way keeps its record until its own answer.
    m.serverHolds(new Set([a]));
    expect(disk.size).toBe(2);
    m.sendFailed(a, 'threads.say.failed');
    m.sendFailed(b, 'threads.say.failed');
    m.serverHolds(new Set([a]));
    expect(m.readFailed(BOX).map((x) => x.id)).toEqual([b]);
    expect(m.sendAgain(a)).toBeNull();
    expect(disk.size).toBe(1);
  });
  it('every view that reads his messages says which the server holds', () => {
    for (const f of ['ThreadPanel.tsx', 'PhoneThreadsChat.tsx', 'ThreadsFeed.tsx']) expect(src(f)).toMatch(/useServerHolds\(/);
  });
  it('only in its own place', () => {
    m.sendStarted(BOX, msg('Ship it'));
    expect(m.goingFor(m.readGoing(), { ref: 'orchard:post-b' })).toEqual([]);
    expect(m.goingFor(m.readGoing(), { channel: null })).toEqual([]);
  });
  it('a landed one no view will ever hold goes after a while', () => {
    vi.useFakeTimers();
    try {
      m.sendLanded(m.sendStarted(BOX, msg('Ship it')));
      expect(m.readGoing()).toHaveLength(1);
      vi.advanceTimersByTime(31_000);
      expect(m.readGoing()).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});

describe('the server\'s copy is the row he already saw', () => {
  it('a thread names his line by the message\'s own id, from the server\'s page and from the feed row alike', async () => {
    const { threadsLines } = await import('../../dashboard/src/components/threads/threadsModel.js');
    const { detailFromFeed, sayIdsOf } = await import('../../dashboard/src/components/threads/threadsLocal.js');
    const post = {
      ref: 'orchard:atlas:x', project: 'orchard', author: { kind: 'member', name: 'Atlas' }, source: 'post', title: 'A', body: 'b', priority: 'normal', postKind: null,
      channel: null, channelArchived: false, at: '2026-12-26T10:00:00.000Z', unread: false, replies: [], handed: [], last: '', lastId: '',
      said: [{ kind: 'owner', at: '2026-12-26T10:01:00.000Z', text: 'Ship it', sayId: 'say-0123456789abcdef' }],
    } as never;
    const detail = detailFromFeed(post);
    expect([...sayIdsOf(detail.entries)]).toEqual(['say-0123456789abcdef']);
    expect(threadsLines(detail).find((l) => l.kind === 'owner')?.key).toBe('say-0123456789abcdef');
  });
});
