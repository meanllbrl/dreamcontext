/**
 * The prefilled app link (slack-izin-profili D1, build notes; criterion 9): the link carries the
 * whole manifest, Socket Mode on, mentions and DMs only, interactivity and token rotation off.
 */
import { describe, expect, it } from 'vitest';
import { slackAppName, slackManifestLink, slackManifestYaml } from '../../src/lib/slack/manifest.js';

describe('slack manifest', () => {
  it('the create link carries the manifest YAML whole', () => {
    const link = new URL(slackManifestLink('Acme Funnel'));
    expect(link.origin + link.pathname).toBe('https://api.slack.com/apps');
    expect(link.searchParams.get('new_app')).toBe('1');
    expect(link.searchParams.get('manifest_yaml')).toBe(slackManifestYaml('Acme Funnel'));
  });

  it('asks only for the scopes and events the plan names', () => {
    const y = slackManifestYaml('Acme');
    for (const s of ['app_mentions:read', 'channels:history', 'groups:history', 'im:history', 'chat:write', 'chat:write.customize', 'users:read', 'channels:read', 'groups:read']) expect(y).toContain(`      - ${s}\n`);
    const scopes = y.split('    bot:\n')[1].split('settings:')[0].trim().split('\n');
    expect(scopes).toHaveLength(9);
    expect(y).toContain('      - app_mention\n      - message.im\n');
    expect(y).toContain('  socket_mode_enabled: true');
    expect(y).toContain('  token_rotation_enabled: false');
    expect(y).toContain('  interactivity:\n    is_enabled: false');
    expect(y).toContain('    messages_tab_enabled: true\n    messages_tab_read_only_enabled: false');
  });

  it('the name is clean and at most 35 characters; quotes cannot break the YAML', () => {
    expect(slackAppName('Acme')).toBe('dreamcontext · Acme');
    expect(slackAppName('x'.repeat(80)).length).toBeLessThanOrEqual(35);
    expect(slackAppName('a"b\nc: d')).toBe('dreamcontext · abc d');
    expect(slackAppName('')).toBe('dreamcontext · proje');
    expect(slackManifestYaml('Çay Ödev')).toContain('name: "dreamcontext · Çay Ödev"');
  });
});
