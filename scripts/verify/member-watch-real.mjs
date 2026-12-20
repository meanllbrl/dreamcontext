#!/usr/bin/env node
/**
 * A REAL member creates a Lab insight and watches it itself (task "AI Team üyesi kendi insight'larını
 * izler", criterion 9's real-model half), and a binding from another project shows on screen.
 *
 *   npm run build && node scripts/verify/member-watch-real.mjs [outDir]
 *
 * SPENDS REAL TOKENS on the cheapest model (SMOKE_MODEL, default haiku): one chat turn that does the
 * work, one short follow-up turn, one routine run. Everything else is the scratch HOME: the dashboard
 * server from dist, both vaults, the member, the Lab. The owner's Claude config folder is borrowed for
 * the sign-in: `claude` on the scratch PATH is a wrapper that runs the real binary with that folder
 * (CLAUDE_CONFIG_DIR) and a scratch `Library/Keychains` link (the sign-in lives in the login keychain,
 * which macOS looks up under HOME). That folder's MCP connectors and plugins are live in the session
 * too, so the run depends on the owner's own config. A `dreamcontext` shim makes every CLI call this
 * build. The wrapper logs every argv, stdin chunk and session id, so the turn the server sent and the
 * routine's composed prompt are read back exactly. What the sessions write in the config folder
 * (`session-env/<id>`, `projects/…/<id>.jsonl`, the scratch projects' `projects/<dir>`) is removed by
 * this run's session ids after every claude has exited, and the run checks nothing is left.
 *
 * Fictional fixture: projects Acme Storefront (A) and Acme Blog (B); a GLOBAL member Scout (in every
 * project). In A, the owner asks Scout in its chat to create "Trial signups / day" (a script that
 * reports 37), sync it and watch it itself. In B, the owner watches B's own "Blog visits / week" for
 * Scout from the page.
 * Asserts:
 *   (a) the real member did it: the insight exists with a synced value 37, Scout's watch list holds it
 *       with by = member; the Overview (1440, light) shows the row with 37 and "Added by Scout";
 *   (b) the next wake carries it: the follow-up chat turn the server sent (after the first turn has
 *       ended) and the routine run's composed prompt both hold WHAT YOU WATCH with "Trial signups /
 *       day", 37 and a UTC sync time;
 *   (c) from project B the Overview shows B's own row with its value AND the A row as elsewhere
 *       (title and project, no number);
 *   (d) no console errors, no failed requests.
 * Screenshots: <outDir>/<nn>-<what>.png; the logged turns as <outDir>/*.txt.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, reporter, stage, stageComposer, startServer, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-member-watch-real-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const A = 'acme-storefront';
const B = 'acme-blog';
const PROJ_A = join(SCRATCH, A);
const PROJ_B = join(SCRATCH, B);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'member-watch-real'));
const LOG = join(SCRATCH, 'claude-io.ndjson');
const SLUG = 'scout';
const RUN = 'scout-daily';
const INS = 'trial-signups';
const TITLE = 'Trial signups / day';
const MODEL = process.env.SMOKE_MODEL || 'haiku';
const REAL_HOME = homedir();
const REAL_CLAUDE = existsSync(join(REAL_HOME, '.local', 'bin', 'claude')) ? join(REAL_HOME, '.local', 'bin', 'claude') : spawnSync('sh', ['-lc', 'command -v claude'], { encoding: 'utf8' }).stdout.trim();
const ACCOUNT = process.env.CLAUDE_CONFIG_DIR || join(REAL_HOME, '.claude');
if (!existsSync(CLI)) { console.error('dist/index.js is missing: run npm run build first'); process.exit(2); }
if (!REAL_CLAUDE) { console.error('no claude binary found'); process.exit(2); }

const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const env = (extra = {}) => ({ ...cleanEnv(HOME), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}`, ...extra });
const dc = (args, cwd = PROJ_A, extra) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: env(extra), encoding: 'utf-8', timeout: 600000 });
const io = () => { try { return readFileSync(LOG, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const H = 3_600_000;

/** The real claude, with the owner's sign-in, every argv and stdin chunk logged. */
const WRAPPER = `#!${process.execPath}
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const log = (o) => appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ pid: process.pid, t: Date.now(), ...o }) + '\\n');
const args = process.argv.slice(2);
log({ kind: 'argv', args, cwd: process.cwd(), member: process.env.DREAMCONTEXT_MEMBER_SUPER || process.env.DREAMCONTEXT_RUN_MEMBER || process.env.DREAMCONTEXT_AGENT_SELF || '' });
const child = spawn(${JSON.stringify(REAL_CLAUDE)}, args, { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, CLAUDE_CONFIG_DIR: ${JSON.stringify(ACCOUNT)} } });
// Every session id this run's claude uses, so the cleanup removes exactly those (argv and stdout).
const sids = new Set();
const sid = (s) => { for (const m of String(s).matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g)) if (!sids.has(m[0])) { sids.add(m[0]); log({ kind: 'sid', sid: m[0] }); } };
for (const f of ['--session-id', '--resume']) { const i = args.indexOf(f); if (i >= 0) sid(args[i + 1]); }
let tail = '';
child.stdout.on('data', (b) => {
  process.stdout.write(b);
  tail += b.toString('utf8');
  for (const m of tail.matchAll(/"session_id":"([^"]+)"/g)) sid(m[1]);
  tail = tail.slice(-200);
});
process.stdin.on('data', (b) => { log({ kind: 'stdin', s: b.toString('utf8') }); child.stdin.write(b); });
process.stdin.on('end', () => child.stdin.end());
process.stdin.on('error', () => {});
child.stdin.on('error', () => {});
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => child.kill(s));
child.on('exit', (code, sig) => { log({ kind: 'exit', code, sig }); process.exit(code ?? 1); });
`;

