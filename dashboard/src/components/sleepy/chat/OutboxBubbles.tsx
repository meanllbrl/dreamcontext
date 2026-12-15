import type { ChatSession, ChatUserItem } from '../chatSession';
import { parseTelegramClaim } from '../../../lib/chatProtocol';
import { outboxBubbles, queueAutoDrainable } from './chatQueue';
import { UserMessage } from './TranscriptItem';

/**
 * His sent messages still waiting on the wire (`QueuedMessage.outbox`): a return's liveness check,
 * a reconnect opening, the phone's socket down (sohbet-anlik-acilis). Drawn as HIS bubbles at the
 * end of the conversation from the frame he sent them, as the Claude app and Telegram do: the SAME
 * own bubble a sent message gets (`UserMessage`: its reply strip, chips and pictures parsed the
 * same way), marked as sending (a clock where the sent tick goes on the phone, "Sending" under it
 * elsewhere), so the real bubble takes its place with nothing but the mark changing. The session
 * sends each by itself the moment the wire is back. When it can no longer send them by itself
 * they leave here for the queue strip (`visibleQueued`), where they can be edited or dropped.
 */
export function OutboxBubbles({ session }: { session: ChatSession }) {
  const conv = session.getModel();
  const autoDrainable = queueAutoDrainable({
    paused: !!conv.queuePaused, ended: !!conv.exited || !!conv.authRequired, takenOver: session.takenOver, status: session.status,
  });
  const rows = outboxBubbles(conv.queued, { autoDrainable });
  if (!rows.length) return null;
  return (
    <>
      {rows.map((q) => {
        const item: ChatUserItem = { kind: 'user', id: `outbox-${q.id}`, text: parseTelegramClaim(q.text).body.trim() || q.text, ts: q.ts };
        return (
          <UserMessage
            key={q.id}
            item={item}
            session={session}
            readOnly
            sending
            // data-queued-text: the Mac disc copies unsent words before a wake (PhoneMacDisc.unsentWords).
            rowAttrs={{ 'data-testid': 'chat-outbox', 'data-outbox': q.id, 'data-queued-text': q.text }}
          />
        );
      })}
    </>
  );
}
