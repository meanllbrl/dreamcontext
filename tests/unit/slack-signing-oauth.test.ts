/**
 * Slack's request signature (slack-uye-botlari C3 I1) and the Allow step's state (C3 I3): a fresh,
 * correctly signed request only; a state used once, for the one app it was minted for, 10 minutes.
 */
import { describe, expect, it } from 'vitest';
import { signSlack, verifySlackSignature, SLACK_SIGNATURE_SKEW_S } from '../../src/lib/slack/signing.js';
import { SlackOAuthStates, slackAuthorizeUrl } from '../../src/lib/slack/oauth.js';
import { SLACK_BOT_SCOPES, SLACK_OAUTH_STATE_TTL_MS } from '../../src/lib/slack/contract.js';

const SECRET = '5'.repeat(32);
const NOW = 1_733_300_000_000;
const TS = String(NOW / 1000);
const BODY = Buffer.from('{"type":"event_callback"}');

describe('verifySlackSignature', () => {
  it('a fresh request signed with the secret passes', () => {
    expect(verifySlackSignature(SECRET, TS, signSlack(SECRET, TS, BODY), BODY, NOW)).toEqual({ ok: true });
  });
  it('another secret, a changed body or a changed timestamp fails', () => {
    expect(verifySlackSignature(SECRET, TS, signSlack('f'.repeat(32), TS, BODY), BODY, NOW)).toEqual({ ok: false, why: 'bad' });
    expect(verifySlackSignature(SECRET, TS, signSlack(SECRET, TS, BODY), Buffer.from('{}'), NOW)).toEqual({ ok: false, why: 'bad' });
    const ts2 = String(Number(TS) + 1);
    expect(verifySlackSignature(SECRET, ts2, signSlack(SECRET, TS, BODY), BODY, NOW)).toEqual({ ok: false, why: 'bad' });
  });
  it('a replay older (or newer) than 300 s fails whatever its signature', () => {
    const old = String(Number(TS) - SLACK_SIGNATURE_SKEW_S - 1);
    expect(verifySlackSignature(SECRET, old, signSlack(SECRET, old, BODY), BODY, NOW)).toEqual({ ok: false, why: 'stale' });
    const edge = String(Number(TS) - SLACK_SIGNATURE_SKEW_S);
    expect(verifySlackSignature(SECRET, edge, signSlack(SECRET, edge, BODY), BODY, NOW)).toEqual({ ok: true });
    const future = String(Number(TS) + SLACK_SIGNATURE_SKEW_S + 1);
    expect(verifySlackSignature(SECRET, future, signSlack(SECRET, future, BODY), BODY, NOW)).toEqual({ ok: false, why: 'stale' });
  });
  it('missing or malformed headers fail before any hashing', () => {
    expect(verifySlackSignature(SECRET, undefined, 'v0=x', BODY, NOW)).toEqual({ ok: false, why: 'missing' });
    expect(verifySlackSignature(SECRET, TS, undefined, BODY, NOW)).toEqual({ ok: false, why: 'missing' });
    expect(verifySlackSignature('', TS, signSlack(SECRET, TS, BODY), BODY, NOW)).toEqual({ ok: false, why: 'missing' });
    expect(verifySlackSignature(SECRET, 'abc', signSlack(SECRET, TS, BODY), BODY, NOW)).toEqual({ ok: false, why: 'bad' });
    expect(verifySlackSignature(SECRET, TS, 'v1=' + 'a'.repeat(64), BODY, NOW)).toEqual({ ok: false, why: 'bad' });
  });
});

describe('SlackOAuthStates', () => {
  it('a state is used once, for its app only; a wrong app spends it', () => {
    let t = NOW;
    const s = new SlackOAuthStates(() => t);
    const a = s.mint('A0ONE');
    expect(s.consume(a, 'A0ONE')).toBe(true);
    expect(s.consume(a, 'A0ONE')).toBe(false);
    const b = s.mint('A0ONE');
    expect(s.consume(b, 'A0TWO')).toBe(false);
    expect(s.consume(b, 'A0ONE')).toBe(false);
    void t;
  });
  it('a state ends after 10 minutes; a forgotten app\'s states end at once', () => {
    let t = NOW;
    const s = new SlackOAuthStates(() => t);
    const a = s.mint('A0ONE');
    t += SLACK_OAUTH_STATE_TTL_MS + 1;
    expect(s.consume(a, 'A0ONE')).toBe(false);
    const b = s.mint('A0ONE');
    s.forgetApp('A0ONE');
    expect(s.consume(b, 'A0ONE')).toBe(false);
  });
  it('a malformed or absent state, and a malformed app id, are refused', () => {
    const s = new SlackOAuthStates(() => NOW);
    expect(s.consume(null, 'A0ONE')).toBe(false);
    expect(s.consume('short', 'A0ONE')).toBe(false);
    expect(() => s.mint('not-an-app')).toThrow();
  });
  it('the authorize URL asks the plan\'s bot scopes and returns to the Slack host', () => {
    const u = new URL(slackAuthorizeUrl('111.222', 'S'.repeat(32), 'https://abcdefgh.dreamcontext.app/slack/oauth/A0ONE'));
    expect(u.origin + u.pathname).toBe('https://slack.com/oauth/v2/authorize');
    expect(u.searchParams.get('client_id')).toBe('111.222');
    expect(u.searchParams.get('scope')).toBe(SLACK_BOT_SCOPES.join(','));
    expect(u.searchParams.get('redirect_uri')).toBe('https://abcdefgh.dreamcontext.app/slack/oauth/A0ONE');
    expect(u.searchParams.get('user_scope')).toBeNull();
  });
});
