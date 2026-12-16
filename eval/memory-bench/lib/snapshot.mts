// `bench snapshot <brain> --at <commit|now>`: a frozen, sanitized copy of a brain under the scratch root.
//
// What is copied: the parts of `_dream_context/` that memory reads (core, knowledge, state task files and the
// small state the hooks read, people, theses, lab/insights, agents, automations' .md, overrides, objectives),
// plus the project's CLAUDE.md / AGENTS.md. What never is: tmp/, media, assets, whiteboards, workspace, inbox,
// any .env / secrets / token file, the embedding cache, git history, files over 2 MB, binaries.
// The setup config is passed through `sanitizeSetupConfig` (local task backend, no brain repo, no linked repos,
// no cloud). The owner's personal layer (~/.dreamcontext/me: rules + preferences, no tokens) is copied into the
// snapshot's own fake HOME, so personal rules reach the hooks the way they do on the owner's Mac.
// A snapshot is named by the content hash of what was copied and reused when it already exists.
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { BRAINS, REAL_HOME, SCRATCH, readJson, writeJson } from './core.mts';

const KEEP_DIRS = ['core', 'knowledge', 'state', 'people', 'theses', 'lab/insights', 'agents', 'automations', 'overrides', 'council'];
export const DROP_SEGMENTS = new Set(['tmp', 'media', 'assets', 'whiteboards', 'workspace', 'inbox', 'marketing', 'social', 'ads', 'apps',
  '.embeddings', '.recall-cache', '.obsidian', '.git', 'archive-media', 'cache', 'output', 'threads', 'hitl',
  '.conflicts', '.context-watch', '.handoff-requests', '.super', 'node_modules']);
const DROP_FILE = /(^\.env)|secret|token|credential|\.pem$|\.key$|\.p12$|\.db$|\.sqlite|\.tasks-sync\.json$|\.foreign-|\.bak$|\.pre-migrate$|\.lock$|\.tmp$/i;
const TEXT_EXT = /\.(md|json|jsonl|txt|ya?ml|csv)$/i;
const MAX_BYTES = 2_000_000;
/** State dotfiles the hooks and the sleep score read (small, no secrets). */
const STATE_KEEP = new Set(['.config.json', '.sleep.json', '.sleep-history.json', '.sleep-runs.jsonl', '.handoff-log.jsonl',
  '.session-titles.json', '.statuses.json', '.task-declined.json', '.task-tombstones.json', '.connections.json']);

export interface SnapshotInfo { id: string; brain: string; at: string; commit: string | null; proj: string; ctx: string; home: string; files: number; bytes: number; hash: string; createdAt: string }

function keepFile(rel: string, size: number): boolean {
  const segs = rel.split('/');
  if (segs.some((s) => DROP_SEGMENTS.has(s))) return false;
  const name = segs[segs.length - 1];
  if (DROP_FILE.test(name)) return false;
  if (!TEXT_EXT.test(name)) return false;
  if (size > MAX_BYTES) return false;
  if (segs[0] === 'state' && segs.length === 2 && name.startsWith('.')) return STATE_KEEP.has(name);
  if (segs[0] === 'state' && segs.length > 2 && segs[1].startsWith('.')) return segs[1] === '.session-digests';
  return true;
}

function walk(dir: string, base: string, out: string[]): void {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const p = join(dir, n);
    let st; try { st = lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) continue;
    const rel = relative(base, p);
    if (st.isDirectory()) { if (!DROP_SEGMENTS.has(n)) walk(p, base, out); continue; }
    if (st.isFile() && keepFile(rel, st.size)) out.push(rel);
  }
}

