/**
 * A Telegram group as a room carrier (slack-izin-profili C1). Every send goes through the hub's
 * `sendRoom` (tg-grup G4: the only way to a group's chat id), so the drift test still pins it.
 */
import { escapeHtml } from '../../lib/telegram/format.js';
import type { AgentLink, RoomCarrier } from '../rooms/carrier.js';
import type { ActiveBinding, TelegramHub } from './hub.js';

/**
 * A Telegram binding as a room's agent (slack-uye-botlari C2): each member maps to the hub call the
 * runner made before the seam, byte for byte; the copy target is the binding itself.
 */
export function telegramAgent(hub: TelegramHub, ab: ActiveBinding): AgentLink {
  return {
    key: ab.key,
    scope: ab.scope,
    target: ab.target,
    projectName: ab.projectName,
    root: () => hub.rootOf(ab),
    superRef: () => hub.superOf(ab),
    session: () => hub.sessionOfBound(ab),
    ownerName: () => hub.ownerNameOf(ab),
    notice: (kind, text) => hub.notice(ab, kind, text),
    noticeOnce: (kind, text) => hub.noticeOnce(ab, kind, text),
    copyTarget: () => ab,
    sendPrivateFile: (file, photo) => hub.sendPrivateFile(ab, file, photo),
    echo: async (html) => { await hub.send(ab, html); },
    deliver: async (session, text, requestId, hold, own, member) => !!(await hub.injectText(ab, hub.syntheticUpdateId(), text, session, { kind: 'room-request', requestId, ...(member ? { member } : {}) }, own ?? '', hold)),
    enqueue: (fn) => { ab.chain = ab.chain.then(fn).catch(() => { /* one failed link never stops the next */ }); return ab.chain; },
    usable: () => !ab.disabled,
  };
}

/** Telegram's limit for one message, after the HTML escape. */
const TG_TEXT_MAX = 4096;

function pieces(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of text) {
    const e = escapeHtml(ch);
    if (cur.length + e.length > TG_TEXT_MAX) { out.push(cur); cur = ''; }
    cur += e;
  }
  if (cur) out.push(cur);
  return out;
}

export function telegramCarrier(hub: TelegramHub, ab: ActiveBinding, chatId: number): RoomCarrier {
  const title = (): string | null => (ab.binding.groups ?? []).find((g) => g.chatId === chatId)?.title ?? null;
  return {
    kind: 'telegram',
    key: chatId,
    agent: telegramAgent(hub, ab),
    ab,
    files: true,
    voices: true,
    title,
    live: () => hub.active.get(ab.key) === ab && !ab.disabled && !ab.halted && title() !== null,
    isOwner: (personId) => personId === `tg:${ab.binding.userId}`,
    async say(text) {
      for (const piece of pieces(text)) if (!await hub.sendRoom(ab, chatId, 'room-say', piece)) return false;
      return true;
    },
    line: (text) => hub.sendRoom(ab, chatId, 'room-line', escapeHtml(text)),
    react: (msgId) => hub.sendRoom(ab, chatId, 'room-react', msgId),
    typing: (action) => { void hub.sendRoom(ab, chatId, 'room-typing', action === 'record_voice' ? 'record_voice' : ''); },
    file: async (f) => ({ ok: await hub.sendRoom(ab, chatId, 'room-file', '', { kind: 'file', file: f.file, photo: f.photo }) }),
    voice: (v) => hub.sendRoom(ab, chatId, 'room-voice', v.caption, { kind: 'voice', file: { name: 'ozet.ogg', data: v.ogg, contentType: 'audio/ogg' }, seconds: v.seconds }),
  };
}
