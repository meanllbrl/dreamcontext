// Preserve every session transcript of the owner's vaults before the 30-day expiry takes more of
// them (plan hafiza-en-iyi W1, criterion 3).
//
//   vite-node --script scripts/memory-eval/bench/preserve.ts [--dry]
//
// Sources: Claude Code transcripts (~/.claude/projects/**.jsonl and every account under
// ~/.dreamcontext/claude-accounts/*/projects/, sub-agent files included) and Codex rollouts
// (~/.codex/sessions/**/rollout-*.jsonl). A file belongs to a vault by the working folder it records
// (`cwd`): inside a vault's project folder from ~/.dreamcontext/vaults.json, inside a repo one of those
// vaults links (state/.config.json linkedRepos + ~/.dreamcontext/linked-repos.json), or a git worktree
// of either (its `.git` file's gitdir names the main repo; a removed worktree under ~/.claude-worktrees
// is matched by its folder name's repo prefix). Excluded by rule: a cwd under the system temp folder,
// /private/var, /var/folders, /tmp, or ~/.dreamcontext/eval-frozen (eval and judge sessions).
//
// Each file is cloned (APFS clone where the disk allows, else copied) to
// <store>/transcripts/<host>/<vault>/<root>/<path under the root>, mode 0600, and listed in
// <store>/transcripts/manifest.json with its sha256. A file already there with the same sha is
// skipped, so a second run clones nothing new. Prints counts only, never a line of a transcript.
// $0: no model call, no network.

import { chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { Args, isMain, mkdir0700, sha256File, write0600 } from '../lib.js';
import { ensureFreeSpace, isInside, storePaths } from './paths.js';

export type PreserveHost = 'claude' | 'codex';

export interface SourceRoot { host: PreserveHost; label: string; dir: string }

export interface VaultPlace { vault: string; paths: string[] }

export interface ManifestEntry { sha256: string; bytes: number; host: PreserveHost; vault: string; source: string; via: MapVia; clonedAt: string }
export interface Manifest { version: 1; updatedAt: string; files: Record<string, ManifestEntry> }

export type MapVia = 'vault' | 'linked-repo' | 'worktree' | 'worktree-name';

export interface PreserveCounts { found: number; cloned: number; skipped: number }
export interface PreserveReport {
  perVault: Record<string, Record<PreserveHost, PreserveCounts>>;
  excludedTemp: number;
  unmapped: number;
  noCwd: number;
  dry: boolean;
}

// ─── where things are ───────────────────────────────────────────────────────

export function sourceRoots(home: string = homedir()): SourceRoot[] {
  const out: SourceRoot[] = [];
  const cp = join(home, '.claude', 'projects');
  if (existsSync(cp)) out.push({ host: 'claude', label: 'default', dir: cp });
  const acc = join(home, '.dreamcontext', 'claude-accounts');
  if (existsSync(acc)) {
    for (const a of readdirSync(acc)) {
      const d = join(acc, a, 'projects');
      if (existsSync(d)) out.push({ host: 'claude', label: a, dir: d });
    }
  }
  const cx = join(home, '.codex', 'sessions');
  if (existsSync(cx)) out.push({ host: 'codex', label: 'sessions', dir: cx });
  // Account folders usually link `projects` to ~/.claude/projects: one real folder is read once,
  // or every transcript would be cloned and mined once per account.
  const seen = new Set<string>();
  return out.filter((r) => {
    const real = safeReal(r.dir);
    if (seen.has(real)) return false;
    seen.add(real);
    return true;
  });
}

/**
 * An APFS clone (`cp -c`: clonefile), so preserving the owner's transcripts costs no disk. Node's
 * COPYFILE_FICLONE silently falls back to a full copy on macOS (measured: 13 GB written for 14 GB
 * of transcripts) and COPYFILE_FICLONE_FORCE is ENOSYS there. Elsewhere, a plain copy.
 */
export function cloneFile(src: string, dst: string): void {
  if (process.platform === 'darwin') {
    execFileSync('/bin/cp', ['-c', src, dst], { stdio: 'ignore' });
    return;
  }
  copyFileSync(src, dst);
}

const safeReal = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };
const readJson = (p: string): unknown => { try { return JSON.parse(readFileSync(p, 'utf-8')); } catch { return null; } };

