/**
 * The phone's stuck recorder (owner 2026-12-13: "uygulamayı kapatıp tekrar açmadan hiçbir şekilde
 * ses kaydını durduramıyorum"). One root: the recorder's end hung on ONE event that is not
 * guaranteed to arrive, with no other way out. Each stuck path found gets its regression here:
 *
 *  1. the hold's release never reaching the mic (the mic disabled by a connection blip mid-hold,
 *     its pointer capture dropped): the holding face, which has no button, stayed up for good;
 *  2. `getUserMedia` never settling: the take sat in `opening`, every later press refused;
 *  3. a Stop whose tape close throws: the recorder stayed `recording`;
 *  4. the chat left mid-take: what had not gone yet (all of a take under 4 s) never reached the
 *     Mac, and the take stayed claimed by the page, so its chat never offered it again.
 *
 * The pure rules are tested directly; the wiring is checked against the source (root vitest runs
 * under plain Node). The painted proof is scripts/verify/phone-rec-unstuck.mjs.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  pressWhileOpening, openingVerdict, OPEN_RETRY_MS, OPEN_STALL_MS, OPEN_GIVE_UP_MS, OPEN_PROMPT_GIVE_UP_MS,
} from '../../dashboard/src/lib/voice/useVoiceCapture.js';
import { PHONE_LOG_REASONS } from '../../dashboard/src/lib/phoneConnLog.js';
import { LiveTakeUpload, LIVE_TAKE_RELEASED, pendingLiveTakeFor } from '../../dashboard/src/lib/voice/liveTake.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const code = (p: string) => readFileSync(join(ROOT, p), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
const capture = code('dashboard/src/lib/voice/useVoiceCapture.ts');
const composer = code('dashboard/src/components/sleepy/chat/Composer.tsx');
const recorder = code('dashboard/src/components/phone/PhoneRecorder.tsx');

describe('a take that never finishes opening (path 2)', () => {
  it('a second press right away is still refused (the busy guard), a press after a beat starts afresh', () => {
    expect(pressWhileOpening(0)).toBe('refuse');
    expect(pressWhileOpening(OPEN_RETRY_MS - 1)).toBe('refuse');
    expect(pressWhileOpening(OPEN_RETRY_MS)).toBe('restart');
    expect(pressWhileOpening(60_000)).toBe('restart');
  });

  it('waits on the OS sheet, gives up on a device that will not open', () => {
    expect(openingVerdict('prompt', OPEN_STALL_MS)).toBe('wait');
    expect(openingVerdict('prompt', OPEN_PROMPT_GIVE_UP_MS - 1)).toBe('wait');
    // iOS reads `prompt` under its default "Ask" even with no sheet shown: never waited on forever.
    expect(openingVerdict('prompt', OPEN_PROMPT_GIVE_UP_MS)).toBe('give-up');
    expect(openingVerdict('granted', OPEN_STALL_MS)).toBe('give-up');
    expect(openingVerdict('denied', OPEN_STALL_MS)).toBe('give-up');
    expect(openingVerdict('unknown', OPEN_STALL_MS)).toBe('wait');
    expect(openingVerdict('unknown', OPEN_GIVE_UP_MS)).toBe('give-up');
    expect(OPEN_STALL_MS).toBeLessThan(OPEN_GIVE_UP_MS);
    expect(OPEN_GIVE_UP_MS).toBeLessThan(OPEN_PROMPT_GIVE_UP_MS);
  });

  it('start() restarts a stalled opening instead of returning for good', () => {
    const start = capture.slice(capture.indexOf('const start = useCallback'), capture.indexOf('const stop = useCallback'));
    expect(start).toMatch(/if \(inFlightRef\.current\) \{\s*if \(phaseRef\.current !== 'opening' \|\| nativeTakeRef\.current\s*\|\| pressWhileOpening\(Date\.now\(\) - pressedAtRef\.current\) === 'refuse'\) return;\s*giveUpOpening\(\);\s*\}/);
  });

  it('the opening has a deadline that reads the permission and frees the guard with a message', () => {
    const start = capture.slice(capture.indexOf('const start = useCallback'), capture.indexOf('const stop = useCallback'));
    expect(start).toMatch(/watchOpening\(OPEN_STALL_MS\);/);
    expect(start).toMatch(/openingVerdict\(permission, Date\.now\(\) - pressedAtRef\.current\) === 'wait'/);
    expect(start).toMatch(/giveUpOpening\(\);\s*setState\('error'\);\s*setError\(OPEN_FAILED_MESSAGE\);\s*recordPhoneEvent\('mic', '', \{ reason: 'stalled' \}\);/);
    // Every check is against THIS take: a later take is never given up by an old timer.
    expect(start).toMatch(/if \(takeRef\.current !== take \|\| phaseRef\.current !== 'opening'\) return;/);
    const give = capture.slice(capture.indexOf('const giveUpOpening'), capture.indexOf('const onTranscriptRef'));
    expect(give).toMatch(/takeRef\.current \+= 1;\s*phaseRef\.current = 'idle';\s*teardown\(\);\s*inFlightRef\.current = false;/);
    expect(PHONE_LOG_REASONS).toContain('stalled');
  });
});

describe('a Stop whose tape close throws (path 3)', () => {
  it('the upload is let go only after the phone copy is built, so a throw there still finds it', () => {
    const fin = capture.slice(capture.indexOf('const finishLive = useCallback'), capture.indexOf('const finishTake = useCallback'));
    expect(fin.indexOf('wavBlobOf(localPcmRef.current)')).toBeGreaterThan(0);
    expect(fin.indexOf('liveRef.current = null;')).toBeGreaterThan(fin.indexOf('wavBlobOf(localPcmRef.current)'));
  });

  it('still leaves recording: a streamed take goes on to the Mac, anything else says it failed', () => {
    const stop = capture.slice(capture.indexOf('const stop = useCallback'), capture.indexOf('stopRef.current = stop;'));
    expect(stop).toMatch(/try \{\s*finishTake\(\);\s*\} catch \{/);
    expect(stop).toMatch(/teardown\(\);\s*const u = liveRef\.current;\s*liveRef\.current = null;\s*if \(u\) \{\s*phaseRef\.current = 'uploading';\s*setState\('transcribing'\);\s*void deliverLive\(u\);/);
    expect(stop).toMatch(/phaseRef\.current = 'idle';\s*inFlightRef\.current = false;\s*setState\('error'\);/);
  });
});

describe('the hold whose release never reaches the mic (path 1)', () => {
  it('the mic is never disabled under a running take', () => {
    expect(composer).toMatch(/disabled=\{\(!canCompose && voice\.state !== 'recording'\) \|\| voice\.state === 'transcribing'\}/);
  });

  it('the press remembers its finger', () => {
    expect(composer).toMatch(/setGlassRec\(\{ by: 'pointer', x: e\.clientX, y: e\.clientY, locked: false, at: Date\.now\(\), id: e\.pointerId \}\);/);
  });

  it('while a hold is open the window hears the lift: its finger releases, any other finger opens the hands-free face', () => {
    const fx = composer.slice(composer.indexOf('const glassMicUpRef = useRef(glassMicUp);'), composer.indexOf('const glassCancel = useCallback'));
    expect(fx).toMatch(/const holding = !!glassRec && !glassRec\.locked && glassRec\.by === 'pointer';/);
    expect(fx).toMatch(/if \(e\.pointerId === r\.id\) \{ glassMicUpRef\.current\(\); return; \}\s*setGlassRec\(\{ \.\.\.r, locked: true \}\);/);
    expect(fx).toMatch(/window\.addEventListener\('pointerup', onLift, true\);\s*window\.addEventListener\('pointercancel', onLift, true\);/);
    expect(fx).toMatch(/window\.removeEventListener\('pointerup', onLift, true\);\s*window\.removeEventListener\('pointercancel', onLift, true\);/);
  });

  it('the release is idempotent, so the mic and the window both hearing it ends the take once', () => {
    const up = composer.slice(composer.indexOf('const glassMicUp = useCallback'), composer.indexOf('const glassMicUpRef'));
    expect(up).toMatch(/const r = recRef\.current\.take;\s*if \(!r\) return;\s*const release = recRelease\(r\.locked, Date\.now\(\) - r\.at\);\s*if \(release === 'wait'\) return;/);
    expect(up).toMatch(/setGlassRec\(null\); endTake\(\);/);
  });
});

describe('haptics on the recorder\'s start and stop come from the shared layer', () => {
  it('every recorder button is tagged, the gestures call it', () => {
    // The preview's disc is shared with the Mac's row (recorderParts.tsx).
    expect(readFileSync(join(process.cwd(), 'dashboard/src/components/sleepy/chat/recorderParts.tsx'), 'utf8')).toMatch(/className=\{cls\.play\} data-haptic="light"/);
    for (const cls of ['pg-rec-cancel', 'pg-rec-round', 'pg-rec-more']) {
      expect(recorder).toMatch(new RegExp(`className="${cls}" data-haptic="(light|medium)"`));
    }
    expect(composer).toMatch(/if \(move === 'cancel'\) \{ haptic\('medium'\); setGlassRec\(null\); voice\.cancel\(\); return; \}/);
    expect(composer).toMatch(/if \(voice\.state === 'recording'\) \{ haptic\('medium'\); setGlassRec\(null\); endTake\(\); \}/);
    expect(composer).toMatch(/haptic\('medium'\);\s*voice\.start\(\{ hotkey \}\);/);
  });
});

describe('the chat left mid-take (path 4): nothing recorded is lost', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
  });
  afterEach(() => { delete (globalThis as { localStorage?: unknown }).localStorage; });
  const REF = `vt_${'e'.repeat(32)}`;
  const tick = async (n = 200) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

  it('every piece still reaches the Mac, then the take is let go and its chat offers it', async () => {
    const puts: number[] = [];
    let held = 0;
    const fetchImpl = (async (url: string, init?: { method?: string; body?: Uint8Array }) => {
      if (url.endsWith('/api/agent/voice/take') && init?.method === 'POST') return new Response(JSON.stringify({ ref: REF }), { status: 200 });
      const m = /\/chunk\?at=(\d+)/.exec(url);
      if (m) { puts.push(Number(m[1])); held = Math.max(held, Number(m[1]) + (init?.body?.byteLength ?? 0)); return new Response(JSON.stringify({ bytes: held }), { status: 200 }); }
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    let released = 0;
    const onReleased = () => { released += 1; };
    globalThis.addEventListener?.(LIVE_TAKE_RELEASED, onReleased);
    try {
      const u = new LiveTakeUpload({ vault: 'v', conv: 'chat-1', fetchImpl, sleep: async () => {} });
      // Under one piece's length: the composer cut the tape on its way out and pushed it.
      u.push(new Uint8Array(1000));
      u.leave();
      u.push(new Uint8Array(500)); // nothing is recorded into a left take
      await tick();
      expect(puts).toEqual([0]);
      expect(held).toBe(1000);
      // Let go: its own chat's composer may adopt it now (it was claimed by this page before).
      expect(pendingLiveTakeFor('v', 'chat-1')?.ref).toBe(REF);
      if (globalThis.addEventListener) expect(released).toBe(1);
    } finally {
      globalThis.removeEventListener?.(LIVE_TAKE_RELEASED, onReleased);
    }
  });

  it('a take with nothing on it is simply stopped: no empty take is opened on the Mac', async () => {
    let calls = 0;
    const fetchImpl = (async () => { calls += 1; return new Response('{}', { status: 200 }); }) as unknown as typeof fetch;
    const u = new LiveTakeUpload({ vault: 'v', conv: 'chat-1', fetchImpl, sleep: async () => {} });
    u.leave();
    await tick(20);
    expect(calls).toBe(0);
  });

  it('the composer cuts the tape and hands it to leave() when it unmounts mid-take', () => {
    const fx = capture.slice(capture.indexOf('const recording = liveRef.current;'), capture.indexOf('const sendRecovered'));
    expect(fx).toMatch(/if \(recording\) \{\s*try \{ flushLive\(\); \} catch \{\s*\}\s*liveRef\.current = null;\s*recording\.leave\(\);\s*\}/);
    // The tape is cut at the rate it was recorded at, after teardown dropped the context.
    expect(capture).toMatch(/const rate = audioCtxRef\.current\?\.sampleRate \?\? rateRef\.current;/);
    expect(capture).toMatch(/audioCtxRef\.current = ctx;\s*rateRef\.current = ctx\.sampleRate;/);
    // Released takes are offered by the chat at once.
    expect(capture).toMatch(/window\.addEventListener\(LIVE_TAKE_RELEASED, fn\);/);
  });
});
