/**
 * Talking to an AI Team member from the board box (plan tahta-uye-sohbet): the box's mode menu
 * lists the members, a member send goes into that member's OWN chat (shown in the main window's
 * dock), a board in its own window offers no member, and the face mark follows that member's
 * work. Pinned here: the bridge's member send (claimed in the dispatch tick, settled once), the
 * pending write (once, when open, refused after the timeout), the members' busySince stamps, the
 * relay stripping members, the dock's active-super rule, the roster rows and the box's mode.
 * Fictional names throughout.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SUPER_PAGE_MEMBER_EVENT, MEMBER_OPEN_MS, publishSuperPresence, readSuperPresence, sendToMemberFromPage, startTrack, workGoing,
  writeTracked, writeWhenOpen, type MemberSendRefusal, type MemberWriteTarget, type SuperPageMemberDetail,
} from '../../dashboard/src/lib/superPageBridge.js';
import { hostSuperRelay, joinSuperRelay } from '../../dashboard/src/lib/superWindowRelay.js';
import { dockActiveSuper, superDockOn } from '../../dashboard/src/components/sleepy/super/superHandover.js';
import { memberPickState, memberRefusal, memberRefusalKey, memberRows, memberState } from '../../dashboard/src/components/whiteboard/boardMembers.js';
import { FIELD_MEMBER_KEY, FIELD_MODE_KEY, effectiveMode, readFieldMember, readFieldMode } from '../../dashboard/src/components/whiteboard/quickEditLogic.js';
import { drainReady } from '../../dashboard/src/components/whiteboard/boardChatsLogic.js';
import { msgRef } from '../../dashboard/src/lib/superTypes.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (f: string) => readFileSync(join(ROOT, f), 'utf-8');
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

const stops: (() => void)[] = [];
afterEach(() => { while (stops.length) stops.pop()!(); });

/** A member chat whose status can be changed by hand. */
function chat(status: MemberWriteTarget['status']) {
  const subs = new Set<() => void>();
  return {
    status,
    subscribe(cb: () => void) { subs.add(cb); return () => { subs.delete(cb); }; },
    set(s: MemberWriteTarget['status']) { this.status = s; for (const cb of [...subs]) cb(); },
    get subs() { return subs.size; },
  };
}

/** A hand-driven timer. */
function clock() {
  const timers: Array<{ fn: () => void; ms: number; off: boolean }> = [];
  return {
    setTimer: (fn: () => void, ms: number) => { const t = { fn, ms, off: false }; timers.push(t); return t; },
    clearTimer: (h: unknown) => { (h as { off: boolean }).off = true; },
    fire() { for (const t of timers) if (!t.off) { t.off = true; t.fn(); } },
    get live() { return timers.filter((t) => !t.off).length; },
  };
}

describe('a member send on the bus', () => {
  it('nobody taking it in the dispatch tick reads as unavailable at once', async () => {
    expect(await sendToMemberFromPage(new EventTarget(), 'nova', 'başlık ekle')).toEqual({ accepted: false, reason: 'unavailable' });
  });

  it('settles exactly once with the ref of the exact words, whenever the answerer knows', async () => {
    const bus = new EventTarget();
    let later: SuperPageMemberDetail | null = null;
    bus.addEventListener(SUPER_PAGE_MEMBER_EVENT, (e) => { const d = (e as CustomEvent<SuperPageMemberDetail>).detail; d.taken = true; later = d; });
    const p = sendToMemberFromPage(bus, 'nova', 'kutuyu sola al');
    expect(later).not.toBeNull();
    later!.settle({ accepted: true });
    later!.settle({ accepted: false, reason: 'closed' });
    expect(await p).toEqual({ accepted: true, ref: msgRef('kutuyu sola al') });
  });

  it('a refusal carries its reason', async () => {
    const bus = new EventTarget();
    bus.addEventListener(SUPER_PAGE_MEMBER_EVENT, (e) => { const d = (e as CustomEvent<SuperPageMemberDetail>).detail; d.taken = true; d.settle({ accepted: false, reason: 'unapproved' }); });
    expect(await sendToMemberFromPage(bus, 'nova', 'x')).toEqual({ accepted: false, reason: 'unapproved' });
  });
});

