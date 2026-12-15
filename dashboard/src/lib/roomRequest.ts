/**
 * A room turn in the Super chat (slack-oda-gorunum): a Slack channel's or a Telegram group's
 * request, which the server writes as a header line (`roomRequestHeader`, src/lib/telegram/rooms.ts)
 * then the agent's instructions with the person's words fenced by the turn's FIRST `~~~~` pair.
 * The chat draws only the room, the author and those words; the instructions stay the agent's.
 */
export interface RoomRequestView {
  id: string;
  via: 'slack' | 'telegram';
  room: string;
  from: string;
  words: string;
}

/** Mirrors `ROOM_REQUEST_HEADER_RE` (server). The header must be the text's first line. */
const HEADER_RE = /^\[Room request id=([a-z0-9]{10}) via=(slack|telegram) room="([^"\n]*)" from="([^"\n]*)"\]\n/;
const FENCE = '~~~~';

export function parseRoomRequest(text: string): RoomRequestView | null {
  const m = HEADER_RE.exec(text);
  if (!m) return null;
  const lines = text.slice(m[0].length).split('\n');
  const open = lines.indexOf(FENCE);
  if (open < 0) return null;
  const close = lines.indexOf(FENCE, open + 1);
  if (close < 0) return null;
  const words = lines.slice(open + 1, close).join('\n').trim();
  if (!words) return null;
  return { id: m[1], via: m[2] as 'slack' | 'telegram', room: m[3], from: m[4], words };
}
