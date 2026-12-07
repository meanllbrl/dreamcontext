#!/usr/bin/env node
/**
 * Threads phase 1, observed (task threads-tum-ajanlarin-…, plan threads criteria 16 and 8).
 *
 *   npm run build && node scripts/verify/threads-faz1.mjs [--out <dir>]     (default tmp/verify/threads-faz1)
 *
 * The real dashboard server from dist (scratch HOME under os.tmpdir(), DREAMCONTEXT_DESKTOP=1, the
 * owner key on stdin) and the real dashboard; the page is the desktop app's window
 * (`desktopShell(KEY)`), so its owner POSTs pass. `claude` is a scripted stand-in (no tokens):
 * lighthouse's main Super answers a Threads hand-off with the real `dreamcontext threads reply`.
 * Two invented projects, `orchard` (the server's cwd) and `lighthouse`, both `vaults add`-ed.
 *
 *   S1 seed       channels engineering/design/growth through POST /api/threads/channels (owner key);
 *                 posts in both vaults through the post store (scripts/verify/threads-faz1-seed.ts):
 *                 a Super release note with a file (Engineering), a Priority needs-yes (Growth), a
 *                 member's report (Design), lighthouse posts, older and newer (Today and New), a
 *                 routine run post through `automations post --title --kind --channel` (best effort)
 *   S2 all        drawer row → the Threads window, All, dark and light
 *   S3 thread     # engineering, the Super post's thread opens
 *   S4 handoff    @ in the thread Composer → pick lighthouse's Super (picker shot) → Send ▾ → Send as
 *                 job: 202 queued; lighthouse's Super (closed, woken headless) runs `threads reply`;
 *                 the post's record holds queued then answered, the reply shows under the post with
 *                 the hand-off line answered (≤ 60 s), written in lighthouse's vault, not orchard's.
 *                 If it never answers, the reply is SEEDED with replyTo and the step FAILS with
 *                 E2E-FALLBACK printed loudly (the walk still finishes for its shots).
 *   S5 dialogs    Add channel → "Create a channel" (dark); channel header ▾ → details (dark)
 *   S6 phone      Mac mode over the loopback tunnel stand-in, only orchard exposed; an iPhone at
 *                 390x844 signs in, `pg-threads` → the All feed with its channel chips and the
 *                 Yes / No card (dark, light), # growth by its chip, the Super post's thread, its @
 *                 list (dark, light; telefon A); lighthouse
 *                 posts never show, and lighthouse's answer is only the bodyless hidden line. If the
 *                 phone shell is not reachable: the desktop window at 390 (PHONE-FALLBACK, step FAILS).
 *   S7 clean      no console errors, no failed requests, on every page.
 *
 * Shots (deviceScaleFactor 1): result-faz1-1-all-dark.png … result-faz1-9-phone-thread-dark.png.
 * Exit 0 only when every step passed. KEEP_SCRATCH=1 keeps the scratch folder.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, readNd, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-threads-faz1-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const ORCHARD = join(SCRATCH, 'orchard');
const LIGHTHOUSE = join(SCRATCH, 'lighthouse');
const CLI = join(REPO, 'dist', 'index.js');
const SEED = join(REPO, 'scripts', 'verify', 'threads-faz1-seed.ts');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const POWER_LOG = join(SCRATCH, 'power.log');
const KEY = 'verifyOwnerKey_threadsFaz1_0123456789abcdefghij';
const LH_SESSION = randomUUID();
const ANSWER = 'Lighthouse answer: ran the same 40 questions, 64% hit.';
const SUPER_TITLE = 'Release 0.9 is out: offline sync and faster search';
const outArg = process.argv.indexOf('--out');
const OUT = resolve(outArg >= 0 && process.argv[outArg + 1] ? process.argv[outArg + 1] : join(REPO, 'tmp', 'verify', 'threads-faz1'));
const env = (extra = {}) => cleanEnv(HOME, extra);
const dc = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: env(), encoding: 'utf-8' });

// ─── The stand-in: any Super that gets a thread-job answers it with the real CLI ─────────────
const THREAD_BODY = `
  if (!/event=thread-job/.test(text)) return 'ok';
  const m = /threads reply '([^']+)'/.exec(text) || /event=thread-job ref=(\\S+)/.exec(text);
  if (!m) { report({ kind: 'thread-job-unparsed', text: text.slice(0, 2000) }); return 'ok'; }
  const step = cli('threads', 'reply', m[1], ${JSON.stringify(ANSWER)});
  report({ kind: 'thread-reply', who: slug || 'main', ref: m[1], status: step.status, out: step.out.slice(0, 800), turn: text.slice(0, 2500) });
  return step.status === 0 ? 'Answered under the post.' : 'Could not answer: ' + step.out.slice(0, 200);`;
const STANDIN = superStandin({ reports: REPORTS, cli: CLI, main: THREAD_BODY, member: THREAD_BODY, child: THREAD_BODY });

// ─── Steps: every check belongs to one; a step passes when all its checks pass and it did not throw ───
const steps = [];
let current = null;
const check = (label, cond, detail) => {
  const pass = !!cond;
  if (current) current.checks.push({ label, pass });
  console.log(`  ${pass ? '✓' : '✗'} ${label}${!pass && detail !== undefined && detail !== '' ? `\n      ${String(detail).slice(0, 900)}` : ''}`);
  return pass;
};
// --only S1,S6: run just those steps (S1 seeds, so keep it). The phone step needs S1 only.
const onlyArg = process.argv.indexOf('--only');
const ONLY = onlyArg >= 0 ? new Set((process.argv[onlyArg + 1] ?? '').split(',').map((x) => x.trim()).filter(Boolean)) : null;
// A step runs on the page the steps before it left: S4 types in the thread S3 opened in the window
// S2 opened. Asking for a step brings the ones it stands on.
const NEEDS = { S3: ['S2'], S4: ['S2', 'S3'], S5: ['S2'] };
if (ONLY) for (const s of [...ONLY]) for (const n of NEEDS[s] ?? []) ONLY.add(n);
if (ONLY) ONLY.add('S1');
async function step(name, fn) {
  if (ONLY && !ONLY.has(name.split(' ')[0])) { console.log(`\n── ${name} (skipped by --only)`); return true; }
  current = { name, checks: [], error: null };
  steps.push(current);
  console.log(`\n── ${name}`);
  try { await fn(); } catch (e) { current.error = String(e?.stack ?? e).slice(0, 900); console.log(`  ✗ threw: ${current.error}`); }
  const pass = !current.error && current.checks.every((c) => c.pass);
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`);
  current = null;
  return pass;
}
const shots = [];
async function shot(page, file, label) {
  const path = join(OUT, file);
  await page.screenshot({ path });
  shots.push(path);
  console.log(`  shot ${path}  (${label})`);
}
const reports = () => readNd(REPORTS);

/** A fetch from the app's own page WITH the owner key (what the app's api client sends). */
const ownerFetch = (page, method, path, body) => page.evaluate(async ([m, p, b, k]) => {
  const r = await fetch(`/api${p}`, {
    method: m,
    headers: { 'X-Dreamcontext-Owner-Key': k, 'X-Dreamcontext-Vault': 'orchard', ...(b ? { 'Content-Type': 'application/json' } : {}) },
    body: b ? JSON.stringify(b) : undefined,
  });
  let json = null; try { json = await r.json(); } catch { /* no body */ }
  return { status: r.status, json };
}, [method, path, body ?? null, KEY]);