/** The list of (rel path under _dream_context, content) of the brain at `at`. */
function sourceFiles(brain: string, at: string): { files: Map<string, Buffer>; commit: string | null } {
  const proj = BRAINS[brain].project;
  const files = new Map<string, Buffer>();
  if (at === 'now') {
    const ctx = join(proj, '_dream_context');
    const rels: string[] = [];
    for (const d of KEEP_DIRS) if (existsSync(join(ctx, d))) walk(join(ctx, d), ctx, rels);
    for (const r of rels) files.set(r, readFileSync(join(ctx, r)));
    const head = spawnSync('git', ['-C', proj, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim() || null;
    return { files, commit: head };
  }
  const commit = spawnSync('git', ['-C', proj, 'rev-parse', at], { encoding: 'utf8' }).stdout.trim();
  if (!commit) throw new Error(`no commit ${at} in ${proj}`);
  const ls = spawnSync('git', ['-C', proj, 'ls-tree', '-r', '-l', '--full-tree', commit, '_dream_context'], { encoding: 'utf8', maxBuffer: 256 << 20 }).stdout;
  for (const line of ls.split('\n')) {
    const m = /^\d+ blob ([0-9a-f]+)\s+(\d+|-)\t(.+)$/.exec(line);
    if (!m) continue;
    const rel = m[3].replace(/^_dream_context\//, '');
    if (!KEEP_DIRS.some((d) => rel === d || rel.startsWith(d + '/'))) continue;
    if (!keepFile(rel, Number(m[2]) || 0)) continue;
    files.set(rel, spawnSync('git', ['-C', proj, 'cat-file', 'blob', m[1]], { maxBuffer: 64 << 20 }).stdout);
  }
  return { files, commit };
}

/**
 * Fresh fake HOME for a snapshot (or a working copy of it): the owner's personal layer, no tokens. A snapshot copies
 * it from the real home once, at pin time; a working copy copies the SNAPSHOT's (`fromMe`), so a rule the owner adds
 * or repeats after the pin never reaches a run measured on that pin (16 Dec: two rules he repeated that morning
 * reached every turn of the day's runs and moved the token row by ~200 characters a message).
 */
export function makeFakeHome(home: string, proj: string, vaultName: string, fromMe: string = join(REAL_HOME, '.dreamcontext', 'me')): void {
  mkdirSync(join(home, '.dreamcontext', 'me'), { recursive: true });
  for (const f of ['rules.json', 'preferences.md', 'me.json']) {
    const src = join(fromMe, f);
    if (existsSync(src)) copyFileSync(src, join(home, '.dreamcontext', 'me', f));
  }
  writeJson(join(home, '.dreamcontext', 'vaults.json'), { vaults: [{ name: vaultName, path: proj }] });
}

export function snapshot(brain: string, at: string, opts: { cliVersion?: string; sanitize?: (raw: Record<string, unknown>, v: string) => Record<string, unknown> } = {}): SnapshotInfo {
  if (!BRAINS[brain]) throw new Error(`unknown brain ${brain} (${Object.keys(BRAINS).join(' | ')}; registry: <store>/brains.json)`);
  const { files, commit } = sourceFiles(brain, at);
  const h = createHash('sha256');
  for (const k of [...files.keys()].sort()) { h.update(k); h.update('\0'); h.update(files.get(k)!); h.update('\0'); }
  const hash = h.digest('hex').slice(0, 12);
  const id = `${brain}-${at === "now" ? "now" : at.slice(0, 9)}-${hash}-s2`;
  const dir = join(SCRATCH, 'snapshots', id);
  const infoPath = join(dir, 'snapshot.json');
  if (existsSync(infoPath)) return readJson<SnapshotInfo>(infoPath, null as any);
  rmSync(dir, { recursive: true, force: true });
  const proj = join(dir, 'proj');
  const ctx = join(proj, '_dream_context');
  let bytes = 0;
  for (const [rel, buf] of files) {
    const p = join(ctx, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, buf);
    bytes += buf.length;
  }
  // The project's own instruction files (the hooks read them for the session start).
  for (const f of ['CLAUDE.md', 'AGENTS.md']) {
    const src = join(BRAINS[brain].project, f);
    if (existsSync(src) && statSync(src).size < MAX_BYTES) copyFileSync(src, join(proj, f));
  }
  // The project's hook list only (no permissions, no env): the session start reads it to know its part hooks
  // are installed, as on the owner's Mac. Never run by the bench (it replays the hooks itself).
  const settings = readJson<any>(join(BRAINS[brain].project, '.claude', 'settings.json'), null);
  if (settings?.hooks) { mkdirSync(join(proj, '.claude'), { recursive: true }); writeFileSync(join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: settings.hooks }, null, 2) + '\n'); }
  // The setup config, every outward path cut.
  const cfgPath = join(ctx, 'state', '.config.json');
  const raw = readJson<Record<string, unknown>>(cfgPath, {});
  const sanitize = opts.sanitize ?? ((r: Record<string, unknown>, v: string) => {
    const out: Record<string, unknown> = { ...r };
    for (const k of ['github', 'clickup', 'brainRepo', 'linkedRepos', 'cloudTaskManagement', 'shareable', 'recallCloud']) delete out[k];
    out.taskBackend = 'local'; out.setupVersion = v; return out;
  });
  const cfg = sanitize(raw, opts.cliVersion ?? String(raw.setupVersion ?? '0.0.0'));
  mkdirSync(join(ctx, 'state'), { recursive: true });
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  // The brain is not a git repo here: no sync, no history, no remote.
  const home = join(dir, 'home');
  makeFakeHome(home, proj, BRAINS[brain].project.split('/').pop()!);
  const info: SnapshotInfo = { id, brain, at, commit, proj, ctx, home, files: files.size, bytes, hash, createdAt: new Date().toISOString() };
  writeJson(infoPath, info);
  return info;
}

/** A disposable working copy of a snapshot (APFS clone when available): hooks may write session state there. */
export function workCopy(snap: SnapshotInfo, name: string): { proj: string; ctx: string; home: string; dir: string } {
  const dir = join(SCRATCH, 'work', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const clone = spawnSync('cp', ['-c', '-R', snap.proj, join(dir, 'proj')]);
  if (clone.status !== 0) cpSync(snap.proj, join(dir, 'proj'), { recursive: true });
  const home = join(dir, 'home');
  const pinnedMe = join(snap.home, '.dreamcontext', 'me');
  makeFakeHome(home, join(dir, 'proj'), BRAINS[snap.brain].project.split('/').pop()!, existsSync(pinnedMe) ? pinnedMe : undefined);
  return { proj: join(dir, 'proj'), ctx: join(dir, 'proj', '_dream_context'), home, dir };
}

export function listSnapshots(): SnapshotInfo[] {
  const d = join(SCRATCH, 'snapshots');
  return (existsSync(d) ? readdirSync(d) : []).map((n) => readJson<SnapshotInfo | null>(join(d, n, 'snapshot.json'), null)).filter(Boolean) as SnapshotInfo[];
}
