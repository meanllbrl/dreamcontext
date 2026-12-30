/**
 * Which kinds of data each GET endpoint READS (plan yeniden-indirme-kok C2): the one source of
 * truth the dashboard's query table (`dashboard/src/lib/queryKinds.ts`) is tested against. A
 * query is refreshed when one of its endpoint's kinds moves, so an entry here must name EVERY
 * kind its handler reads; a missing kind means a stale screen.
 *
 * Keys are path prefixes under `/api` (no query string); the longest matching prefix wins. No
 * Node import: the dashboard's tests read it.
 */
import type { KindSet } from './kinds.js';

export const ENDPOINT_KINDS: Readonly<Record<string, KindSet>> = {
  // Tasks (state/*.md and their side files), overrides live in the same set.
  '/tasks': { vault: ['tasks'] },
  '/tasks/containers': { vault: ['vault'] },
  '/tasks/sync-status': { vault: ['tasks', 'vault'] },
  '/tasks/token-status': { vault: ['vault'] },
  '/tasks/sync-jobs': { vault: ['tasks'] },
  '/task-overrides': { vault: ['tasks'] },
  '/taxonomy': { vault: ['tasks', 'knowledge'] },
  '/board': { vault: ['tasks'] },
  '/roadmap': { vault: ['tasks', 'vault'] },
  '/objectives': { vault: ['vault'] },

  // Knowledge and the brain graph.
  '/knowledge': { vault: ['knowledge'] },
  '/knowledge-assets': { vault: ['knowledge'] },
  '/knowledge/trash': { vault: ['knowledge'] },
  '/graph': { vault: ['knowledge', 'tasks', 'vault'] },
  '/recall': { vault: ['knowledge', 'tasks', 'vault'] },

  // The rest of the vault: theses, core (releases, changelog, people), lab, sleep, settings.
  '/theses': { vault: ['vault'] },
  '/releases': { vault: ['vault', 'tasks'] },
  '/releases/names': { vault: ['vault'] },
  '/changelog': { vault: ['vault'] },
  '/core': { vault: ['vault'] },
  '/council': { vault: ['vault'] },
  '/lab': { vault: ['vault'] },
  '/sleep': { vault: ['vault'] },
  '/sleep-eval': { vault: ['vault'] },
  '/config': { vault: ['vault'] },
  '/federation': { vault: ['vault'] },
  '/connections': { vault: ['vault'], global: ['connections', 'vaults'] },
  '/linked-repos': { global: ['connections'] },

  // Whiteboards and the design view built from them; Studio's own store.
  '/whiteboards': { vault: ['whiteboards'] },
  '/design': { vault: ['whiteboards'] },
  '/studio': { vault: ['studio'] },

  // The project's automations and team members, and the machine's.
  '/automations': { vault: ['automations'], global: ['automations', 'agents'] },
  '/automations/threads': { vault: ['automations'], global: ['threads', 'agents'] },
  '/automations/threads/unread': { vault: ['automations'], global: ['threads'] },
  '/agents': { vault: ['automations'], global: ['agents'] },
  '/agents/inbox': { vault: ['automations', 'inbox'], global: ['agents'] },
  '/threads': { global: ['threads', 'agents', 'vaults'] },

  // Apps: the vault's own, the machine's registry and the in-memory requests.
  // The card's member state reads the member's approval (its file, the approved texts); its
  // project name comes from the vault registry.
  '/apps': { vault: ['apps', 'automations'], global: ['agents', 'vaults'] },
  '/apps/requests': { vault: ['apps'] },
  '/apps/requests/waiting': { vault: ['apps'] },

  // Live chats, sessions and the Super's record.
  '/agent/sessions': { vault: ['live', 'super', 'automations'], global: ['agents'] },
  '/agent/live-chats': { global: ['live', 'supers', 'agents', 'runs'] },
  '/agent/teammates': { vault: ['super', 'automations'], global: ['agents'] },
  '/agent/task-progress': { vault: ['tasks', 'live'] },
  '/agent/super-questions': { vault: ['super'], global: ['supers'] },
  '/agent/super-stage': { vault: ['super', 'live'], global: ['supers'] },
  '/super': { vault: ['super'], global: ['supers'] },

  // The phone's Widgets board: the store, the App registry, every vault's Super and the refresh counter.
  '/widgets': { global: ['widgets', 'supers', 'vaults', 'threads', 'agents'] },

  // The machine's registry of projects.
  '/vaults': { global: ['vaults'] },
  '/launcher/status': { global: ['vaults'] },
  '/launcher/federation-graph': { global: ['vaults', 'connections'] },
  '/launcher/global-agents': { global: ['agents'] },
};

/** The kinds a GET of `path` (under `/api`, query string ignored) reads, by longest prefix; null when no entry covers it. */
export function endpointKinds(path: string): KindSet | null {
  const p = path.replace(/^\/api(?=\/)/, '').split('?')[0]!;
  let best: string | null = null;
  for (const prefix of Object.keys(ENDPOINT_KINDS)) {
    if (p !== prefix && !p.startsWith(`${prefix}/`)) continue;
    if (best === null || prefix.length > best.length) best = prefix;
  }
  return best === null ? null : ENDPOINT_KINDS[best]!;
}
