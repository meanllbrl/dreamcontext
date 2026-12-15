/**
 * The phone's agenda sheet gets its own row (telefon-ajanda-duzen, owner 12 Dec "berbat gözüküyor"):
 *  - C1: the Today column in `touch` mode draws no button column (no gutter, no hover strip, no
 *    filter pills); every row (a line, a question, an owed message, a job) carries the same
 *    skeleton and its time in the grey line; without `touch` the Mac column keeps its gutter;
 *  - C3: a row's long press offers exactly what that row can run on the phone (phoneRowMenu).
 */
import { describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({}),
  useVault: () => ({ vault: 'acme' }),
  useVaultId: () => ({ vault: 'acme', bus: new EventTarget() }),
  emitInstance: (bus: EventTarget, type: string, detail?: unknown) => { bus.dispatchEvent(new CustomEvent(type, { detail })); },
}));

const G = await import('../../dashboard/src/components/sleepy/super/agendaGroups.js');
const { SuperAgenda } = await import('../../dashboard/src/components/sleepy/super/SuperAgenda.js');

const look = { live: () => null, titleFor: (s: string) => `job ${s}`, superTitle: 'Super' };

function draw(touch: boolean) {
  const now = Date.now();
  const state = {
    pad: [
      { id: 'n1', section: 'waiting', text: 'Load credit on OpenRouter', at: now - 60_000, bornAt: now - 60_000 },
      { id: 'n2', section: 'now', text: 'His own line', at: now - 30_000, bornAt: now - 30_000, stage: 'todo', author: 'owner', by: 'owner' },
    ],
    queue: [{ id: 'q1', sessionId: 'S', kind: 'ask', state: 'escalated', ownerText: 'Ship it?', createdAt: now - 120_000 }],
    owed: [{ id: 'o1', kind: 'msg', ref: 'abc', seq: 1, at: now - 300_000, gist: 'Your message about pricing', nudges: 2 }],
    children: {},
  };
  const job = { sid: 'c9', title: 'Composer attachment chips', startedAt: now - 14 * 60_000, lastLine: 'Writing the chip' };
  return renderToStaticMarkup(createElement(SuperAgenda as never, {
    state, look, size: 'column', remote: true, touch, ...(touch ? { filter: false } : {}),
    canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {},
    onPadStatus: async () => {}, onDropOwed: () => {}, onLater: async () => {},
    working: { jobs: [job], canOpen: () => true, onOpen: () => {} },
  } as never));
}

describe('C1: the phone row has no button column', () => {
  const html = draw(true);
  it('no gutter, no hover strip, no hover buttons, no filter pills', () => {
    for (const cls of ['today-gut', 'today-strip', 'today-seg', 'agenda-hover', 'today-icon']) {
      expect(html, cls).not.toMatch(new RegExp(`class="[^"]*\\b${cls}\\b`));
    }
    expect(html).not.toContain('data-testid="super-agenda-about"');
    expect(html).toContain('data-touch="true"');
  });
  it('every agenda row and the job row are touch rows; a line says where it came from and when', () => {
    const rows = [...html.matchAll(/<div class="super-agenda-row"([^>]*)>/g)].map((m) => m[1]);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const attrs of rows) expect(attrs).toContain('data-touch="true"');
    const line = html.slice(html.indexOf('Load credit on OpenRouter'));
    expect(line.slice(0, 400)).toMatch(/data-testid="phone-agenda-meta"[^>]*><span>phone\.agenda\.fromSuper<\/span><span class="agenda-time">/);
    expect(html).toMatch(/<div class="today-job"[^>]*data-touch="true"/);
    // The job's time joins its grey line instead of a gutter.
    expect(html).toMatch(/<span class="today-line"[^>]*><span>Writing the chip<\/span><span class="today-time">/);
  });
});

describe('C1: without touch the Mac column is unchanged', () => {
  const html = draw(false);
  it('keeps its gutter, its strip and its filter pills; no row is a touch row', () => {
    expect(html).toContain('class="today-gut"');
    expect(html).toContain('class="today-seg"');
    expect(html).toContain('data-testid="super-agenda-about"');
    expect(html).not.toContain('data-touch');
    expect(html).not.toContain('phone-agenda-meta');
  });
});

