/**
 * One agent's Slack app manifest (slack-uye-botlari C4): created with no event block, then updated
 * with the event URL on the Slack host; mentions in channels only (no DMs, no interactivity, no
 * Socket Mode, no token rotation); the OAuth return on the same host.
 */
import { describe, expect, it } from 'vitest';
import { slackAgentManifest, slackAgentName, slackHostUrls, slackOAuthReturn } from '../../src/lib/slack/manifest.js';
import { SLACK_BOT_EVENTS, SLACK_BOT_SCOPES } from '../../src/lib/slack/contract.js';

const HOST = 'abcdefgh.dreamcontext.app';
type M = {
  display_information: { name: string };
  features: { app_home: Record<string, boolean>; bot_user: { display_name: string } };
  oauth_config: { redirect_urls: string[]; scopes: { bot: string[] } };
  settings: Record<string, unknown> & { event_subscriptions?: { request_url: string; bot_events: string[] } };
};

describe('slack agent manifest', () => {
  it('the create form has no event block; DMs, interactivity, Socket Mode and rotation are off', () => {
    const m = slackAgentManifest('Acme Super', slackHostUrls(HOST)) as M;
    expect(m.settings.event_subscriptions).toBeUndefined();
    expect(m.settings).toMatchObject({ interactivity: { is_enabled: false }, socket_mode_enabled: false, token_rotation_enabled: false, org_deploy_enabled: false });
    expect(m.features.app_home).toEqual({ home_tab_enabled: false, messages_tab_enabled: false, messages_tab_read_only_enabled: false });
    expect(m.display_information.name).toBe('Acme Super');
    expect(m.features.bot_user.display_name).toBe('Acme Super');
  });

  it('asks only for the scopes the plan names (no DM, no customize)', () => {
    const m = slackAgentManifest('Acme Super', slackHostUrls(HOST)) as M;
    expect(m.oauth_config.scopes.bot).toEqual([...SLACK_BOT_SCOPES]);
    expect(m.oauth_config.scopes.bot.some((s) => s.startsWith('im:') || s === 'chat:write.customize')).toBe(false);
    expect(m.oauth_config.redirect_urls).toEqual([`https://${HOST}/slack/oauth`]);
  });

  it('the update carries the request URL on the Slack host and the channel events only', () => {
    const urls = slackHostUrls(HOST);
    const m = slackAgentManifest('Acme Super', urls, urls.events('A0APP')) as M;
    expect(m.settings.event_subscriptions).toEqual({ request_url: `https://${HOST}/slack/events/A0APP`, bot_events: [...SLACK_BOT_EVENTS] });
    expect(m.settings.event_subscriptions!.bot_events).not.toContain('message.im');
    expect(slackOAuthReturn(HOST, 'A0APP')).toBe(`https://${HOST}/slack/oauth/A0APP`);
    expect(slackOAuthReturn(HOST, 'A0APP').startsWith(urls.oauth + '/')).toBe(true);
  });

  it('names: the member\'s name, or the project\'s own; a clash adds the project; clean and at most 35', () => {
    expect(slackAgentName({ target: 'super', projectName: 'Acme' })).toBe('Acme');
    expect(slackAgentName({ target: 'funnel', memberName: 'Funnel Can', projectName: 'Acme' })).toBe('Funnel Can');
    expect(slackAgentName({ target: 'funnel', memberName: 'Funnel Can', projectName: 'Acme', clash: true })).toBe('Funnel Can (Acme)');
    expect(slackAgentName({ target: 'super', projectName: 'Acme', clash: true })).toBe('Acme agent');
    // No name says Super (owner 2026-12-13).
    expect(slackAgentName({ target: 'super', projectName: 'dreamcontext' })).not.toMatch(/Super/);
    expect(slackAgentName({ target: 'funnel', memberName: 'x'.repeat(80), projectName: 'Acme' }).length).toBeLessThanOrEqual(35);
    expect(slackAgentName({ target: 'funnel', memberName: 'a"b\nc: d<>', projectName: 'Acme' })).toBe('abc d');
    expect(slackAgentName({ target: 'funnel', memberName: '', projectName: 'Acme' })).toBe('funnel');
    expect(slackAgentName({ target: 'super', projectName: '' })).toBe('dreamcontext');
    expect(slackAgentName({ target: 'super', projectName: 'Çay Ödev' })).toBe('Çay Ödev');
  });
});
