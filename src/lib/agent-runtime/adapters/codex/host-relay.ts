/**
 * The host relay of a Codex policy start: the surface's named verbs (`dreamcontext super`,
 * `tasks deliver`, `tasks review`, `automations propose`) run on the host, outside Codex's sandbox,
 * whatever the model does.
 *
 * Why: those verbs write the brain and the machine-local job files (`~/.dreamcontext`) or talk to
 * the app on loopback, and the sandbox gives none of these (K1, S-C8: the brain and
 * `~/.dreamcontext` are never sandbox roots). Before this, they left the sandbox only when the model
 * chose to ask Codex to escalate; some models never ask (live run 2026-12-13: gpt-6-luna), and the
 * step failed in silence. Now the CLI, started inside the sandbox, hands its argv to the bridge
 * through a folder in the session's private temp (the one place both can write), and the bridge
 * runs it with the session's own env, never a shell: an argv array, the program fixed to our own
 * CLI. It admits no more than an escalation ask of the same verb (`codexBridgeVerdict`): the
 * surface's verbs (`codexSurfaceVerbs`), a folder inside the session, and a start whose commands
 * are allowed and whose PATH passes R2 (`hostRelayPlan` starts no relay otherwise).
 *
 * Only a sandboxed command relays (`CODEX_SANDBOX` set by Codex, plus our folder in the env); the
 * host run never carries the folder, so nothing it starts relays again.
 */
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/** The env var naming the relay folder, set on the agent of a relayed policy start only. */
export const HOST_RELAY_ENV = 'DREAMCONTEXT_HOST_RELAY';

/** The longest a relayed verb runs: past the app's own bound (330 s), like the brain MCP's timeout. */
export const HOST_RELAY_LIMIT_MS = 360_000;
const POLL_MS = 100;
const MAX_REQUEST_BYTES = 768 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** The largest answer file: both streams at their cap, every char JSON-escaped (`\u001b` is 6 bytes). */
const MAX_RESPONSE_BYTES = MAX_OUTPUT_BYTES * 2 * 6 + 4096;
/** The most stdin a relayed command carries to the host. */
export const MAX_STDIN_BYTES = 256 * 1024;

/** Does argv read stdin? A word `-` or `--flag=-` (`super ask --json -`). */
export const argsReadStdin = (args: readonly string[]): boolean => args.some((a) => a === '-' || /^--?[\w-]+=-$/.test(a));

/** Every verb a relay may carry (the union of the surfaces'); the host checks its own surface's list. */
export const RELAY_VERB_WORDS: readonly string[][] = [
  ['super'],
  ['tasks', 'deliver'],
  ['tasks', 'review'],
  ['automations', 'propose'],
];

/** `dreamcontext tasks deliver` → `['tasks', 'deliver']`. */
export const verbWords = (verb: string): string[] => verb.trim().split(/\s+/).filter(Boolean).slice(1);

/** Do `args` (argv after the program) start with one of `verbs`' words? */
export function argsMatchVerb(args: readonly string[], verbs: readonly (readonly string[])[]): boolean {
  return verbs.some((w) => w.length > 0 && w.length <= args.length && w.every((x, i) => args[i] === x));
}

interface RelayRequest { v: 1; args: string[]; cwd: string; stdin?: string }
interface RelayResponse { v: 1; refused?: string; code?: number; stdout?: string; stderr?: string }

