// The guest page's copy moves (dashboard/src/share/viewerModel.ts, plan tahta-uyku-kopya D16,
// D17; criteria 5 and 8): a poll that times out is a miss and a real network error is not; a gone
// page with a fallback moves to the copy's door, without one it is today's gone; the copy reads
// its id and token from its own address and goes live only while it holds the token.
import { describe, it, expect } from 'vitest';
import { setShareLangForTests } from '../../dashboard/src/share/words.js';
import {
  copyChip, copyIdOf, copyNote, EDGE_HEALTH_TIMEOUT_MS, fallbackOf, GONE_AFTER_MS, moveTarget, onAlive, onPoll, POLL_MS, POLL_TIMEOUT_MS, shouldMove, tokenOfHash, type ViewerState,
} from '../../dashboard/src/share/viewerModel.js';
import { EDGE_ORIGIN_RE, liveViewerCsp, VIEWER_CSP } from '../../src/lib/shares/edge/contract.js';

const OPEN: ViewerState = { phase: 'open', rev: 'r1', missSince: null };
const FALLBACK = 'https://dreamcontext-share.ornek-hesap.workers.dev/k/abcdefghijklmnopqrstuvwxyz012345';
const CID = '0123456789abcdef0123456789abcdef';
const COPY_BACKED = { timeoutIsMiss: true };

setShareLangForTests('tr');

describe('a sleeping Mac is a miss on a copy-backed page (D17)', () => {
  it('two timed-out polls 5 s apart read as gone; the guest\'s own network error never counts', () => {
    const t1 = onPoll(OPEN, { status: 0, body: null, timedOut: true }, 1_000, COPY_BACKED).state;
    expect(t1).toMatchObject({ phase: 'open', missSince: 1_000 });
    const t2 = onPoll(t1, { status: 0, body: null, timedOut: true }, 1_000 + GONE_AFTER_MS, COPY_BACKED).state;
    expect(t2.phase).toBe('gone');
    const net = onPoll(OPEN, { status: 0, body: null }, 1_000, COPY_BACKED).state;
    expect(net).toEqual(OPEN);
  });

  it('a link without a copy keeps today\'s rule: a timeout is the guest\'s network, nothing', () => {
    let s = OPEN;
    for (let at = 0; at < 60_000; at += POLL_MS + POLL_TIMEOUT_MS) s = onPoll(s, { status: 0, body: null, timedOut: true }, at).state;
    expect(s).toEqual(OPEN);
  });

  it('the copy page itself never turns gone: a failed read keeps its frame; only 401/410 close it', () => {
    let s = OPEN;
    for (let at = 0; at < 60_000; at += 5_000) s = onPoll(s, { status: 503, body: null }, at, { neverGone: true }).state;
    expect(s.phase).toBe('open');
    expect(onPoll(s, { status: 401, body: null }, 61_000, { neverGone: true }).state.phase).toBe('closed');
  });

  it('the bound: a Mac hung right after a good poll moves within 20 s, the edge check included', () => {
    // The hang starts at t=0, right after a good poll: each tick waits POLL_MS, then its rev ask
    // runs out at POLL_TIMEOUT_MS. Gone needs no second rev ask (review r2); only the edge's
    // health (at most EDGE_HEALTH_TIMEOUT_MS) stands between gone and the move.
    let s = OPEN;
    let at = 0;
    while (s.phase !== 'gone' && at < 60_000) {
      at += POLL_MS + POLL_TIMEOUT_MS;
      s = onPoll(s, { status: 0, body: null, timedOut: true }, at, COPY_BACKED).state;
    }
    expect(s.phase).toBe('gone');
    expect(at + EDGE_HEALTH_TIMEOUT_MS).toBeLessThanOrEqual(20_000);
  });

  it('moves only when the edge answers and the Mac still does not (a stalled guest network stays)', () => {
    expect(shouldMove(true, { status: 0, body: null, timedOut: true })).toBe(true);
    expect(shouldMove(true, { status: 530, body: null })).toBe(true);
    expect(shouldMove(false, { status: 0, body: null, timedOut: true })).toBe(false);
    expect(shouldMove(true, { status: 200, body: { rev: 'r2' } })).toBe(false);
  });

  it('the live viewer may ask only the edge\'s own origin, and only on a copy-backed share', () => {
    const csp = liveViewerCsp(FALLBACK);
    expect(csp).toContain("connect-src 'self' https://dreamcontext-share.ornek-hesap.workers.dev;");
    expect(liveViewerCsp(null)).toBe(VIEWER_CSP);
    expect(liveViewerCsp('https://evil.example/k/abc')).toBe(VIEWER_CSP);
    expect(liveViewerCsp('not a url')).toBe(VIEWER_CSP);
    expect(EDGE_ORIGIN_RE.test('https://dreamcontext-share.a.workers.dev.evil.example')).toBe(false);
  });
});

