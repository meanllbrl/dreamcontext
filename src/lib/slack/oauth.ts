/**
 * The Allow step of an agent's install (slack-uye-botlari D2, C3 I3). "Add to Slack" (the owner's
 * press, owner key) mints a state for ONE app; Slack's redirect brings it back to the Slack host's
 * oauth path. A state is live 10 minutes, used once, and only for the app it was minted for; it is
 * held in this process's memory only (a restart forgets it: he presses again).
 */
import { randomBytes } from 'node:crypto';
import { SLACK_APP_ID_RE, SLACK_BOT_SCOPES, SLACK_OAUTH_STATE_TTL_MS } from './contract.js';

export const SLACK_STATE_RE = /^[A-Za-z0-9_-]{32,64}$/;

export class SlackOAuthStates {
  private states = new Map<string, { appId: string; exp: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** A fresh state for this app (older states of the same app stay valid until they expire). */
  mint(appId: string): string {
    if (!SLACK_APP_ID_RE.test(appId)) throw new Error('invalid app id');
    this.sweep();
    const state = randomBytes(24).toString('base64url');
    this.states.set(state, { appId, exp: this.now() + SLACK_OAUTH_STATE_TTL_MS });
    return state;
  }

  /** True once: a live state minted for exactly this app. Any use (right or wrong app) spends it. */
  consume(state: string | null | undefined, appId: string): boolean {
    if (typeof state !== 'string' || !SLACK_STATE_RE.test(state)) return false;
    const hit = this.states.get(state);
    if (!hit) return false;
    this.states.delete(state);
    return hit.appId === appId && this.now() <= hit.exp;
  }

  /** Every state of this app forgotten (the app was removed). */
  forgetApp(appId: string): void {
    for (const [k, v] of this.states) if (v.appId === appId) this.states.delete(k);
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.states) if (v.exp < t) this.states.delete(k);
  }
}

/** Slack's authorize page for this app, coming back to the Slack host. */
export function slackAuthorizeUrl(clientId: string, state: string, redirectUri: string): string {
  const q = new URLSearchParams({ client_id: clientId, scope: SLACK_BOT_SCOPES.join(','), state, redirect_uri: redirectUri });
  return `https://slack.com/oauth/v2/authorize?${q.toString()}`;
}
