import { accessSync, chmodSync, constants, existsSync, lstatSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { RUN_LIMIT_MS } from './sync-run.js';

/**
 * Credential supply for every networked git call (decision F, resolves S1).
 * The token is NEVER embedded in a remote URL or process env/argv — it is
 * written to a fresh, 0600-at-create tmp file, and git is pointed at an
 * askpass helper via `GIT_ASKPASS` + `DREAMCONTEXT_ASKPASS_TOKEN_FILE`. The
 * tmp file is unlinked in `finally`, even when `fn` throws.
 */

const here = fileURLToPath(new URL('.', import.meta.url));

/**
 * `askpass.cjs` ships alongside this compiled module in dev/test (same dir as
 * `credentials.ts`/`.js`) and, in the bundled production dist (tsup produces a
 * single `dist/index.js`), is copied by the build to `dist/git-sync/askpass.cjs`
 * — see `tsup.config.ts` `onSuccess`. Both candidates are checked so this
 * resolves identically whether run from source, ts-node/vitest, or the packed CLI.
 */
export function resolveAskpassPath(): string {
  const candidates = [
    join(here, 'askpass.cjs'),
    join(here, 'git-sync', 'askpass.cjs'),
  ];
  for (const c of candidates) {
    if (!existsSync(c)) continue;
    // SELF-HEAL: git execs GIT_ASKPASS directly, so a helper that lost its
    // executable bit (a build/copy that preserved a 644 source mode, an
    // extraction that stripped modes) fails every authenticated git call with
    // a bare "Permission denied". Repair it here rather than error out.
    try {
      accessSync(c, constants.X_OK);
    } catch {
      try {
        chmodSync(c, 0o755);
      } catch {
        /* read-only install (e.g. a signed .app bundle owned by another user) —
           leave it; git will surface the permission error as before. */
      }
    }
    return c;
  }
  throw new Error('askpass.cjs not found — the dreamcontext installation may be corrupt or incomplete.');
}

/**
 * Return `PATH` with the directory of the current node binary prepended (unless
 * already present). `process.execPath` is the node executable running
 * dreamcontext, so its directory is exactly where `#!/usr/bin/env node` needs to
 * find `node`. Prepending (not appending) also shields the helper from a broken
 * `node` earlier on an odd PATH. Cross-platform via `path.delimiter`.
 */
export function withNodeDirOnPath(currentPath: string | undefined): string {
  const nodeDir = dirname(process.execPath);
  const base = currentPath ?? '';
  if (!nodeDir) return base;
  if (base.split(delimiter).includes(nodeDir)) return base;
  return base ? `${nodeDir}${delimiter}${base}` : nodeDir;
}

const KEY_FILE = 'dreamcontext-askpass-';

/**
 * Take away the key files of syncs that were killed before their `finally` ran: the one that wrote it
 * is gone, or it is older than any sync may run. Never opens one, never throws.
 */
export function sweepKeyFiles(dir: string = tmpdir(), now = Date.now()): void {
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.startsWith(KEY_FILE)); } catch { return; }
  for (const n of names) {
    try {
      const path = join(dir, n);
      const st = lstatSync(path);
      if (!st.isFile() || (process.getuid && st.uid !== process.getuid())) continue;
      // `<pid>-p-<uuid>`; an older version wrote no pid, so only its age tells.
      const pid = /^(\d+)-p-/.exec(n.slice(KEY_FILE.length))?.[1];
      if ((pid && !isRunning(Number(pid))) || now - st.mtimeMs > 2 * RUN_LIMIT_MS) unlinkSync(path);
    } catch { /* gone meanwhile, or the next sync */ }
  }
}

function isRunning(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/**
 * Run `fn` with a child-process env that supplies `token` to git via the
 * askpass contract. The token itself never appears in env or argv — only the
 * path to a 0600 tmp file holding it does.
 */
export async function withGitCredentials<T>(
  token: string,
  fn: (env: NodeJS.ProcessEnv) => Promise<T> | T,
): Promise<T> {
  sweepKeyFiles();
  const tmpPath = join(tmpdir(), `${KEY_FILE}${process.pid}-p-${randomUUID()}`);
  // Created 0600 ATOMICALLY at write (mode-on-create) — never write-then-chmod,
  // which leaves a world-readable window. Belt-and-suspenders chmod follows,
  // mirroring secrets.ts:86-88 (mode-on-create doesn't apply on every filesystem).
  writeFileSync(tmpPath, token, { mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    /* best-effort on exotic filesystems */
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // git execs the askpass helper (`#!/usr/bin/env node`) DIRECTLY, so `node`
    // must be resolvable on PATH at that instant. The desktop app spawns the
    // dashboard server with a minimal GUI PATH (`/usr/bin:/bin:/usr/sbin:/sbin`)
    // that has NO node — git then can't launch the helper ("env: node: No such
    // file or directory" → "could not read Username … terminal prompts disabled"),
    // and that failure gets MISCLASSIFIED as an expired GitHub sign-in. Guarantee
    // the helper can find node by prepending the directory of the CURRENT node
    // binary (dreamcontext always runs under node, so process.execPath IS node).
    PATH: withNodeDirOnPath(process.env.PATH),
    GIT_ASKPASS: resolveAskpassPath(),
    DREAMCONTEXT_ASKPASS_TOKEN_FILE: tmpPath,
    GIT_TERMINAL_PROMPT: '0',
  };

  try {
    return await fn(env);
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch {
      /* best-effort — already gone */
    }
  }
}
