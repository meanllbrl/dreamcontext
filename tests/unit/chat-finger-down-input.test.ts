// A finger on the chat list is his input for as long as it is down (owner 2026-12-14 iPhone:
// "Sadece en alttayken ve durmuş pozisyondayken" yukarı kaymıyor). The follow, the pull-back undo,
// the keyboard edge-keep and the settle all ask "is he touching?" through ONE reader, `inputAt()`;
// a guard that reads the bare activity time again lets the follow write under a still finger.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shouldWrite, INPUT_QUIET_MS } from '../../dashboard/src/components/sleepy/super/superScroll';

const SRC = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/ChatPane.tsx'), 'utf-8');

describe('chat list: a finger that is down owns the scroller', () => {
  it('touchstart counts the finger by id; touchend and touchcancel lift it, even from a row that left the list', () => {
    expect(SRC).toMatch(/onTouchStart=\{\(e\) => \{ fingersDown\(e\);/);
    expect(SRC).toMatch(/onTouchEnd=\{fingersUp\}/);
    expect(SRC).toMatch(/onTouchCancel=\{fingersUp\}/);
    // Counted by touch id, so a second finger elsewhere neither holds nor ends it.
    expect(SRC).toMatch(/for \(const t of Array\.from\(e\.changedTouches\)\) f\.ids\.delete\(t\.identifier\);/);
    // A detached row still hears its touch's end; a lost end goes stale and never freezes the follow.
    expect(SRC).toMatch(/if \(!\(target as Node\)\.isConnected\) fingersUp\(ev as TouchEvent\);/);
    expect(SRC).toMatch(/f\.ids\.size > 0 && performance\.now\(\) - f\.at < FINGER_STALE_MS/);
  });

  it('a tap leaves the activity time alone (its keyboard close keeps the bottom edge); only a drag marks it', () => {
    expect(SRC).toMatch(/if \(f\.moved\) markActivity\(\);\n\s+f\.moved = false;/);
    const down = SRC.slice(SRC.indexOf('const fingersDown = '), SRC.indexOf('/** Pending settled-reveal timer'));
    expect(down).not.toMatch(/^\s+markActivity\(\);$/m);
    expect(SRC).toMatch(/fingersRef\.current\.moved = true;\n\s+markActivity\(\);/);
  });

  it('a view that still follows catches up with what arrived while he touched, once the quiet ends', () => {
    expect(SRC).toMatch(/if \(stickRef\.current && !fingerDownRef\.current\) scrollToBottom\(\); \}, INPUT_QUIET_MS \+ 20\);/);
  });

  it('every write guard reads inputAt(), never the bare activity time', () => {
    // Allowed bare reads: the write in markActivity, inputAt itself, the unread divider's "touched since open".
    const bare = SRC.split('\n').filter((l) => l.includes('lastActivityAtRef.current') && !l.includes('const inputAt') && !l.includes('lastActivityAtRef.current = performance.now()') && !l.includes('openedAtRef.current'));
    expect(bare).toEqual([]);
    expect(SRC).toContain('const inputAt = () => (fingerDownRef.current ? performance.now() : lastActivityAtRef.current);');
  });

  it('a still finger (inputAt = now) stops the follow writing; after the quiet window it may write again', () => {
    const now = 10_000;
    expect(shouldWrite(0, 400, now, now)).toBe(false);
    expect(shouldWrite(0, 400, now - INPUT_QUIET_MS, now)).toBe(true);
  });
});
