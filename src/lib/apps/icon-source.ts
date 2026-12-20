/**
 * The one answer to "which file is this App's icon": the owner's own logo on this Mac first
 * (`app-logo.ts`), else the icon the App's manifest names (PNG, JPEG or ICNS, already confined to
 * the App folder by `readManifest`). Every surface that draws an App's icon (the dashboard, the
 * phone's home-screen icon through the App's fixed link) asks here, so they never disagree.
 */

import { appLogoPath } from './app-logo.js';
import { readManifest } from './manifest.js';

export function appIconSource(home: string, rec: { configId?: string; root: string }, opts: { own?: boolean } = {}): string | null {
  // `own`: the App's own icon under the owner's logo (the Settings preview of "reset").
  const logo = opts.own ? null : appLogoPath(home, rec.configId);
  if (logo) return logo;
  const m = readManifest(rec.root);
  return m.ok ? m.manifest.icon : null;
}
