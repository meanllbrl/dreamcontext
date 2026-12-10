/**
 * `GET /api/changes?vaults=<name,name>` (plan yeniden-indirme-kok C2): one small answer per poll,
 * `{ global: {kind: rev}, vaults: {name: {kind: rev}}, at }`. A window asks it every 5 s while
 * focused and re-reads a list only when its kind's rev moved, instead of re-downloading every
 * list every 15 s.
 *
 * `vaults` are registry NAMES only (never a path); an unknown name is skipped. A phone socket
 * gets only the projects exposed to it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { listVaults } from '../../lib/vaults.js';
import { computeChanges } from '../../lib/live-data/change-stamps.js';
import { sendJson, sendError } from '../middleware.js';
import { isMacExposed, isPhoneSocket } from '../phone-origin.js';
import { serverCounters } from '../live-revs.js';

/** At most this many vault names per ask (a window shows a handful). */
const MAX_VAULTS = 32;

export async function handleChangesGet(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    const names = (url.searchParams.get('vaults') ?? '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, MAX_VAULTS);
    const phone = isPhoneSocket(req);
    const registry = listVaults().filter((v) => !phone || isMacExposed(v.name));
    const byName = new Map(registry.map((v) => [v.name, join(v.path, '_dream_context')]));
    const asked = [...new Set(names)].flatMap((name) => {
      const contextRoot = byName.get(name);
      return contextRoot ? [{ name, contextRoot }] : [];
    });
    const answer = await computeChanges(asked, registry.map((v) => join(v.path, '_dream_context')), { counters: serverCounters });
    sendJson(res, 200, answer);
  } catch (err) {
    console.error(`[changes] ${(err as Error)?.message ?? String(err)}`);
    sendError(res, 500, 'changes_failed', 'The change numbers could not be read.');
  }
}
