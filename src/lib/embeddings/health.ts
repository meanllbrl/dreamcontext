/**
 * e5's one health state (plan anlamca-arama-geri C2). From 30 Nov to 15 Dec every e5 call threw inside
 * the tokenizer and each caller swallowed it (`.catch(() => null)`), so memory ran on keywords only and
 * nothing said so. The state is recorded at the two roots every e5 user goes through, never at a call site:
 *
 *   - model facts, in the embedder (load, query embed, passage embed): `~/.dreamcontext/embeddings/health.json`;
 *   - index facts, in `refreshEmbeddings`: `<contextRoot>/.embeddings/health.json`.
 *
 * The turn label, the SessionStart line and `doctor` all read it. It records and tells; it never blocks.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export type E5State = 'ok' | 'broken' | 'off';
/** Where a broken state was seen. `load` < `query`, `load` < `passage`; `index` is the vault's own. */
export type E5Stage = 'load' | 'query' | 'passage' | 'index';

export interface E5Health {
  state: 'ok' | 'broken';
  stage?: E5Stage;
  cause?: string;
  /** ISO time the state was entered. */
  at: string;
}

/** The model's file, read from HOME at every call (a test fakes HOME after import). */
export function modelHealthPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'embeddings', 'health.json');
}

/** One vault's index file. */
export function vaultHealthPath(contextRoot: string): string {
  return join(contextRoot, '.embeddings', 'health.json');
}

function read(path: string): E5Health | null {
  try {
    if (lstatSync(path).isSymbolicLink()) return null;
    const v = JSON.parse(readFileSync(path, 'utf-8')) as Partial<E5Health>;
    if (v.state !== 'ok' && v.state !== 'broken') return null;
    return { state: v.state, at: typeof v.at === 'string' ? v.at : '', ...(v.stage ? { stage: v.stage } : {}), ...(typeof v.cause === 'string' ? { cause: v.cause } : {}) };
  } catch {
    return null;
  }
}

/** Write `next` only when it differs; tmp per pid, then rename; a symlinked target is refused. Never throws. */
function write(path: string, next: E5Health): void {
  try {
    const cur = read(path);
    if (cur && cur.state === next.state && cur.stage === next.stage && cur.cause === next.cause) return;
    try {
      if (lstatSync(path).isSymbolicLink()) return;
    } catch { /* absent */ }
    try {
      if (lstatSync(dirname(path)).isSymbolicLink()) return;
    } catch {
      mkdirSync(dirname(path), { recursive: true });
    }
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next)}\n`);
    try {
      renameSync(tmp, path);
    } catch {
      rmSync(tmp, { force: true });
    }
  } catch { /* health is best effort: it never breaks the call it describes */ }
}

/** A cause kept to one short line (the SessionStart line carries it). */
export function shortCause(cause: unknown): string {
  const s = cause instanceof Error ? cause.message : String(cause ?? '');
  const line = s.split('\n').map((l) => l.trim()).find(Boolean) ?? 'unknown error';
  return line.length > 140 ? `${line.slice(0, 137)}...` : line;
}

/**
 * The stages an `ok` at `stage` proves healthy. A query and a passage embed run the same loaded model and
 * tokenizer, so either one working clears both (and the load): after a repair, the one `embed refresh` that
 * works must clear a query fault `doctor` recorded meanwhile. A load alone proves no embed.
 */
function clears(stage: E5Stage): E5Stage[] {
  return stage === 'load' ? ['load'] : stage === 'index' ? ['index'] : ['load', 'query', 'passage'];
}

function recordOk(path: string, stage: E5Stage): void {
  const cur = read(path);
  if (cur === null) { write(path, { state: 'ok', at: new Date().toISOString() }); return; }
  if (cur.state === 'ok') return;
  if (cur.stage && !clears(stage).includes(cur.stage)) return;
  write(path, { state: 'ok', at: new Date().toISOString() });
}

function recordBroken(path: string, stage: E5Stage, cause: unknown): void {
  const cur = read(path);
  const c = shortCause(cause);
  // Keep the first time it broke: "broken since <at>".
  const at = cur?.state === 'broken' ? cur.at : new Date().toISOString();
  write(path, { state: 'broken', stage, cause: c, at });
}

// ─── Model facts (the embedder) ──────────────────────────────────────────────

export function recordModelOk(stage: 'load' | 'query' | 'passage', home?: string): void {
  recordOk(modelHealthPath(home), stage);
}
export function recordModelBroken(stage: 'load' | 'query' | 'passage', cause: unknown, home?: string): void {
  recordBroken(modelHealthPath(home), stage, cause);
}
export function readModelHealth(home?: string): E5Health | null {
  return read(modelHealthPath(home));
}

// ─── Index facts (refreshEmbeddings) ─────────────────────────────────────────

export function recordVaultOk(contextRoot: string): void {
  recordOk(vaultHealthPath(contextRoot), 'index');
}
export function recordVaultBroken(contextRoot: string, cause: unknown): void {
  recordBroken(vaultHealthPath(contextRoot), 'index', cause);
}
export function readVaultHealth(contextRoot: string): E5Health | null {
  return read(vaultHealthPath(contextRoot));
}
/** Drop the vault's index record (doctor, in a vault without a usable index: nothing there would ever clear it). */
export function clearVaultHealth(contextRoot: string): void {
  try { rmSync(vaultHealthPath(contextRoot), { force: true }); } catch { /* best effort */ }
}

/**
 * The broken record the SessionStart line shows for this vault, model first; null = not broken. Both records
 * count only in a vault with a usable e5 index (`hasIndex`): a vault without one runs on keywords by design,
 * `doctor` calls it off there (and drops a leftover vault record), never broken, and nothing in it would
 * ever clear a stale record.
 */
export function brokenE5(contextRoot: string, home?: string, hasIndex = true): E5Health | null {
  if (!hasIndex) return null;
  const m = readModelHealth(home);
  if (m?.state === 'broken') return m;
  const v = readVaultHealth(contextRoot);
  return v?.state === 'broken' ? v : null;
}

/** The SessionStart line (one line, no colour), or null when e5 is not broken. */
export function e5WarningLine(contextRoot: string, home?: string, hasIndex = true): string | null {
  const b = brokenE5(contextRoot, home, hasIndex);
  if (!b) return null;
  const since = b.at ? b.at.slice(0, 16).replace('T', ' ') : 'recently';
  return `⚠ Semantic memory search is broken since ${since}: ${b.cause ?? 'unknown error'}. Memory runs on keywords only; run dreamcontext doctor.`;
}
