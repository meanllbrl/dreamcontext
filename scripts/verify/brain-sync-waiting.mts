/**
 * A file two people changed at the same place is SEEN (team sync leftovers, 2026-12-26): two made-up
 * Macs over a local bare remote and a scratch home. The app's own background sync (the real
 * `brain sync --strict --headless --json` of the built CLI) runs on the second one, then the built
 * app is served for a look at the notice, on the Mac (Super › Today) and on the phone (the Super
 * chat's Agenda). Nothing leaves the machine: the phone's tunnel is the fake one, `claude` a stand-in.
 *
 *   npm run build && npx tsx scripts/verify/brain-sync-waiting.mts     (Ctrl-C stops and cleans up)
 */
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { freePort, reporter, startServer, superStandin } from './lib/super-scratch.mjs';

const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-waiting-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const CLI = resolve('dist/index.js');
for (const d of [join(HOME, '.local', 'bin'), join(HOME, '.dreamcontext')]) mkdirSync(d, { recursive: true });
// Everything below (the helpers, the sync's child) sees the scratch home, a dummy sign-in and no model.
process.env.HOME = HOME;
process.env.GITHUB_TOKEN = 'e2e-dummy-token';
process.env.DREAMCONTEXT_BRAIN_MERGE_MODEL = 'off';
const claude = join(HOME, '.local', 'bin', 'claude');
writeFileSync(claude, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: CLI }));
chmodSync(claude, 0o755);
writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, defaultAgent: 'claude', autoTitle: false, chatView: true, screenMigrated: true, chatPermissionMode: 'auto', superAgent: true }));

// The test helper reads `__dirname`, which vitest gives it and an ES module does not.
(globalThis as { __dirname?: string }).__dirname = resolve('tests/setup');
const two = await import('../../tests/setup/two-macs.js');
const auto = await import('../../src/lib/brain-auto-sync.js');
const inbox = await import('../../src/lib/owner-inbox.js');
const { addVault } = await import('../../src/lib/vaults.js');
const { ok, result, summary } = reporter();

const m = await two.twoMacs();
await two.bothChanged(m, [two.JSON_FILE]);
addVault('acme', m.b);
let srv: Awaited<ReturnType<typeof startServer>> | null = null;
try {
  const r = await auto.runBrainAutoSync({ home: HOME, vaults: () => [{ name: 'acme', path: m.b } as never], runSync: auto.defaultRunSync(CLI) });
  ok('the background sync went through', r.synced.includes('acme'), JSON.stringify(r));
  const row = inbox.listInboxRows(m.b, HOME)[0];
  ok('the notice names the file', !!row?.detail?.includes(two.JSON_FILE), JSON.stringify(row));

  const port = await freePort();
  srv = await startServer({
    cli: CLI, cwd: m.b, home: HOME, port, logFile: join(SCRATCH, 'server.log'),
    extraEnv: { GITHUB_TOKEN: 'e2e-dummy-token', DREAMCONTEXT_BRAIN_SYNC: '0', DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log') },
  });
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string, body: object) => fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': 'acme', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const on = await post('super/enable', {});
  ok('the Super is on', on.ok, `${on.status} ${(await on.text()).slice(0, 200)}`);
  console.log(summary());
  if (!result.fails.length) {
    console.log(`Mac: ${base}/?vault=acme`);
    console.log(`Phone: POST ${base}/api/handsfree/mac/{setup,start,qr} (X-Dreamcontext-Vault: acme) gives its sign-in link`);
    await new Promise<void>((done) => { process.once('SIGINT', () => done()); process.once('SIGTERM', () => done()); });
  }
} finally {
  if (srv) { const gone = new Promise((done) => srv!.once('exit', done)); srv.kill(); await gone; }
  two.cleanUp();
  rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(result.fails.length ? 1 : 0);
