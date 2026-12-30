/**
 * Threads comes back to where he left it (owner 24 Dec: another page and back opened it on All),
 * and a picture in his message is drawn, never its raw `[Picture 1: <path>]` line. Invented names.
 * The browser half (scroll places, the half-written text, a restart): scripts/verify/threads-place.mjs,
 * and the phone's: threads-place-phone.mjs.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { comesBack, newLineRef, threadsTargetFromHash, viewNow } from '../../dashboard/src/components/threads/threadsModel.js';
import { noticeHash } from '../../dashboard/src/components/handsfree/phone/inAppNotices.js';
import { attachedIn } from '../../dashboard/src/components/threads/threadsBody.js';
import { captureRowAnchor, holdRow } from '../../dashboard/src/hooks/useChatScroller.js';
import * as prefs from '../../dashboard/src/lib/launcherPrefs.js';
import { coerceThreadsPlace } from '../../src/lib/threads/place.js';
import { attachedVault, titleOfUntitled } from '../../src/lib/threads/feed.js';
import { coerceLauncherUiPartial } from '../../src/server/routes/launcher.js';

const src = (rel: string) => readFileSync(join(__dirname, '../../dashboard/src', rel), 'utf8');
const REF = 'Orchard:_owner:2026-12-24T10:29:00.000Z';
const PLACE = { sel: 'design', filters: { unreadOnly: true, priorityOnly: false, from: null, project: 'Orchard' }, thread: REF, archived: true };

describe('which press brings him back', () => {
  it('one from another page, or the first after a restart', () => {
    expect(comesBack({ target: null, wasFront: false })).toBe(true);
  });
  it('never one that names a post or Unreads, or one pressed with Threads in front', () => {
    expect(comesBack({ target: { kind: 'post', ref: REF }, wasFront: false })).toBe(false);
    expect(comesBack({ target: { kind: 'unread' }, wasFront: false })).toBe(false);
    expect(comesBack({ target: null, wasFront: true })).toBe(false);
  });
});

describe('a phone notice pressed on another tab', () => {
  it('is still a new press when the tab comes in front, and an old one is not', () => {
    const away = viewNow({ shown: true, nonce: 1 }, { shown: false, nonce: 1 });
    const pressed = viewNow(away, { shown: false, nonce: 2 });
    expect(pressed.nonce).not.toBe(2);
    const front = viewNow(pressed, { shown: true, nonce: 2 });
    expect(viewNow(front, { shown: false, nonce: 2 })).toEqual({ shown: false, nonce: 2 });
  });
});

describe('the place outlives a restart', () => {
  it('the list, the filter, the thread and Archived go through the server file whole', () => {
    expect(coerceLauncherUiPartial({ threadsPlace: PLACE }).threadsPlace).toEqual(PLACE);
    expect(coerceThreadsPlace(JSON.parse(JSON.stringify(PLACE)))).toEqual(PLACE);
  });
  it('a value that does not fit is nothing kept, and stray keys never pass', () => {
    for (const bad of [null, 'design', [], {}, { sel: 7 }, { sel: 'x'.repeat(500) }]) expect(coerceThreadsPlace(bad)).toBeNull();
    expect(coerceLauncherUiPartial({ threadsPlace: { sel: 3 } })).toEqual({});
    expect(coerceThreadsPlace({ sel: 'all', thread: 'a\nb', posts: [1] })).toEqual({
      sel: 'all', filters: { unreadOnly: false, priorityOnly: false, from: null, project: null }, thread: null, archived: false,
    });
  });
  it('the phone keeps the screen it had open over its home; one that does not fit is the home', () => {
    for (const phone of [{ kind: 'channel', id: 'design' }, { kind: 'agent', id: 'super@orchard' }, { kind: 'unreads' }]) expect(coerceThreadsPlace({ ...PLACE, phone })).toEqual({ ...PLACE, phone });
    for (const phone of [{ kind: 'channel' }, { kind: 'x', id: 'a' }, 'all', null]) expect(coerceThreadsPlace({ ...PLACE, phone })).toEqual(PLACE);
  });
  it('a phone keeps its own, which outlives a reopen and never writes the Mac file', async () => {
    const box = new Map<string, string>();
    const fetched = vi.fn();
    vi.stubGlobal('localStorage', { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => { box.set(k, v); } });
    vi.stubGlobal('fetch', fetched);
    vi.useFakeTimers();
    try {
      prefs.resetLauncherPrefsForTests();
      prefs.markDeviceShellPrefs();
      const place = coerceThreadsPlace({ ...PLACE, phone: { kind: 'channel', id: 'design' } });
      prefs.writeLayoutPrefs({ threadsPlace: place });
      await vi.advanceTimersByTimeAsync(prefs.LAYOUT_WRITE_DEBOUNCE_MS + 10);
      expect(fetched).not.toHaveBeenCalled();
      prefs.resetLauncherPrefsForTests();
      expect(prefs.readLayoutPrefs().threadsPlace).toBeNull();
      prefs.markDeviceShellPrefs();
      expect(prefs.readLayoutPrefs().threadsPlace).toEqual(place);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      prefs.resetLauncherPrefsForTests();
    }
  });
  it('a Threads notice opens its post, or Unreads when it names none, never the place he left', () => {
    const chrome = src('components/layout/WindowChrome.tsx');
    expect(chrome).toContain('const post = threadsTargetFromHash(noticeHash(e.url));');
    expect(chrome).toContain("if (post || e.kind === 'thread') { openThreadsAt(post ?? { kind: 'unread' }); return; }");
    expect(threadsTargetFromHash(noticeHash('/?vault=proj#threads/post/proj%3Ascout%3A2026-12-06T10%3A00%3A00.000Z')))
      .toEqual({ kind: 'post', ref: 'proj:scout:2026-12-06T10:00:00.000Z' });
    expect(threadsTargetFromHash(noticeHash('/?vault=proj'))).toBeNull();
  });
  it('a thread he came back to that is gone closes with no error; a channel gone falls back to All', () => {
    const inst = src('components/threads/ThreadsInstance.tsx');
    expect(inst).toContain('onGone={openRef === returnedTo.current ? () => { setOpenRef(null); setStep(\'feed\'); } : undefined}');
    expect(inst).toContain('new Set<string>(left ? [left.sel, ...(left.phone?.kind === \'channel\' ? [left.phone.id] : [])] : [])');
  });
});

describe('the message he was reading', () => {
  type Box = { top: number; bottom: number; itemId?: string };
  const row = (b: Box) => ({ isConnected: true, dataset: { itemId: b.itemId }, getBoundingClientRect: () => b });
  const list = (rows: unknown[], over: object = {}) => ({
    firstElementChild: { children: rows }, clientHeight: 600, scrollTop: 1000, getBoundingClientRect: () => ({ top: 100 }), ...over,
  }) as unknown as HTMLElement;

  it('is held by the message in view, not the divider above it (the "New" line comes and goes)', () => {
    const rows = [row({ top: -40, bottom: 90, itemId: 'a' }), row({ top: 90, bottom: 120 }), row({ top: 120, bottom: 300, itemId: 'b' })];
    expect(captureRowAnchor(list(rows))).toEqual({ row: rows[2], offset: 20 });
  });
  it('goes back to the height he saw it at', () => {
    const el = list([]);
    expect(holdRow(el, { row: row({ top: 180, bottom: 300 }) as unknown as Element, offset: 20 })).toBe(true);
    expect(el.scrollTop).toBe(1060);
  });
  it('is not touched while the list is put away, and gone it holds nothing', () => {
    const away = list([], { clientHeight: 0 });
    const a = { row: row({ top: 180, bottom: 300 }) as unknown as Element, offset: 20 };
    expect(holdRow(away, a)).toBe(false);
    expect(away.scrollTop).toBe(1000);
    expect(holdRow(list([]), { ...a, row: { ...a.row, isConnected: false } as Element })).toBe(false);
  });
});

describe('the "New" line', () => {
  const post = (ref: string, at: string, unread: boolean) => ({ ref, at, unread }) as never;
  it('stays above its post while that is listed, read or not', () => {
    expect(newLineRef('a', [post('a', '1', false), post('b', '2', true)])).toBe('a');
    expect(newLineRef(null, [post('a', '1', false), post('b', '2', true)])).toBe('b');
  });
  it('its post folded under a newer one of the same title: the first unread one takes it', () => {
    expect(newLineRef('old', [post('a', '1', false), post('b', '2', true)])).toBe('b');
    expect(newLineRef('old', [post('a', '1', false)])).toBe('old');
  });
});

describe('a picture in his message', () => {
  const pic = '/Users/x/orchard/_dream_context/tmp/agent-drops/1798108156730-image.png';
  it('is taken out of the words as a file', () => {
    expect(attachedIn(`[Picture 1: ${pic}]\nlook at this`)).toEqual({ text: 'look at this', paths: [pic], voices: [] });
    expect(attachedIn(`first\n[Picture 1: '/a b/c.png']\nthen\n[Video 2: /a/v.mp4]`)).toEqual({ text: 'first\nthen', paths: ['/a b/c.png', '/a/v.mp4'], voices: [] });
  });
  it('a voice note keeps its words, and plain words and code stay byte for byte', () => {
    const ref = `vt_${'a'.repeat(32)}`;
    expect(attachedIn(`[Voice 1: ${ref}]\nsaid aloud`)).toEqual({ text: 'said aloud', paths: [], voices: [ref] });
    const code = '```\n[Picture 1: /a.png]\n```';
    expect(attachedIn(code)).toEqual({ text: code, paths: [], voices: [] });
    expect(attachedIn('  plain  ').text).toBe('  plain  ');
  });
  it('its line is never the message\'s title', () => {
    expect(titleOfUntitled(`[Picture 1: ${pic}]\nlook at this`)).toEqual({ title: 'look at this', body: `[Picture 1: ${pic}]\nlook at this`, titleInBody: true });
    expect(titleOfUntitled(`[Picture 1: ${pic}]`).title).toBe('Picture');
  });
  it('is read from the project it was saved in, not the one the post is kept in', () => {
    const vaults = [{ name: 'Lumen', path: '/Users/x/lumen' }, { name: 'Orchard', path: '/Users/x/orchard' }, { name: 'Orchard two', path: '/Users/x/orchard-two' }] as never;
    expect(attachedVault(`@ledger\n[Picture 1: ${pic}]\nlook`, vaults, '/nowhere')).toBe('Orchard');
    expect(attachedVault("[Video 1: '/Users/x/orchard-two/a b.mp4']", vaults, '/nowhere')).toBe('Orchard two');
    expect(attachedVault('[Picture 1: /tmp/a.png]', vaults, '/nowhere')).toBeNull();
    expect(attachedVault('no picture', vaults, '/nowhere')).toBeNull();
    expect(src('components/threads/ThreadsFeed.tsx')).toContain('attachedProject={post.attachedIn}');
    expect(src('components/threads/ThreadPanel.tsx')).toContain('attachedProject={post.attachedIn}');
  });
  it('is drawn by the part every other message uses', () => {
    expect(src('components/threads/ThreadMessage.tsx')).toMatch(/attachedIn\(body\)[\s\S]*<AnswerFiles paths=\{put\}/);
  });
});
