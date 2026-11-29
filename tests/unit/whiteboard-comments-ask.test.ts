/**
 * Board comments go to an agent in one press (task tahta-yorum-ajana, C1-C4 + G2): which
 * comments wait, what the button says in each state, when the comments track ends (the 8 s
 * connection rule included), the message and its chip, and that a guest's page never gets the
 * send. Fictional names throughout.
 */
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  answeredComments, askState, commentsLive, commentsMessage, commentsTrackKey, parseCommentsTrack,
  presenceFor, sameTarget, targetBusyOf, waitingComments, type CommentsTrack, type TrackPresence,
} from '../../dashboard/src/components/whiteboard/commentsAskLogic.js';
import type { BoardComment } from '../../dashboard/src/components/whiteboard/commentsLogic.js';
import { WORK_GRACE_MS, WORK_MAX_MS } from '../../dashboard/src/lib/superPageBridge.js';
import { splitCommentsTag } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (f: string) => readFileSync(join(ROOT, f), 'utf-8');

type By = 'owner' | 'agent' | 'guest';
function c(id: string, opts: { by?: By; replies?: By[]; resolved?: boolean } = {}): BoardComment {
  return {
    id, at: '2026-11-29T10:00:00Z', text: `soru ${id}`, by: opts.by ?? 'owner',
    replies: (opts.replies ?? []).map((by, i) => ({ id: `${id}r${i}`, at: '2026-11-29T10:01:00Z', text: 'cevap', by })),
    ...(opts.resolved ? { resolvedAt: '2026-11-29T11:00:00Z' } : {}),
  } as unknown as BoardComment;
}

const SUPER = { kind: 'super' } as const;
const DOC = { kind: 'member', slug: 'doc', name: 'Doc' } as const;
const T0 = 1_000_000_000;

function track(over: Partial<CommentsTrack> = {}): CommentsTrack {
  return { target: SUPER, ids: ['caaaaaa1', 'caaaaaa2'], ref: 'r1', sentAt: T0, turnSince: null, ...over };
}
function pres(over: Partial<TrackPresence> = {}): TrackPresence {
  return { connected: true, connectedSince: T0 - 60_000, busy: false, children: [], ...over };
}

describe('C1: waiting and answered comments', () => {
  const list = [
    c('caaaaaa1'), // owner, no reply: waits
    c('caaaaaa2', { replies: ['agent'] }), // answered
    c('caaaaaa3', { replies: ['agent', 'owner'] }), // owner wrote again: waits again
    c('caaaaaa4', { resolved: true }), // closed: neither
    c('caaaaaa5', { by: 'guest' }), // a guest's: waits too
  ];
  it('splits open comments by whose word is last', () => {
    expect(waitingComments(list).map((x) => x.id)).toEqual(['caaaaaa1', 'caaaaaa3', 'caaaaaa5']);
    expect(answeredComments(list).map((x) => x.id)).toEqual(['caaaaaa2']);
  });
});

describe('C2.1: commentsLive (the comments track)', () => {
  const waiting = ['caaaaaa1', 'caaaaaa2'];
  it('no track is not working', () => {
    expect(commentsLive(null, waiting, pres(), T0 + 30_000)).toBe(false);
  });
  it('a chat connected for less than 8 s reads working even while idle', () => {
    expect(commentsLive(track(), waiting, pres({ connectedSince: T0 + 25_000 }), T0 + 30_000)).toBe(true);
    expect(commentsLive(track(), waiting, pres({ connectedSince: T0 + 30_000 - WORK_GRACE_MS + 1 }), T0 + 30_000)).toBe(true);
  });
  it('no presence keeps it working (a reload before the Super speaks)', () => {
    expect(commentsLive(track(), waiting, null, T0 + 30_000)).toBe(true);
  });
  it('a member not connected (dormant after a reload) keeps it working', () => {
    expect(commentsLive(track({ target: DOC }), waiting, pres({ connected: false, connectedSince: null }), T0 + 30_000)).toBe(true);
  });
  it('a connected-but-unstamped presence never ends it early', () => {
    expect(commentsLive(track(), waiting, pres({ connectedSince: undefined }), T0 + 30_000)).toBe(true);
  });
  it('a fresh send stays working inside the grace', () => {
    expect(commentsLive(track(), waiting, pres(), T0 + WORK_GRACE_MS - 1)).toBe(true);
  });
  it('busy, or a live child of this message, keeps it working', () => {
    expect(commentsLive(track(), waiting, pres({ busy: true }), T0 + 30_000)).toBe(true);
    expect(commentsLive(track(), waiting, pres({ children: [{ origin: 'r1', live: true }] }), T0 + 30_000)).toBe(true);
  });
  it('ends early when the target plainly finished: connected long, idle, no child of it', () => {
    expect(commentsLive(track(), waiting, pres(), T0 + 30_000)).toBe(false);
    // A live child of ANOTHER message, or a finished one of this, does not hold it.
    expect(commentsLive(track(), waiting, pres({ children: [{ origin: 'other', live: true }, { origin: 'r1', live: false }] }), T0 + 30_000)).toBe(false);
  });
  it('ends when every comment it carried is answered or closed', () => {
    expect(commentsLive(track(), ['cbbbbbb9'], pres({ busy: true }), T0 + 30_000)).toBe(false);
    expect(commentsLive(track(), new Set(['caaaaaa2']), pres({ busy: true }), T0 + 30_000)).toBe(true);
  });
  it('ends past WORK_MAX, and a send from the future is not one', () => {
    expect(commentsLive(track(), waiting, pres({ busy: true }), T0 + WORK_MAX_MS)).toBe(false);
    expect(commentsLive(track(), waiting, pres({ busy: true }), T0 - 1)).toBe(false);
  });
});