/** Each registered vault with its project folder and the local paths of the repos it links. */
export function vaultPlaces(home: string = homedir()): VaultPlace[] {
  const v = readJson(join(home, '.dreamcontext', 'vaults.json')) as { vaults?: Array<{ name?: unknown; path?: unknown }> } | null;
  const reg = (readJson(join(home, '.dreamcontext', 'linked-repos.json')) as { repos?: Record<string, unknown> } | null)?.repos ?? {};
  const out: VaultPlace[] = [];
  for (const e of v?.vaults ?? []) {
    if (typeof e?.name !== 'string' || typeof e?.path !== 'string' || !e.path) continue;
    const paths = [safeReal(e.path)];
    const cfg = readJson(join(e.path, '_dream_context', 'state', '.config.json')) as { linkedRepos?: Array<{ gitRemoteUrl?: unknown }> } | null;
    for (const r of cfg?.linkedRepos ?? []) {
      const p = typeof r?.gitRemoteUrl === 'string' ? reg[r.gitRemoteUrl] : undefined;
      if (typeof p === 'string' && p) paths.push(safeReal(p));
    }
    out.push({ vault: e.name, paths: [...new Set(paths)] });
  }
  return out;
}

/** The first `"cwd":"…"` of a transcript (Claude lines and Codex session_meta both carry one); reads at most 1 MB. */
export function cwdOf(path: string, max = 1 << 20): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(Math.min(max, 64 * 1024));
    let text = '';
    let pos = 0;
    while (pos < max) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      text += buf.subarray(0, n).toString('utf-8');
      pos += n;
      const m = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
      if (m) return JSON.parse(`"${m[1]}"`) as string;
    }
    return null;
  } catch { return null; } finally { if (fd !== null) closeSync(fd); }
}

const TEMP_ROOTS = (): string[] => [...new Set([tmpdir(), safeReal(tmpdir()), process.env.TMPDIR ?? '', '/private/var', '/var/folders', '/tmp', '/private/tmp'].filter(Boolean).map((p) => p.replace(/\/+$/, '')))];

export function isTempCwd(cwd: string, home: string = homedir(), roots: readonly string[] = TEMP_ROOTS()): boolean {
  const c = resolve(cwd);
  if (roots.some((t) => isInside(c, t) || isInside(safeReal(c), t))) return true;
  return isInside(c, join(home, '.dreamcontext', 'eval-frozen'));
}

/** The main repo of a git worktree folder (its `.git` file's gitdir: `<main>/.git/worktrees/<n>`), or null. */
export function worktreeMain(cwd: string): string | null {
  let d = resolve(cwd);
  for (;;) {
    const g = join(d, '.git');
    try {
      const st = lstatSync(g);
      if (st.isDirectory()) return null; // a main repo, not a worktree
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(g, 'utf-8'));
        if (!m) return null;
        const gitdir = resolve(d, m[1]!.trim());
        const parts = gitdir.split(sep);
        const at = parts.lastIndexOf('worktrees');
        if (at < 1 || parts[at - 1] !== '.git') return null;
        return safeReal(parts.slice(0, at - 1).join(sep) || sep);
      }
    } catch { /* not here */ }
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** Which vault a working folder belongs to (the longest matching place wins), or null. */
export function vaultOfCwd(cwd: string, places: readonly VaultPlace[], home: string = homedir()): { vault: string; via: MapVia } | null {
  const pick = (p: string): { vault: string; via: MapVia; len: number } | null => {
    let best: { vault: string; via: MapVia; len: number } | null = null;
    for (const v of places) {
      for (let i = 0; i < v.paths.length; i++) {
        const root = v.paths[i]!;
        if (isInside(p, root) && (best === null || root.length > best.len)) best = { vault: v.vault, via: i === 0 ? 'vault' : 'linked-repo', len: root.length };
      }
    }
    return best;
  };
  const c = existsSync(cwd) ? safeReal(cwd) : resolve(cwd);
  const direct = pick(c);
  if (direct) return { vault: direct.vault, via: direct.via };
  if (existsSync(cwd)) {
    const main = worktreeMain(cwd);
    if (main) { const w = pick(main); if (w) return { vault: w.vault, via: 'worktree' }; }
  }
  // A removed worktree: ~/.claude-worktrees/<repo folder name>-<branch>/…
  const wt = join(home, '.claude-worktrees');
  if (isInside(c, wt) && c !== wt) {
    const first = relative(wt, c).split(sep)[0]!;
    let best: { vault: string; len: number } | null = null;
    for (const v of places) for (const root of v.paths) {
      const name = basename(root);
      if ((first === name || first.startsWith(`${name}-`)) && (!best || name.length > best.len)) best = { vault: v.vault, len: name.length };
    }
    if (best) return { vault: best.vault, via: 'worktree-name' };
  }
  return null;
}

