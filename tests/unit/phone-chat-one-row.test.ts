/**
 * Phone chat (owner 7 Dec 23:19, iPhone): writing to a Super or an AI Team member put a second
 * row in the list, opening a member's chat waited for its wake before any history showed, and a
 * voice note's composer stayed busy after its bubble was sent.
 *
 *  1. One conversation, one row: a tab holding a member's Super conversation (named by the live
 *     read's `members[].session`) or one this phone opened as a Super mirror is that Super's chat,
 *     never an owner row of its own ("#" avatar, "Working ·", no text).
 *  2. A member's chat opens on its known conversation at once; the wake runs behind it.
 *  3. A voice note's take is handed to its bubble (`detach`): the box is idle at once, the bubble
 *     alone reports the take, and every outcome keeps the recording.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { homeRows, swipeRows } from '../../dashboard/src/components/sleepy/phoneHome.js';
import { deviceChatsOf } from '../../dashboard/src/components/layout/newshell/drawerModel.js';
import { bubbleOnTakeEvent, nextVoiceToSend, takeNote, type PendingVoice } from '../../dashboard/src/lib/voice/pendingVoice.js';
import { summarizeMember } from '../../src/lib/super/member-summary.js';
import type { LiveChatsWire } from '../../dashboard/src/components/handsfree/macContract.js';
import type { DrawerChatFact } from '../../dashboard/src/lib/drawerIntents.js';
import type { SuperState } from '../../src/lib/super/types.js';

const tab = (id: string, claudeId: string, kind = 'working'): DrawerChatFact => ({
  id, paneId: 'p1', title: id === 'muse' ? 'Muse · UA Lead' : `tab ${id}`, claudeId, attention: false, windowId: 'main',
  info: { kind, label: kind } as DrawerChatFact['info'],
});
const member = (slug: string, session?: string) => ({
  slug, global: false, enabled: true, ownerWorking: 1, asking: false, approval: false, unread: 0, superOnly: false,
  lastAt: 5, pending: 0, lastLine: 'Mesajın Korece geldi', ...(session ? { session } : {}),
});
const wire = (members: ReturnType<typeof member>[]): LiveChatsWire => ({
  chats: [], draining: [], members: [{ vault: 'Orchard', members }],
} as unknown as LiveChatsWire);

describe('one conversation, one row', () => {
  it('a tab holding a member\'s Super conversation is no row of its own (the member row is its chat)', () => {
    const d = deviceChatsOf({
      activeVault: 'Orchard', projects: ['Orchard'], tunnel: true, liveAnswered: true,
      tabsByVault: { Orchard: [tab('muse', 'sess-muse'), tab('own', 'sess-own')] }, live: wire([member('muse', 'sess-muse')]),
    });
    expect(d.rows.map((r) => (r.kind === 'open' ? r.row.id : r.kind))).toEqual(['own']);
    // Nor is it a past chat to list in History.
    expect(d.hiddenIds.has('sess-muse')).toBe(true);
    expect(d.members?.[0].members[0].session).toBe('sess-muse');
  });

  it('a Super mirror this phone opened is no owner row either, even before the read names it', () => {
    const d = deviceChatsOf({
      activeVault: 'Orchard', projects: ['Orchard'], tunnel: true, liveAnswered: true,
      tabsByVault: { Orchard: [tab('muse', 'sess-new'), tab('own', 'sess-own')] }, live: wire([member('muse')]),
      isMirror: (id) => id === 'sess-new',
    });
    expect(d.rows.map((r) => (r.kind === 'open' ? r.row.id : r.kind))).toEqual(['own']);
  });

  // 2026-12-24: after a reload no window holds the tab of a chat whose process ended, and its row
  // was gone: from the project on screen, and from every other chosen project.
  it('an open chat the Mac stopped running stays one row in every chosen project, with its line and time', () => {
    const said = (vault: string, title: string) => ({ vault, title, lastLine: `${title} is done.`, updatedAt: 7 });
    const live = {
      chats: [], draining: ['ending'], parked: ['parked'],
      supers: [{ vault: 'Orchard', conversationId: 'sup', childIds: ['kid'], live: true, state: 'idle', lastLine: null, updatedAt: null }],
      tails: {
        lesson: said('Orchard', 'Lesson bug'), other: said('Acme', 'Invoice'), held: said('Orchard', 'Held here'),
        blank: { vault: 'Orchard', title: 'Chat 3', lastLine: null, updatedAt: null }, member: { lastLine: 'Hi.', updatedAt: 7 },
        mirror: said('Orchard', 'Old Super'), closed: said('Orchard', 'Closed'), kid: said('Orchard', 'Job'), sup: said('Orchard', 'Orchard'), ending: said('Orchard', 'Ending'), parked: said('Acme', 'Parked'),
      },
    } as unknown as LiveChatsWire;
    const d = deviceChatsOf({
      activeVault: 'Orchard', projects: ['Orchard', 'Acme'], tunnel: true, liveAnswered: true, live,
      tabsByVault: { Orchard: [tab('t', 'held')] }, closed: ['closed'], isMirror: (id) => id === 'mirror',
    });
    const open = d.rows.filter((r) => r.kind === 'open');
    expect(open.map((r) => [r.vault, r.row.id])).toEqual([['Orchard', 't'], ['Orchard', 'lesson'], ['Acme', 'other']]);
    expect(open[1]).toMatchObject({ title: 'Lesson bug', line: 'Lesson bug is done.', updatedAt: 7, section: 'idle' });
    // It starts on the Mac when it opens, so a swipe goes past it; History still lists it.
    expect(swipeRows(open).map((r) => (r.kind === 'open' ? r.row.id : r.kind))).toEqual(['t']);
    expect(d.hiddenIds.has('lesson')).toBe(false);
  });

  it('an owner chat stays a row (by its live or its roster id)', () => {
    const rows = homeRows({
      vault: 'Orchard', projects: ['Orchard'], live: { chats: [], draining: [] },
      tabs: [{ ...tab('a', 'x'), altClaudeId: 'y' }], superHeld: (id) => id === 'other',
    });
    expect(rows).toHaveLength(1);
    expect(homeRows({ vault: 'Orchard', projects: ['Orchard'], live: { chats: [], draining: [] }, tabs: [{ ...tab('a', 'x'), altClaudeId: 'y' }], superHeld: (id) => id === 'y' })).toHaveLength(0);
  });

  it('the member summary carries its Super conversation once it was born', () => {
    const facts = { global: false, enabled: true, approval: false };
    const s = { children: {}, queue: [], session: 'sess-muse' } as unknown as SuperState;
    expect(summarizeMember('muse', s, facts, () => false, null, () => false).session).toBe('sess-muse');
    expect(summarizeMember('muse', null, facts).session).toBeUndefined();
  });
});

describe('a member\'s chat opens at once', () => {
  const surface = readFileSync('dashboard/src/components/sleepy/AgentSurface.tsx', 'utf8');
  const open = surface.slice(surface.indexOf('const openMemberStage = async'), surface.indexOf('const openMemberStageRef'));
  it('its known conversation is shown before the wake is awaited; the attach is judged after it', () => {
    const shown = open.indexOf('const early = known ? showMirror(known) : null;');
    expect(shown).toBeGreaterThan(-1);
    expect(shown).toBeLessThan(open.indexOf('await phoneMemberOpen('));
    expect(open.indexOf('setPhoneMirror({ slug, session: plan.session, at: Date.now() })')).toBeGreaterThan(open.indexOf('await phoneMemberOpen('));
  });
  it('the known conversation is the SHOWN chat from the tap, not hidden behind the read-only stage until the wake', () => {
    const onScreen = open.indexOf('setPhoneMirror({ slug, session: known, at: Date.now() });');
    expect(onScreen).toBeGreaterThan(open.indexOf('wakingMirrorsRef.current.add(known);'));
    expect(onScreen).toBeLessThan(open.indexOf('await phoneMemberOpen('));
  });
  it('a refusal or another conversation drops only the early TAB; the same one reattaches', () => {
    expect(open).toMatch(/if \(plan\.kind === 'refused'\) \{\s*dropEarly\(\);\s*setPhoneMirror\(\(cur\) => \(cur\?\.slug === slug \? null : cur\)\);\s*setMemberRefusal\(\{ slug, refusal: plan\.refusal \}\);\s*return;\s*\}/);
    expect(open).toContain('if (plan.session !== known) { dropEarly(); showMirror(plan.session); }');
    expect(open).toContain("else if (s.kind === 'chat' && s.status !== 'open') (s as ChatSession).reconnectSoon();");
    // A closed one (turned away while it slept) never reconnects: its tab alone goes, and a fresh
    // mirror opens directly, never through the last render's tab list (which still names it).
    const closed = open.slice(open.indexOf("s.status === 'closed') {"), open.indexOf("(s as ChatSession).reconnectSoon();"));
    expect(closed).toMatch(/dropMemberMirrorTab\(plan\.session\);\s*memberMirrorsRef\.current\.set\(plan\.session, slug\);\s*openSuperOnPhone\(\{ conversationId: plan\.session/);
    expect(closed).not.toContain('showMirror(');
    expect(closed.length).toBeGreaterThan(0);
  });

  it('a reopen after an await decides on the tab list as it is now, not the tap render', () => {
    const src = readFileSync('dashboard/src/components/sleepy/AgentSurface.tsx', 'utf8');
    const resume = src.slice(src.indexOf('const resumePastSession = useCallback('), src.indexOf('const adoptLiveChat = useCallback('));
    expect(resume).toContain('const existing = sessionListRef.current.find((m) => m.claudeId === past.id);');
    expect(resume).not.toMatch(/\bsessionList\.find\(/);
    expect(resume).toContain('sessionListRef.current = [...sessionListRef.current, row];');
    expect(resume).toContain('const panesNow = panesRef.current;');
    expect(resume).not.toMatch(/\bpanes\.(length|some)\b/);
    // The drop updates both refs at once, so a reopen in the same tick sees the tab gone.
    const drop = src.slice(src.indexOf('const dropStrayTabOfSuper = useCallback('), src.indexOf('const dropMemberMirrorTab = useCallback('));
    expect(drop).toContain('sessionListRef.current = sessionListRef.current.filter');
    expect(drop).toContain('panesRef.current = panesRef.current.map');
    expect(open).toContain('const dropEarly = () => { if (known && early?.opened) dropMemberMirrorTab(known); };');
  });
  it('a member mirror\'s tab removal never ends its conversation, and nothing judges it while it wakes', () => {
    const drop = surface.slice(surface.indexOf('const dropMemberMirrorTab = useCallback'), surface.indexOf('const ensureSuperSession'));
    expect(drop).toContain('dropStrayTabOfSuper(meta.id)');
    expect(drop).not.toContain('closeSessionById');
    const sweep = surface.slice(surface.indexOf("A Super mirror the Mac's read no longer names"), surface.indexOf("The member mirror's first attach"));
    expect(sweep).toMatch(/if \(live\?\.status !== 'closed' \|\| wakingMirrorsRef\.current\.has\(cid\)\) continue;\s*dropMemberMirrorTab\(cid\);\s*continue;/);
    const watcher = surface.slice(surface.indexOf("The member mirror's first attach"), surface.indexOf('const phoneToastEl'));
    expect(watcher).toContain('dropMemberMirrorTab(phoneMirror.session)');
    expect(watcher).not.toContain('closeSessionById(meta.id)');
    expect(open).toMatch(/wakingMirrorsRef\.current\.add\(known\);[\s\S]*?finally \{\s*window\.clearTimeout\(sayStarting\);\s*if \(known\) \{ wakingMirrorsRef\.current\.delete\(known\);/);
  });
});

describe('a voice note\'s bubble owns its take', () => {
  const bubble = (o: Partial<PendingVoice> = {}): PendingVoice => ({ id: 'v1', audio: { ms: 4000 }, status: 'transcribing', at: 1, retryable: true, ...o });
  const words = { uploading: 'Sending the last {t}…', parts: 'Part {done} of {n}', retry: 'Try {n}/{max}', clock: (ms: number) => `0:${String(Math.round(ms / 1000)).padStart(2, '0')}`, retries: 2 };

  it('says how far its take is', () => {
    expect(takeNote({ stage: 'uploading', leftMs: 4000 }, 0, words)).toBe('Sending the last 0:04…');
    expect(takeNote({ stage: 'uploading', leftMs: 300 }, 0, words)).toBe('');
    expect(takeNote({ stage: 'parts', done: 1, total: 3 }, 0, words)).toBe('Part 1 of 3');
    expect(takeNote(null, 1, words)).toBe('Try 1/2');
    const list = bubbleOnTakeEvent([bubble(), bubble({ id: 'v2' })], 'v1', { kind: 'progress', progress: { stage: 'parts', done: 1, total: 3 }, attempt: 0 }, 'Part 1 of 3');
    expect(list[0].detail).toBe('Part 1 of 3');
    expect(list[1].detail).toBeUndefined();
    expect(bubbleOnTakeEvent(list, 'v1', { kind: 'progress', progress: null, attempt: 0 }, '')[0].detail).toBeUndefined();
  });

  it('not understood or not written out: kept with its audio; silence drops it', () => {
    const g = bubbleOnTakeEvent([bubble()], 'v1', { kind: 'garbled', heard: 'güle güle' });
    expect(g[0]).toMatchObject({ status: 'garbled', detail: 'güle güle', audio: { ms: 4000 } });
    const f = bubbleOnTakeEvent([bubble()], 'v1', { kind: 'failed', error: 'did not go through', permanent: false });
    expect(f[0]).toMatchObject({ status: 'failed', detail: 'did not go through', audio: { ms: 4000 } });
    expect(bubbleOnTakeEvent([bubble(), bubble({ id: 'v2' })], 'v1', { kind: 'silent' }).map((p) => p.id)).toEqual(['v2']);
    // A bubble no longer being written out does not take a late progress line.
    expect(bubbleOnTakeEvent(f, 'v1', { kind: 'progress', progress: null, attempt: 1 }, 'Try 1/2')[0].detail).toBe('did not go through');
  });

  it('words leave in the order the notes were sent; a garbled or failed one never holds the rest back', () => {
    const long = bubble({ id: 'long', at: 1 });
    const short = bubble({ id: 'short', at: 2, text: 'aslında hayır', queued: true });
    expect(nextVoiceToSend([short, long])).toBeNull();
    expect(nextVoiceToSend([short, { ...long, text: 'uzun not', queued: true }])?.id).toBe('long');
    // Sent and not settled yet: the next one still waits.
    expect(nextVoiceToSend([short, { ...long, text: 'uzun not', queued: false }])).toBeNull();
    expect(nextVoiceToSend([short, { ...long, status: 'garbled' }])?.id).toBe('short');
    expect(nextVoiceToSend([short, { ...long, status: 'failed' }])?.id).toBe('short');
    expect(nextVoiceToSend([short])?.id).toBe('short');
    // A garbled pass that heard nothing drops the progress line it showed.
    expect(bubbleOnTakeEvent([bubble({ detail: 'Try 1/2' })], 'v1', { kind: 'garbled', heard: '' })[0].detail).toBeUndefined();
  });

  const capture = readFileSync('dashboard/src/lib/voice/useVoiceCapture.ts', 'utf8');
  const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
  it('detach frees the recorder at once and the take reports only to its bubble', () => {
    const detach = capture.slice(capture.indexOf('const detach = useCallback'), capture.indexOf('  return {\n    audio,'));
    expect(detach).toContain("if (phaseRef.current !== 'uploading' || !inFlightRef.current) return false;");
    expect(detach).toContain('inFlightRef.current = false;');
    expect(detach).toContain("setState('idle');");
    const out = capture.slice(capture.indexOf('const takeOut = useCallback'), capture.indexOf('const upload = useCallback'));
    expect(out).toContain('const listener = detachedRef.current.get(take);\n      if (listener) { listener(e); return; }');
    // A detached take is not cut off by the next one, and only an attached take frees the recorder.
    expect(out).toContain('const alive = () => takeRef.current === take || detachedRef.current.has(take);');
    expect(out).toMatch(/if \(!wasDetached && takeRef\.current === take\) \{\s*inFlightRef\.current = false;/);
    // Leaving the page stops a detached take as it stops any other (its file stays on the Mac).
    expect(capture).toMatch(/for \(const u of deliveringRef\.current\) u\.halt\(\);\s*detachedRef\.current\.clear\(\);/);
  });
  it('the composer detaches the bubble\'s take (a first send and a retry alike)', () => {
    const effect = composer.slice(composer.indexOf('const detachTake = voice.detach;'), composer.indexOf('const retryTake = voice.retry;'));
    expect(effect).toContain('if (detachTake(takeListenerRef.current(next))) return;');
    expect(effect).toContain('if (detachTake(takeListenerRef.current(id))) { activeVoiceIdRef.current = null; return; }');
    const listener = composer.slice(composer.indexOf('takeListenerRef.current = (id) =>'), composer.indexOf('const detachTake = voice.detach;'));
    // Its words wait their turn (spoken order), never sent straight from the listener.
    expect(listener).toContain('text, queued: true');
    expect(listener).not.toContain('sendVoiceWords(');
    // Words that arrive after the chat was left wait on its bubble, sent with Try again.
    expect(listener).toContain("detail: t('voice.pending.unsent'), text");
  });
});
