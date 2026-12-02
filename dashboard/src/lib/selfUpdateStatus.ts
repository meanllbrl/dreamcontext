// The Settings lines for the app's version and update channel (components/settings/AutoUpdateSetting.tsx).
// Pure: the view comes from GET /api/launcher/update-channel, the strings from the caller's t().
// The version source is the app's own update feed (the in-app updater), never npm.

/** GET /api/launcher/update-channel (src/server/routes/launcher.ts `updateChannelView`). */
export interface UpdateChannelView {
  channel: 'stable' | 'beta';
  appVersion: string | null;
  /** What the label names: the app's version, else this CLI's. */
  version: string;
  /** Short commit this build was made from; null when unstamped. */
  build: string | null;
  stableVersion: string | null;
  /** Off Beta, on a build newer than stable: it stays until stable passes it. */
  staysUntilStable: boolean;
  desktop: boolean;
}

/** The line under the Beta row: on, off, or off with the build in place staying (never a downgrade). */
export function channelStatusLine(v: UpdateChannelView, t: (k: string) => string): string {
  if (!v.desktop) return t('settings.beta.status.desktopOnly');
  if (v.channel === 'beta') return t('settings.beta.status.on');
  if (v.staysUntilStable && v.appVersion) return t('settings.beta.status.stays').replace('{installed}', v.appVersion);
  return t('settings.beta.status.off');
}

/** The copyable label: "dreamcontext 0.50.1 · Beta · 4701c8692" (channel as the owner knows it, build when stamped). */
export function versionLabel(v: Pick<UpdateChannelView, 'version' | 'build' | 'channel'>, t: (k: string) => string): string {
  const channel = t(v.channel === 'beta' ? 'settings.version.channel.beta' : 'settings.version.channel.stable');
  return ['dreamcontext ' + v.version, channel, v.build].filter(Boolean).join(' · ');
}
