/**
 * The Team window's one unsaved edit per project (plan ai-team-alt-ekranlar, C9): the server
 * copy wins on an empty mirror, the newer of two wins, a write for another target is refused,
 * writes are debounced and flushed, a failed write raises the "not kept" flag, a damaged entry is
 * dropped. And the wiring: the route, its policy, and the file kept out of brain sync.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type * as Drafts from '../../dashboard/src/components/aiteam/teamDrafts.js';

const g = globalThis as unknown as { localStorage?: unknown; window?: unknown };
let store: Record<string, string>;
let quota = false;
let D: typeof Drafts;

beforeEach(async () => {
  store = {};
  quota = false;
  g.localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { if (quota) throw new Error('QuotaExceeded'); store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
  };
  D = await import('../../dashboard/src/components/aiteam/teamDrafts.js');
  D.resetDraftsForTest();
});
afterEach(() => { vi.useRealTimers(); delete g.localStorage; });

const entry = (o: Partial<Drafts.DraftEntry> = {}): Drafts.DraftEntry => ({ target: { slug: 'ada', section: 'instructions' }, draft: { prompt: 'new' }, original: { prompt: 'old' }, at: 10, ...o });
const transport = (file: unknown = {}) => {
  const saved: unknown[] = [];
  return { saved, t: { load: vi.fn(async () => file), save: vi.fn(async (v: Record<string, unknown>) => { saved.push(v); }) } };
};

describe('hydrate', () => {
  it('an empty mirror takes the server copy (a relaunch on a new port)', async () => {
    const { t } = transport({ entry: entry() });
    await D.hydrateDrafts('acme', t);
    expect(D.getDraft('acme')?.target).toEqual({ slug: 'ada', section: 'instructions' });
    expect(JSON.parse(store[D.draftLocalKey('acme')]).draft.prompt).toBe('new');
    expect(D.isDraftsHydrated('acme')).toBe(true);
    // Once per run: a second call reads nothing again.
    await D.hydrateDrafts('acme', t);
    expect(t.load).toHaveBeenCalledTimes(1);
  });
  it('the newer of mirror and file wins', async () => {
    store[D.draftLocalKey('acme')] = JSON.stringify(entry({ draft: { prompt: 'typed later' }, at: 20 }));
    await D.hydrateDrafts('acme', transport({ entry: entry({ at: 10 }) }).t);
    expect(D.getDraft('acme')?.draft.prompt).toBe('typed later');
  });
  it('a failed read keeps the mirror and writes nothing to the server', async () => {
    store[D.draftLocalKey('acme')] = JSON.stringify(entry());
    const t = { load: vi.fn(async () => { throw new Error('offline'); }), save: vi.fn(async () => undefined) };
    await D.hydrateDrafts('acme', t);
    expect(D.isDraftsHydrated('acme')).toBe(false);
    expect(D.getDraft('acme')?.draft.prompt).toBe('new');
    expect(D.putDraft('acme', entry({ draft: { prompt: 'more' } }))).toBe(true);
    expect(t.save).not.toHaveBeenCalled();
  });
});

describe('the one-entry invariant', () => {
  it('begin answers free, same or kept; put refuses another target', () => {
    const target = { slug: 'ada', section: 'instructions' } as const;
    expect(D.beginDraft('acme', target)).toBe('free');
    expect(D.putDraft('acme', entry())).toBe(true);
    expect(D.beginDraft('acme', target)).toBe('same');
    expect(D.beginDraft('acme', { slug: 'ada', section: 'soul' })).toBe('kept');
    expect(D.beginDraft('acme', { slug: 'ada', section: 'routines', routine: 'x' })).toBe('kept');
    expect(D.putDraft('acme', entry({ target: { slug: 'bob', section: 'instructions' } }))).toBe(false);
    expect(D.getDraft('acme')?.target.slug).toBe('ada');
    // Another project is its own entry.
    expect(D.beginDraft('tilki', target)).toBe('free');
    D.clearDraft('acme');
    expect(D.getDraft('acme')).toBeNull();
    expect(store[D.draftLocalKey('acme')]).toBeUndefined();
    expect(D.putDraft('acme', entry({ target: { slug: 'bob', section: 'instructions' } }))).toBe(true);
  });
  it('put re-reads the mirror another surface wrote since', () => {
    expect(D.putDraft('acme', entry())).toBe(true);
    store[D.draftLocalKey('acme')] = JSON.stringify(entry({ target: { slug: 'zed', section: 'soul' } }));
    expect(D.putDraft('acme', entry())).toBe(false);
  });
});

describe('writes', () => {
  it('debounced to one server write, flushed at once on demand, cleared as an empty object', async () => {
    vi.useFakeTimers();
    const { t, saved } = transport();
    await D.hydrateDrafts('acme', t);
    D.putDraft('acme', entry({ draft: { prompt: 'a' } }));
    D.putDraft('acme', entry({ draft: { prompt: 'ab' } }));
    expect(t.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(D.DRAFT_SAVE_DELAY_MS);
    expect(t.save).toHaveBeenCalledTimes(1);
    expect((saved[0] as { entry: Drafts.DraftEntry }).entry.draft.prompt).toBe('ab');
    D.putDraft('acme', entry({ draft: { prompt: 'abc' } }));
    await D.flushDraft('acme');
    expect(t.save).toHaveBeenCalledTimes(2);
    D.clearDraft('acme');
    await D.flushDraft('acme');
    expect(saved.at(-1)).toEqual({});
  });
  it('a failed server write raises the "not kept" flag; the next good one lowers it', async () => {
    let fail = true;
    const t = { load: vi.fn(async () => ({})), save: vi.fn(async () => { if (fail) throw new Error('500'); }) };
    await D.hydrateDrafts('acme', t);
    D.putDraft('acme', entry());
    await D.flushDraft('acme');
    expect(D.draftWriteFailed('acme')).toBe(true);
    fail = false;
    await D.flushDraft('acme');
    expect(D.draftWriteFailed('acme')).toBe(false);
  });
  it('a mirror that will not take it, with no server, is flagged too', () => {
    quota = true;
    expect(D.putDraft('acme', entry())).toBe(true);
    expect(D.draftWriteFailed('acme')).toBe(true);
    // Kept in memory for this run, so the open form loses nothing.
    expect(D.getDraft('acme')?.draft.prompt).toBe('new');
  });
});

describe('a damaged entry is dropped, never crashes the window', () => {
  it('parseDraftEntry refuses every bad shape', () => {
    const ok = entry();
    expect(D.parseDraftEntry(JSON.stringify(ok))).toEqual(ok);
    expect(D.parseDraftEntry('{not json')).toBeNull();
    expect(D.parseDraftEntry([])).toBeNull();
    expect(D.parseDraftEntry({ ...ok, target: { slug: '../x', section: 'instructions' } })).toBeNull();
    expect(D.parseDraftEntry({ ...ok, target: { slug: 'ada', section: 'evil' } })).toBeNull();
    expect(D.parseDraftEntry({ ...ok, target: { slug: 'ada', section: 'soul', routine: 'x' } })).toBeNull();
    expect(D.parseDraftEntry({ ...ok, target: { slug: 'ada', section: 'routines', routine: 'Bad Slug' } })).toBeNull();
    expect(D.parseDraftEntry({ ...ok, draft: { prompt: 3 } })).toBeNull();
    expect(D.parseDraftEntry({ ...ok, at: 'now' })).toBeNull();
    expect(D.parseDraftEntry({ ...ok, whenTouched: 'yes' })).toBeNull();
    expect(D.parseDraftEntry({ ...ok, target: { slug: 'ada', section: 'routines', routine: 'new' } })?.target.routine).toBe('new');
  });
  it('a damaged mirror reads as no draft', () => {
    store[D.draftLocalKey('acme')] = '{"target":';
    expect(D.getDraft('acme')).toBeNull();
    expect(D.beginDraft('acme', { slug: 'ada', section: 'instructions' })).toBe('free');
  });
});

describe('wiring: the route, its policy, and no brain sync', () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf-8');
  it('GET and PUT /api/team-draft are routed and in the hands-free policy', () => {
    const index = read('src/server/index.ts');
    expect(index).toContain("router.get('/api/team-draft', handleTeamDraftGet);");
    expect(index).toContain("router.put('/api/team-draft', handleTeamDraftPut);");
    expect(read('src/server/routes/ui-settings.ts')).toContain("makeSettingsHandlers('state/.team-draft.json', 'team-draft')");
    const policy = read('src/lib/handsfree/mac/route-policy.ts');
    expect(policy).toContain("'GET /api/team-draft': allow(READ),");
    expect(policy).toContain("'PUT /api/team-draft': allow(PROJECT_WRITE),");
  });
  it('the draft file never leaves this Mac', () => {
    const repo = read('src/lib/git-sync/brain-repo.ts');
    expect(repo).toContain("'state/.team-draft.json',");
    expect(repo).toContain("'_dream_context/state/.team-draft.json',");
  });
});
