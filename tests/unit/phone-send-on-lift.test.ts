/**
 * telefon-premium-cita F3 (W4): on a touch screen the send happens when the finger lifts. iOS
 * delivers the tap's click ~40 ms after the lift (measured in the Simulator: touchend 0, click 39,
 * box cleared at 57 ms); the send waited for it. The button stays mounted and enabled until that
 * click so its iOS tick (lib/haptics.ts armed label) still plays, and the click does not send twice.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
const sendButton = composer.slice(composer.indexOf('{(!busy || hasSendableContent || sendTapAt !== null) && ('), composer.indexOf("aria-label={busy ? 'Send into the running turn' : 'Send'}"));

describe('the phone sends on the lift', () => {
  it('a touch pointerup inside the button sends, once', () => {
    expect(sendButton).toMatch(/onPointerUp=\{\(e\) => \{\s*if \(e\.pointerType !== 'touch' \|\| sendTapAt !== null\) return;/);
    expect(sendButton).toMatch(/clientX < r\.left \|\| e\.clientX > r\.right/);
    expect(sendButton).toMatch(/setSendTapAt\(Date\.now\(\)\);\s*submit\('auto'\);/);
  });

  it('the click that follows is swallowed, never a second send', () => {
    expect(sendButton).toMatch(/onClick=\{\(\) => \{ if \(sendTapAt !== null\) \{ setSendTapAt\(null\); return; \} submit\('auto'\); \}\}/);
  });

  it('the button stays mounted and enabled until its click (its iOS tick rides on it)', () => {
    expect(sendButton).toMatch(/disabled=\{\(!canWrite \|\| !hasSendableContent \|\| awaitingUpload\) && sendTapAt === null\}/);
    expect(composer).toMatch(/window\.setTimeout\(\(\) => setSendTapAt\(null\), SEND_TAP_HOLD_MS\)/);
  });

  it('a touch Send lets the field go, so the keyboard closes on the glide (owner 2026-12-11; the armed label kept the focus, W4)', () => {
    expect(sendButton).toMatch(/submit\('auto'\);[\s\S]{0,500}taRef\.current\?\.blur\(\);\s*\}\}/);
  });
});
