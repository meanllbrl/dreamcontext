/**
 * One short-lived child that speaks JSON lines, for the model probes (G2): argv array, no shell,
 * its own process group (killed whole on answer and on timeout), a fresh 0700 temp folder as cwd
 * that is removed after. Tests swap the spawner.
 */
import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type ProbeSpawner = (cmd: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams;

const realSpawn: ProbeSpawner = (cmd, args, o) =>
  nodeSpawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });

let spawnOverride: ProbeSpawner | null = null;
/** Tests: a fake child. */
export function setProbeSpawnerForTests(s: ProbeSpawner | null): void { spawnOverride = s; }

export interface JsonLineSession {
  /** Write one JSON line to the child's stdin. */
  send(obj: unknown): void;
  /** End the session with this value: the child's group is killed and the folder removed. */
  done(): void;
}

export type ProbeEnd = 'answer' | 'timeout' | 'exit';

/**
 * Start `cmd args` in a fresh temp folder and feed each parsed stdout line to `onLine`.
 * Resolves when `onLine` calls `session.done()` ('answer'), the child exits ('exit'), or the
 * timeout passes ('timeout'). stderr is kept (64 KB at most) for the failure scan only.
 */
export function runJsonLines(i: {
  cmd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  prefix: string;
  start: (s: JsonLineSession) => void;
  onLine: (msg: Record<string, unknown>, s: JsonLineSession) => void;
}): Promise<{ end: ProbeEnd; stderr: string }> {
  const cwd = mkdtempSync(join(tmpdir(), i.prefix));
  const spawn = spawnOverride ?? realSpawn;
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams | null = null;
    let stderr = '';
    let buf = '';
    let finished = false;
    const kill = (): void => {
      if (!child) return;
      try { child.stdin.end(); } catch { /* gone */ }
      const pid = child.pid;
      try {
        if (pid && process.platform !== 'win32' && !spawnOverride) process.kill(-pid, 'SIGTERM');
        else child.kill('SIGTERM');
      } catch { /* gone */ }
      const c = child;
      setTimeout(() => {
        try {
          if (c.exitCode === null && c.signalCode === null) {
            if (pid && process.platform !== 'win32' && !spawnOverride) process.kill(-pid, 'SIGKILL');
            else c.kill('SIGKILL');
          }
        } catch { /* gone */ }
      }, 1000).unref?.();
    };
    const finish = (end: ProbeEnd): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      kill();
      try { rmSync(cwd, { recursive: true, force: true }); } catch { /* best effort */ }
      resolve({ end, stderr });
    };
    const session: JsonLineSession = {
      send: (obj) => { try { child?.stdin.write(`${JSON.stringify(obj)}\n`); } catch { finish('exit'); } },
      done: () => finish('answer'),
    };
    const timer = setTimeout(() => finish('timeout'), i.timeoutMs);
    try {
      child = spawn(i.cmd, i.args, { cwd, env: i.env });
    } catch {
      finish('exit');
      return;
    }
    child.on('error', () => finish('exit'));
    // 'close' comes after stdout is drained, so an answer printed just before exit still counts.
    child.on('close', () => finish('exit'));
    child.stdin.on('error', () => { /* the child went away: 'exit' follows */ });
    child.stderr.on('data', (d: Buffer) => { if (stderr.length < 64 * 1024) stderr += d.toString('utf-8'); });
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf-8');
      if (buf.length > 8 * 1024 * 1024) { finish('exit'); return; }
      let n: number;
      while (!finished && (n = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, n).trim();
        buf = buf.slice(n + 1);
        if (!line) continue;
        let msg: unknown;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg && typeof msg === 'object' && !Array.isArray(msg)) i.onLine(msg as Record<string, unknown>, session);
      }
    });
    i.start(session);
  });
}

/** The env with every `undefined` key removed for real (G3: absent, not merely unset). */
export function definedEnv(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  return out;
}