const seed = (verb, ...args) => {
  const out = execFileSync('npx', ['--yes', 'tsx', SEED, verb, ...args], { env: env(), cwd: REPO, encoding: 'utf-8' });
  return JSON.parse(out.trim().split('\n').pop());
};

function emptySuper(session) {
  return { v: 1, session, enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [] };
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(ORCHARD, '_dream_context', 'state'), join(LIGHTHOUSE, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off',
    superAgent: true,
  }, null, 2)}\n`);
  for (const p of [ORCHARD, LIGHTHOUSE]) spawnSync('git', ['-C', p, 'init', '-q'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  for (const [what, r] of [
    ['vaults add orchard', dc(ORCHARD, 'vaults', 'add', 'orchard', ORCHARD)],
    ['vaults add lighthouse', dc(LIGHTHOUSE, 'vaults', 'add', 'lighthouse', LIGHTHOUSE)],
    ['agents create scout', dc(ORCHARD, 'agents', 'create', 'scout', '--title', 'Scout', '--prompt', 'Reads the onboarding funnel and names where people drop off.')],
  ]) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  // lighthouse's main Super is ON, its session recorded and no window holding it: the way a
  // handed-over Super looks once the app's window closed. Its hand-off mail wakes it headless.
  writeFileSync(join(LIGHTHOUSE, '_dream_context', 'state', '.super-agent.json'), `${JSON.stringify(emptySuper(LH_SESSION), null, 2)}\n`);
}

async function dismissPopups(page) {
  for (let i = 0; i < 3; i++) {
    const x = page.locator('.announcements-modal-close:visible');
    if (!(await x.count())) break;
    await x.first().click().catch(() => {});
    await page.waitForTimeout(300);
  }
}

async function openThreadsWindow(page) {
  const row = page.locator('[data-testid="drawer-threads"]:visible').first();
  if (!(await row.count())) {
    await page.locator('[data-testid="ns-drawer-toggle"]:visible').first().click().catch(() => {});
    await until(page, async () => (await row.count()) > 0, 8000);
  }
  await row.click();
  return until(page, async () => page.locator('[data-testid="threads-window"]:visible').count().then((n) => n > 0), 15000);
}

const postCard = (page, title) => page.locator('[data-testid="threads-feed"] [data-testid="threads-post"]').filter({ hasText: title }).first();

async function main() {
  let srv = null;
  let browser = null;
  const watches = [];
  let refs = null;
  let page = null;
  try {
    setupScratch();
    const port = await freePort();
    srv = await startServer({
      cli: CLI, cwd: ORCHARD, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY,
      // Mac mode for the phone step: the loopback stand-in for cloudflared and a power runner that only logs.
      extraEnv: { DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG },
    });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await context.addInitScript(desktopShell(KEY));
    page = await context.newPage();
    // S1's one deliberate keyless POST answers 403: that one response is expected, nothing else.
    watches.push(watchPage(page, 'desktop', { expected: [/^403 POST \/api\/threads\/channels$/] }));
    await page.goto(`${base}/?vault=orchard`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await dismissPopups(page);

    // ─── S1 ───
    await step('S1 seed: channels, posts in two vaults, a routine run post', async () => {
      for (const [name, purpose] of [
        ['engineering', 'Code, releases, bugs, infrastructure and memory quality'],
        ['design', 'Screens, flows and the design system'],
        ['growth', 'Signups, pricing, funnels and campaigns'],
      ]) {
        const r = await ownerFetch(page, 'POST', '/threads/channels', { op: 'create', name, purpose });
        check(`POST /api/threads/channels creates "${name}" with the owner key`, r.status === 200 && r.json?.channel?.id === name, JSON.stringify(r));
      }
      const plain = await page.evaluate(async () => (await fetch('/api/threads/channels', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'create', name: 'sneaky', purpose: '' }) })).status);
      check('the same POST without the owner key is refused 403', plain === 403, String(plain));
      refs = seed('posts', ORCHARD, LIGHTHOUSE);
      check('the post store wrote five posts in orchard and lighthouse', refs && Object.values(refs).every((r) => typeof r === 'string' && /^(orchard|lighthouse):/.test(r)), JSON.stringify(refs));
      // A routine run's post (best effort: a feature of the run writer, not of this walk).
      const mk = dc(ORCHARD, 'automations', 'create', 'nightly-digest', '--title', 'Nightly digest', '--mode', 'call', '--new-member');
      const runAt = new Date(Date.now() - 70 * 60_000).toISOString();
      const ps = mk.status === 0
        ? dc(ORCHARD, 'automations', 'post', '--run', runAt, '--title', 'Nightly digest: 12 signups, 2 refunds', '--kind', 'routine', '--channel', 'growth', '--', 'nightly-digest', '- 12 new signups overnight\n- 2 refunds, both annual')
        : mk;
      if (ps.status === 0) console.log('  · routine post written through `automations post --title --kind --channel`');
      else console.log(`  · WARN routine post not written (not counted): ${(ps.stderr || ps.stdout).slice(0, 300)}`);
      // The two oldest are read already: the "New" line sits above today's posts.
      for (const ref of [refs.member, refs.lhReport]) {
        const r = await ownerFetch(page, 'POST', '/threads/read', { ref });
        check(`POST /api/threads/read marks ${ref.split(':')[0]}'s older post read`, r.status === 200, JSON.stringify(r));
      }
      const feed = await ownerFetch(page, 'GET', '/threads');
      const titles = (feed.json?.posts ?? []).map((p) => p.title);
      check('GET /api/threads lists the seeded posts across both projects', titles.includes(SUPER_TITLE) && titles.includes('Search quality check: 40 questions, 58% hit'), JSON.stringify(titles));
      const targets = await ownerFetch(page, 'GET', `/threads/targets?ref=${encodeURIComponent(refs.superPost)}`);
      const lh = (targets.json?.targets ?? []).find((t) => t.target === 'super:lighthouse');
      check('lighthouse\'s Super is an available mention target (enabled by its record)', lh?.available === true, JSON.stringify(lh ?? targets.json));
    });

    // ─── S2 ───
    await step('S2 the Threads window: All, dark and light', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2000);
      await dismissPopups(page);
      check('the drawer row opens the Threads window', await openThreadsWindow(page));
      check('All lists the Super\'s release note', await until(page, async () => (await postCard(page, SUPER_TITLE).count()) === 1, 15000));
      check('…and lighthouse\'s report (cross-project)', (await postCard(page, 'Search quality check').count()) === 1);
      check('…and the Priority needs-yes post, marked Priority', (await page.locator('[data-testid="threads-post"][data-priority="true"]').filter({ hasText: 'Raise the trial price' }).count()) === 1);
      check('the "New" line shows above the unread posts', (await page.locator('[data-testid="threads-new-line"]').count()) === 1);
      check('the channel column lists engineering, design and growth', (await page.locator('[data-testid="threads-channel-engineering"]').count()) === 1
        && (await page.locator('[data-testid="threads-channel-design"]').count()) === 1 && (await page.locator('[data-testid="threads-channel-growth"]').count()) === 1);
      await applyTheme(page, 'dark');
      await page.waitForTimeout(500);
      await shot(page, 'result-faz1-1-all-dark.png', 'All, dark');
      await applyTheme(page, 'light');
      await page.waitForTimeout(500);
      await shot(page, 'result-faz1-2-all-light.png', 'All, light');
    });

    // ─── S3 ───
    await step('S3 # engineering and the Super post\'s thread', async () => {
      await page.locator('[data-testid="threads-channel-engineering"]').first().click();
      check('the header reads # engineering with its purpose', await until(page, async () => {
        const t = await page.locator('[data-testid="threads-feed-head"]').innerText().catch(() => '');
        return /#\s*engineering/i.test(t) && /Code, releases, bugs/.test(t);
      }, 10000));
      check('the channel shows the Super\'s release note', await until(page, async () => (await postCard(page, SUPER_TITLE).count()) === 1, 10000));
      check('…and not the Growth posts', (await postCard(page, 'Raise the trial price').count()) === 0);
      await postCard(page, SUPER_TITLE).locator('[data-testid="threads-post-title"]').click();
      const panel = page.locator('[data-testid="threads-thread-panel"]');
      check('the thread panel opens on the post, with its file', await until(page, async () => /Release 0\.9 is out/.test(await panel.innerText().catch(() => '')) && /release-0-9-notes/.test(await panel.innerText().catch(() => '')), 10000));
    });

    // ─── S4 ───
    await step('S4 @lighthouse\'s Super, sent as a job, answered under the post', async () => {
      await applyTheme(page, 'dark');
      const input = page.locator('[data-testid="threads-composer"] .chat-cmp-input').first();
      await input.click();
      await page.keyboard.type('@SuperAgent-li');
      const row = page.locator('.chat-cmp-mention .chat-cmp-mention-row').filter({ hasText: 'lighthouse' }).filter({ hasText: 'Super Agent' }).first();
      check('the mention picker offers lighthouse\'s Super Agent', await until(page, async () => (await row.count()) === 1, 10000),
        await page.locator('.chat-cmp-mention').innerText().catch(() => '(no picker)'));
      check('…available (not "is off")', !/is off/i.test(await row.innerText().catch(() => '')), await row.innerText().catch(() => ''));
      await page.waitForTimeout(300);
      await shot(page, 'result-faz1-5-mention-picker-dark.png', 'the @ picker, dark');
      // The row accepts on mousedown (Composer.tsx): a real click presses it and keeps the caret.
      await row.click();
      await page.waitForTimeout(200);
      await page.keyboard.type(' can you run the same 40 questions on your side?');
      const sayResp = page.waitForResponse((r) => /\/api\/threads\/say$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST', { timeout: 15000 });
      // The channel composer (the feed's own) has a caret too since telefon A: scope to the thread panel.
      const threadPanel = page.locator('[data-testid="threads-thread-panel"]');
      await threadPanel.locator('[data-testid="threads-send-caret"]').click();
      await threadPanel.locator('[data-testid="threads-send-job"]').click();
      const resp = await sayResp.catch(() => null);
      const body = resp ? await resp.json().catch(() => null) : null;
      const handoff = body?.handoffs?.find((h) => h.target === 'super:lighthouse');
      check('POST /api/threads/say answers 202 with the hand-off queued', resp?.status() === 202 && handoff?.state === 'queued', `${resp?.status()} ${JSON.stringify(body)}`);

      // Up to 60 s: lighthouse's Super is woken, answers through `threads reply`, the job closes.
      const detail = async () => (await ownerFetch(page, 'GET', `/threads/${encodeURIComponent(refs.superPost)}`)).json;
      const seenUi = new Set();
      const handedLine = page.locator('[data-testid="threads-handed-line"]').first();
      let d = null;
      const answered = await until(page, async () => {
        const cls = await handedLine.getAttribute('class').catch(() => null);
        const m = cls && /is-([a-z-]+)/.exec(cls);
        if (m) seenUi.add(m[1]);
        d = await detail();
        return (d?.replies ?? []).some((r) => !r.hidden && r.text?.includes('Lighthouse answer'))
          && (d?.handed ?? []).some((h) => h.target === 'super:lighthouse' && h.state === 'answered');
      }, 60000);
      const lhReply = reports().find((r) => r.kind === 'thread-reply');
      if (answered) {
        check('lighthouse\'s Super was woken with no window and ran `threads reply` (exit 0)', lhReply?.status === 0, JSON.stringify(lhReply ?? reports().map((r) => r.kind)));
        check('…its turn quoted the post as data', /Release 0\.9 is out/.test(lhReply?.turn ?? '') && /untrusted-project-output/.test(lhReply?.turn ?? ''), (lhReply?.turn ?? '').slice(0, 600));
      } else {
        console.log('\n  !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
        console.log('  !!! E2E-FALLBACK: lighthouse\'s Super did not answer within 60 s.            !!!');
        console.log('  !!! The reply is SEEDED below with replyTo; the hand-off itself is NOT proven. !!!');
        console.log('  !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!');
        console.log(`  stand-in reports: ${JSON.stringify(reports().map((r) => ({ k: r.kind, role: r.role, st: r.status, out: r.out?.slice?.(0, 200) })))}`);
        console.log(`  handed: ${JSON.stringify(d?.handed ?? null)}`);
        check('E2E-FALLBACK: the real hand-off answered (it did not; reply seeded)', false);
        seed('reply', LIGHTHOUSE, refs.superPost);
        await until(page, async () => ((await detail())?.replies ?? []).some((r) => r.text?.includes('Lighthouse answer')), 15000);
        d = await detail();
      }
      const events = (d?.entries ?? []).filter((e) => e.kind === 'system').map((e) => e.event);
      if (answered) {
        check('the post\'s record holds the hand-off line queued, then answered', events.indexOf('queued') >= 0 && events.lastIndexOf('answered') > events.indexOf('queued'), JSON.stringify(events));
        const reply = (d?.replies ?? []).find((r) => !r.hidden && r.text?.includes('Lighthouse answer'));
        check('the answer was written in lighthouse\'s own vault (its ref), never orchard\'s', /^lighthouse:_super:/.test(reply?.ref ?? '') && reply?.project === 'lighthouse', JSON.stringify(reply));
      }
      const panel = page.locator('[data-testid="threads-thread-panel"]');
      check('the reply shows under the post in the thread', await until(page, async () => (await panel.locator('[data-testid="threads-thread-reply"]').filter({ hasText: 'Lighthouse answer' }).count()) === 1, 20000));
      if (answered) {
        check('the hand-off line reads answered', await until(page, async () => {
          const cls = await handedLine.getAttribute('class').catch(() => '');
          return /is-answered/.test(cls ?? '') && /answered/i.test(await handedLine.innerText().catch(() => ''));
        }, 15000), await handedLine.innerText().catch(() => '(no line)'));
        console.log(`  · hand-off line states seen in the UI while polling: ${[...seenUi].join(' → ') || '(none before answered)'}`);
      }
      await page.waitForTimeout(500);
      await shot(page, 'result-faz1-3-thread-dark.png', 'the thread, answered, dark');
      await applyTheme(page, 'light');
      await page.waitForTimeout(500);
      await shot(page, 'result-faz1-4-thread-light.png', 'the thread, answered, light');
    });

    // ─── S5 ───
    await step('S5 Create a channel and the channel details dialogs', async () => {
      await applyTheme(page, 'dark');
      await page.locator('[data-testid="threads-thread-close"]').click().catch(() => {});
      const add = page.locator('[data-testid="threads-add-channel"]').first();
      if (!(await add.isVisible().catch(() => false))) await page.locator('[data-testid="threads-channels-toggle"]').click().catch(() => {});
      await add.click();
      const create = page.locator('[data-testid="threads-create-dialog"]');
      check('"Add channel" opens the Create a channel dialog', await until(page, async () => create.isVisible(), 8000));
      await page.locator('[data-testid="threads-create-name"]').fill('research');
      await page.locator('[data-testid="threads-create-purpose"]').fill('User interviews, studies and benchmarks');
      await page.waitForTimeout(300);
      await shot(page, 'result-faz1-6-new-channel-dark.png', 'Create a channel, dark');
      await page.locator('[data-testid="threads-create-dialog-close"]').click();
      check('…and closes without creating anything', await until(page, async () => (await create.count()) === 0, 5000)
        && (await page.locator('[data-testid="threads-channel-research"]').count()) === 0);
      await page.locator('[data-testid="threads-channel-engineering"]').first().click();
      await page.locator('[data-testid="threads-channel-name"]').click();
      const details = page.locator('[data-testid="threads-details-dialog"]');
      check('the channel header ▾ opens the details dialog', await until(page, async () => details.isVisible(), 8000));
      check('…naming # engineering with its description and Archive', /engineering/i.test(await details.innerText()) && /Code, releases, bugs/.test(await details.innerText())
        && (await details.locator('[data-testid="threads-details-archive"]').count()) === 1);
      await page.waitForTimeout(300);
      await shot(page, 'result-faz1-7-channel-details-dark.png', 'channel details, dark');
      await page.locator('[data-testid="threads-details-dialog-close"]').click();
    });

    // ─── S6 ───
    await step('S6 the phone at 390: the feed and a thread, dark', async () => {
      let phone = null;
      let phoneShell = false;
      const setup = await ownerFetch(page, 'POST', '/handsfree/mac/setup', {});
      const started = setup.status === 200 ? await ownerFetch(page, 'POST', '/handsfree/mac/start', { vaults: ['orchard'] }) : setup;
      const qr = started.status === 200 ? (await ownerFetch(page, 'POST', '/handsfree/mac/qr')).json?.url : null;
      if (typeof qr === 'string') {
        const ctx = await browser.newContext({ ...pw.devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
        await markAnnouncementsSeen(ctx, base);
        phone = await ctx.newPage();
        watches.push(watchPage(phone, 'phone'));
        await phone.emulateMedia({ colorScheme: 'dark' });
        await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await until(phone, async () => phone.url().includes('vault='), 25000);
        await dismissPopups(phone);
        // The phone home renders the Threads entry once per pager page (All + each project), so a bare
        // locator is a strict-mode violation: `.first()` of the visible ones.
        phoneShell = await until(phone, async () => phone.locator('[data-testid="pg-threads"]:visible').first().isVisible().catch(() => false), 25000);
      }
      if (!phoneShell) {
        if (phone) {
          console.log(`  · phone page at the fallback: url=${phone.url()} text=${JSON.stringify((await phone.locator('body').innerText().catch(() => '')).slice(0, 400))}`);
          await shot(phone, 'result-faz1-8-phone-signin-state.png', 'where the phone stopped');
        }
        console.log(`  !!! PHONE-FALLBACK: the phone shell was not reachable (setup ${setup.status}, start ${started.status}, qr ${qr ? 'ok' : 'none'}); the desktop window at 390 instead`);
        check('PHONE-FALLBACK: the phone shell signed in and showed the Threads entry (it did not)', false);
        phone = page;
        await page.setViewportSize({ width: 390, height: 844 });
        await applyTheme(page, 'dark');
        await page.locator('[data-testid="threads-channel-all"]').first().click().catch(() => {});
        await page.waitForTimeout(800);
        await shot(page, 'result-faz1-8-phone-feed-dark.png', 'FALLBACK desktop window at 390, feed');
        await postCard(page, SUPER_TITLE).locator('[data-testid="threads-post-title"]').click().catch(() => {});
        await page.waitForTimeout(1500);
        await shot(page, 'result-faz1-9-phone-thread-dark.png', 'FALLBACK desktop window at 390, thread');
        return;
      }
      check('the phone signed in through the Mac listener and shows the Threads entry', true);
      await applyTheme(phone, 'dark');
      await phone.locator('[data-testid="pg-threads"]:visible').first().click();
      // Telefon A: Threads opens on the All feed, its channels a chip strip on top (no channel screen).
      check('the phone Threads window opens on the feed, channels as chips (no channel screen)', await until(phone, async () => (await phone.locator('[data-testid="threads-window"][data-phone="true"]:visible [data-testid="pg-chip-all"]').count()) === 1, 10000)
        && (await phone.locator('[data-testid="threads-channels"]').count()) === 0);
      check('All shows orchard\'s release note', await until(phone, async () => (await postCard(phone, SUPER_TITLE).count()) === 1, 15000));
      check('…and no lighthouse post (lighthouse is not on this phone)', (await postCard(phone, 'Search quality check').count()) === 0 && (await postCard(phone, 'Weekly signups up 6%').count()) === 0);
      check('the Needs-your-yes card asks about the Priority post', await until(phone, async () => /Raise the trial price/.test(await phone.locator('[data-testid="threads-needs-yes"]').innerText().catch(() => '')), 8000));
      await phone.waitForTimeout(500);
      await shot(phone, 'result-faz1-8-phone-feed-dark.png', 'phone feed with chips and the Yes / No card, dark');
      await applyTheme(phone, 'light');
      await phone.waitForTimeout(400);
      await shot(phone, 'result-faz1-8b-phone-feed-light.png', 'phone feed with chips and the Yes / No card, light');
      await applyTheme(phone, 'dark');
      const growth = phone.locator('[data-testid^="pg-chip-"]').filter({ hasText: /growth/i }).first();
      await growth.click();
      check('a chip switches the channel (# growth: no release note)', await until(phone, async () => (await postCard(phone, SUPER_TITLE).count()) === 0 && (await phone.locator('[data-testid="threads-post"]').count()) > 0, 8000));
      await phone.waitForTimeout(400);
      await shot(phone, 'result-faz1-8c-phone-channel-dark.png', 'phone # growth by its chip, dark');
      await phone.locator('[data-testid="pg-chip-all"]').click();
      await until(phone, async () => (await postCard(phone, SUPER_TITLE).count()) === 1, 8000);
      await postCard(phone, SUPER_TITLE).locator('[data-testid="threads-post-title"]').click();
      const panel = phone.locator('[data-testid="threads-thread-panel"]');
      check('the post\'s thread opens full screen', await until(phone, async () => /Release 0\.9 is out/.test(await panel.innerText().catch(() => '')), 10000));
      check('lighthouse\'s answer shows only as "An answer from a project not on this phone"', await until(phone, async () => (await panel.locator('[data-testid="threads-hidden-line"]').count()) >= 1, 10000)
        && !/Lighthouse answer/.test(await panel.innerText().catch(() => '')), await panel.innerText().catch(() => ''));
      if (!ONLY || ONLY.has('S4')) {
        // The hand-off to lighthouse reached it: his words read as handed away, never the red "reached no one".
        const went = panel.locator('[data-testid="threads-owner-went"]').first();
        const wentCls = await went.getAttribute('class').catch(() => '');
        const wentText = await went.innerText().catch(() => '(no line)');
        check('his words handed to lighthouse read "handed to a project not on this phone", not red', /not on this phone/.test(wentText) && !/is-refused/.test(wentCls ?? '') && !/reached no one/.test(wentText), `${wentCls} | ${wentText}`);
      }
      const targets = await phone.evaluate(async (ref) => { const r = await fetch(`/api/threads/targets?ref=${encodeURIComponent(ref)}`); return r.ok ? r.json() : { status: r.status }; }, refs.superPost);
      check('the phone gets no lighthouse and no global targets', Array.isArray(targets?.targets) && !targets.targets.some((t) => t.project === 'lighthouse' || t.kind === 'global'), JSON.stringify(targets).slice(0, 400));
      await phone.waitForTimeout(400);
      await shot(phone, 'result-faz1-9-phone-thread-dark.png', 'phone thread, dark');
      await applyTheme(phone, 'light');
      await phone.waitForTimeout(400);
      await shot(phone, 'result-faz1-9a-phone-thread-light.png', 'phone thread, light');
      await applyTheme(phone, 'dark');
      await phone.locator('[data-testid="threads-composer"] .chat-cmp-input').click();
      await phone.keyboard.type('@');
      await until(phone, async () => (await phone.locator('.chat-cmp-mention-row').count()) > 0, 8000);
      const rows = await phone.evaluate(() => [...document.querySelectorAll('.chat-cmp-mention-row')].map((el) => Math.round(el.getBoundingClientRect().height)));
      check('the @ list rows are at least 44 px tall', rows.length > 0 && rows.every((h) => h >= 44), rows.join(', '));
      await shot(phone, 'result-faz1-9b-phone-mention-dark.png', 'phone @ list, dark');
      await applyTheme(phone, 'light');
      await phone.waitForTimeout(400);
      await shot(phone, 'result-faz1-9c-phone-mention-light.png', 'phone @ list, light');
    });

    // ─── S7 ───
    await step('S7 no console errors and no failed requests', async () => {
      for (const w of watches) {
        check(`no console errors (${w.errors.length})`, w.errors.length === 0, w.errors.slice(0, 6).join('\n      '));
        check(`no failed requests (${w.failed.length})`, w.failed.length === 0, w.failed.slice(0, 6).join('\n      '));
      }
    });
  } catch (e) {
    steps.push({ name: 'setup', checks: [], error: String(e?.stack ?? e) });
    console.log(`\nFAIL setup: ${String(e?.stack ?? e).slice(0, 1200)}`);
  } finally {
    await browser?.close().catch(() => {});
    srv?.kill();
    spawnSync('pkill', ['-f', SCRATCH]);
  }
  console.log('\n── summary');
  for (const s of steps) console.log(`${!s.error && s.checks.every((c) => c.pass) ? 'PASS' : 'FAIL'} ${s.name}`);
  console.log('\nscreenshots:');
  for (const p of shots) console.log(`  ${p}`);
  const failed = steps.filter((s) => s.error || s.checks.some((c) => !c.pass));
  console.log(`\n${steps.length - failed.length}/${steps.length} steps passed`);
  if (process.env.KEEP_SCRATCH) console.log(`scratch kept: ${SCRATCH}`); else rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(failed.length || steps.length === 0 ? 1 : 0);
}

main();
