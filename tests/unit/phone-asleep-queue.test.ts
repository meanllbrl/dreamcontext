/**
 * Send while the Mac is asleep (plan pwa-liquid-glass D13): on the glass phone a message written
 * while the chat's socket is down is parked in the chat's own queue with `steerWhenPossible`,
 * drawn as the queued row (which the disc's "unsent" count reads), and drained on reconnect by
 * the existing queue. The Mac parks the same way only while its chat connects (sohbet-yarim).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const composer = readFileSync('dashboard/src/components/sleepy/chat/Composer.tsx', 'utf8');
const queued = readFileSync('dashboard/src/components/sleepy/chat/QueuedMessages.tsx', 'utf8');
const disc = readFileSync('dashboard/src/components/phone/PhoneMacDisc.tsx', 'utf8');

describe('parking a message while the Mac is away', () => {
  it('only the glass phone parks, and only with the socket down and the chat not gone', () => {
    expect(composer).toMatch(/const parkable = !connected && !unavailable && \(glass \|\| session\.status === 'connecting'\);/);
    expect(composer).toMatch(/const canWrite = canCompose \|\| parkable;/);
  });
  // sohbet-anlik-acilis: parked as his outbox bubble (drawn at once), sent on reconnect.
  it('Send while parked goes to the queue with steerWhenPossible as his outbox bubble, then the field clears', () => {
    expect(composer).toMatch(/if \(parked && !isConnected\) \{\s*let waits = true;\s*deliver\(\(\) => void \(waits = enqueue\(\{ steerWhenPossible: true, outbox: true \}\) !== false\)\);\s*if \(!waits\) return done\(false\);\s*sent\(\);\s*return done\(true\);\s*\}/);
    expect(composer).toMatch(/const enqueue = \(opts\?: \{ steerWhenPossible: true; outbox\?: true \}\): void \| boolean => \{ const took = session\.enqueue\(message, opts\); if \(took !== false\) onQueued\?\.\(\); return took; \};/);
  });
  it('the field and Send stay usable while parked (canWrite), the Mac keeps canCompose', () => {
    expect(composer).toMatch(/const disabled = !canWrite;/);
    // The touch tap keeps the button live until its click lands (ca0e86e11), so `sendTapAt` rides along.
    expect(composer).toMatch(/disabled=\{\(!canWrite \|\| !hasSendableContent \|\| awaitingUpload\) && sendTapAt === null\}/);
  });
  it('the phone box never says "Connecting…": it takes words, and a lost link is said over the chat', () => {
    expect(composer).toMatch(/!connected && !parkable \? 'Connecting…'/);
    expect(composer).toMatch(/voiceEnabled && glass && !connected && linkLost &&/);
  });
  it('the queued row carries its text for the disc\'s unsent count', () => {
    expect(queued).toMatch(/<li className="chat-queue-row" data-queued-text=\{text\}>/);
    expect(disc).toMatch(/\[data-queued-text\]/);
  });
});
