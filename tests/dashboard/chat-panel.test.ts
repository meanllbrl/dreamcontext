/**
 * A normal chat's right panel (task normal-sohbet-super-in-sag-panelini-paylasir): the transcript
 * row a `dreamcontext present` leaves (read back from the step itself, so a reload draws it
 * again), and the window's store of the stage the server pushes and the tabs he closed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hostOf, presentRowOf } from '../../dashboard/src/lib/presentRow.js';
import {
  __resetChatPanelForTests, applyChatPanel, dropChatPanel, noteChatPanelReattach, presentationForRow, readChatPanel, readClosed, readStage,
  subscribeChatPanel, subscribeChatPanelResync, writeClosed,
} from '../../dashboard/src/components/sleepy/chat/chatPanelStore.js';

const ID = 'p-0123456789';
const ID2 = 'p-abcdefabcd';

const presentedJson = JSON.stringify({
  ok: true,
  presented: { id: ID, title: 'Homepage variants', count: 3, kinds: ['image', 'image', 'image'], paths: ['a.png', 'b.png', 'c.png'] },
  window: 'sent',
}, null, 2);

const bash = (command: string, result: unknown, status = 'done') => ({ kind: 'tool', name: 'Bash', input: { command }, status, result });

describe('the present row', () => {
  it('reads a finished present step into one files row', () => {
    const row = presentRowOf(bash('dreamcontext present a.png b.png c.png --title "Homepage variants"', presentedJson));
    expect(row).toEqual({ kind: 'files', id: ID, title: 'Homepage variants', count: 3, paths: ['a.png', 'b.png', 'c.png'], kinds: ['image', 'image', 'image'] });
  });

  it('reads the result as content blocks too (a replayed transcript)', () => {
    const row = presentRowOf(bash('cd web && npx dreamcontext present a.png', [{ type: 'text', text: presentedJson }]));
    expect(row?.kind).toBe('files');
  });

  it('a web ref gives the live browser row', () => {
    const row = presentRowOf(bash('dreamcontext present https://www.youtube.com/results', JSON.stringify({ ok: true, browser: { url: 'https://www.youtube.com/results' }, window: 'sent' })));
    expect(row).toEqual({ kind: 'browser', url: 'https://www.youtube.com/results' });
    expect(hostOf('https://www.youtube.com/results?q=1')).toBe('youtube.com');
    expect(hostOf('not a url')).toBe('not a url');
    expect(hostOf('data:text/html,%3Ctitle%3E')).toBe('');
    expect(hostOf('about:blank')).toBe('');
  });

  it('draws nothing for a refusal, a running step, present close, or another command', () => {
    const refused = JSON.stringify({ ok: false, error: 'invalid_ref', message: 'x: outside this project' });
    expect(presentRowOf(bash('dreamcontext present ../x.png', refused))).toBeNull();
    expect(presentRowOf(bash('dreamcontext present a.png', presentedJson, 'running'))).toBeNull();
    expect(presentRowOf(bash('dreamcontext present close all', JSON.stringify({ ok: true, closed: 1 })))).toBeNull();
    expect(presentRowOf(bash('echo dreamcontext presenter', presentedJson))).toBeNull();
    expect(presentRowOf({ kind: 'tool', name: 'Read', input: { command: 'dreamcontext present a.png' }, status: 'done', result: presentedJson })).toBeNull();
  });
});

describe('the chat panel store', () => {
  const mem = new Map<string, string>();
  beforeEach(() => {
    mem.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
    };
  });
  afterEach(() => { __resetChatPanelForTests(); delete (globalThis as { localStorage?: unknown }).localStorage; });

  const stage = (ids: string[]) => ({
    presentations: ids.map((id, i) => ({ id, title: `t${i}`, at: i, cards: [{ path: `f${i}.png`, kind: 'image', title: `f${i}` }] })),
    browserAt: 0,
  });

  it('keeps only well-formed presentations off the wire', () => {
    const s = readStage({
      presentations: [
        { id: ID, title: 'ok', at: 1, layout: 'compare', cards: [{ path: 'a.png', kind: 'image', title: 'a' }, { path: 'x', kind: 'exe', title: 'x' }] },
        { id: 'bad', title: 'bad id', cards: [{ path: 'a.png', kind: 'image', title: 'a' }] },
        { id: ID2, title: 'no cards', cards: [] },
      ],
      browserAt: 5,
    });
    expect(s?.presentations).toHaveLength(1);
    expect(s?.presentations[0]).toMatchObject({ id: ID, layout: 'compare', cards: [{ path: 'a.png', kind: 'image', title: 'a' }] });
    expect(s?.browserAt).toBe(5);
    expect(readStage({ nope: true })).toBeNull();
  });

  it('applies a frame per chat, tells only that chat, and drops it', () => {
    const seen: unknown[] = [];
    const off = subscribeChatPanel('chat-a', (x) => seen.push(x));
    expect(applyChatPanel('chat-b', stage([ID]))).toBe(true);
    expect(seen).toHaveLength(0);
    expect(applyChatPanel('chat-a', stage([ID]))).toBe(true);
    expect(seen).toHaveLength(1);
    expect(readChatPanel('chat-a')?.presentations[0].id).toBe(ID);
    expect(applyChatPanel('chat-a', 'garbage')).toBe(false);
    dropChatPanel('chat-a');
    expect(readChatPanel('chat-a')).toBeNull();
    expect(seen[seen.length - 1]).toBeNull();
    off();
  });

  it('remembers closed tabs per chat, pruned to the ids the stage still has', () => {
    writeClosed('chat-a', new Set([ID, ID2]), readStage(stage([ID])));
    expect([...readClosed('chat-a')]).toEqual([ID]);
    expect(readClosed('chat-b').size).toBe(0);
    writeClosed('chat-a', new Set([ID]), readStage(stage([])));
    expect(mem.size).toBe(0);
  });
});

describe('a row\'s Show (presentationForRow)', () => {
  const card = (path: string) => ({ path, kind: 'image' as const, title: path });
  const p = (id: string, paths: string[]) => ({ id, title: id, cards: paths.map(card), at: 1 });
  const row = { id: ID, title: 'Homepage variants', paths: ['a.png', 'b.png'], kinds: ['image', 'image'] };

  it('finds the stage\'s own by id', () => {
    expect(presentationForRow(row, [p(ID2, ['x.png']), p(ID, ['a.png', 'b.png'])])).toEqual({ p: p(ID, ['a.png', 'b.png']), restored: false });
  });

  it('the same files presented again under a new id: that one, never another presentation', () => {
    const r = presentationForRow(row, [p(ID2, ['b.png', 'a.png']), p('p-ffffffffff', ['z.png'])]);
    expect(r?.p.id).toBe(ID2);
    expect(r?.restored).toBe(false);
  });

  it('the stage lost it (a restart, a reopened chat): the row\'s own files come back', () => {
    const r = presentationForRow(row, [p(ID2, ['z.png'])]);
    expect(r?.restored).toBe(true);
    expect(r?.p.id).toBe(ID);
    expect(r?.p.cards.map((c) => [c.path, c.kind])).toEqual([['a.png', 'image'], ['b.png', 'image']]);
  });

  it('a row the panel cannot draw gives nothing', () => {
    expect(presentationForRow({ ...row, kinds: ['image', 'exe'] }, [])).toBeNull();
    expect(presentationForRow({ ...row, id: '../x' }, [])).toBeNull();
  });
});

describe('reattach resync', () => {
  it('a reattach tells this chat\'s panel to read its stage again, only this chat', () => {
    let a = 0;
    let b = 0;
    const offA = subscribeChatPanelResync('chat-a', () => { a += 1; });
    const offB = subscribeChatPanelResync('chat-b', () => { b += 1; });
    noteChatPanelReattach('chat-a');
    expect([a, b]).toEqual([1, 0]);
    offA(); offB();
    noteChatPanelReattach('chat-a');
    expect(a).toBe(1);
  });
});
