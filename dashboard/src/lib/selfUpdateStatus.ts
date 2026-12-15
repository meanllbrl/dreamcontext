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
  /** 'local' for a build made on this Mac, 'github' for a published one; null when not recorded. */
  source?: string | null;
  /** The last "Check for updates" result (src/lib/app-update-check.ts). */
  lastCheck?: AppUpdateCheckView | null;
  /** A newer bundle is on disk than the one running: quit and reopen finishes the update. */
  restartToFinish?: boolean;
  installedVersion?: string | null;
}

export interface AppUpdateCheckView {
  checkedAt: number;
  running: string;
  published: string | null;
  channel: 'stable' | 'beta';
  state: 'current' | 'installing' | 'installed' | 'error';
  message?: string;
}

export type UpdateStatusTone = 'ok' | 'busy' | 'warn' | 'muted';

/** "just now", "3 min ago", "2 h ago", "4 days ago": how long since the last check. */
export function checkedAgo(at: number, now: number, t: (k: string) => string): string {
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 1) return t('settings.update.ago.now');
  if (min < 60) return t('settings.update.ago.min').replace('{n}', String(min));
  const h = Math.round(min / 60);
  if (h < 24) return t('settings.update.ago.h').replace('{n}', String(h));
  return t('settings.update.ago.d').replace('{n}', String(Math.round(h / 24)));
}

/**
 * The Software update card's status line, from the view and whether a click is checking right now.
 * A newer bundle on disk wins (the owner only has to reopen), then a check in progress, then the
 * last recorded result. An install the record says is on its way but that left no bundle after
 * ten minutes reads as not checked, so the button is offered again.
 */
export function updateStatusLine(
  v: Pick<UpdateChannelView, 'restartToFinish' | 'installedVersion' | 'lastCheck' | 'appVersion' | 'version'>,
  checking: boolean,
  now: number,
  t: (k: string) => string,
): { text: string; tone: UpdateStatusTone } {
  if (v.restartToFinish && v.installedVersion) return { text: t('settings.update.restart').replace('{v}', v.installedVersion), tone: 'warn' };
  if (checking) return { text: t('settings.update.checking'), tone: 'busy' };
  const c = v.lastCheck;
  if (!c) return { text: t('settings.update.never'), tone: 'muted' };
  const ago = checkedAgo(c.checkedAt, now, t);
  if (c.state === 'installing' && now - c.checkedAt < 10 * 60_000) {
    return { text: t('settings.update.installing').replace('{v}', c.published ?? ''), tone: 'busy' };
  }
  if (c.state === 'error') return { text: c.message ?? t('settings.update.failed'), tone: 'warn' };
  if (c.state === 'current' || c.state === 'installed') {
    return { text: t('settings.update.current').replace('{ago}', ago), tone: 'ok' };
  }
  return { text: t('settings.update.never'), tone: 'muted' };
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
