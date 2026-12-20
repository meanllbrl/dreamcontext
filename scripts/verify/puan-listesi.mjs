/**
 * Clicking the member's rating chip opens the ratings given to it (task puan-listesi).
 *   npm run build && node scripts/verify/puan-listesi.mjs [outDir]
 * Fictional fixture from uye-profil-a: member Meta, two runs rated (one with a note). Shots at the owner's width.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, reporter, stage, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-puan-listesi-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CTX = join(PROJ, '_dream_context');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'puan-listesi'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'meta';
const RUN = 'daily-campaign-review';
const INSIGHT = 'cac-usd';

const PROMPT = [
  "You are **Meta**, Acme's UA Manager: you own **Acme Storefront**'s paid acquisition on Meta Ads.",
  '',
  '### Every job starts',
  '1. Read the state in `ua-state-playbook.md` (14 states).',
  '2. Never invent a number: read it from the Lab (`dreamcontext lab show <slug>`).',
  '3. Open a skill file only when a script, template or tool call needs it.',
  '',
  '### Routing: where the rule lives, when the skill opens',
  '| Job | Rule | Skill |',
  '|---|---|---|',
  '| Launch plan, go/no-go | playbook §2 | None; `--dry-run` first |',
  '| Budget up/down/stop | playbook §4 | None |',
  '| Drop diagnosis | playbook §7 | `ua-deep-diagnosis` |',
  '',
  '### Acme context',
  '- State rules: `ua-state-playbook.md`',
  '- Lab: `cac-usd`, `ltv-cac`, `signup-funnel`',
  '',
  '### Output',
  'A short report: what changed, what you did, what waits for the owner.',
].join('\n');

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  member: "return 'Campaigns checked.';",
  headless: `
    let p = prompt;
    if (!p || p.startsWith('--')) { try { p = readFileSync(0, 'utf-8'); } catch { p = ''; } }
    if (p.includes('You check one finished run')) return JSON.stringify({ verdicts: [] });
    return 'Campaign review: two ad sets paused, one creative tired.';
  `,
});

const env = (extra = {}) => ({ ...cleanEnv(HOME), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}`, ...extra });
const dc = (args, extra) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: env(extra), encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(CTX, 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const superEnv = { DREAMCONTEXT_AGENT_CHAT: SLUG, DREAMCONTEXT_MEMBER_SUPER: SLUG };
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' })],
    ['meta', dc(['agents', 'create', SLUG, '--title', 'Meta · The UA Manager', '--prompt', PROMPT])],
    ['summary', dc(['agents', 'edit', SLUG, '--summary', "Runs Acme Storefront's paid acquisition on Meta Ads: launch plans, budgets and creative calls."])],
    ['soul', dc(['agents', 'edit', SLUG, '--soul', 'Calm, numbers first. Says what changed before what it thinks.'])],
    ['owner edit', dc(['agents', 'edit', SLUG, '--prompt', `${PROMPT}\n\nEvery open test's result goes in the summary.`])],
    ['super fix', dc(['agents', 'edit', SLUG, '--prompt', `${PROMPT}\n\nEvery open test's result goes in the summary.\nReport a drop in active advertisers the same day.`, '--quote', 'bir düşüş olursa aynı gün haber ver'], superEnv)],
    ['rule 1', dc(['learn', 'Asked "how is the campaign", answer with a quick infographic page, not a text list.', '--scope', 'member', '--member', SLUG, '--paths', 'presentation/report', '--quote', 'ben sana kampanya nasıl diye sorduğumda bana infografik şeklinde göster', '--new'])],
    ['rule 2', dc(['learn', 'Look at campaigns regularly and act; keep producing new creatives.', '--scope', 'member', '--member', SLUG, '--paths', 'design/creative', '--quote', 'yeni creative üretmiyorsun, kampanyalara düzenli bakıp aksiyon almıyorsun', '--new'])],
    ['insight', dc(['lab', 'create', INSIGHT, '--title', 'CAC · cost per paying teacher', '--render', 'line', '--unit', 'USD', '--no-board'])],
    ['routine', dc(['automations', 'create', RUN, '--title', 'Daily campaign review', '--agent', SLUG, '--job', 'Review every campaign.', '--days', 'daily', '--at', '09:00'])],
    ['approve', dc(['automations', 'approve', RUN, '-y'])],
    ['run 1', dc(['automations', 'run', RUN, '--force'])],
    ['run 2', dc(['automations', 'run', RUN, '--force'])],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  // A rule from words not typed in a chat here waits for his word: he keeps it, as he would on its card.
  for (const [what, r] of steps) {
    if (!what.startsWith("rule")) continue;
    const id = r.stdout.match(/LEARNED (\w+)/)?.[1];
    const k = id ? dc(["learn", "keep", id]) : null;
    if (!k || k.status !== 0) throw new Error(`keep ${what} failed: ${k?.stderr || r.stdout}`);
  }
  // The Lab card's readings: CAC falling from 65.64 toward a $20 target, last read two days ago.
  const vals = [65.64, 58.1, 47.3, 41.9, 36.2, 33.5, 31.0, 29.82];
  const day = 86_400_000;
  const points = vals.map((v, i) => ({ t: new Date(Date.now() - (2 + (vals.length - 1 - i) * 7) * day).toISOString().slice(0, 10), v }));
  mkdirSync(join(CTX, 'lab', 'cache'), { recursive: true });
  writeFileSync(join(CTX, 'lab', 'cache', `${INSIGHT}.json`), `${JSON.stringify({
    slug: INSIGHT, fetchedAt: new Date(Date.now() - 2 * day).toISOString(), tweaks: {}, granularity: 'week', unit: 'USD',
    series: [{ name: 'CAC', points }], latest: vals[vals.length - 1], error: null, errorAt: null, scriptHash: null,
  }, null, 2)}\n`);
}

const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };

/** WCAG contrast of every text node inside `sel` on its nearest opaque background. */
const lowContrast = (page, sel) => page.evaluate((s) => {
  const lum = (c) => { const m = c.match(/[\d.]+/g); if (!m) return null; const unit = /^color\(srgb/.test(c) ? 1 : 255; const [r, g, b] = m.slice(0, 3).map((v) => { const x = Number(v) / unit; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return { l: 0.2126 * r + 0.7152 * g + 0.0722 * b, a: m[3] === undefined ? 1 : Number(m[3]) }; };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const v = lum(getComputedStyle(e).backgroundColor); if (v && v.a > 0.9) return v.l; } return 1; };
  const root = document.querySelector(s); if (!root) return ['(no panel)'];
  const bad = [];
  for (const el of root.querySelectorAll('*')) {
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own || !el.getClientRects().length) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) continue;
    const fg = lum(cs.color); if (!fg) continue;
    const bg = bgOf(el); const ratio = (Math.max(fg.l, bg) + 0.05) / (Math.min(fg.l, bg) + 0.05);
    const big = parseFloat(cs.fontSize) >= 18.66 || (parseFloat(cs.fontSize) >= 14 && Number(cs.fontWeight) >= 700);
    const icon = el.classList.contains('sc-glyph') || el.closest('svg');
    if (ratio < (big || icon ? 3 : 4.5) && !el.closest('button:disabled')) bad.push(`${el.textContent.trim().slice(0, 30)} ${ratio.toFixed(2)} (${cs.color})`);
  }
  return bad;
}, sel);


