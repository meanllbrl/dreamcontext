import type { WebPick } from '../../../lib/webPick';
import type { PanelBrowserAnswer } from './superApi';

type BrowserCall = (body: Record<string, unknown>) => Promise<PanelBrowserAnswer | null>;

/**
 * What the Super stage hands its panel's Browser tab: the route that drives the browser and the
 * Inspect pick. They come as ONE pair so a browser that can be driven can always be inspected
 * (2026-11-29: a merge kept the member's browser but dropped its Inspect, so "Pick element"
 * vanished on every team member's stage).
 *
 * - The phone and a browser dashboard get no browser (D12), so no Inspect either.
 * - A member's stage drives the member's OWN chat browser (its chat route); the pick lands in
 *   that member's composer (the host stages it in its current Super chat, which is the member's).
 * - Main's stage drives the panel's Chrome; another Super's stage that is not a member gets none.
 */
export function panelBrowserWiring(o: {
  phone: boolean;
  desktop: boolean;
  member: boolean;
  main: boolean;
  memberCall: BrowserCall | null;
  mainCall: BrowserCall;
  pick: (pick: WebPick) => void;
}): { call: BrowserCall | undefined; pick: ((pick: WebPick) => void) | undefined } {
  const call = o.phone || !o.desktop ? undefined
    : o.member ? (o.memberCall ?? undefined)
      : o.main ? o.mainCall : undefined;
  return { call, pick: call ? o.pick : undefined };
}
