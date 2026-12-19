// Owner 2026-12-12: a Super's question at 16:22 reached neither the phone app nor iOS while the
// app was open. The server knows the app is in front only from its beat (`inapp=1` on a change
// ask, src/lib/handsfree/mac/phone-front.ts), and the phone's request log showed those asks
// stopped while the app was on screen. The beat now has an owner of its own: it asks whenever
// no ask carried it for 7 s while the page is really on screen, and at once on return.
import { afterEach, describe, expect, it } from 'vitest';
import {
  FRONT_BEAT_STALE_MS, FRONT_BEAT_TICK_MS, _resetInAppForTests, inAppQuery, onInApp, startFrontBeat, type InAppEvent,
} from '../../dashboard/src/components/handsfree/phone/inAppNotices.js';

function rig(o: { visible?: boolean } = {}) {
  let now = 100_000;
  let visible = o.visible ?? true;
  const asked: string[] = [];
  let tick: () => void = () => {};
  let shown: () => void = () => {};
  let answer: unknown = {};
  const front = startFrontBeat({
    visible: () => visible,
    now: () => now,
    ask: (q) => { asked.push(q); return Promise.resolve(answer); },
    every: (fn, ms) => { expect(ms).toBe(FRONT_BEAT_TICK_MS); tick = fn; },
    onShown: (fn) => { shown = fn; },
  });
  return {
    asked, front,
    at: (ms: number) => { now += ms; },
    tick: () => tick(),
    shown: () => shown(),
    setVisible: (v: boolean) => { visible = v; },
    answer: (a: unknown) => { answer = a; },
    nowMs: () => now,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => _resetInAppForTests());

describe('the phone app\'s own front beat (owner 2026-12-12)', () => {
  it('asks itself when the change hub has not carried the beat for 7 s', async () => {
    const off = onInApp(() => {});
    const r = rig();
    r.tick();
    expect(r.asked).toEqual(['inapp=1']);
    await flush();
    r.at(FRONT_BEAT_TICK_MS);
    r.tick();
    expect(r.asked).toHaveLength(1);
    r.at(FRONT_BEAT_STALE_MS);
    r.tick();
    expect(r.asked).toHaveLength(2);
    off();
  });

  it('stays quiet while the hub\'s asks carry the beat (no second request)', async () => {
    const off = onInApp(() => {});
    const r = rig();
    for (let i = 0; i < 6; i += 1) {
      inAppQuery(r.nowMs()); // the hub's ask
      r.at(FRONT_BEAT_TICK_MS);
      r.tick();
    }
    expect(r.asked).toEqual([]);
    off();
  });

  it('never asks from a hidden page, nor with no banner mounted to draw what comes back', () => {
    const r = rig({ visible: false });
    r.tick();
    expect(r.asked).toEqual([]);
    r.setVisible(true);
    r.tick();
    expect(r.asked).toEqual([]); // no listener: the notices stay iOS notifications
  });

  it('asks at once when the page comes back, and hands the waiting notice to the banner', async () => {
    const seen: InAppEvent[] = [];
    const off = onInApp((e) => { seen.push(...e); });
    const r = rig();
    inAppQuery(r.nowMs());
    r.answer({ inapp: [{ kind: 'question', vault: 'dreamcontext', conversationId: 's1', title: 'Super Agent asks · dreamcontext', body: 'Bu bildirim sana ulaştı mı?', url: '/?vault=dreamcontext', id: 7, at: 1 }] });
    r.shown();
    expect(r.asked).toEqual(['inapp=1']);
    await flush();
    expect(seen.map((e) => e.id)).toEqual([7]);
    // The next ask acks what was drawn, so the server stops handing it out.
    r.shown();
    expect(r.asked[1]).toBe('inapp=1&ack=7');
    off();
  });
});
