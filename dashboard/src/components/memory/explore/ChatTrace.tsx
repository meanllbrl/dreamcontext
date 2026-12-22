/**
 * The head of "Used in this chat" (UX 6): which chat it is ("Chat: <tab title> · 14:05"), a picker
 * of the chats Core can read, and the read load ("~12.4k tokens delivered in 23 turns", rule
 * zdhxtb2heo).
 */
import type { ChatList, ChatTrace } from '../../../hooks/useMemoryView';
import { chatHeading, tokensLabel } from './model';

export function ChatHead({ chats, chatId, onPick, trace, failed }: {
  chats: ChatList['chats'];
  chatId: string | null;
  onPick: (id: string) => void;
  trace: ChatTrace | undefined;
  failed: boolean;
}) {
  const current = chats.find((c) => c.id === chatId);
  return (
    <div className="cx-chathead" data-testid="cx-chathead">
      {chats.length > 1 ? (
        <select aria-label="Which chat" value={chatId ?? ''} onChange={(e) => onPick(e.target.value)}>
          {chats.map((c) => <option key={c.id} value={c.id}>{chatHeading(c.title, c.updatedAt)}</option>)}
        </select>
      ) : (
        <small>{chatHeading(current?.title ?? trace?.title ?? '', current?.updatedAt)}</small>
      )}
      {trace && <small data-testid="cx-load">{tokensLabel(trace.tokens)} tokens delivered in {trace.turns} turn{trace.turns === 1 ? '' : 's'}</small>}
      {failed && <small>This chat's record cannot be read here.</small>}
    </div>
  );
}
