/**
 * sohbet-anlik-acilis review r1 (frontend, class outbox-bubble-is-not-the-sent-bubble and
 * pending-send-state-visible-on-every-face): his message waiting on the wire is drawn as the SAME
 * own bubble a sent message gets (its reply strip, chips and pictures parsed the same way), never
 * the raw wire text, and its "sending" state shows on every face (the phone's clock, "Sending"
 * under the bubble elsewhere), never a bubble that reads as sent.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('the outbox bubble is the own bubble', () => {
  const outbox = src('dashboard/src/components/sleepy/chat/OutboxBubbles.tsx');
  const item = src('dashboard/src/components/sleepy/chat/TranscriptItem.tsx');

  it('renders UserMessage, sending, read-only: no second bubble of its own', () => {
    expect(outbox).toMatch(/import \{ UserMessage \} from '\.\/TranscriptItem';/);
    expect(outbox).toMatch(/<UserMessage[\s\S]*?readOnly[\s\S]*?sending[\s\S]*?\/>/);
    expect(outbox).not.toMatch(/className="chat-msg-user-bubble"/);
  });

  it('keeps the hooks the Mac disc and the bar read', () => {
    expect(outbox).toMatch(/'data-testid': 'chat-outbox', 'data-outbox': q\.id, 'data-queued-text': q\.text/);
  });

  it('UserMessage marks sending on every face: the clock on the phone, "Sending" elsewhere', () => {
    expect(item).toMatch(/export function UserMessage\(/);
    expect((item.match(/<PhoneBubbleMeta ts=\{item\.ts\} sending=\{sending\} \/>/g) ?? []).length).toBe(2);
    // r2: a row with no plain text bubble (photo or board only, parts, voice) has no clock, so
    // it gets the "Sending" line on the phone too: exactly one mark on every face.
    expect(item).toMatch(/const clockInBubble = glass && !parts && !!text;/);
    // r3: a voice row is a bubble of his words too: its own meta carries the clock, no second line.
    expect(item).toMatch(/<PhoneVoiceBubble take=\{takeAudio\} ts=\{item\.ts\} text=\{text\} sending=\{sending\} \/>/);
    const voice = readFileSync(join(process.cwd(), 'dashboard/src/components/phone/PhoneVoiceBubble.tsx'), 'utf8');
    expect(voice).toMatch(/\{from === 'own' && <PhoneBubbleMeta ts=\{ts\} sending=\{sending\} \/>\}/);
    expect(item).toMatch(/\{sending && !clockInBubble && \(\s*<div className="chat-msg-steered chat-msg-sending" data-testid="chat-outbox-sending" role="status">\{t\('phone\.chat\.sending'\)\}<\/div>/);
  });

  it('a sending row is not a transcript row (no data-item-id for scroll or rewind to find)', () => {
    expect(item).toMatch(/data-item-id=\{sending \? undefined : item\.id\}/);
  });
});

describe('an empty chat with his message waiting is not empty', () => {
  it('the empty hero never stands over an outbox bubble', () => {
    expect(src('dashboard/src/components/sleepy/ChatPane.tsx')).toMatch(/&& !conv\.queued\.some\(\(q\) => q\.outbox\)/);
  });
});