describe('the pending write into a member chat', () => {
  it('an open chat writes now, once, and holds no subscription or timer', () => {
    const c = chat('open'); const k = clock(); const writes: string[] = []; const got: unknown[] = [];
    writeWhenOpen(c, 'merhaba', (w) => { writes.push(w); return true; }, (r) => got.push(r), k);
    expect(writes).toEqual(['merhaba']);
    expect(got).toEqual([{ accepted: true }]);
    expect(c.subs).toBe(0);
    expect(k.live).toBe(0);
  });

  it('a connecting chat writes when it opens, a transient close is waited out', () => {
    const c = chat('connecting'); const k = clock(); const writes: string[] = []; const got: unknown[] = [];
    writeWhenOpen(c, 'sonra', (w) => { writes.push(w); return true; }, (r) => got.push(r), k);
    expect(writes).toEqual([]);
    c.set('closed');
    expect(got).toEqual([]);
    c.set('open');
    c.set('open');
    expect(writes).toEqual(['sonra']);
    expect(got).toEqual([{ accepted: true }]);
    expect(c.subs).toBe(0);
    expect(k.live).toBe(0);
  });

  it('a write that did not go out refuses as closed', () => {
    const c = chat('open'); const got: unknown[] = [];
    writeWhenOpen(c, 'x', () => false, (r) => got.push(r), clock());
    expect(got).toEqual([{ accepted: false, reason: 'closed' }]);
  });

  it('past the timeout it refuses (connecting or closed by the last read) and a late open writes nothing', () => {
    for (const last of ['connecting', 'closed'] as const) {
      const c = chat('connecting'); const k = clock(); const writes: string[] = []; const got: unknown[] = [];
      writeWhenOpen(c, 'geç', (w) => { writes.push(w); return true; }, (r) => got.push(r), k);
      if (last === 'closed') c.set('closed');
      k.fire();
      c.set('open');
      expect(writes).toEqual([]);
      expect(got).toEqual([{ accepted: false, reason: last }]);
      expect(c.subs).toBe(0);
    }
    expect(MEMBER_OPEN_MS).toBe(30_000);
  });

  it('cancel settles with its reason and nothing is written later', () => {
    const c = chat('connecting'); const k = clock(); const writes: string[] = []; const got: unknown[] = [];
    const cancel = writeWhenOpen(c, 'iptal', (w) => { writes.push(w); return true; }, (r) => got.push(r), k);
    cancel('unavailable');
    cancel('closed');
    c.set('open');
    expect(writes).toEqual([]);
    expect(got).toEqual([{ accepted: false, reason: 'unavailable' }]);
    expect(k.live).toBe(0);
  });

  it('a write that notifies the chat\'s subscribers from inside itself still goes out once (end review r1)', () => {
    const c = chat('connecting'); const k = clock(); const writes: string[] = []; const got: unknown[] = [];
    // The real write flips the chat busy and flushes its subscribers synchronously.
    writeWhenOpen(c, 'bir kez', (w) => { writes.push(w); c.set('open'); return true; }, (r) => got.push(r), k);
    c.set('open');
    expect(writes).toEqual(['bir kez']);
    expect(got).toEqual([{ accepted: true }]);
    expect(c.subs).toBe(0);
    expect(k.live).toBe(0);
  });

  it('kept for the unmount only while it waits: an open chat accepts at once and keeps nothing (end review r2)', () => {
    const pending = new Set<(r: MemberSendRefusal) => void>();
    const writes: string[] = []; const got: unknown[] = [];
    writeTracked(pending, chat('open'), 'açık', (w) => { writes.push(w); return true; }, (r) => got.push(r), clock());
    expect(got).toEqual([{ accepted: true }]);
    expect(writes).toEqual(['açık']);
    expect(pending.size).toBe(0);
    // A cold chat is kept until it opens, then let go.
    const c = chat('connecting'); const later: unknown[] = [];
    writeTracked(pending, c, 'sonra', () => true, (r) => later.push(r), clock());
    expect(pending.size).toBe(1);
    c.set('open');
    expect(later).toEqual([{ accepted: true }]);
    expect(pending.size).toBe(0);
    // The unmount cancels what still waits.
    const w = chat('connecting'); const off: unknown[] = [];
    writeTracked(pending, w, 'x', () => true, (r) => off.push(r), clock());
    for (const cancel of [...pending]) cancel('unavailable');
    expect(off).toEqual([{ accepted: false, reason: 'unavailable' }]);
    expect(pending.size).toBe(0);
  });

  it('a write that throws answers closed, once, now or later', () => {
    for (const status of ['open', 'connecting'] as const) {
      const c = chat(status); const got: unknown[] = [];
      writeWhenOpen(c, 'x', () => { throw new Error('socket'); }, (r) => got.push(r), clock());
      if (status === 'connecting') c.set('open');
      expect(got).toEqual([{ accepted: false, reason: 'closed' }]);
    }
  });

  it('two writes to one chat go out in the order they were started', () => {
    const c = chat('connecting'); const writes: string[] = [];
    writeWhenOpen(c, 'bir', (w) => { writes.push(w); return true; }, () => {}, clock());
    writeWhenOpen(c, 'iki', (w) => { writes.push(w); return true; }, () => {}, clock());
    c.set('open');
    expect(writes).toEqual(['bir', 'iki']);
  });
});

