/**
 * A room turn into an agent's Super for a carrier with no Telegram bot behind it (slack-uye-botlari
 * C2 "Turn delivery"). The same three steps `TelegramHub.injectText` takes for a `room-request`:
 * the ref put in `telegramRefs` with `kind: 'room-request'` BEFORE the text goes, the text sent as
 * `withTelegramRef(ref, text)` with `source: 'room-request'` (a room turn closes none of the
 * owner's waits: `telegramSideSource`), and false when it did not reach the Super.
 *
 * The Telegram carrier keeps calling `injectText` (its journal, turns.json and typing are
 * Telegram's own, byte for byte); a Slack agent comes here. Slack has no `turns.json` journal: a
 * turn this could not write is told to the room and to the owner on the Mac by the caller.
 *
 * `hold` (the owner's own message) may wait for a closed Super, bounded: the injector is asked
 * again every `retryMs` until `holdMs` after the message arrived.
 */
import { randomInt } from 'node:crypto';
import { chatInjector, onChatInjector, telegramRefs } from '../../lib/assistant/chat-registry.js';
import { TG_REF_RE, withTelegramRef } from '../../lib/telegram/contract.js';

type Injector = NonNullable<ReturnType<typeof chatInjector>>;

export interface DeliverDeps {
  /** The agent's Super's injector: live, woken headless, or (`window`) its window reopened. */
  injector: (window: boolean) => Promise<Injector | null>;
  now?: () => number;
  holdMs?: number;
  retryMs?: number;
}

/** How long the owner's own Slack message waits for a closed Super (bounded, unlike Telegram's journal). */
export const SLACK_HOLD_MS = 10 * 60 * 1000;
const RETRY_MS = 30_000;

function registeredWithin(sessionId: string, ms: number): Promise<Injector | null> {
  const have = chatInjector(sessionId);
  if (have || ms <= 0) return Promise.resolve(have);
  return new Promise((resolve) => {
    const off = onChatInjector((sid) => { if (sid === sessionId) { clearTimeout(timer); off(); resolve(chatInjector(sid)); } });
    const timer = setTimeout(() => { off(); resolve(null); }, ms);
    timer.unref?.();
  });
}

function mintRef(chatRegistryId: string): string {
  for (;;) {
    const ref = randomInt(0, 36 ** 6).toString(36).padStart(6, '0');
    if (TG_REF_RE.test(ref) && !telegramRefs.has(chatRegistryId, ref)) return ref;
  }
}

/** THE way a Slack room turn reaches its agent's Super. `own`: the owner's own words; `''` = files that
 *  came late for a request they did write (data, but still their request's turn). `member`: a person's
 *  request, asked once more right before it goes. */
export async function deliverRoomTurn(deps: DeliverDeps, session: string, text: string, requestId: string, hold: { arrivedAt: number } | null, own?: string, member?: { still: () => boolean }): Promise<boolean> {
  const now = deps.now ?? Date.now;
  let inj = await deps.injector(hold !== null).catch(() => null);
  if (!inj && hold) {
    const deadline = hold.arrivedAt + (deps.holdMs ?? SLACK_HOLD_MS);
    const retry = deps.retryMs ?? RETRY_MS;
    while (!inj && now() < deadline) {
      inj = await registeredWithin(session, Math.min(retry, Math.max(0, deadline - now())));
      if (!inj && now() < deadline) inj = await deps.injector(true).catch(() => null);
    }
  }
  if (!inj) return false;
  if (member && !member.still()) return false;
  const ref = mintRef(inj.chatRegistryId);
  telegramRefs.put(inj.chatRegistryId, ref, { updateId: 0, at: now(), written: false, kind: 'room-request', requestId, ...(own === '' ? { ownFiles: true as const } : {}) });
  // The owner's own Slack message (the carrier proved him by id): his words, so they count as his word.
  const r = await inj.sendOwnerText(withTelegramRef(ref, text), { ref, source: 'room-request', ...(own?.trim() ? { own, ownVia: 'slack' as const } : {}) }).catch(() => ({ ok: false as const }));
  if (!r.ok) { telegramRefs.forget(inj.chatRegistryId, ref); return false; }
  return true;
}
