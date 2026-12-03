/**
 * The phone's hold-to-record and send (plan pwa-liquid-glass D16, C5, C7):
 *  - the gesture: slide left cancels, slide up locks, letting go sends unless locked;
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

const { recGesture, recRelease, REC_CANCEL_PX, REC_LOCK_PX } = await import('../../dashboard/src/components/phone/recGesture.js');
const { pickByChat } = await import('../../dashboard/src/components/phone/phoneVoiceStore.js');
const { PhoneVoiceBubble, PhoneBubbleMeta } = await import('../../dashboard/src/components/phone/PhoneVoiceBubble.js');

const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
const transcript = readFileSync('dashboard/src/components/sleepy/chat/TranscriptItem.tsx', 'utf8');
const session = readFileSync('dashboard/src/components/sleepy/chatSession.ts', 'utf8');

describe('the hold-to-record gesture', () => {
  it('slide left past the line cancels, slide up past the line locks, else it keeps recording', () => {
    expect(recGesture(-(REC_CANCEL_PX + 1), 0)).toBe('cancel');
    expect(recGesture(0, -(REC_LOCK_PX + 1))).toBe('lock');
    expect(recGesture(-REC_CANCEL_PX, -REC_LOCK_PX)).toBe('hold');
    expect(recGesture(40, 30)).toBe('hold');
    // A finger that went both ways meant to drop it.
    expect(recGesture(-200, -200)).toBe('cancel');
  });
  it('letting go sends an unlocked take and leaves a locked one waiting for Send', () => {
    expect(recRelease(false)).toBe('send');
    expect(recRelease(true)).toBe('wait');
  });
});

describe('the composer wiring', () => {
  it('the mic at glass captures the pointer and uses the gesture; the Mac keeps its own handlers', () => {
    expect(composer).toMatch(/onPointerDown=\{glass \? glassMicDown : startTake\}/);
    expect(composer).toMatch(/onPointerUp=\{glass \? glassMicUp : endTake\}/);
    expect(composer).toMatch(/setPointerCapture\(e\.pointerId\)/);
    expect(composer).toMatch(/const move = recGesture\(e\.clientX - r\.x, e\.clientY - r\.y\);/);
    expect(composer).toMatch(/if \(move === 'cancel'\) \{ setGlassRec\(null\); voice\.cancel\(\); return; \}/);
  });
  it('locked: Cancel drops the take, Send ends it (the Mac turns it into the message)', () => {
    expect(composer).toMatch(/const glassCancel = useCallback\(\(\) => \{ setGlassRec\(null\); voice\.cancel\(\); \}/);
    expect(composer).toMatch(/const glassLockedSend = useCallback\(\(\) => \{ setGlassRec\(null\); endTake\(\); \}/);
  });
  it('the take goes with its ref, and its audio is stored with the chat id and the sent text', () => {
    expect(composer).toMatch(/session\.armVoiceTake\?\.\(message, take\.ref\)/);
    expect(composer).toMatch(/putTake\(take\.ref, \{ blob: a\.blob, ms: a\.ms, conversationId: session\.claudeId, text: message\.trim\(\) \}\)/);
    expect(session).toMatch(/voiceTake\?: \{ ref: string \}/);
  });
  it('while the Mac is away the mic says why instead of failing silently', () => {
    expect(composer).toMatch(/voiceEnabled && glass && !connected && \(\s*<span className="chat-cmp-voice-note pg-mic-off"/);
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
