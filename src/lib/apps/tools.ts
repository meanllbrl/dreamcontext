/**
 * The app tools as THIS Mac sees them (app-araclari plan r3 K1, §3d; apps-tek-yer C7): the tools
 * of every app installed on this Mac, whatever project it works in (`listApps` → `readManifest`),
 * and the apps the caller's catalog says its project has that are not on this Mac. Nothing from
 * the catalog is ever callable, and a catalog entry carries titles only.
 *
 * One exception (C6, G3): an app's own assistant (`DREAMCONTEXT_AGENT_CHAT=app-<slug>`) keeps
 * today's scope, the apps of its own project. The marker comes from the env, or from
 * {@link withAppChat} where a server answers for a chat (hybrid recall through the dashboard).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { callerProjectRoot, listApps, projectOfRecord, type AppRecord } from './registry.js';
import { readManifest, effectOf, toolTimeoutSec, type ActionParam, type ToolEffect } from './manifest.js';
import { readCatalog, type CatalogTool } from './catalog.js';
import { sharedWithMe } from './share/shared.js';

export interface InstalledTool {
  id: string;
  title: string;
  effect: ToolEffect;
  usesAgent: boolean;
  method: string;
  does?: string;
  output?: string;
  input?: string;
  params?: Record<string, ActionParam>;
  topics?: string[];
  timeoutSec: number;
}

export interface InstalledApp {
  slug: string;
  name: string;
  /** The project the app works in (its vault name now); null: no registered project there. */
  project: string | null;
  /** Another app on this Mac has the same slug: a command must name `--project <project>`. */
  duplicate?: true;
  tools: InstalledTool[];
}

export interface NotInstalledApp {
  slug: string;
  name: string;
  does: string;
  repo: string;
  /** true / false from a fresh offline snapshot of "Shared with you"; null = not known. */
  sharedWithMe: boolean | null;
  publishedBy: string | null;
  tools: CatalogTool[];
}

export interface ToolList {
  installed: InstalledApp[];
  notInstalled: NotInstalledApp[];
}

const APP_CHAT_RE = /^app-[a-z0-9][a-z0-9-]{0,79}$/;
const appChatScope = new AsyncLocalStorage<string>();

/** Run `fn` as the app chat `marker` names (`app-<slug>`); anything else runs unscoped. */
export function withAppChat<T>(marker: string | null | undefined, fn: () => T): T {
  return marker && APP_CHAT_RE.test(marker) ? appChatScope.run(marker, fn) : fn();
}

/** The app chat this call runs for (`app-<slug>`), or null. */
export function currentAppChat(env: NodeJS.ProcessEnv = process.env): string | null {
  const scoped = appChatScope.getStore();
  if (scoped) return scoped;
  const v = (env.DREAMCONTEXT_AGENT_CHAT ?? '').trim();
  return APP_CHAT_RE.test(v) ? v : null;
}

/**
 * The app chat this process runs for, as the field every client of `POST /api/recall/prompt`
 * sends (the hook's prompt recall and `memory recall` alike): the server scopes its app docs by it.
 */
export function appChatField(env: NodeJS.ProcessEnv = process.env): { appChat?: string } {
  const c = currentAppChat(env);
  return c ? { appChat: c } : {};
}

/** The records an agent sees: the whole Mac, or its own project's in an app chat (C6). */
export function visibleApps(home: string, callerContextRoot: string, env: NodeJS.ProcessEnv = process.env): AppRecord[] {
  return currentAppChat(env) ? listApps(home, callerProjectRoot(callerContextRoot)) : listApps(home);
}

/** A catalog entry the Mac already has: a record installed from, or published to, that repo (D7). */
export function onThisMac(records: readonly AppRecord[], repo: string): boolean {
  const r = repo.toLowerCase();
  return records.some((a) => a.source?.fullName?.toLowerCase() === r || a.publish?.fullName?.toLowerCase() === r);
}

export function macAppTools(home: string, callerContextRoot: string, env: NodeJS.ProcessEnv = process.env): ToolList {
  const records = visibleApps(home, callerContextRoot, env);
  const bySlug = new Map<string, number>();
  for (const r of records) bySlug.set(r.slug, (bySlug.get(r.slug) ?? 0) + 1);
  const installed: InstalledApp[] = [];
  for (const rec of records) {
    const m = readManifest(rec.root);
    if (!m.ok) continue;
    installed.push({
      slug: rec.slug,
      name: m.manifest.name,
      project: projectOfRecord(home, rec)?.vault ?? null,
      ...((bySlug.get(rec.slug) ?? 0) > 1 ? { duplicate: true as const } : {}),
      tools: m.manifest.actions.map((a) => ({
        id: a.id, title: a.title, effect: effectOf(a), usesAgent: a.usesAgent === true, method: a.method,
        ...(a.does ? { does: a.does } : {}),
        ...(a.output ? { output: a.output } : {}),
        ...(a.input ? { input: a.input } : {}),
        ...(a.params ? { params: a.params } : {}),
        ...(a.topics ? { topics: a.topics } : {}),
        timeoutSec: toolTimeoutSec(a),
      })),
    });
  }
  // Not on this Mac: the caller's catalog minus every app the Mac has (by its repo, D7), and minus
  // a slug the caller's own project holds (today's rule: an app installed here wins over its entry).
  const all = listApps(home);
  const here = new Set(listApps(home, callerProjectRoot(callerContextRoot)).map((r) => r.slug));
  const notInstalled: NotInstalledApp[] = readCatalog(callerContextRoot)
    .filter((e) => !here.has(e.slug) && !onThisMac(all, e.repo))
    .map((e) => ({ slug: e.slug, name: e.name, does: e.does, repo: e.repo, sharedWithMe: sharedWithMe(home, e.repo), publishedBy: e.publishedBy, tools: e.tools }));
  return { installed, notInstalled };
}

/** The command words that name this app: `<slug>`, plus `--project <vault>` for a duplicate slug. */
export function appArgs(app: Pick<InstalledApp, 'slug' | 'project' | 'duplicate'>): string {
  if (!app.duplicate || !app.project) return app.slug;
  // A vault name may hold a space or a quote: one shell word either way.
  const v = /^[A-Za-z0-9._-]+$/.test(app.project) ? app.project : `'${app.project.replace(/'/g, `'\\''`)}'`;
  return `${app.slug} --project ${v}`;
}

/** A tool's distinct id: `<slug>/<tool>`, or `<vault>/<slug>/<tool>` for a duplicate slug. */
export function toolDocId(app: Pick<InstalledApp, 'slug' | 'project' | 'duplicate'>, toolId: string): string {
  return app.duplicate ? `${app.project ?? '?'}/${app.slug}/${toolId}` : `${app.slug}/${toolId}`;
}
