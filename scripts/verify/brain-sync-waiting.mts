/**
 * What a brain sync shows the owner, and what it does not (team sync leftovers, 2026-12-26): two
 * made-up Macs over a local bare remote and a scratch home. The app's own background sync (the real
 * `brain sync --strict --headless --json` of the built CLI) runs on the second one. A file both
 * people changed waits for sleep: nothing is told. Then, on `touch <scratch>/secret`, his copy of
 * that file gets a (made-up) token and the team changes it again, so it is kept out: its row comes
 * to the open Today and phone Agenda by itself. The built app is served for that look. Nothing
 * leaves the machine: the phone's tunnel is the fake one, `claude` a stand-in.
 *
 *   npm run build && npx tsx scripts/verify/brain-sync-waiting.mts     (`touch <scratch>/stop` ends it and cleans up)
 */
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  let clock = Date.now();
  const background = () => auto.runBrainAutoSync({ home: HOME, now: () => clock, vaults: () => [{ name: 'acme', path: m.b } as never], runSync: auto.defaultRunSync(CLI) });
  const r = await background();
  ok('the background sync went through', r.synced.includes('acme'), JSON.stringify(r));
  ok('a file waits for the next sleep', two.heldNames(m.b).includes(two.JSON_FILE), two.heldNames(m.b).join(' '));
  ok('he is told nothing of it', inbox.listInboxRows(m.b, HOME).length === 0, JSON.stringify(inbox.listInboxRows(m.b, HOME)));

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
    console.log(`Scratch: ${SCRATCH}`);
    let told = false;
    while (!existsSync(join(SCRATCH, 'stop'))) {
      if (!told && existsSync(join(SCRATCH, 'secret'))) {
        told = true;
        two.write(m.b, two.JSON_FILE, two.json(`ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`));
        two.write(m.a, two.JSON_FILE, two.json('50 (A)'));
        await two.sync(m.a);
        two.write(m.b, two.NOTE, two.note('Something to send, or no sync is due.'));
        clock += 25 * 3_600_000;
        console.log(`Secret: ${JSON.stringify(await background())} ${JSON.stringify(inbox.listInboxRows(m.b, HOME).map((x) => [x.ref, x.detail]))}`);
      }
      await new Promise((done) => setTimeout(done, 500));
    }
  }
} finally {
  if (srv) { const gone = new Promise((done) => srv!.once('exit', done)); srv.kill(); await gone; }
  two.cleanUp();
  rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(result.fails.length ? 1 : 0);
