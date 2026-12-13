import type { ChatSession } from '../chatSession';
import { parseTelegramClaim } from '../../../lib/chatProtocol';
import { PhoneBubbleMeta } from '../../phone/PhoneVoiceBubble';
import { usePhoneGlass } from '../../../hooks/usePhoneLayout';
import { outboxBubbles, queueAutoDrainable } from './chatQueue';

/**
 * His sent messages still waiting on the wire (`QueuedMessage.outbox`): a return's liveness check,
 * a reconnect opening, the phone's socket down (sohbet-anlik-acilis). Drawn as HIS bubbles at the
 * end of the conversation from the frame he sent them, as the Claude app and Telegram do, with a
 * small clock where the sent tick goes; the session sends each by itself the moment the wire is
 * back, and the real bubble takes its place in the same render. When the session can no longer
 * send them by itself they leave here for the queue strip (`visibleQueued`), where they can be
 * edited or dropped.
 */
export function OutboxBubbles({ session }: { session: ChatSession }) {
  const glass = usePhoneGlass();
  const conv = session.getModel();
  const autoDrainable = queueAutoDrainable({
    paused: !!conv.queuePaused, ended: !!conv.exited || !!conv.authRequired, takenOver: session.takenOver, status: session.status,
  });
  const rows = outboxBubbles(conv.queued, { autoDrainable });
  if (!rows.length) return null;
  return (
    <>
      {rows.map((q) => {
        const text = parseTelegramClaim(q.text).body.trim() || q.text;
        return (
          // data-queued-text: the Mac disc copies unsent words before a wake (PhoneMacDisc.unsentWords).
          <div key={q.id} className="chat-msg-user-row" data-testid="chat-outbox" data-outbox={q.id} data-queued-text={q.text}>
            <div className="chat-msg-user-bubble">{text}{glass && <PhoneBubbleMeta ts={q.ts} sending />}</div>
          </div>
        );
      })}
    </>
  );
}