describe('the members in the presence', () => {
  const MAIN = { on: true, connected: true, busy: false, mark: null, dockOpen: false, children: [] };
  it('each member gets its own busySince, kept while busy, cleared when idle', () => {
    const bus = new EventTarget();
    publishSuperPresence(bus, { ...MAIN, members: { nova: { connected: true, busy: true, children: [] } } }, 1000);
    expect(readSuperPresence(bus)?.members?.nova.busySince).toBe(1000);
    expect(readSuperPresence(bus)?.busySince).toBeNull();
    publishSuperPresence(bus, { ...MAIN, members: { nova: { connected: true, busy: true, children: [] }, orion: { connected: true, busy: true, children: [] } } }, 2000);
    expect(readSuperPresence(bus)?.members?.nova.busySince).toBe(1000);
    expect(readSuperPresence(bus)?.members?.orion.busySince).toBe(2000);
    publishSuperPresence(bus, { ...MAIN, members: { nova: { connected: true, busy: false, children: [] } } }, 3000);
    expect(readSuperPresence(bus)?.members?.nova.busySince).toBeNull();
  });

  it('a member mark reads its own turn and its own children, never main\'s', () => {
    const ref = msgRef('bir şey çiz');
    const tr = startTrack(ref, { busy: false, busySince: null, children: [] }, 0);
    // Past the grace, idle, no child: not going.
    expect(workGoing(tr, { busy: false, busySince: null, children: [] }, 60_000)).toBe(false);
    // A child that came from this message keeps it going without a turn.
    expect(workGoing(tr, { busy: false, busySince: null, children: [{ origin: ref, live: true }] }, 60_000)).toBe(true);
  });
});

describe('a board in its own window', () => {
  it('mirrors no member and answers no member send, whatever the host sends', async () => {
    const host = new EventTarget();
    publishSuperPresence(host, {
      on: true, connected: true, busy: false, mark: null, dockOpen: true, children: [],
      membersOn: true, dockMember: 'nova', members: { nova: { connected: true, busy: true, children: [] } },
    });
    stops.push(hostSuperRelay(host, 'lumen'));
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen'));
    await wait();
    const p = readSuperPresence(win);
    expect(p).toMatchObject({ on: true, dockOpen: false, membersOn: false });
    expect(p?.members).toBeUndefined();
    expect(p?.dockMember).toBeUndefined();
    expect(await sendToMemberFromPage(win, 'nova', 'x')).toEqual({ accepted: false, reason: 'unavailable' });
  });
});

describe('the dock shows the active super', () => {
  const on = { handedOver: true, enabled: true, desktop: true, agentsEnabled: true };
  it('main, or the held member; never another member', () => {
    expect(superDockOn(on)).toBe(true);
    expect(superDockOn({ ...on, active: 'main', hold: null })).toBe(true);
    expect(superDockOn({ ...on, active: 'm:nova', hold: 'm:nova' })).toBe(true);
    expect(superDockOn({ ...on, active: 'm:nova', hold: null })).toBe(false);
    expect(superDockOn({ ...on, active: 'm:nova', hold: 'm:orion' })).toBe(false);
    expect(superDockOn({ ...on, enabled: false, active: 'm:nova', hold: 'm:nova' })).toBe(false);
  });

  it('closing the window by any path gives main back; the Chat screen is left alone', () => {
    expect(dockActiveSuper({ expanded: false, dockOpen: false, activeSuperId: 'm:nova', dockMemberHold: 'm:nova' })).toEqual({ activeSuperId: 'main', dockMemberHold: null });
    expect(dockActiveSuper({ expanded: false, dockOpen: true, activeSuperId: 'm:nova', dockMemberHold: 'm:nova' })).toEqual({ activeSuperId: 'm:nova', dockMemberHold: 'm:nova' });
    expect(dockActiveSuper({ expanded: false, dockOpen: true, activeSuperId: 'm:orion', dockMemberHold: 'm:nova' })).toEqual({ activeSuperId: 'main', dockMemberHold: 'm:nova' });
    expect(dockActiveSuper({ expanded: false, dockOpen: true, activeSuperId: 'main', dockMemberHold: null })).toEqual({ activeSuperId: 'main', dockMemberHold: null });
    expect(dockActiveSuper({ expanded: true, dockOpen: false, activeSuperId: 'm:orion', dockMemberHold: null })).toEqual({ activeSuperId: 'm:orion', dockMemberHold: null });
  });
});

