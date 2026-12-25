// The hands-free phone's hold-to-talk (task the-hands-free-phone-sends-a-voice-message-that-the-
// mac-s-whisper-turns-into-text, AC1, AC3-AC5): the same mic as the desktop's push-to-talk, drawn
// on Mac mode's phone only while the Mac has local dictation, and none of the desktop voice the
// tunnel refuses (read-aloud, warm, prefs, the voice log). Checked against the source (root vitest
// runs under plain Node); the painted phone is scripts/verify/handsfree-phone-voice.mjs.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const code = (p: string) => readFileSync(join(ROOT, p), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
const composer = code('dashboard/src/components/sleepy/chat/Composer.tsx');

describe('the phone composer\'s mic', () => {
  it('is on only on Mac mode\'s phone and only while the Mac reports dictation installed (AC3)', () => {
    const hook = code('dashboard/src/hooks/useAgentCapabilities.ts');
    const fn = hook.slice(hook.indexOf('export function usePhoneDictation'), hook.indexOf('export function isSleepAgentReady'));
    expect(fn).toMatch(/return phone && data\?\.dictation === true;/);
    expect(fn).toMatch(/const phone = isMacPhoneSurface\(\);/);
    const caps = code('src/server/routes/agent-terminal.ts');
    expect(caps).toMatch(/dictation: desktop && dictationState\(\)\.installed,/);
  });

  it('reads the capabilities cache passively: no fetch off the phone, no interval per pane (review r1)', () => {
    const hook = code('dashboard/src/hooks/useAgentCapabilities.ts');
    const fn = hook.slice(hook.indexOf('export function usePhoneDictation'), hook.indexOf('export function isSleepAgentReady'));
    expect(fn).toMatch(/queryKey: \['agent-capabilities'\]/);
    expect(fn).toMatch(/enabled: phone,/);
    expect(fn).not.toMatch(/refetchInterval/);
  });

  it('a hold on a touch screen is never a scroll, zoom, selection or callout (review r1)', () => {
    const css = readFileSync(join(ROOT, 'dashboard/src/components/sleepy/chat/composer.css'), 'utf-8');
    const rule = css.slice(css.lastIndexOf('.chat-cmp-mic {'));
    for (const d of ['touch-action: none;', 'user-select: none;', '-webkit-user-select: none;', '-webkit-touch-callout: none;']) expect(rule).toContain(d);
  });

  it('turns the existing push-to-talk on with ONE added term on the gate line (AC1, AC5)', () => {
    // The desktop half is the K7 mic gate (jarvis plan r9); the phone stays ONE added term.
    // An app's frame (the embedded chat) has no mic: `!inAppFrame &&` leads the one expression.
    expect(composer).toMatch(/const phoneVoice = usePhoneDictation\(\);\s*const inAppFrame = !!useEmbed\(\);\s*const voiceEnabled = micVisible\(\{ inAppFrame, desktop: isDesktop\(\), phoneVoice \}\);/);
  });

  it('keeps the laptop\'s voice off the phone: no read-aloud switch, no warm/prefs, no hotkey wording (AC4)', () => {
    // The speech switch is the mic split's menu row (2026-11-08), offered only off the phone.
    expect(composer).toMatch(/readAloudAvailable=\{\(mode === 'assistant' \|\| mode === 'super'\) && !phoneVoice\}/);
    // The laptop-only effect (prefs, hotkey) still returns early on the phone; it no longer warms
    // anything at all (2026-10-27: the model loads on the first take, never at launch).
    expect(composer).toMatch(/if \(!voiceEnabled \|\| phoneVoice\) return;/);
    expect(composer).not.toContain("'/api/agent/voice/warm'");
    // At rest no mic carries a caption at all (owner, 2026-10-21 for the phone; 2026-10-30 for
    // every composer: the binding lives in the mic's tooltip).
    expect(composer).toMatch(/&& voice\.state !== 'idle' && !\(macRec && voice\.state === 'recording'\) && \(/);
    const trace = code('dashboard/src/lib/voice/turnTrace.ts');
    expect(trace).toMatch(/if \(!phoneAllows\('POST', '\/api\/agent\/voice\/log'\)\) return;\s*void fetch\('\/api\/agent\/voice\/log'/);
  });

  it('the take still goes through the WebKit capture path and the one open route', () => {
    const capture = code('dashboard/src/lib/voice/useVoiceCapture.ts');
    expect(capture).toMatch(/fetch\('\/api\/agent\/voice\/stt'/);
    expect(capture).toMatch(/wavFromTake\(/);
  });

  it('the phone\'s take has a cap (the glass face streams, three hours; it pauses there for the arrow), the laptop has none', () => {
    expect(composer).toMatch(/const phoneMaxMs = glass \? PHONE_LONG_TAKE_MS : PHONE_MAX_TAKE_MS;/);
    expect(composer).toMatch(/useVoiceCapture\(\{ vault, onTranscript, onLevel, conv: convId, mac: macTake, \.\.\.\(phoneVoice \? \{ phone: true, maxMs: phoneMaxMs, atMax: glass \? 'pause' as const : 'stop' as const, stream: glass \} : \{\}\) \}\)/);
    const capture = code('dashboard/src/lib/voice/useVoiceCapture.ts');
    expect(capture).toMatch(/if \(maxMsRef\.current && ms >= maxMsRef\.current && !pausedAtRef\.current\) \{\s*if \(atMaxRef\.current === 'pause'\) pauseRef\.current\(\);\s*else stopRef\.current\(\);/);
    expect(capture).toMatch(/stopRef\.current = stop;/);
  });

  it('a press keeps his caret in his box: the voice chip goes in where he stopped typing (2026-12-12)', () => {
    // Emptying the document's ranges set the focused field's caret to 0 (selectionchange), so the
    // chip landed before his first word; painted proof: scripts/verify/composer-inline-ek.mjs.
    const down = composer.slice(composer.indexOf('const glassMicDown'), composer.indexOf('const glassMicMove'));
    expect(down).toMatch(/if \(ta && document\.activeElement === ta\) \{[\s\S]*?ta\.setSelectionRange\(end, end\);\s*\} else window\.getSelection\(\)\?\.removeAllRanges\(\);/);
  });
});
