// The guest page's copy moves (dashboard/src/share/viewerModel.ts, plan tahta-uyku-kopya D16,
// D17; criteria 5 and 8): a poll that times out is a miss and a real network error is not; a gone
// page with a fallback moves to the copy's door, without one it is today's gone; the copy reads
// its id and token from its own address and goes live only while it holds the token.
import { describe, it, expect } from 'vitest';
import {
  copyChip, copyIdOf, copyNote, fallbackOf, GONE_AFTER_MS, moveTarget, onAlive, onPoll, POLL_MS, POLL_TIMEOUT_MS, tokenOfHash, type ViewerState,
} from '../../dashboard/src/share/viewerModel.js';

const OPEN: ViewerState = { phase: 'open', rev: 'r1', missSince: null };
const FALLBACK = 'https://dreamcontext-share.mehmet.workers.dev/k/abcdefghijklmnopqrstuvwxyz012345';
const CID = '0123456789abcdef0123456789abcdef';

describe('a sleeping Mac is a miss (D17)', () => {
  it('two timed-out polls 5 s apart read as gone; the guest\'s own network error never counts', () => {
    const t1 = onPoll(OPEN, { status: 0, body: null, timedOut: true }, 1_000).state;
    expect(t1).toMatchObject({ phase: 'open', missSince: 1_000 });
    const t2 = onPoll(t1, { status: 0, body: null, timedOut: true }, 1_000 + GONE_AFTER_MS).state;
    expect(t2.phase).toBe('gone');
    const net = onPoll(OPEN, { status: 0, body: null }, 1_000).state;
    expect(net).toEqual(OPEN);
  });

  it('the bound: the listener gone at t=0 is gone within 20 s (3 s poll, 5 s abort)', () => {
    let s = OPEN;
    let at = 0;
    while (s.phase !== 'gone' && at < 60_000) {
      at += POLL_MS + POLL_TIMEOUT_MS;
      s = onPoll(s, { status: 0, body: null, timedOut: true }, at).state;
    }
    expect(s.phase).toBe('gone');
    expect(at).toBeLessThanOrEqual(20_000);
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