describe('C3: the long press offers only what the row can run', () => {
  const all = { ask: true, done: true, notNeeded: true };
  const line = { kind: 'line', live: true, group: 'waiting', key: 'n:n1', row: { section: 'waiting', note: 'n1', status: 'waiting', text: 'x' } } as never;
  const question = { kind: 'question', group: 'waiting', key: 'q:q1', row: { section: 'waiting', text: 'Ship it?' } } as never;
  const owed = { kind: 'owed', group: 'waiting', key: 'o:o1', row: { section: 'waiting', owed: 'o1', text: 'y' } } as never;
  const acts = (e: never, later = true) => G.rowActions(e, { size: 'column', later });

  it('a plain waiting line: Write about it, Done, Later', () => {
    expect(G.phoneRowMenu({ entry: line, actions: acts(line) }, all)).toEqual(['ask', 'done', 'later']);
  });
  it('no Later where the host passed none (a member page, the Mac without onLater)', () => {
    expect(G.phoneRowMenu({ entry: line, actions: acts(line, false) }, all)).toEqual(['ask', 'done']);
  });
  it('a question: Write about it and Later, never Done (no pad note to close)', () => {
    expect(G.phoneRowMenu({ entry: question, actions: acts(question) }, all)).toEqual(['ask', 'later']);
  });
  it('an owed message: Write about it and Not needed; Not needed only with its handler', () => {
    expect(G.phoneRowMenu({ entry: owed, actions: acts(owed) }, all)).toEqual(['ask', 'notNeeded']);
    expect(G.phoneRowMenu({ entry: owed, actions: acts(owed) }, { ask: true })).toEqual(['ask']);
  });
  it('a done line offers no Done; no handlers, no items', () => {
    const done = { kind: 'line', live: true, group: 'done', key: 'n:n6', row: { section: 'done', note: 'n6', status: 'done', text: 'z' } } as never;
    expect(G.phoneRowMenu({ entry: done, actions: acts(done) }, all)).not.toContain('done');
    expect(G.phoneRowMenu({ entry: line, actions: acts(line, false) }, {})).toEqual([]);
  });
  it('a job row: Open its chat only when its chat opens', () => {
    expect(G.phoneRowMenu({ job: { canOpen: true } })).toEqual(['openChat']);
    expect(G.phoneRowMenu({ job: { canOpen: false } })).toEqual([]);
  });
});

describe('C6: a question put Later from the phone stays on the phone, in its Later group', () => {
  it('the digest carries it; the phone draws it under Later, counts it nowhere, and the remote stage leaves it out', async () => {
    const { superDigest } = await import('../../src/lib/super/phone-mirror.js');
    const { superRemoteView } = await import('../../src/lib/super/remote-view.js');
    const { emptySuperState } = await import('../../src/lib/super/types.js');
    const { digestToNotepadInput } = await import('../../dashboard/src/components/sleepy/super/phoneDigest.js');
    const H = await import('../../dashboard/src/components/sleepy/super/superHandover.js');
    const now = Date.now();
    const HOUR = 3_600_000;
    const q = (id: string, createdAt: number) => ({ id, sessionId: 's1', kind: 'ask', state: 'escalated', createdAt, ownerText: `Ship ${id}?` });
    const st = { ...emptySuperState(), session: 'sup', enabled: true, queue: [q('qa', 1), q('qb', 2)], later: [{ key: 'q:qa', until: now + HOUR, at: now }] } as never;
    const d = superDigest(st, { now });
    expect(d.waiting.map((w) => w.id)).toEqual(['qb', 'qa']);
    const input = digestToNotepadInput(d as never, 'Super');
    const pad = H.superNotepad(input.state, input.look, now);
    const groups = G.todayGroups({ notepad: pad, unanswered: [], pad: [], now, later: new Map(d.later.map((e) => [e.key, e.until])) });
    expect(groups.later.map((e) => e.key)).toEqual(['q:qa']);
    expect(groups.waiting.map((e) => e.key)).toEqual(['q:qb']);
    expect(H.agendaWaitingCount(input.state, input.look, now)).toBe(1);
    const remote = superRemoteView(st, 'acme', null);
    expect(remote.waiting.map((w) => w.id)).toEqual(['qb']);
  });
});

describe('C6: a queued question put Later is counted nowhere', () => {
  it('behind an open question, the postponed queued one sits in Later on the phone and in no count', async () => {
    const { superDigest } = await import('../../src/lib/super/phone-mirror.js');
    const { agendaRowsFromDigest } = await import('../../src/lib/super/agenda-rows.js');
    const { emptySuperState } = await import('../../src/lib/super/types.js');
    const { digestToNotepadInput } = await import('../../dashboard/src/components/sleepy/super/phoneDigest.js');
    const H = await import('../../dashboard/src/components/sleepy/super/superHandover.js');
    const now = Date.now();
    const st = { ...emptySuperState(), session: 'sup', enabled: true,
      queue: [
        { id: 'qe', sessionId: 's1', kind: 'question', state: 'escalated', createdAt: 1, ownerText: 'Which one?' },
        { id: 'qp', sessionId: 's2', kind: 'question', state: 'pending', createdAt: 2, ownerText: 'And this?' },
      ],
      later: [{ key: 'q:qp', until: now + 3_600_000, at: now }] } as never;
    const d = superDigest(st, { now });
    const input = digestToNotepadInput(d as never, 'Super');
    const pad = H.superNotepad(input.state, input.look, now);
    const groups = G.todayGroups({ notepad: pad, unanswered: [], pad: [], now, later: new Map(d.later.map((e) => [e.key, e.until])) });
    expect(groups.later.map((e) => e.key)).toEqual(['q:qp']);
    expect(H.agendaWaitingCount(input.state, input.look, now)).toBe(1);
    expect(agendaRowsFromDigest(d, 'Super', now).waitingCount).toBe(1);
  });
});
