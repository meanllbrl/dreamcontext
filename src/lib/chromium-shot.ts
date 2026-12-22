/**
 * Headless Chromium for one-off shots and prints: find the binary, run it under a kill timeout,
 * and the no-network flags a shot runs with (dead proxy, a resolver that resolves nothing but
 * 127.0.0.1, throwaway profile, extensions off). Lifted unchanged from the Telegram page PDF and
 * page shot (`server/telegram/page-pdf.ts`, `page-shot.ts`, which re-export them) so the
 * whiteboard mockup engine (`lib/whiteboards/mockup.ts`) runs the same isolation.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';

/** The account's own home, whatever HOME says (a test or verify run sets a scratch HOME). */
function accountHome(): string | null {
  try { return userInfo().homedir || null; } catch { return null; }
}

/** The Chromium to print with: `DREAMCONTEXT_CHROMIUM`, a Playwright headless shell, a
 *  Playwright Chromium, then an installed Chrome/Chromium/Edge. A headless shell comes first
 *  everywhere: a full browser's cold start under memory pressure can pass the shot timeout.
 *  The Playwright caches are looked up under HOME and under the account's own home. */
export function findChromium(env: NodeJS.ProcessEnv = process.env, home = homedir(), ownHome: string | null = accountHome()): string | null {
  const explicit = env.DREAMCONTEXT_CHROMIUM;
  if (explicit) return existsSync(explicit) ? explicit : null;
  const shells: string[] = [];
  const full: string[] = [];
  const homes = [...new Set([home, ...(ownHome ? [ownHome] : [])])];
  const caches = [env.PLAYWRIGHT_BROWSERS_PATH, ...homes.flatMap((h) => [join(h, 'Library', 'Caches', 'ms-playwright'), join(h, '.cache', 'ms-playwright')]), env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'ms-playwright') : undefined];
  for (const dir of caches) {
    if (!dir) continue;
    let names: string[] = [];
    try { names = readdirSync(dir).filter((n) => /^chromium(_headless_shell)?-\d+$/.test(n)).sort((a, b) => Number(b.split('-').pop()) - Number(a.split('-').pop())); } catch { continue; }
    for (const n of names) {
      const base = join(dir, n);
      shells.push(
        join(base, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
        join(base, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
        join(base, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        join(base, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
      );
      full.push(
        join(base, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        join(base, 'chrome-linux', 'chrome'),
        join(base, 'chrome-win', 'chrome.exe'),
      );
    }
  }
  const out = [...shells, ...full];
  out.push(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  );
  return out.find((p) => { try { return statSync(p).isFile(); } catch { return false; } }) ?? null;
}

/** `stop` ends the browser once the caller has what it came for; it goes with `shotArgs`' real-time
 *  form, whose debugging pipe (fds 3 and 4, never spoken to) only keeps the page open. */
export function runChromium(bin: string, args: string[], timeoutMs: number, stop?: AbortSignal): Promise<boolean> {
  return new Promise((done) => {
    let settled = false;
    const finish = (ok: boolean) => { if (!settled) { settled = true; clearTimeout(t); done(ok); } };
    const child = spawn(bin, args, { stdio: stop ? ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] : 'ignore', detached: process.platform !== 'win32' });
    for (const s of child.stdio) s?.on('error', () => { /* it closes with the browser */ });
    const kill = () => { try { if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* gone */ } };
    const t = setTimeout(() => { kill(); finish(false); }, timeoutMs);
    if (stop?.aborted) kill(); else stop?.addEventListener('abort', kill, { once: true });
    child.on('error', () => finish(false));
    child.on('exit', (code) => finish(code === 0));
  });
}

/** The page-PDF flags minus printing: no network, throwaway profile, the one loopback port.
 *  `live`: the page runs in real time and stays open until the caller stops it. */
export function shotArgs(dir: string, pageUrl: string, width: number, height: number, out: string | null, scale = 2, live = false): string[] {
  const port = new URL(pageUrl).port;
  return [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
    '--mute-audio', '--hide-scrollbars', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', `--user-data-dir=${join(dir, 'profile')}`,
    '--proxy-server=http://127.0.0.1:9', `--proxy-bypass-list=<-loopback>;127.0.0.1:${port}`, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ...(live ? ['--remote-debugging-pipe'] : ['--run-all-compositor-stages-before-draw', '--virtual-time-budget=3000']), `--force-device-scale-factor=${scale}`,
    `--window-size=${width},${height}`,
    ...(out ? [`--screenshot=${out}`] : live ? [] : ['--dump-dom']),
    pageUrl,
  ];
}
