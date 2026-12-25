/**
 * The phone's hold-to-record and send (plan pwa-liquid-glass D16, C5, C7):
 *  - the gesture: slide left cancels, slide up locks, a tap locks, letting go of a hold pauses;
 *    nothing is sent except by the arrow (the wide card, owner 2026-12-05);
 *  - the recorder panel's three faces, the preview's waveform and the pause in the hook;
 *  - the composer wires it: release ends the take (the Mac transcribes, the message goes with its
 *    take ref), cancel drops it, a locked take waits for Send; the audio is stored with the chat id
 *    and the message's text; the mic says why it is off while the Mac is away;
 *  - the own bubble finds its audio again by ref, else by chat and exact text (a history-seeded
 *    item after a reload carries no ref), and shows text when there is none.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { recGesture, recRelease, recClock, REC_CANCEL_PX, REC_LOCK_PX, REC_TAP_MS } = await import('../../dashboard/src/components/phone/recGesture.js');
const { PhoneRecorder } = await import('../../dashboard/src/components/phone/PhoneRecorder.js');
const { tapePeaks } = await import('../../dashboard/src/lib/voice/useVoiceCapture.js');
const { pickByChat } = await import('../../dashboard/src/components/phone/phoneVoiceStore.js');
const { PhoneVoiceBubble, PhoneBubbleMeta } = await import('../../dashboard/src/components/phone/PhoneVoiceBubble.js');

const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
const transcript = readFileSync('dashboard/src/components/sleepy/chat/TranscriptItem.tsx', 'utf8');
const session = readFileSync('dashboard/src/components/sleepy/chatSession.ts', 'utf8');
const capture = readFileSync('dashboard/src/lib/voice/useVoiceCapture.ts', 'utf8');
const css = readFileSync('dashboard/src/components/phone/phoneChat.css', 'utf8');

describe('the hold-to-record gesture', () => {
  it('slide left past the line cancels, slide up past the line locks, else it keeps recording', () => {
    expect(recGesture(-(REC_CANCEL_PX + 1), 0)).toBe('cancel');
    expect(recGesture(0, -(REC_LOCK_PX + 1))).toBe('lock');
    expect(recGesture(-REC_CANCEL_PX, -REC_LOCK_PX)).toBe('hold');
    expect(recGesture(40, 30)).toBe('hold');
    // A finger that went both ways meant to drop it.
    expect(recGesture(-200, -200)).toBe('cancel');
  });
  it('letting go: a tap locks (hands free), a hold ends the take and it goes (owner 2026-12-12), a locked take waits', () => {
    expect(recRelease(false, 120)).toBe('lock');
    expect(recRelease(false, REC_TAP_MS - 1)).toBe('lock');
    expect(recRelease(false, REC_TAP_MS)).toBe('send');
    expect(recRelease(false, 4000)).toBe('send');
    expect(recRelease(true, 50)).toBe('wait');
    expect(recRelease(true, 4000)).toBe('wait');
  });
  it('the clock reads m:ss', () => {
    expect(recClock(0)).toBe('0:00');
    expect(recClock(7.9)).toBe('0:07');
    expect(recClock(115)).toBe('1:55');
  });
});

describe('the recorder panel (the wide card, owner 2026-12-05)', () => {
  const base = { elapsed: 7, maxS: 115, subscribeLevel: () => () => {}, preview: null, onDelete: () => {}, onPause: () => {}, onResume: () => {}, onSend: () => {} };
  const html = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(PhoneRecorder as never, { ...base, ...props } as never));
  it('holding: clock, live meter, the lock rail and slide-to-cancel; no send yet', () => {
    const h = html({ face: 'holding' });
    expect(h).toContain('data-face="holding"');
    expect(h).toContain('0:07');
    expect(h).toContain('pg-rec-lock');
    expect(h).toContain('phone.chat.slideCancel');
    expect(h).not.toContain('pg-rec-send');
  });
  it('locked: Delete, Pause and Send', () => {
    const h = html({ face: 'locked' });
    expect(h).toContain('data-testid="pg-rec-cancel"');
    expect(h).toContain('data-testid="pg-rec-pause"');
    expect(h).toContain('data-testid="pg-rec-send"');
    expect(h).not.toContain('pg-rec-lock');
  });
  it('paused: the preview plays the tape over its real waveform, Record more, Delete, Send', () => {
    const preview = { blob: new Blob([new Uint8Array(4)]), ms: 12000, peaks: [0.2, 1, 0.5] };
    const h = html({ face: 'paused', preview, elapsed: 12 });
    expect(h).toContain('data-testid="pg-rec-play"');
    expect(h).toContain('data-testid="pg-rec-more"');
    expect(h).toContain('0:00 / 0:12');
    expect((h.match(/<i style="height:/g) ?? []).length).toBe(3);
  });
  it('the clock warns ten seconds before the cap; at the cap Record more gives way to the reason', () => {
    expect(html({ face: 'locked', elapsed: 105 })).toContain('data-warn=""');
    expect(html({ face: 'locked', elapsed: 104 })).not.toContain('data-warn=""');
    const capped = html({ face: 'paused', elapsed: 115 });
    expect(capped).toContain('data-testid="pg-rec-cap"');
    expect(capped).not.toContain('pg-rec-more');
  });
  it('text in the recorder and the Stop pill uses the ink tokens (4.5:1 in light), never the swatch', () => {
    expect(css).toMatch(/\.pg-rec-time\[data-warn\] \{ color: var\(--color-warning-ink\); \}/);
    expect(css).toMatch(/\.chat-cmp-send\.is-stop \{[^}]*color: var\(--color-error-ink\);/);
    expect(css).toMatch(/\.chat-cmp-mic \{ touch-action: none; \}/);
  });
});

describe('the take can pause and be heard before it goes', () => {
  it('the take starts with a haptic (owner 2026-12-12: "ses kaydı almaya başladığında haptic feedback yok")', () => {
    expect(composer).toMatch(/haptic\('medium'\);\s*voice\.start\(\{ hotkey \}\);/);
  });
  it('the tape\'s waveform: one bar per slice, its RMS against full scale, clamped', () => {
    const loud = new Float32Array(100).fill(0.5);
    const quiet = new Float32Array(100).fill(0.014);
    const peaks = tapePeaks([loud, quiet], 2);
    expect(peaks).toHaveLength(2);
    expect(peaks[0]).toBe(1);
    expect(peaks[1]).toBeCloseTo(0.1, 5);
    expect(tapePeaks([], 4)).toEqual([]);
  });
  it('the hook pauses (no frames, no clock), resumes onto the same tape, and the phone holds a take at its cap', () => {
    expect(capture).toMatch(/const pause = useCallback\(\(\) => \{\s*if \(nativeTakeRef\.current\) \{ pauseNative\(\); return; \}\s*if \(phaseRef\.current !== 'recording' \|\| pausedAtRef\.current\) return;\s*capturingRef\.current = false;/);
    expect(capture).toMatch(/if \(atMaxRef\.current === 'pause'\) pauseRef\.current\(\);/);
    expect(composer).toMatch(/atMax: glass \? 'pause' as const : 'stop' as const/);
  });
  it('the composer: a hold let go ends the take (no preview step), one still opening ends once it starts; Stop is a labelled pill on the phone', () => {
    expect(composer).toMatch(/if \(voice\.state === 'recording'\) \{ haptic\('medium'\); setGlassRec\(null\); endTake\(\); \}\s*else \{ setGlassRec\(\{ \.\.\.r, locked: true \}\); endPendingRef\.current = true; \}/);
    expect(composer).toMatch(/if \(endPendingRef\.current\) \{ endPendingRef\.current = false; setGlassRec\(null\); endTake\(\); \}/);
    expect(composer).toMatch(/\{glass && <span className="pg-stop-label">\{t\('phone\.chat\.stop'\)\}<\/span>\}/);
  });
});

describe('the composer wiring', () => {
  it('the mic at glass captures the pointer and uses the gesture; the Mac has its own, with the same gesture', () => {
    expect(composer).toMatch(/onPointerDown=\{glass \? glassMicDown : macRec \? macMicDown : \(\) => \{ startTake\(\); \}\}/);
    expect(composer).toMatch(/onPointerUp=\{glass \? glassMicUp : macRec \? macMicUp : endTake\}/);
    expect(composer).toMatch(/setPointerCapture\(e\.pointerId\)/);
    expect(composer).toMatch(/const move = recGesture\(e\.clientX - r\.x, e\.clientY - r\.y\);/);
    expect(composer).toMatch(/if \(move === 'cancel'\) \{ haptic\('medium'\); setGlassRec\(null\); voice\.cancel\(\); return; \}/);
  });
  it('locked: Cancel drops the take, Send ends it (the Mac turns it into the message)', () => {
    expect(composer).toMatch(/const glassCancel = useCallback\(\(\) => \{ endPendingRef\.current = false; setGlassRec\(null\); voice\.cancel\(\); \}/);
    expect(composer).toMatch(/const glassLockedSend = useCallback\(\(\) => \{ setGlassRec\(null\); endTake\(\); \}/);
  });
  it('the take goes with its ref, and its audio is stored with the chat id and the sent text', () => {
    expect(composer).toMatch(/session\.armVoiceTake\?\.\(message, take\.ref\)/);
    expect(composer).toMatch(/putTake\(take\.ref, \{ blob: a\.blob, ms: a\.ms, conversationId: session\.claudeId, text: message\.trim\(\) \}\)/);
    expect(session).toMatch(/voiceTake\?: \{ ref: string \}/);
  });
  it('while the Mac is away the mic says why instead of failing silently', () => {
    expect(composer).toMatch(/voiceEnabled && glass && !connected && linkLost && \(\s*<span className="chat-cmp-voice-note pg-mic-off"/);
  });
  it('the own bubble draws the voice bubble only when audio is found, its text otherwise', () => {
    expect(transcript).toMatch(/PhoneVoiceBubble/);
    expect(transcript).toMatch(/useTakeAudio\(/);
  });
});

describe('finding the audio again', () => {
  const blob = new Blob([new Uint8Array(10)], { type: 'audio/webm' });
  const take = (ref: string, conversationId: string, text: string, at: number) => ({ ref, blob, ms: 2000, at, conversationId, text });
  it('after a reload a history item (no ref) finds its take by chat and exact text, never another chat\'s', () => {
    const all = [take('a', 'c1', 'merhaba', 1000), take('b', 'c2', 'merhaba', 1000)];
    expect(pickByChat(all, 'c1', 'merhaba')?.ref).toBe('a');
    expect(pickByChat(all, 'c3', 'merhaba')).toBeNull();
    expect(pickByChat(all, 'c1', 'merhaba!')).toBeNull();
  });
  it('the bubble: play, waveform, length and the time with the sent tick', () => {
    const html = renderToStaticMarkup(createElement(PhoneVoiceBubble as never, { take: take('r1', 'c1', 'hi', 1), ts: new Date(2026, 11, 4, 9, 5).getTime() } as never));
    expect(html).toContain('data-testid="pg-voice-bubble"');
    expect(html).toContain('aria-label="phone.chat.play"');
    expect(html).toContain('class="pg-voice-len">0:02<');
    expect(html).toContain('09:05');
    expect(renderToStaticMarkup(createElement(PhoneBubbleMeta as never, { ts: 0 } as never))).toBe('');
  });
});