describe('C2: askState, in order', () => {
  const waiting = [c('caaaaaa1'), c('caaaaaa2')];
  const base = { waiting, answered: 0, target: SUPER, commentsTrack: null, trackPresence: null, targetBusy: false, refusal: null, now: T0 + 30_000 } as const;
  it('working wins, with how many of its comments still wait', () => {
    const s = askState({ ...base, commentsTrack: track({ target: DOC, ids: ['caaaaaa1', 'cbbbbbb9'] }), trackPresence: pres({ busy: true }), refusal: { reason: 'closed', target: SUPER } });
    expect(s).toEqual({ kind: 'working', target: DOC, left: 1 });
  });
  it('a refusal for this target shows; one for another target does not', () => {
    expect(askState({ ...base, refusal: { reason: 'closed', target: SUPER } })).toEqual({ kind: 'refused', reason: 'closed', target: SUPER });
    expect(askState({ ...base, refusal: { reason: 'closed', target: DOC } }).kind).toBe('ready');
  });
  it('nothing waiting: all answered (with N) or none', () => {
    expect(askState({ ...base, waiting: [], answered: 3 })).toEqual({ kind: 'all-answered', n: 3 });
    expect(askState({ ...base, waiting: [] })).toEqual({ kind: 'none' });
  });
  it('a busy target is busy, else ready with the waiting count', () => {
    expect(askState({ ...base, targetBusy: true })).toEqual({ kind: 'busy', target: SUPER });
    expect(askState({ ...base, target: DOC })).toEqual({ kind: 'ready', n: 2, target: DOC });
  });
  it('a finished track falls through to the next state', () => {
    expect(askState({ ...base, commentsTrack: track(), trackPresence: pres() }).kind).toBe('ready');
  });
});

describe('targets', () => {
  it('sameTarget compares kind and member slug', () => {
    expect(sameTarget(SUPER, { kind: 'super' })).toBe(true);
    expect(sameTarget(DOC, { kind: 'member', slug: 'doc', name: 'Other name' })).toBe(true);
    expect(sameTarget(DOC, { kind: 'member', slug: 'atlas', name: 'Atlas' })).toBe(false);
    expect(sameTarget(DOC, SUPER)).toBe(false);
    expect(sameTarget(null, SUPER)).toBe(false);
  });
  it('targetBusyOf reads presence or the box own track', () => {
    const p = { busy: false, members: { doc: { busy: true } } };
    expect(targetBusyOf(SUPER, p, { super: false, members: [] })).toBe(false);
    expect(targetBusyOf(SUPER, { busy: true }, { super: false, members: [] })).toBe(true);
    expect(targetBusyOf(SUPER, null, { super: true, members: [] })).toBe(true);
    expect(targetBusyOf(DOC, p, { super: false, members: [] })).toBe(true);
    expect(targetBusyOf({ kind: 'member', slug: 'atlas', name: 'Atlas' }, p, { super: false, members: ['atlas'] })).toBe(true);
    expect(targetBusyOf({ kind: 'member', slug: 'atlas', name: 'Atlas' }, p, { super: false, members: [] })).toBe(false);
  });
  it('presenceFor picks main or the member entry', () => {
    const doc = pres({ busy: true });
    const main = { ...pres(), members: { doc } };
    expect(presenceFor(SUPER, main)).toBe(main);
    expect(presenceFor(DOC, main)).toBe(doc);
    expect(presenceFor({ kind: 'member', slug: 'atlas', name: 'Atlas' }, main)).toBeNull();
    expect(presenceFor(SUPER, null)).toBeNull();
  });
});