/** Write `text` to `path` through a fresh file and a rename: never through a link someone left there. */
function writeFresh(dir: string, path: string, text: string): void {
  const tmp = join(dir, `.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(tmp, 'wx', 0o600);
  try { writeSync(fd, text); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

/** Read a regular file (never a link) of bounded size, or null. */
function readPlain(path: string, max: number): string | null {
  let fd = -1;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    return readFileSync(fd, 'utf-8');
  } catch { return null; } finally { if (fd >= 0) { try { closeSync(fd); } catch { /* closed */ } } }
}

/**
 * The client half, run first thing by a CLI start: hand `args` to the bridge when this process is
 * a sandboxed Codex command of a relayed session and `args` name a relay verb. Returns the exit
 * code to end with, or null to run here as usual (not relayed, or the host refused the verb).
 */
export async function relayToHost(
  args: readonly string[],
  o: { env?: NodeJS.ProcessEnv; cwd?: string; out?: (s: string) => void; err?: (s: string) => void; limitMs?: number; readStdin?: () => string } = {},
): Promise<number | null> {
  const env = o.env ?? process.env;
  const dir = env[HOST_RELAY_ENV];
  if (!env.CODEX_SANDBOX || !dir || !isAbsolute(dir) || !argsMatchVerb(args, RELAY_VERB_WORDS)) return null;
  if (!existsSync(dir)) return null;
  const id = `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;
  const req: RelayRequest = { v: 1, args: [...args], cwd: o.cwd ?? process.cwd() };
  if (argsReadStdin(args)) {
    // The command's input goes with it; too much to carry runs it here instead.
    let input = '';
    try { input = (o.readStdin ?? (() => readFileSync(0, 'utf-8')))(); } catch { input = ''; }
    if (Buffer.byteLength(input, 'utf-8') > MAX_STDIN_BYTES) return null;
    req.stdin = input;
  }
  try { writeFresh(dir, join(dir, `${id}.req.json`), JSON.stringify(req)); } catch { return null; }
  const resPath = join(dir, `${id}.res.json`);
  const deadline = Date.now() + (o.limitMs ?? HOST_RELAY_LIMIT_MS + 10_000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const text = readPlain(resPath, MAX_RESPONSE_BYTES);
    if (text === null) continue;
    try { rmSync(resPath, { force: true }); } catch { /* the bridge clears its folder at the end */ }
    let res: RelayResponse;
    try { res = JSON.parse(text) as RelayResponse; } catch { return null; }
    if (res.refused) return null;
    if (res.stdout) (o.out ?? ((s) => process.stdout.write(s)))(res.stdout);
    if (res.stderr) (o.err ?? ((s) => process.stderr.write(s)))(res.stderr);
    return typeof res.code === 'number' ? res.code : 1;
  }
  (o.err ?? ((s) => process.stderr.write(s)))('dreamcontext: the app\'s bridge did not answer this command in time; run it again.\n');
  return 1;
}

const realOrSelf = (p: string): string => { try { return realpathSync.native(p); } catch { return resolve(p); } };
const inside = (p: string, root: string): boolean => {
  const rel = relative(root, p);
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`));
};

/** What the host runs a relayed verb with: our own CLI under our own node, never a PATH lookup. */
export interface HostRelayRunner {
  (args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; limitMs: number; stdin?: string }): Promise<{ code: number; stdout: string; stderr: string }>;
}

export const spawnCliRunner = (node: string, cli: string): HostRelayRunner => (args, o) => new Promise((done) => {
  const out: Buffer[] = [];
  const errs: Buffer[] = [];
  let outLen = 0;
  let errLen = 0;
  // Whole buffers, decoded once: a character split across two chunks stays whole.
  const text = (bufs: Buffer[]): string => Buffer.concat(bufs).toString('utf-8').slice(0, MAX_OUTPUT_BYTES);
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(node, [cli, ...args], { cwd: o.cwd, env: o.env, stdio: [typeof o.stdin === 'string' ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  } catch (err) { done({ code: 1, stdout: '', stderr: `dreamcontext: could not start the command on the host: ${String(err).slice(0, 200)}\n` }); return; }
  if (typeof o.stdin === 'string' && child.stdin) { child.stdin.on('error', () => { /* the command did not read it */ }); child.stdin.end(o.stdin); }
  const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } }, o.limitMs);
  child.stdout?.on('data', (c: Buffer) => { if (outLen < MAX_OUTPUT_BYTES * 4) { out.push(c); outLen += c.length; } });
  child.stderr?.on('data', (c: Buffer) => { if (errLen < MAX_OUTPUT_BYTES * 4) { errs.push(c); errLen += c.length; } });
  child.on('error', (err) => { clearTimeout(timer); done({ code: 1, stdout: text(out), stderr: text(errs) + `dreamcontext: ${String(err).slice(0, 200)}\n` }); });
  child.on('close', (code) => { clearTimeout(timer); done({ code: typeof code === 'number' ? code : 1, stdout: text(out), stderr: text(errs) }); });
});

/**
 * The host half, run by the bridge for a relayed policy start: watch `dir`, run each request whose
 * argv starts with one of the surface's `verbs` and whose folder is inside the session's `roots`,
 * with the session's `env` (never the request's), and answer it. Anything else is refused, and the
 * client then runs the command where it is (inside the sandbox, as before).
 */
export function startHostRelay(o: {
  dir: string;
  verbs: readonly string[];
  roots: readonly string[];
  env: NodeJS.ProcessEnv;
  run: HostRelayRunner;
  log?: (line: string) => void;
  pollMs?: number;
}): { stop: () => void } {
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const words = o.verbs.map(verbWords).filter((w) => w.length > 0);
  const roots = o.roots.map(realOrSelf);
  const env: NodeJS.ProcessEnv = { ...o.env };
  delete env[HOST_RELAY_ENV];
  delete env.CODEX_SANDBOX;
  delete env.CODEX_SANDBOX_NETWORK_DISABLED;
  const busy = new Set<string>();
  let stopped = false;
  const answer = (id: string, res: RelayResponse): void => {
    try { writeFresh(o.dir, join(o.dir, `${id}.res.json`), JSON.stringify(res)); } catch (err) { o.log?.(`host relay: answer failed: ${String(err).slice(0, 200)}`); }
  };
  const take = (name: string): void => {
    const id = name.slice(0, -'.req.json'.length);
    if (busy.has(id) || !/^[a-z0-9-]{1,64}$/.test(id)) return;
    busy.add(id);
    const path = join(o.dir, name);
    const text = readPlain(path, MAX_REQUEST_BYTES);
    try { rmSync(path, { force: true }); } catch { /* read already */ }
    let req: RelayRequest | null = null;
    try { req = text ? JSON.parse(text) as RelayRequest : null; } catch { req = null; }
    const args = req && Array.isArray(req.args) && req.args.every((a) => typeof a === 'string') ? req.args : null;
    const cwd = req && typeof req.cwd === 'string' && isAbsolute(req.cwd) ? realOrSelf(req.cwd) : null;
    const stdin = req && typeof req.stdin === 'string' ? req.stdin : undefined;
    if (!args || !cwd) { answer(id, { v: 1, refused: 'malformed' }); busy.delete(id); return; }
    if (!argsMatchVerb(args, words)) { answer(id, { v: 1, refused: 'not this surface\'s verb' }); busy.delete(id); return; }
    if (!roots.some((r) => inside(cwd, r))) { answer(id, { v: 1, refused: 'folder outside the session' }); busy.delete(id); return; }
    o.log?.(`host relay: dreamcontext ${args.slice(0, 3).join(' ')}`);
    void o.run(args, { cwd, env, limitMs: HOST_RELAY_LIMIT_MS, ...(stdin !== undefined ? { stdin } : {}) })
      .then((r) => answer(id, { v: 1, code: r.code, stdout: r.stdout, stderr: r.stderr }))
      .catch((err) => answer(id, { v: 1, code: 1, stderr: `dreamcontext: ${String(err).slice(0, 200)}\n` }))
      .finally(() => { busy.delete(id); });
  };
  const tick = (): void => {
    if (stopped) return;
    let names: string[] = [];
    try { names = readdirSync(o.dir); } catch { return; }
    for (const n of names) if (n.endsWith('.req.json')) take(n);
  };
  const timer = setInterval(tick, o.pollMs ?? POLL_MS);
  timer.unref?.();
  return { stop: () => { stopped = true; clearInterval(timer); } };
}