describe('the AI Team section of the box', () => {
  const roster = [
    { slug: 'zeta', title: 'Zeta', scope: 'global' as const, summary: 'küresel' },
    { slug: 'orion', title: 'Orion', roleLine: 'You are Orion' },
    { slug: 'nova', title: 'Nova', summary: '  Tasarımcı  ', enabled: false },
    { slug: 'eski', title: 'Eski', readOnly: true },
    { slug: 'lyra', title: 'Lyra', approvedToRun: false },
  ];

  it('project members first then global ones, each by title; a teammate\'s is left out', () => {
    const rows = memberRows(roster);
    expect(rows.map((r) => r.slug)).toEqual(['lyra', 'nova', 'orion', 'zeta']);
    expect(rows.find((r) => r.slug === 'nova')).toMatchObject({ field: 'Tasarımcı', state: 'off', scope: 'project' });
    // Never the prompt's first line: no role and no summary means no subtitle.
    expect(rows.find((r) => r.slug === 'orion')?.field).toBe('');
    expect(rows.find((r) => r.slug === 'lyra')?.state).toBe('waiting');
    expect(rows.find((r) => r.slug === 'zeta')?.scope).toBe('global');
    expect(memberRows(null)).toEqual([]);
    expect(memberState({})).toBe('ready');
  });

  it('the subtitle is the role in the title, else the summary, as plain words', () => {
    const [muse] = memberRows([{ slug: 'muse', title: 'Muse · UA Lead', summary: 'Runs ads', roleLine: 'You are **Muse**' }]);
    expect(muse).toMatchObject({ name: 'Muse', title: 'Muse · UA Lead', field: 'UA Lead' });
    const [pam] = memberRows([{ slug: 'pam', title: 'Pam', summary: 'Greets **new** `teachers`' }]);
    expect(pam).toMatchObject({ name: 'Pam', field: 'Greets new teachers' });
  });

  it('the picked member: loading before the roster, gone when it is not in it', () => {
    const rows = memberRows(roster);
    expect(memberPickState(undefined, 'nova')).toBe('loading');
    expect(memberPickState(rows, 'orion')).toBe('ready');
    expect(memberPickState(rows, 'nova')).toBe('off');
    expect(memberPickState(rows, 'kayip')).toBe('gone');
    expect(memberPickState(rows, null)).toBe('gone');
    // No slug to wait for: never 'loading' (end review r1).
    expect(memberPickState(undefined, null)).toBe('gone');
  });

  it('a member pick stands only while reachable and ready (or loading), else Quick or Super', () => {
    expect(effectiveMode('member', true, true, { on: true, state: 'ready' })).toBe('member');
    expect(effectiveMode('member', true, true, { on: true, state: 'loading' })).toBe('member');
    expect(effectiveMode('member', true, true, { on: false, state: 'ready' })).toBe('quick');
    expect(effectiveMode('member', true, true, { on: true, state: 'off' })).toBe('quick');
    expect(effectiveMode('member', true, false, { on: true, state: 'gone' })).toBe('super');
    expect(effectiveMode('member', true, true, null)).toBe('quick');
    // The old modes are unchanged.
    expect(effectiveMode('super', false, true)).toBe('quick');
    expect(effectiveMode('quick', true, false)).toBe('super');
  });

  it('the pick is remembered per machine; a malformed slug is dropped', () => {
    const store = (v: Record<string, string>) => ({ getItem: (k: string) => v[k] ?? null, setItem: () => {} });
    expect(readFieldMode(store({ [FIELD_MODE_KEY]: 'member' }))).toBe('member');
    expect(readFieldMember(store({ [FIELD_MEMBER_KEY]: 'nova' }))).toBe('nova');
    expect(readFieldMember(store({ [FIELD_MEMBER_KEY]: '../x' }))).toBeNull();
    expect(readFieldMember(null)).toBeNull();
  });

  it('a refusal reads in his words with the member\'s name, and gives his words back', () => {
    expect(memberRefusalKey('off')).toBe('board.members.refused.off');
    expect(memberRefusalKey('unapproved')).toBe('board.members.refused.waiting');
    expect(memberRefusalKey('missing')).toBe('board.members.refused.gone');
    expect(memberRefusalKey('not_owner')).toBe('board.members.refused.gone');
    expect(memberRefusalKey('unavailable')).toBe('board.members.refused.unavailable');
    expect(memberRefusalKey('connecting')).toBe('board.members.refused.open');
    expect(memberRefusal('off', 'Nova', () => '{name} kapalı')).toEqual({ note: 'Nova kapalı', giveBack: true, mark: false });
    const i18n = read('dashboard/src/context/I18nContext.tsx');
    const tr = i18n.indexOf('const TR_PARTIAL');
    for (const k of ['board.members.refused.off', 'board.members.refused.waiting', 'board.members.refused.gone', 'board.members.refused.unavailable', 'board.members.refused.open']) {
      expect(i18n.indexOf(`'${k}'`)).toBeGreaterThan(-1);
      expect(i18n.indexOf(`'${k}'`, tr)).toBeGreaterThan(tr);
    }
  });

  it('a member item starts at once and never takes the Super\'s slot', () => {
    const items = [
      { id: 'a', mode: 'super' as const, text: 'x' },
      { id: 'b', mode: 'member' as const, text: 'y', member: 'nova' },
      { id: 'c', mode: 'super' as const, text: 'z' },
    ];
    const { start } = drainReady(items as never, true, []);
    expect(start.map((h: { id: string }) => h.id)).toEqual(['a', 'b']);
    expect(drainReady(items as never, false, []).start.map((h: { id: string }) => h.id)).toEqual(['b']);
  });
});

