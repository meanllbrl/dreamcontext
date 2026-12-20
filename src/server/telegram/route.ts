/**
 * THE decision whether a Super's answer can reach the owner's phone through its Telegram bot
 * (talimat-yuku K2). The hub's send path and the turn builder (agent-chat's `<telegram-turn>`
 * block) both call {@link phoneRoute}, so the rules the Super is given for a phone-bound turn
 * follow exactly what the bot will send: a routing change edits this one function.
 *
 * Inputs are what the hub already decides with: `streams` (hands-free streams this binding's
 * answers), `wide` (he is on Telegram with this binding: his last message to its agent came
 * through the bot) and `routable(ref)` (a ref of his Telegram turns, still inside the 24 h cap).
 * Away gates (`awayFor`, `ownerAway`) govern cards, never text, and are not inputs.
 */

export interface PhoneRouteFacts {
  streams: boolean;
  wide: boolean;
  routable: (ref: string) => boolean;
}

export interface PhoneRoute {
  streams: boolean;
  wide: boolean;
  /** The refs given that route to the bot on their own (a Telegram message's result). */
  routedRefs: string[];
}

export function phoneRoute(facts: PhoneRouteFacts, refs: readonly string[]): PhoneRoute {
  const routedRefs = [...new Set(refs.filter((r) => !!r && facts.routable(r)))];
  return { streams: facts.streams, wide: facts.wide, routedRefs };
}

/** A turn some part of whose answer can reach the phone: the `<telegram-turn>` block rides it. */
export function phoneBound(route: PhoneRoute | null | undefined): boolean {
  return !!route && (route.streams || route.wide || route.routedRefs.length > 0);
}