export function walkJsonl(dir: string, host: PreserveHost): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const abs = join(d, n);
      let st;
      try { st = lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(abs);
      else if (st.isFile() && n.endsWith('.jsonl') && (host === 'claude' || n.startsWith('rollout-'))) out.push(abs);
    }
  };
  walk(dir);
  return out.sort();
}

const vaultDir = (v: string): string => v.replace(/[^\w.-]+/g, '_');

// ─── the run ────────────────────────────────────────────────────────────────

export interface PreserveOptions {
  home?: string;
  dry?: boolean;
  /** Where transcripts go (default <store>/transcripts). */
  out?: string;
  freeSpace?: (dir: string) => number;
  now?: () => string;
  /** Temp roots excluded by rule (default the system temp folder, /private/var, /var/folders, /tmp). */
  tempRoots?: readonly string[];
}

export function preserve(o: PreserveOptions = {}): PreserveReport {
  const home = o.home ?? homedir();
  const out = o.out ?? storePaths().transcripts;
  const manifestPath = join(out, 'manifest.json');
  ensureFreeSpace(undefined, o.freeSpace, existsSync(out) ? out : dirname(out));
  const now = o.now ?? (() => new Date().toISOString());
  const places = vaultPlaces(home);
  const manifest: Manifest = (readJson(manifestPath) as Manifest | null) ?? { version: 1, updatedAt: now(), files: {} };
  const report: PreserveReport = { perVault: {}, excludedTemp: 0, unmapped: 0, noCwd: 0, dry: o.dry === true };
  const count = (vault: string, host: PreserveHost): PreserveCounts => {
    const v = (report.perVault[vault] ??= { claude: { found: 0, cloned: 0, skipped: 0 }, codex: { found: 0, cloned: 0, skipped: 0 } });
    return v[host];
  };
  if (!o.dry) mkdir0700(out);

  for (const root of sourceRoots(home)) {
    for (const src of walkJsonl(root.dir, root.host)) {
      const cwd = cwdOf(src);
      if (cwd === null) { report.noCwd++; continue; }
      if (isTempCwd(cwd, home, o.tempRoots)) { report.excludedTemp++; continue; }
      const m = vaultOfCwd(cwd, places, home);
      if (!m) { report.unmapped++; continue; }
      const c = count(m.vault, root.host);
      c.found++;
      const rel = join(root.host, vaultDir(m.vault), root.label, relative(root.dir, src)).split(sep).join('/');
      const dst = join(out, rel);
      const sha = sha256File(src);
      if (existsSync(dst) && manifest.files[rel]?.sha256 === sha && sha256File(dst) === sha) { c.skipped++; continue; }
      if (o.dry) { c.cloned++; continue; }
      mkdir0700(dirname(dst));
      cloneFile(src, dst);
      chmodSync(dst, 0o600);
      const got = sha256File(dst);
      if (got !== sha) throw new Error(`a cloned transcript changed while it was copied (${rel}): run again`);
      manifest.files[rel] = { sha256: sha, bytes: statSync(dst).size, host: root.host, vault: m.vault, source: src, via: m.via, clonedAt: now() };
      c.cloned++;
    }
  }
  if (!o.dry) { manifest.updatedAt = now(); write0600(manifestPath, JSON.stringify(manifest, null, 2)); }
  return report;
}

export function reportLines(r: PreserveReport): string[] {
  const lines = [`preserve${r.dry ? ' (dry run: nothing written)' : ''}:`];
  for (const [v, hosts] of Object.entries(r.perVault).sort()) {
    for (const h of ['claude', 'codex'] as const) {
      const c = hosts[h];
      if (c.found) lines.push(`  ${v} / ${h}: found ${c.found}, cloned ${c.cloned}, skipped ${c.skipped} (already preserved)`);
    }
  }
  lines.push(`  excluded: ${r.excludedTemp} eval or temp sessions, ${r.unmapped} in no registered vault, ${r.noCwd} with no working folder`);
  return lines;
}

if (isMain(import.meta.url)) {
  try {
    const a = new Args();
    console.log(reportLines(preserve({ dry: a.has('dry') })).join('\n'));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