describe('C3: the message and its kept track', () => {
  it('carries only valid ids on a valid slug, as the tag the chip reads', () => {
    const m = commentsMessage('tilki-takvim', ['caaaaaa1', 'bad id', 'caaaaaa2'])!;
    expect(m).toContain('[Board comments board=tilki-takvim ids=caaaaaa1,caaaaaa2 · read: dreamcontext whiteboard comments list tilki-takvim --ids caaaaaa1,caaaaaa2]');
    expect(m).not.toContain('bad id');
    expect(commentsMessage('Bad Slug', ['caaaaaa1'])).toBeNull();
    expect(commentsMessage('ok', ['nope'])).toBeNull();
  });
  it('the chip parser takes the tag out and keeps the words; a broken tag stays text', () => {
    const m = commentsMessage('tilki-takvim', ['caaaaaa1', 'caaaaaa2'])!;
    expect(splitCommentsTag(m)).toEqual({ text: 'Answer these board comments, each under its own thread.', board: 'tilki-takvim', ids: ['caaaaaa1', 'caaaaaa2'] });
    expect(splitCommentsTag('[Board comments board=x ids=nope · read: y]')).toBeNull();
    expect(splitCommentsTag('plain words')).toBeNull();
  });
  it('parseCommentsTrack keeps a good track and drops anything else', () => {
    const good = track({ target: DOC });
    expect(parseCommentsTrack(JSON.stringify(good))).toEqual(good);
    expect(parseCommentsTrack(JSON.stringify(track()))).toEqual(track());
    expect(parseCommentsTrack(null)).toBeNull();
    expect(parseCommentsTrack('{not json')).toBeNull();
    expect(parseCommentsTrack(JSON.stringify({ ...good, ids: [] }))).toBeNull();
    expect(parseCommentsTrack(JSON.stringify({ ...good, ids: ['x'] }))).toBeNull();
    expect(parseCommentsTrack(JSON.stringify({ ...good, sentAt: 'now' }))).toBeNull();
    expect(parseCommentsTrack(JSON.stringify({ ...good, target: { kind: 'member', slug: '../x' } }))).toBeNull();
    expect(parseCommentsTrack(JSON.stringify({ ...good, target: { kind: 'quick' } }))).toBeNull();
  });
  it('the key is per board', () => {
    expect(commentsTrackKey('a')).not.toBe(commentsTrackKey('b'));
  });
});

describe('the bar judges a track with a clock never older than its send', () => {
  it('a track sent after the last tick is not "from the future" when the clock is read on render', () => {
    // The bug this pins: a clock frozen at mount read every fresh send as age < 0 and dropped it.
    const sentAt = T0 + 50_000;
    const stale = T0;
    expect(commentsLive(track({ sentAt }), ['caaaaaa1'], pres(), stale)).toBe(false);
    expect(commentsLive(track({ sentAt }), ['caaaaaa1'], pres(), sentAt + 1)).toBe(true);
    const src = read('dashboard/src/components/whiteboard/BoardComments.tsx');
    expect(src).not.toMatch(/useState\(\(\) => Date\.now\(\)\)/);
    expect(src).toMatch(/const now = Date\.now\(\);/);
  });
});

describe('G2: a guest never gets the send', () => {
  it('only the owner panel passes agentAsk; the guest pages never import the send logic', () => {
    for (const f of ['dashboard/src/share/ShareViewer.tsx', 'dashboard/src/share/GuestComments.tsx']) {
      const src = read(f);
      expect(src).not.toMatch(/agentAsk/);
      expect(src).not.toMatch(/commentsAskLogic|superPageBridge/);
    }
    for (const f of ['dashboard/src/components/whiteboard/CommentsLayer.tsx', 'dashboard/src/components/whiteboard/commentsLogic.ts']) {
      expect(read(f)).not.toMatch(/commentsAskLogic|superPageBridge/);
    }
    expect(read('dashboard/src/components/whiteboard/BoardComments.tsx')).toMatch(/agentAsk=\{agent \?/);
  });
});
