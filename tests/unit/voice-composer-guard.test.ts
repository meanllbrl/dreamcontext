/**
 * The composer's voice guards — AC15 (where the mic may appear) and AC3f/AC3k (what a second
 * press does while a take is unresolved).
 *
 * WHY THIS FILE IS A SOURCE SCAN. `Composer.tsx` is a React component with CSS imports, and
 * root vitest runs under plain Node with no jsdom, so it cannot be mounted here. The repo
 * already answers this exact problem the same way — see `chat-draft-carry.test.ts`, which
 * pins two respawn sites by reading the source because "the bug came from code that ISN'T
 * there", the class of defect a review misses and a scan catches.
 *
 * WHAT THAT BUYS AND WHAT IT DOES NOT. A scan proves the GUARD EXISTS and that its branches
 * are the specified ones; it cannot prove the runtime behaviour, so AC3f and AC3k stay
 * unticked pending the manual checklist. AC15 is different in kind: its whole claim is a
 * render CONDITION, and the condition is right here in the source — there is nothing about it
 * left for a device to reveal.
 *
 * Written after a clean validator pass flagged both as gaps that needed no microphone to
 * close, and were simply not covered.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(join(ROOT, p), 'utf-8');

const COMPOSER = 'dashboard/src/components/sleepy/chat/Composer.tsx';

/**
 * Source with COMMENTS removed but strings kept.
 *
 * Comments have to go: this file's mechanisms are documented at length in `Composer.tsx`, and
 * a naive substring scan would pass on the prose EXPLAINING the rule rather than the code
 * holding it — which teaches the next person to delete the explanation instead of the
 * property. Strings stay: the mode is identified by the literal `'jarvis'`.
 */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')      // block comments
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 '); // line comments (not the // of a URL)
}

const composer = code(read(COMPOSER));

// ── AC15: where the mic may appear ───────────────────────────────────────────────────────

describe('AC15 — the mic exists in exactly one mode, on exactly one platform', () => {
  it('gates on BOTH the mode and the desktop shell, in one expression', () => {
    // One flag, both conditions, so the two can never drift apart into a mic that renders on
    // the web because someone edited only the mode half.
    // K7 (jarvis plan r9): every desktop chat once local dictation is installed, the Assistant
    // always; or the hands-free phone with the Mac's dictation installed (its takes are transcribed
    // on the Mac: task the-hands-free-phone-sends-a-voice-message…), still in the same one flag.
    // An app's frame has no mic: `!inAppFrame &&` leads the same one expression.
    // 2026-11-08 (owner): the desktop mic no longer waits for dictation; the one expression is
    // `micVisible` (lib/voice/micMenu.ts, its truth table in voice-mic-split.test.ts).
    expect(composer).toMatch(/const voiceEnabled = micVisible\(\{ inAppFrame, desktop: isDesktop\(\), phoneVoice \}\);/);
  });

  it('renders NOTHING mic-related unless that flag is true', () => {
    // Every voice affordance in the toolbar — the button and both notice rows — must sit
    // behind `voiceEnabled`. A JSX block that forgot it would be a mic on the web dashboard,
    // which has no microphone path at all: no Info.plist usage string to carry, and no
    // WKWebView to grant against. The button would exist and could never work.
    const micBlocks = composer.match(/\{voiceEnabled[^\n]*&&/g) ?? [];
    expect(micBlocks.length).toBeGreaterThanOrEqual(3);
    // And the button itself is inside one of them, not floating in the toolbar.
    const at = composer.indexOf('chat-cmp-mic');
    expect(at).toBeGreaterThan(-1);
    const guardBefore = composer.lastIndexOf('{voiceEnabled', at);
    expect(guardBefore).toBeGreaterThan(-1);
    // Nothing closes the guarded block between the guard and the button.
    expect(composer.slice(guardBefore, at)).not.toContain(')}');
  });

  it('reads the desktop shell from the shared detector, never a hand-rolled probe', () => {
    // `lib/desktop.ts`'s `isDesktop()` is the one place that knows what the Tauri webview
    // looks like. A local `navigator.userAgent` sniff here would be a second answer to a
    // question that already has one.
    expect(composer).toMatch(/import \{[^}]*\bisDesktop\b[^}]*\} from '\.\.\/\.\.\/\.\.\/lib\/desktop'/);
    expect(composer).not.toMatch(/__TAURI__|userAgent/);
  });
});

// ── AC3f: the busy guard ──────────────────────────────

