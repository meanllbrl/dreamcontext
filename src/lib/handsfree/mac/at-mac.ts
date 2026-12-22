import { execFile, execFileSync } from 'node:child_process';

/**
 * Is the owner at the Mac right now? THE one answer every path that rings the phone reads (owner
 * 2026-12-22: "I work on the computer and everything still arrives on my phone"): the push
 * notifier (turns, questions, permissions, Threads priority posts, `notify --owner`) and the
 * Telegram leg of `notify --owner`.
 *
 * At the Mac = this user's session is on screen and unlocked, and a key, mouse or trackpad was
 * touched in the last {@link AT_MAC_IDLE_MS}, in ANY app. Both facts come from `ioreg`, which any
 * process may read: no permission dialog, no event tap, and never which key or which app.
 *
 * UNKNOWN IS NOT "AT THE MAC": anything that cannot be read (another platform, a failed or slow
 * read, an unexpected answer) is null, and null sends as before. A notice is never lost to it.
 */

/** No input for this long = he left. Long enough to read a page, short enough to follow him out. */
export const AT_MAC_IDLE_MS = 3 * 60_000;
/** One read serves every notice of the same moment. */
const CACHE_MS = 3_000;
const READ_TIMEOUT_MS = 1_500;
const IOREG = '/usr/sbin/ioreg';
const SESSION_ARGS = ['-n', 'Root', '-d', '1', '-w', '0'];
const INPUT_ARGS = ['-c', 'IOHIDSystem', '-r', '-d', '1', '-k', 'HIDIdleTime', '-w', '0'];
const EXEC = { encoding: 'utf8' as const, timeout: READ_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 };

export interface MacActivity {
  atMac: boolean;
  /** When a key, mouse or trackpad was last touched, epoch ms. */
  lastInputAt: number;
}

/** The two `ioreg` answers as one fact, or null when either does not say what is expected. */
export function parseMacActivity(session: string, input: string, uid: number, now: number): MacActivity | null {
  const idle = /"HIDIdleTime"\s*=\s*(\d+)/.exec(input);
  const users = /"IOConsoleUsers"\s*=\s*\((.*)\)/.exec(session);
  if (!idle || !users) return null;
  const idleMs = Number(idle[1]) / 1e6;
  if (!Number.isFinite(idleMs)) return null;
  // Fast user switching: another person's keyboard is not his.
  const mine = users[1].split('},{').find((u) => new RegExp(`"kCGSSessionUserIDKey"=${uid}(?!\\d)`).test(u));
  const onScreen = !!mine && /"kCGSSessionOnConsoleKey"=Yes/.test(mine);
  const locked = /"IOConsoleLocked"\s*=\s*Yes/.test(session) || (!!mine && /"CGSSessionScreenIsLocked"=Yes/.test(mine));
  return { atMac: onScreen && !locked && idleMs < AT_MAC_IDLE_MS, lastInputAt: now - idleMs };
}

let cached: { at: number; value: MacActivity | null } | null = null;

function keep(value: MacActivity | null, now: number): MacActivity | null {
  cached = { at: now, value };
  return value;
}

/** The fact now (at most {@link CACHE_MS} old), or null when it cannot be read. Never throws. */
export function macActivity(now: number = Date.now()): MacActivity | null {
  if (process.platform !== 'darwin') return null;
  if (cached && now >= cached.at && now - cached.at < CACHE_MS) return cached.value;
  try {
    const opts = { ...EXEC, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'] };
    return keep(parseMacActivity(execFileSync(IOREG, SESSION_ARGS, opts), execFileSync(IOREG, INPUT_ARGS, opts), process.getuid?.() ?? -1, now), now);
  } catch {
    return keep(null, now);
  }
}

const read = (args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile(IOREG, args, EXEC, (err, out) => { if (err) reject(err); else resolve(out); });
});

/** The same fact read off the main thread: the repeated look while something waits for him to leave. */
export async function pollMacActivity(): Promise<MacActivity | null> {
  if (process.platform !== 'darwin') return null;
  try {
    const [session, input] = await Promise.all([read(SESSION_ARGS), read(INPUT_ARGS)]);
    const now = Date.now();
    return keep(parseMacActivity(session, input, process.getuid?.() ?? -1, now), now);
  } catch {
    return keep(null, Date.now());
  }
}