describe('the wiring', () => {
  const runner = read('dashboard/src/components/whiteboard/useBoardChatRunner.ts');
  const surface = read('dashboard/src/components/sleepy/AgentSurface.tsx');

  it('a member message has its own delivery: no Super slot, never the Super\'s window', () => {
    expect(runner).toMatch(/if \(h\.mode === 'member'\) \{ void startMember\(h\)\.catch\(\(\) => restore\(h\)\); return; \}/);
    const fn = runner.slice(runner.indexOf('const startMember = async'), runner.indexOf('const viewCentre'));
    expect(fn.indexOf('await settleSave(')).toBeLessThan(fn.indexOf('sendToMemberFromPage('));
    expect(fn).not.toMatch(/openSuperFromPage|sendFromPage\(|inFlightRef/);
  });

  it('the main window answers a member send once, writes through the member\'s own chat, and settles on unmount', () => {
    expect(surface).toMatch(/if \(!detail \|\| detail\.taken \|\| typeof detail\.member !== 'string' \|\| typeof detail\.text !== 'string'\) return;\s*detail\.taken = true;/);
    expect(surface).toMatch(/writeTracked\(memberWritesRef\.current, cs, text, \(words\) => sendToSuper\(cs, words\), detail\.settle\);/);
    expect(surface).toMatch(/useEffect\(\(\) => \(\) => \{\s*for \(const cancel of \[\.\.\.memberWritesRef\.current\]\) cancel\('unavailable'\);\s*\}, \[\]\);/);
    expect(surface).toMatch(/const membersOn = mainDockOn && canSpawn && !isMacPhoneSurface\(\);/);
    expect(surface).toMatch(/void answerMemberSendRef\.current\(detail\)\.catch\(\(\) => detail\.settle\(\{ accepted: false, reason: 'unavailable' \}\)\);/);
  });

  it('a file dropped on the window goes to the chat it shows: the member it holds, else main by main\'s own id', () => {
    const drop = surface.slice(surface.indexOf('const onDrop = (e: DragEvent) =>'), surface.indexOf("window.addEventListener('dragover', onOver, true);"));
    expect(drop).toMatch(/const onMember = dockMemberShownRef\.current;\s*(\/\/[^\n]*\n\s*)*if \(!onMember\) openSuperDockRef\.current\(\);/);
    expect(drop).toMatch(/const sid = onMember \? superSidRef\.current : mainSidRef\.current;/);
    expect(surface).toMatch(/dockMemberShownRef\.current = dockMember !== null;/);
  });
});