describe('AC3f — a take in flight cannot be raced', () => {
  it('refuses a press while capture or transcription is unresolved', () => {
    // The mic press itself is guarded, and `voice.busy` covers recording AND transcribing
    // (see `useVoiceCapture`'s returned `busy`) — the ~1s window a habitual double-tap lands in.
    expect(composer).toMatch(/const again = recRef\.current\.dropped !== null;\s*if \(!voiceEnabled \|\| \(voice\.busy && !again\)\) return false;/);
  });

  it('the button is DISABLED across the whole post-release pipeline, not just while recording', () => {
    // `canCompose`, not `connected`: the composer now separates "the transport is up" from
    // "the user can act", because a surface can be perfectly connected and still have nowhere
    // to send (the agents channel, while another agent holds the project's one run slot — see
    // the `unavailable` prop). `canCompose = connected && !unavailable`, so this guard is
    // strictly STRONGER than the one it replaced and the property under test is unchanged:
    // a mic press cannot be raced, and now also cannot fire into a surface that is down.
    // One carve-out (2026-12-13, 10bc1c189): a RUNNING take keeps the button live so its release
    // is heard; a press still cannot start while the surface is down, and transcribing stays off.
    expect(composer).toMatch(/disabled=\{\(!canCompose && voice\.state !== 'recording'\) \|\| voice\.state === 'transcribing'\}/);
    expect(composer).toMatch(/const canCompose = connected && !unavailable;/);
  });

  it('an async transcript NEVER overwrites text the owner typed while it was in flight', () => {
    // The rule: compare the live draft against a snapshot taken when the take BEGAN. Untouched
    // → the transcript becomes the message. Touched → it is APPENDED and left unsent, because
    // the owner's half-finished sentence is theirs to finish.
    expect(composer).toMatch(/draftAtTakeRef\.current = /);
    expect(composer).toMatch(/const untouched = typed === draftAtTakeRef\.current;/);
    // The appended branch must not auto-submit. `voiceSubmitTick` is the ONLY submit trigger
    // on the voice path, so it is enough to prove it is unreachable when `untouched` is false.
    const onTranscript = composer.slice(composer.indexOf('const onTranscript'), composer.indexOf('const startTake'));
    const notUntouched = onTranscript.indexOf('if (!untouched)');
    // A box that holds anything (chips, a photo, typed words) is dictation (owner 2026-12-08):
    // that branch returns before the one tick, which only an empty box reaches.
    const dictation = onTranscript.indexOf('boxHoldsSomething(');
    expect(dictation).toBeGreaterThan(-1);
    expect(onTranscript.match(/setVoiceSubmitTick/g)?.length).toBe(1);
    expect(onTranscript.indexOf('setVoiceSubmitTick')).toBeGreaterThan(notUntouched);
    expect(onTranscript.slice(dictation, onTranscript.indexOf('// An empty box'))).toContain('return;');
    const tick = onTranscript.lastIndexOf('setVoiceSubmitTick');
    expect(notUntouched).toBeGreaterThan(-1);
    expect(tick).toBeGreaterThan(notUntouched); // the early return for edited text comes first
    expect(onTranscript.slice(notUntouched, tick)).toContain('return;');
  });

  it('submits through a TICK, never inline — `commit` reads a ref only a render refreshes', () => {
    // Submitting in the same tick as `setDraft` would send the PREVIOUS draft: a message the
    // owner never spoke. The effect runs after the render that refreshed `liveRef`.
    expect(composer).toMatch(/if \(voiceSubmitTick > 0\) \{[^}]*submitRef\.current\('auto'\);/);
  });
});

describe('no second model rewrites a take (owner, 2026-09-27)', () => {
  it('the transcript lands as heard — there is no correction call on the voice path', () => {
    expect(composer).not.toMatch(/voice\/correct/);
    expect(composer).not.toMatch(/voiceCorrecting|setPending/);
  });
});

// ── Barge-in reaches the queue from the two composer-owned triggers ──────────────────────

describe('the composer silences audio from both of its own controls (AC9\'s composer half)', () => {
  it('the mic press barges in synchronously', () => {
    // Only the take's haptic, the phone's synchronous reply-player unlock (primeReplyPlayer, a
    // void call inside the same gesture) and comments may sit between them: never an await.
    expect(composer).toMatch(/session\.bargeInSpeech\?\.\(\);\n(?:\s*\/\/[^\n]*\n|\s*haptic\('medium'\);\n|\s*if \(phoneVoice\) primeReplyPlayer\(\);\n)*\s*voice\.start\(\{ hotkey \}\);/);
  });

  it('Stop silences before it interrupts', () => {
    expect(composer).toMatch(/session\.bargeInSpeech\?\.\(\); session\.interrupt\(\);/);
  });
});