async function run(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2, colorScheme: 'light' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const runs = (await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/scorecard`)).json?.runs ?? [];
  ok('setup: two finished runs', runs.length >= 2);
  await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/rate`, { run: runs[1]?.key, stars: 4, note: 'Good catch on the tired creative.' });
  await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/rate`, { run: runs[0]?.key, stars: 1 });
  await openMember(page, SLUG);
  const panel = stage(page, `m:${SLUG}`).locator('[data-testid="super-page-panel"]');
  const chip = panel.getByTestId('sc-headline');
  ok('chip is drawn', await until(page, async () => (await chip.count()) === 1, 30000));
  await calm(page, 1200);
  await shot(page, process.env.SHOT_PREFIX === 'before' ? 'before' : 'result-0-closed');
  await chip.click();
  const list = page.getByTestId('sc-ratings');
  ok('click opens the list', await until(page, async () => (await list.count()) === 1, 5000));
  ok('two rows, newest first', (await list.getByTestId('sc-ratings-row').count()) === 2);
  ok('the note is read', /tired creative/.test(await list.innerText()));
  await calm(page, 600);
  await shot(page, 'result-1');
  await page.keyboard.press('Escape');
  ok('Esc closes', await until(page, async () => (await page.getByTestId('sc-ratings').count()) === 0, 3000));
  await page.setViewportSize({ width: 390, height: 844 }); await calm(page, 1000);
  const sw = stage(page, `m:${SLUG}`).locator('[data-testid="super-page-switch-today"]:visible');
  if (await sw.count()) { await sw.click(); await calm(page, 600); }
  await panel.getByTestId('sc-headline').click();
  await calm(page, 600);
  await shot(page, 'phone-390');
  const w = await page.evaluate(() => document.documentElement.scrollWidth);
  ok('390: no sideways scroll', w <= 390, `scrollWidth ${w}`);
  ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  await context.close();
}
async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try { await run(browser, `http://127.0.0.1:${port}`); } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