function cache(ctx, slug, latest, fetchedAt) {
  mkdirSync(join(ctx, 'lab', 'cache'), { recursive: true });
  writeFileSync(join(ctx, 'lab', 'cache', `${slug}.json`), `${JSON.stringify({
    slug, fetchedAt, tweaks: {}, granularity: 'week', unit: null, series: [{ name: slug, points: [{ t: fetchedAt.slice(0, 10), v: latest }] }], latest, error: null, errorAt: null, scriptHash: null,
  }, null, 2)}\n`);
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  // A wrong [outDir] must not wipe a folder: only one that holds nothing but an earlier run's output.
  if (existsSync(OUT) && readdirSync(OUT).some((n) => !/\.(png|txt|ndjson)$/.test(n))) throw new Error(`refusing to clear ${OUT}: it holds files this script does not write`);
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, 'Library'), join(HOME, '.local', 'bin'), join(PROJ_A, '_dream_context', 'state'), join(PROJ_B, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  symlinkSync(join(REAL_HOME, 'Library', 'Keychains'), join(HOME, 'Library', 'Keychains'));
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: MODEL, chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  for (const p of [PROJ_A, PROJ_B]) spawnSync('git', ['-C', p, 'init', '-q'], { encoding: 'utf-8' });
  writeFileSync(join(HOME, '.local', 'bin', 'claude'), WRAPPER);
  chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
  // Every `dreamcontext` the member's Bash calls is THIS build (the node folder on PATH may hold an
  // older global install that has no `agents insights`).
  writeFileSync(join(HOME, '.local', 'bin', 'dreamcontext'), `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`);
  chmodSync(join(HOME, '.local', 'bin', 'dreamcontext'), 0o755);
  const steps = [
    ['vaults add A', spawnSync(process.execPath, [CLI, 'vaults', 'add', A, PROJ_A], { env: cleanEnv(HOME), encoding: 'utf-8' })],
    ['vaults add B', spawnSync(process.execPath, [CLI, 'vaults', 'add', B, PROJ_B], { env: cleanEnv(HOME), encoding: 'utf-8' })],
    ['scout', dc(['agents', 'create', SLUG, '--scope', 'global', '--model', MODEL, '--title', 'Scout · Growth analyst', '--prompt', 'You watch the growth numbers of every project you work in. You read and keep your numbers in the Lab.'])],
    ['visits (B)', dc(['lab', 'create', 'blog-visits', '--title', 'Blog visits / week', '--render', 'number', '--no-board'], PROJ_B)],
    ['routine', dc(['automations', 'create', RUN, '--title', 'Scout daily check', '--agent', SLUG, '--job', 'Say in one sentence which numbers you watch. Do not run any command.', '--days', 'daily', '--at', '09:00'])],
    ['approve', dc(['automations', 'approve', RUN, '-y'])],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  cache(join(PROJ_B, '_dream_context'), 'blog-visits', 4810, new Date(Date.now() - 3 * H).toISOString());
}

const scorecard = async (page, vault) => (await pageFetch(page, vault, 'GET', `/agents/${SLUG}/scorecard`)).json ?? {};
const bound = async (page) => ((await scorecard(page, A)).watch ?? []).find((w) => w.insight === INS) ?? null;
/** The member's n-th owner message has its answer (the stage record closes it when the turn ends). */
const answered = (seq) => {
  try {
    const rec = JSON.parse(readFileSync(join(PROJ_A, '_dream_context', 'state', '.super', 'members', `${SLUG}.json`), 'utf-8'));
    return !!(rec.owed ?? []).find((o) => o.seq === seq && o.closed);
  } catch { return false; }
};
const cacheOf = () => { try { return JSON.parse(readFileSync(join(PROJ_A, '_dream_context', 'lab', 'cache', `${INS}.json`), 'utf-8')); } catch { return null; } };

async function run(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${A}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }

  // (a) The owner asks Scout, in its own chat, to create the insight and watch it itself.
  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  ok('Scout\'s stage opens with its composer', await until(page, async () => (await st.count()) > 0 && (await stageComposer(page, `m:${SLUG}`)).isVisible(), 30000));
  await applyTheme(page, 'light');
  const ask = [
    `Please add a number to the Lab of this project and watch it yourself: slug ${INS}, title "${TITLE}".`,
    'Its data source is a script that always reports 37 for today (there is no real source yet).',
    'Create it, make the script return that value, sync it so it has the value, then add it to the insights you watch.',
    'Reply DONE when it is in your watch list.',
  ].join(' ');
  const input = await stageComposer(page, `m:${SLUG}`);
  await input.click(); await input.fill(ask); await page.keyboard.press('Enter');
  const t0 = Date.now();
  const done = await until(page, async () => (await bound(page))?.by === 'member', 6 * 60_000);
  const spawn = io().find((r) => r.kind === 'argv' && r.member === SLUG && r.args.includes('stream-json'));
  ok(`the chat runs the real claude on ${MODEL}`, !!spawn && spawn.args.includes('--model') && spawn.args[spawn.args.indexOf('--model') + 1].includes(MODEL), JSON.stringify(spawn?.args ?? null).slice(0, 600));
  ok('(a) Scout bound the insight to itself (watch entry by: member)', done, JSON.stringify((await scorecard(page, A)).watch ?? null).slice(0, 600));
  console.log(`   member took ${Math.round((Date.now() - t0) / 1000)}s`);
  // The turn ends (its record closes the message): only the member's finished reply does that.
  ok('(a) Scout\'s turn ends with its answer', await until(page, async () => answered(1), 4 * 60_000));
  const synced = await until(page, async () => cacheOf()?.latest === 37, 30_000);
  const c = cacheOf();
  ok('(a) the insight Scout created is synced with the value 37', synced && !!c?.fetchedAt, JSON.stringify(c).slice(0, 500));
  await page.waitForTimeout(1500);
  await shot(page, '10-real-chat-1440-light');

  // (b) The next wake: a follow-up turn in the same chat, then a routine run.
  const before = io().length;
  const input2 = await stageComposer(page, `m:${SLUG}`);
  await input2.click(); await input2.fill('Thanks. In one short sentence: which numbers do you watch now? No commands.'); await page.keyboard.press('Enter');
  ok('(b) the follow-up turn is sent', await until(page, async () => io().slice(before).some((r) => r.kind === 'stdin' && /which numbers do you watch now/.test(r.s)), 30_000));
  const turn = io().slice(before).filter((r) => r.kind === 'stdin').map((r) => r.s).join('');
  const tblock = turn.slice(Math.max(0, turn.indexOf('WHAT YOU WATCH') - 4), turn.indexOf('END WHAT YOU WATCH') + 40);
  writeFileSync(join(OUT, 'chat-next-turn-watch-block.txt'), `${tblock.replace(/\\n/g, '\n')}\n`);
  const turnOk = /WHAT YOU WATCH/.test(turn) && new RegExp(`${TITLE.replace(/[/]/g, '\\/')}[^\\n]*37`).test(turn.replace(/\\n/g, '\n')) && /UTC/.test(tblock);
  ok('(b) the next chat turn after the change carries WHAT YOU WATCH with 37 and a UTC sync time', turnOk, tblock.slice(0, 400));
  ok('(b) Scout answers the follow-up', await until(page, async () => answered(2), 3 * 60_000));

  const runFrom = Date.now();
  const r = dc(['automations', 'run', RUN, '--force']);
  ok('(b) the routine runs on the real claude', r.status === 0, (r.stderr || r.stdout).slice(-600));
  // The routine's own headless claude: started by this run, not a stream-json chat.
  const runArgv = io().filter((x) => x.kind === 'argv' && x.t >= runFrom && x.args.includes('-p') && !x.args.includes('stream-json')).pop();
  const runStdin = io().filter((x) => x.kind === 'stdin' && x.pid === runArgv?.pid).map((x) => x.s).join('');
  const prompt = `${runArgv ? runArgv.args[runArgv.args.indexOf('-p') + 1] ?? '' : ''}\n${runStdin}`;
  const block = prompt.slice(prompt.indexOf('--- WHAT YOU WATCH'), prompt.indexOf('--- END WHAT YOU WATCH') + 30);
  writeFileSync(join(OUT, 'routine-prompt-watch-block.txt'), `${block}\n`);
  ok('(b) the next wake prompt (routine run) holds the insight with its value 37 and a UTC sync time, added by you',
    /--- WHAT YOU WATCH/.test(block) && new RegExp(`${TITLE.replace(/[/]/g, '\\/')}[^\\n]*37`).test(block) && /UTC/.test(block) && /added by you/.test(block), block || prompt.slice(0, 800));

  // The Overview of Scout in A, after the real work.
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  await openMember(page, SLUG);
  const panel = stage(page, `m:${SLUG}`).locator('[data-testid="super-page-panel"]');
  await until(page, async () => (await panel.locator('[data-testid="member-panel-head"]').count()) === 1, 30000);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  await applyTheme(page, 'light');
  const row = panel.locator(`[data-testid="sc-watch-row"][data-insight="${INS}"]`);
  ok('(a) the Overview shows the row with 37 and "Added by Scout"', await until(page, async () => (await row.count()) === 1 && /37/.test(await row.innerText()) && /Added by Scout/.test(await row.innerText()), 20000),
    (await panel.getByTestId('sc-watch-card').innerText().catch(() => '(no card)')).replace(/\s+/g, ' ').slice(0, 400));
  await panel.getByTestId('sc-watch-card').scrollIntoViewIfNeeded().catch(() => {}); await page.mouse.move(5, 5); await page.waitForTimeout(800);
  await shot(page, '11-real-overview-1440-light');
  await panel.getByTestId('sc-watch-card').screenshot({ path: join(OUT, '12-real-watch-card-1440-light.png') }).catch(() => {});

  // (c) Project B: the owner watches B's own number for Scout, and the A row shows as elsewhere.
  await page.goto(`${base}/?vault=${B}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  const add = await pageFetch(page, B, 'POST', `/agents/${SLUG}/scorecard/watch`, { insight: 'blog-visits', op: 'add' });
  ok('(c) the owner watches Blog visits for Scout in B', add.status === 200, JSON.stringify(add).slice(0, 300));
  await openMember(page, SLUG);
  const bpanel = stage(page, `m:${SLUG}`).locator('[data-testid="super-page-panel"]');
  await until(page, async () => (await bpanel.locator('[data-testid="member-panel-head"]').count()) === 1, 30000);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  await applyTheme(page, 'light');
  const bcard = bpanel.getByTestId('sc-watch-card');
  const here = bcard.locator('[data-testid="sc-watch-row"][data-insight="blog-visits"]');
  const there = bcard.locator(`[data-testid="sc-watch-row"][data-insight="${INS}"]`);
  ok('(c) B\'s own row shows its value 4810', await until(page, async () => (await here.count()) === 1 && /4[,.]?810/.test(await here.innerText()), 20000),
    (await bcard.innerText().catch(() => '(no card)')).replace(/\s+/g, ' ').slice(0, 400));
  const thereText = (await there.innerText().catch(() => '')).replace(/\s+/g, ' ');
  ok('(c) the A row is drawn as elsewhere: title and project, no number', (await there.getAttribute('data-state').catch(() => null)) === 'elsewhere' && thereText.includes(TITLE) && !/37/.test(thereText), thereText);
  await bcard.scrollIntoViewIfNeeded().catch(() => {}); await page.mouse.move(5, 5); await page.waitForTimeout(800);
  await shot(page, '13-other-project-overview-1440-light');
  await bcard.screenshot({ path: join(OUT, '14-other-project-watch-card-1440-light.png') }).catch(() => {});

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await context.close();
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Stop the server, wait for every claude this run started to exit (no late writer), then remove what
 * those sessions left in the owner's Claude config folder, named by THIS run's session ids only (the
 * folder is shared with the owner's own sessions): `session-env/<id>`, `projects/<dir>/<id>.jsonl`
 * and its `<id>/` folder, plus the scratch projects' own `projects/<dir>`. Then it checks that none of
 * it is left and that the scratch folder is gone (kept on a FAIL, for reading).
 */
async function cleanup(srv) {
  if (srv && srv.exitCode === null) {
    const gone = new Promise((r) => srv.once('exit', r));
    srv.kill();
    await Promise.race([gone, sleep(10_000)]);
  }
  const started = () => [...new Set(io().filter((r) => r.kind === 'argv').map((r) => r.pid))];
  const exited = () => new Set(io().filter((r) => r.kind === 'exit').map((r) => r.pid));
  const running = () => started().filter((pid) => !exited().has(pid) && alive(pid));
  for (const pid of running()) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  const end = Date.now() + 20_000;
  while (running().length && Date.now() < end) await sleep(250);
  ok('cleanup: every claude this run started has exited', running().length === 0, JSON.stringify(running()));
  try { writeFileSync(join(OUT, 'claude-io.ndjson'), readFileSync(LOG, 'utf-8')); } catch { /* none */ }

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const sids = [...new Set(io().filter((r) => r.kind === 'sid' && UUID.test(r.sid)).map((r) => r.sid))];
  const projects = join(ACCOUNT, 'projects');
  const dirs = existsSync(projects) ? readdirSync(projects, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
  const ours = [PROJ_A, PROJ_B, SCRATCH].map((p) => p.replace(/[^a-zA-Z0-9]/g, '-'));
  const left = () => [
    ...sids.filter((s) => existsSync(join(ACCOUNT, 'session-env', s))).map((s) => `session-env/${s}`),
    ...dirs.flatMap((d) => sids.filter((s) => existsSync(join(projects, d, `${s}.jsonl`)) || existsSync(join(projects, d, s))).map((s) => `projects/${d}/${s}`)),
    ...dirs.filter((d) => ours.some((o) => d === o || d === `-private${o}`) && existsSync(join(projects, d))).map((d) => `projects/${d}`),
  ];
  for (const s of sids) {
    rmSync(join(ACCOUNT, 'session-env', s), { recursive: true, force: true });
    for (const d of dirs) { rmSync(join(projects, d, `${s}.jsonl`), { force: true }); rmSync(join(projects, d, s), { recursive: true, force: true }); }
  }
  for (const d of dirs) if (ours.some((o) => d === o || d === `-private${o}`)) rmSync(join(projects, d), { recursive: true, force: true });
  ok(`cleanup: nothing of this run's ${sids.length} sessions is left in the Claude config folder`, sids.length > 0 && left().length === 0, JSON.stringify(left()));

  if (!result.fails.length) {
    try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* checked below */ }
    ok('cleanup: the scratch folder is gone', !existsSync(SCRATCH), SCRATCH);
  }
  if (result.fails.length) console.log(`scratch kept: ${SCRATCH}`);
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ_A, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try { await run(browser, `http://127.0.0.1:${port}`); } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally {
    await cleanup(srv);
  }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
