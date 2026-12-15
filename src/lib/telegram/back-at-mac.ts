/**
 * "Back at the Mac" (owner 2026-11-09): the owner typed a message himself in ANY dreamcontext chat
 * on this Mac, in any project: a Super, an ordinary chat, a member chat, the Assistant. It ends
 * the AUTOMATIC Telegram part machine-wide: every Super bot's forwarding and the power-only
 * keep-awake the hub started by itself (`telegram/hub.ts`, `telegram/handsfree.ts`). A hands-free
 * run started by hand (Mac panel, phone link, `/handsfree` buttons) never listens to it.
 *
 * Only server code calls {@link noteOwnerAtMac}, and only through ONE gate, `noteMacOwnerInput`
 * (`server/mac-owner.ts`): the request must be the app's own page on this Mac (desktop, loopback,
 * same-origin with an Origin, not the phone tunnel). The page reaches it from its two owner-input
 * surfaces, the composer's send (every gesture: ⏎, ⌥⏎ into the queue, ⏎ while a card is open, a
 * sleeping tab) and the question card's answer (`dashboard/src/lib/ownerAtMac.ts`), and the AI Team
 * say/reply routes call it with his text. No route body, CLI verb or agent text sets the facts. A
 * message from the phone link, from Telegram, an agent's `window send` or `super send`, a queued
 * row drained later, an app report or a server continue never reaches it. Memory only.
 */

import { markAllMac } from '../owner-channel.js';

/** Where his words were written: the Mac, or the phone app (owner 2026-12-11: a message he writes
 *  from the phone app ends the automatic Telegram part like one typed on the Mac). */
export type OwnerWordsAt = 'mac' | 'phone';
type Listener = (at: number, where: OwnerWordsAt) => void;
const listeners = new Set<Listener>();

/** Be told each time the owner writes on the Mac or in the phone app. Returns the unsubscribe. */
export function onOwnerAtMac(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** The owner wrote a message on the Mac just now. Server-only. */
export function noteOwnerAtMac(at = Date.now()): void {
  // Every agent's channel first (`owner-channel.ts`): the listeners below read it.
  markAllMac(at);
  tell(at, 'mac');
}

/**
 * The owner wrote a message in the phone app just now (the chat route's classifier proved it: his
 * phone's marked frame). The automatic Telegram part ends as on the Mac: every agent he was on
 * Telegram with is back to the Mac's rule, while an agent he wrote from the phone keeps the phone
 * (its result and notifications come to the app). A hands-free run started by hand is untouched.
 * Only the agents of the projects the phone carries are moved; the away file is left as it was
 * (the hub writes it only for the Mac's words: a phone lease can lapse with no beacon).
 * Server-only.
 */
export function noteOwnerOnPhone(at = Date.now()): void {
  // Only the agents of the projects the phone app carries (end review): an agent of another
  // project he is on Telegram with stays there, its results and questions still reach him.
  markAllMac(at, 'phone', phoneCarriesAgent);
  tell(at, 'phone');
}

let phoneCarriesAgent: (agentKey: string) => boolean = () => false;

/** Which agents (by `agentKey`) belong to a project the phone app carries: the Mac mode route
 *  wires it at arm time. Unwired = none (Mac mode off, there is no phone app to write from). */
export function setPhoneCarriesAgent(fn: (agentKey: string) => boolean): void { phoneCarriesAgent = fn; }

function tell(at: number, where: OwnerWordsAt): void {
  for (const fn of [...listeners]) {
    try { fn(at, where); } catch { /* a listener's failure is its own */ }
  }
}

/** Is this text an owner's words (not an event turn, not a slash command)? */
export function isOwnerWords(text: string): boolean {
  const t = text.trim();
  return !!t && !t.startsWith('/');
}

// ─── "Mac'e dönünce hatırlat" (sahip-karti-yerinde K7) ──────────────────────────────────────

/** The owner-question banner path (index.ts sets the SAME function `setOwnerQuestionSinks` gets):
 *  a routable macOS banner, held (history row only) while the open notch covers it. */
export type OwnerCardRemindBanner = (title: string, body: string, link: string | null) => boolean | 'held';
let remindBanner: OwnerCardRemindBanner | null = null;

/** The server wires the banner (index.ts). Null unwires it (tests). */
export function setOwnerCardRemindBanner(fn: OwnerCardRemindBanner | null): void { remindBanner = fn; }

/** ONE desktop notification naming the cards he asked to be reminded of; a click opens the
 *  Super's stage. False when no banner path is wired. */
export function postOwnerCardRemind(title: string, body: string, link: string | null): boolean | 'held' {
  if (!remindBanner) return false;
  try { return remindBanner(title, body, link); } catch { return false; }
}