describe('gone moves to the copy only with a fallback (C1-WIRE)', () => {
  it('a gone page with a fallback moves there; without one it stays today\'s gone; open never moves', () => {
    const gone: ViewerState = { phase: 'gone', rev: 'r1', missSince: 0 };
    expect(moveTarget(gone, FALLBACK)).toBe(FALLBACK);
    expect(moveTarget(gone, null)).toBeNull();
    expect(moveTarget(OPEN, FALLBACK)).toBeNull();
    expect(moveTarget({ ...OPEN, phase: 'closed' }, FALLBACK)).toBeNull();
  });

  it('takes only an https door address of the edge, nothing else', () => {
    expect(fallbackOf({ fallback: FALLBACK })).toBe(FALLBACK);
    for (const bad of [null, 42, '', 'http://x.workers.dev/k/abcdefghijklmnopqrstuvwxyz', 'javascript:alert(1)', 'https://x.dev/c/abc/', `${FALLBACK}?x=1`, `${FALLBACK}#t=1`, 'https://x.dev/k/a b']) {
      expect(fallbackOf({ fallback: bad }), String(bad)).toBeNull();
    }
    expect(fallbackOf(null)).toBeNull();
  });
});

describe('the copy page (D16, D17)', () => {
  it('reads its id from /c/<cid>/ and the token from #t= only', () => {
    expect(copyIdOf(`/c/${CID}/`)).toBe(CID);
    expect(copyIdOf('/')).toBeNull();
    expect(copyIdOf(`/c/${CID}`)).toBeNull();
    expect(copyIdOf('/c/NOT-HEX-0123456789abcdef0123456/')).toBeNull();
    expect(tokenOfHash('#t=abcdefghijklmnopqrstuvwxyz0123')).toBe('abcdefghijklmnopqrstuvwxyz0123');
    for (const bad of ['', '#', '#t=', '#t=short', '#t=abc<script>abcdefghijklmnopq', '#x=abcdefghijklmnopqrstuvwxyz0123']) expect(tokenOfHash(bad), bad).toBeNull();
  });

  it('goes live only on {live:true} while it holds the token; 401 closes; anything else stays', () => {
    expect(onAlive({ status: 200, body: { live: true, savedAt: 1 } }, 'tok')).toBe('live');
    expect(onAlive({ status: 200, body: { live: true } }, null)).toBe('stay');
    expect(onAlive({ status: 200, body: { live: false } }, 'tok')).toBe('stay');
    expect(onAlive({ status: 401, body: null }, 'tok')).toBe('closed');
    expect(onAlive({ status: 0, body: null, timedOut: true }, 'tok')).toBe('stay');
    expect(onAlive({ status: 502, body: null }, 'tok')).toBe('stay');
  });

  it('frame 4: the long chip on a desktop, the short one on a phone, and the return line', () => {
    const at = new Date(2026, 10, 27, 14, 32).getTime();
    expect(copyChip(at, false)).toBe('Mac çevrimdışı · son hâl 14:32');
    expect(copyChip(at, true)).toBe('Son hâl 14:32');
    expect(copyChip(undefined, false)).toBe('Mac çevrimdışı · son hâl');
    expect(copyNote(true)).toBe('Mac uyanınca canlıya döner');
    expect(copyNote(false)).toBe('Mac uyanınca linki yeniden aç');
  });
});
