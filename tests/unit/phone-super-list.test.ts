// AC4 (client) and AC6: a handed-over project on a device shell is ONE Super Agent row and nothing
// else; without a hand-over its rows are unchanged. The row opens the Super Agent's
// chat as a mirror (never `reattach=1`), and the owner's words typed on the other surface arrive
// as `owner_echo` and draw as the owner's bubble. Rules are plain functions; the wiring is
// checked against the source like the other phone tests (root vitest runs under plain Node).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mirrorSweep, superRowFor, superTap } from '../../dashboard/src/components/sleepy/phoneList.js';
import { parseChatLine } from '../../dashboard/src/lib/chatProtocol.js';
import type { StackTab } from '../../dashboard/src/components/sleepy/phoneStack.js';
import type { SuperChatWire } from '../../dashboard/src/components/handsfree/macContract.js';
import { ownerEchoFrame } from '../../src/lib/super/phone-mirror.js';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const code = (p: string) => readFileSync(join(ROOT, p), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

const SUPER = '11111111-2222-4333-8444-555555555555';
const row = (o: Partial<SuperChatWire> = {}): SuperChatWire => ({
  conversationId: SUPER, vault: 'proj', title: null, busy: false, state: 'idle', lastLine: null, updatedAt: null, live: true, ...o,
});
const tab = (id: string, claudeId?: string, altClaudeId?: string): StackTab =>
  ({ id, paneId: 'p1', title: id, info: { kind: 'ready', label: 'ready' } as unknown as StackTab['info'], claudeId, altClaudeId, attention: false });

describe('the Super Agent row (AC6)', () => {
  it('only a hand-over of THIS project makes the list one row', () => {
    expect(superRowFor(undefined, 'proj')).toBeNull();
    expect(superRowFor({}, 'proj')).toBeNull();
    expect(superRowFor({ supers: [] }, 'proj')).toBeNull();
    expect(superRowFor({ supers: [row({ vault: 'other' })] }, 'proj')).toBeNull();
    expect(superRowFor({ supers: [row({ vault: 'other' }), row()] }, 'proj')).toEqual(row());
  });

  it('a tap selects this phone\'s tab of it, else opens its mirror; a Super the Mac runs no process for is woken', () => {
    expect(superTap(row(), [tab('t1', 'x'), tab('t2', SUPER)])).toEqual({ select: { paneId: 'p1', id: 't2' }, wake: false });
    expect(superTap(row({ live: false }), [tab('t3', 'x', SUPER)])).toEqual({ select: { paneId: 'p1', id: 't3' }, wake: true });
    expect(superTap(row(), [tab('t1', 'x')])).toEqual({ open: row(), wake: false });
  });

  // The cause of owner 2026-12-05 ("süper çalışırken mobilde bu tip bir ara ekran", "Kapalı superi
  // açamıyor"): a Super row the Mac ran no process for made the tap a no-op AFTER the move to the
  // project's Chat page, so the phone sat on "No open chats" with a dead-looking Super button.
  it('a tap on a Super the Mac runs no process for never leaves the phone on the empty Chat page', () => {
    expect(superTap(row({ live: false }), [])).toEqual({ open: row({ live: false }), wake: true });
    // A tab whose socket ended for good would never reconnect: a fresh mirror replaces it.
    expect(superTap(row({ live: false }), [tab('t4', SUPER)], (id) => id === 't4')).toEqual({ open: row({ live: false }), replace: 't4', wake: true });
  });

  it('the mirror says Starting only while a start is recorded; an ended Super under the open chat is started once, then offered', async () => {
    const { setMirrorWake, mirrorWakeOf } = await import('../../dashboard/src/components/sleepy/superWake.js');
    setMirrorWake(SUPER, { state: 'starting' });
    expect(mirrorWakeOf(SUPER)?.state).toBe('starting');
    setMirrorWake(SUPER, null);
    expect(mirrorWakeOf(SUPER)).toBeNull();
    const banners = code('dashboard/src/components/sleepy/chat/Banners.tsx');
    // No recorded start: the ordinary reconnect chip, never a Starting line with nothing starting.
    expect(banners).toMatch(/if \(!wake\) return <>\{fallback\}<\/>;/);
    const surface = code('dashboard/src/components/sleepy/AgentSurface.tsx');
    expect(surface).toMatch(/if \(!autoWokeRef\.current\.has\(cid\)\) \{ autoWokeRef\.current\.add\(cid\); wakePhoneSuper\(cid\); \}/);
    expect(surface).toMatch(/setMirrorWake\(cid, \{ state: 'closed', retry: \(\) => wakePhoneSuper\(cid\) \}\)/);
  });

  it('a mirror the Mac read does not name: moved on = replaced, taken back = closed, missing from one read = kept', () => {
    const NEW = '99999999-2222-4333-8444-555555555555';
    const superRow = (o: Partial<SuperChatWire>) => ({ kind: 'super', vault: o.vault ?? 'proj', row: row(o) });
    const base = { cid: SUPER, vault: 'proj', parked: new Set<string>(), heldIds: new Set<string>([SUPER]) };
    expect(mirrorSweep({ ...base, rows: [superRow({ live: false })] })).toBe('keep');
    expect(mirrorSweep({ ...base, rows: [superRow({ conversationId: SUPER.toUpperCase() })] })).toBe('keep');
    // A fresh session (a handoff): the phone follows the Super into it.
    expect(mirrorSweep({ ...base, rows: [superRow({ conversationId: NEW })] })).toEqual({ replace: row({ conversationId: NEW }) });
    expect(mirrorSweep({ ...base, rows: [superRow({ conversationId: NEW })], heldIds: new Set([SUPER, NEW]) })).toBe('close');
    expect(mirrorSweep({ ...base, rows: [superRow({ conversationId: NEW })], heldIds: new Set([SUPER, NEW.toUpperCase()]) })).toBe('close');
    // Taken back: parked by the Mac.
    expect(mirrorSweep({ ...base, rows: [], parked: new Set([SUPER]) })).toBe('close');
    // A read during a restart that lacks the row (or names only another project's) drops nothing.
    expect(mirrorSweep({ ...base, rows: [] })).toBe('keep');
    expect(mirrorSweep({ ...base, rows: [superRow({ vault: 'other', conversationId: NEW })] })).toBe('keep');
  });

  it('on a device shell a handed-over project lists its Super row beside its own chats', async () => {
    const { homeRows } = await import('../../dashboard/src/components/sleepy/phoneHome.js');
    const rows = homeRows({
      vault: 'acme', tabs: [], projects: ['acme'],
      live: { chats: [{ conversationId: 'c1', vault: 'acme', title: 'x', busy: false, state: 'idle', lastLine: null, updatedAt: 1 }], draining: [], supers: [{ conversationId: 's', vault: 'acme', title: null, busy: false, state: 'idle', lastLine: null, updatedAt: 1, live: true, jobs: [], runningIds: [], childIds: [] }] },
    });
    expect(rows.map((r) => r.kind)).toEqual(['super', 'open']);
    // The phone's empty chat screen there: New chat, and the Super's button beside it, never
    // disabled: a Super the Mac runs no process for is started from the phone.
    const surface = code('dashboard/src/components/sleepy/AgentSurface.tsx');
    expect(surface).not.toContain('handsfree.super.hint');
    expect(surface).not.toMatch(/disabled=\{!phoneSuperRow/);
    expect(surface).toMatch(/windowChrome\.openChatRow\(vault, phoneSuperRow\)/);
    // The tap plan is always acted on (no early return) and wakes a Super that runs no process.
    expect(surface).not.toMatch(/if \(!tap && !remoteDesktop\) return;/);
    expect(surface).toMatch(/if \(tap\.wake\) wakePhoneSuper\(/);
  });

  it('opening it never evicts the window: a passive open, no `reattach=1`', () => {
    const surface = code('dashboard/src/components/sleepy/AgentSurface.tsx');
    const fn = surface.slice(surface.indexOf('const openSuperOnPhone = useCallback'), surface.indexOf('}, [resumePastSession]);', surface.indexOf('const openSuperOnPhone')));
    expect(fn).toMatch(/resumePastSession\(\{ id: row\.conversationId[^]*'passive'\)/);
    expect(fn).not.toContain("'1'");
  });

  it('both languages carry the row\'s words', () => {
    const i18n = readFileSync(join(ROOT, 'dashboard/src/context/I18nContext.tsx'), 'utf-8');
    for (const k of ['handsfree.super.title', 'handsfree.super.offline', 'super.phoneJobs.title', 'super.phoneJobs.done']) {
      expect(i18n.split(`'${k}':`).length - 1).toBe(2);
    }
  });
});

describe('the owner\'s words from the other surface (AC4)', () => {
  it('the server\'s frame parses to an owner echo; an empty one is ignored', () => {
    expect(parseChatLine(ownerEchoFrame('  what is running?  '))).toEqual({ kind: 'owner-echo', text: 'what is running?' });
    expect(parseChatLine(ownerEchoFrame('   '))?.kind).toBe('ignored');
  });

  it('the chat draws it as the owner\'s own bubble', () => {
    const session = code('dashboard/src/components/sleepy/chatSession.ts');
    const at = session.indexOf("if (ev.kind === 'owner-echo') {");
    expect(at).toBeGreaterThan(0);
    expect(session.slice(at, at + 400)).toMatch(/kind: 'user', id: nextItemId\(\), text: ev\.text/);
  });
});
