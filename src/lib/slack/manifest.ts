/**
 * The Slack app's manifest (slack-izin-profili D1, build notes): one prefilled link creates the
 * project's app; the owner only presses Create and Install, then copies the two tokens.
 *
 * Socket Mode (no public URL), mentions and DMs only, interactivity off, no token rotation.
 */

/** The app's name as Slack shows it: at most 35 characters. */
export function slackAppName(projectName: string): string {
  const clean = String(projectName ?? '').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim();
  const name = `dreamcontext · ${clean || 'proje'}`;
  return name.length > 35 ? name.slice(0, 35).trimEnd() : name;
}

const yamlString = (s: string): string => JSON.stringify(s);

/** The manifest as YAML (Slack's create-from-manifest link takes YAML). */
export function slackManifestYaml(projectName: string): string {
  const name = slackAppName(projectName);
  return [
    'display_information:',
    `  name: ${yamlString(name)}`,
    `  description: ${yamlString('Ajanların Slack kanallarında cevap verir.')}`,
    'features:',
    '  app_home:',
    '    home_tab_enabled: false',
    '    messages_tab_enabled: true',
    '    messages_tab_read_only_enabled: false',
    '  bot_user:',
    `    display_name: ${yamlString(name.slice(0, 80))}`,
    '    always_online: true',
    'oauth_config:',
    '  scopes:',
    '    bot:',
    '      - app_mentions:read',
    '      - channels:history',
    '      - groups:history',
    '      - im:history',
    '      - chat:write',
    '      - chat:write.customize',
    '      - users:read',
    '      - channels:read',
    '      - groups:read',
    'settings:',
    '  event_subscriptions:',
    '    bot_events:',
    '      - app_mention',
    '      - message.im',
    '  interactivity:',
    '    is_enabled: false',
    '  org_deploy_enabled: false',
    '  socket_mode_enabled: true',
    '  token_rotation_enabled: false',
    '',
  ].join('\n');
}

/** The one link that opens Slack's "create an app" page with the manifest filled in. */
export function slackManifestLink(projectName: string): string {
  return `https://api.slack.com/apps?new_app=1&manifest_yaml=${encodeURIComponent(slackManifestYaml(projectName))}`;
}
