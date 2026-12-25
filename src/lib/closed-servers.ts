// The record a closed dev server leaves (src/server/idle-dev-servers.ts writes it): its agent is
// told once, on its next turn (`hook user-prompt-submit`), and the chat's shelf drops the pinned
// address (`GET /api/agent/session-facts`). One file per closing; telling the agent renames it, so
// two hooks never say the same thing twice.

import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface ClosedServer {
  /** The chat it belonged to: its tab id and every session id seen for it. */
  ids: string[];
  /** As typed: `next dev -p 3071`. */
  command: string;
  cwd: string | null;
  ports: number[];
  memMb: number;
  /** Epoch ms. */
  at: number;
}

/** As long as a pin is kept by the window: past it no pin is left to drop. */
export const CLOSED_SERVER_TTL_MS = 30 * 24 * 60 * 60_000;
const TOLD = '.told.json';

export function closedServersDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'closed-servers');
}

export function recordClosedServer(rec: ClosedServer, home: string = homedir()): void {
  const dir = closedServersDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of filesIn(dir)) {
    const at = Number(f.split('-')[0]);
    if (at < rec.at - CLOSED_SERVER_TTL_MS) rmSync(join(dir, f), { force: true });
  }
  writeFileSync(join(dir, `${rec.at}-${rec.ports[0] ?? 0}.json`), JSON.stringify(rec), { mode: 0o600 });
}

function filesIn(dir: string): string[] {
  try { return readdirSync(dir).filter((f) => /^\d+-\d+(?:\.told)?\.json$/.test(f)).sort(); } catch { return []; }
}

function read(path: string): ClosedServer | null {
  try {
    const r = JSON.parse(readFileSync(path, 'utf-8')) as ClosedServer;
    return Array.isArray(r.ids) && Array.isArray(r.ports) && typeof r.at === 'number' && typeof r.command === 'string' ? r : null;
  } catch { return null; }
}

const isOf = (r: ClosedServer, ids: readonly (string | null | undefined)[]): boolean => ids.some((id) => !!id && r.ids.includes(id));

/** Every server closed under this chat, told or not. */
export function closedServersOf(ids: readonly (string | null | undefined)[], home: string = homedir()): ClosedServer[] {
  const dir = closedServersDir(home);
  return filesIn(dir).map((f) => read(join(dir, f))).filter((r): r is ClosedServer => !!r && isOf(r, ids));
}

export function closedServerLine(r: ClosedServer): string {
  const one = (s: string): string => s.replace(/[\x00-\x1f\x7f`]/g, ' ').trim();
  const mem = r.memMb >= 1024 ? `${(r.memMb / 1024).toFixed(1)} GB` : `${Math.round(r.memMb)} MB`;
  return `[dreamcontext] The app closed your idle dev server because the Mac ran short of memory (it did not crash): \`${one(r.command)}\` in ${r.cwd ? `\`${one(r.cwd)}\`` : 'an unknown folder'}, port ${r.ports.join(', ')}, ${mem}. Its pinned address was removed. Start it again (and pin it again) only when you need it now; if not, this needs no action and no mention.`;
}

/** The lines this chat's agent has not been told yet, marked told. */
export function takeClosedServerLines(ids: readonly (string | null | undefined)[], home: string = homedir()): string[] {
  const dir = closedServersDir(home);
  const out: string[] = [];
  for (const f of filesIn(dir)) {
    if (f.endsWith(TOLD)) continue;
    const rec = read(join(dir, f));
    if (!rec || !isOf(rec, ids)) continue;
    try { renameSync(join(dir, f), join(dir, f.replace(/\.json$/, TOLD))); } catch { continue; }
    out.push(closedServerLine(rec));
  }
  return out;
}
