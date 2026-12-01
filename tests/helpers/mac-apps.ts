/**
 * A scratch Mac for the Mac-wide Apps tests (apps-tek-yer): registered projects, apps in them,
 * and the duplicate pair this Mac already has (written past today's slug refusal).
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addVault } from '../../src/lib/vaults.js';
import { registerApp, registryPath, type AppRecord } from '../../src/lib/apps/registry.js';
import { appHash } from '../../src/lib/apps/bundle.js';

/** A registered project `<home>/<name>` with its brain; returns its real path. */
export function makeProject(home: string, name: string): string {
  const root = join(home, name);
  mkdirSync(join(root, '_dream_context'), { recursive: true });
  addVault(name, root, home);
  return realpathSync(root);
}

/** An own app of `project` with `manifest` (slug and name are filled in). */
export function makeApp(home: string, project: string, vault: string, slug: string, manifest: Record<string, unknown> = {}): AppRecord {
  const root = join(`${project}-apps`, slug);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({ slug, name: slug.toUpperCase(), ...manifest }));
  return registerApp(home, { projectRoot: project, vault, slug, name: slug.toUpperCase(), root });
}

/** A second record of `rec`'s slug in `project`, as the registry held it before the D3 refusal. */
export function addDuplicate(home: string, rec: AppRecord, project: string, vault: string, manifest: Record<string, unknown> = {}): AppRecord {
  const p = registryPath(home);
  const reg = JSON.parse(readFileSync(p, 'utf-8')) as { apps: AppRecord[] };
  const root = join(`${project}-apps`, rec.slug);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({ slug: rec.slug, name: `${rec.name} copy`, ...manifest }));
  const dup: AppRecord = { ...rec, projectRoot: project, vault, root: realpathSync(root), hash: appHash(project, rec.slug), name: `${rec.name} copy` };
  reg.apps.push(dup);
  writeFileSync(p, JSON.stringify(reg, null, 2));
  return dup;
}

/**
 * Publisher and installer sharing one test HOME stand for two Macs. Apps are Mac-wide (D3/D7), so
 * the publisher's own record would make an install here "already installed": `fn` runs with that
 * project's records out of the registry, and they come back after it (written raw: the slug
 * refusal would stop them).
 */
export async function onAnotherMac<T>(home: string, projectRoot: string, fn: () => T | Promise<T>): Promise<T> {
  const p = registryPath(home);
  const roots = new Set([projectRoot]);
  try { roots.add(realpathSync(projectRoot)); } catch { /* not on disk */ }
  const read = () => JSON.parse(readFileSync(p, 'utf-8')) as { apps: AppRecord[] };
  const reg = read();
  const theirs = reg.apps.filter((a) => roots.has(a.projectRoot));
  writeFileSync(p, JSON.stringify({ ...reg, apps: reg.apps.filter((a) => !roots.has(a.projectRoot)) }, null, 2));
  try { return await fn(); } finally {
    const now = read();
    writeFileSync(p, JSON.stringify({ ...now, apps: [...now.apps, ...theirs] }, null, 2));
  }
}
