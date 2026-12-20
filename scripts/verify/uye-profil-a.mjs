#!/usr/bin/env node
/**
 * The member panel, direction A (task "AI Team üyesinin ekranı Jakob yasasına göre", plan uye-profil A).
 *
 *   npm run build && node scripts/verify/uye-profil-a.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), real Chromium, a stand-in `claude` (no tokens).
 * Fictional fixture: project acme-storefront; member Meta ("Meta · The UA Manager") with a one-line
 * summary, a CAC goal on a Lab card (start 65.64, target 20, eight readings), two member rules from
 * his words, one owner edit and one Super Agent fix of its instructions, a routine run three times,
 * one run rated 1 star with no note. Asserts:
 *   (a) head: name, role, summary, rating chip, switch; tabs Overview, Tasks, Routines, Learned, Profile;
 *   (b) Overview: the goal card first (value, target, lower is better, still to go, bar, line, last read);
 *   (c) Learned: rows for the rules, the fixes and the rating; filter chips with counts; a filter narrows;
 *   (d) Profile: Model chip, About, How it works rows, Reach and access rows, Delete apart;
 *   (e) the model chip opens the composer's picker; Instructions opens a markdown sub-page (headings,
 *       a table), Edit opens the markdown editor (Write/Preview, Save), Esc cancels;
 *   (f) 1440 desktop and 390 phone, dark and light; panel text AA contrast; no console errors.
 * Screenshots: <outDir>/<nn>-<what>.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, reporter, stage, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-uye-profil-a-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CTX = join(PROJ, '_dream_context');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'uye-profil-a'));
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const goal = await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/goal`, { insight: INSIGHT, baseline: 65.64, target: 20 });
  ok('setup: the CAC goal is linked', goal.status === 200, JSON.stringify(goal).slice(0, 300));
  const runs = (await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/scorecard`)).json?.runs ?? [];
  ok('setup: two finished runs', runs.length >= 2, JSON.stringify(runs).slice(0, 200));
  const rate = await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/rate`, { run: runs[0]?.key, stars: 1 });
  ok('setup: one run rated 1 star, no note', rate.status === 200, JSON.stringify(rate).slice(0, 200));

  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  const panel = st.locator('[data-testid="super-page-panel"]');
  const head = panel.locator('[data-testid="member-panel-head"]');
  ok('(a) the member panel opens', await until(page, async () => (await head.count()) === 1, 30000));
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  const tab = (k) => panel.getByTestId(`member-tab-${k}`);
  const onTab = async (k) => { await tab(k).click(); return until(page, async () => (await tab(k).getAttribute('aria-selected')) === 'true', 5000); };

  // (a) head and tabs.
  const name = await head.getByTestId('member-panel-name').innerText().catch(() => '');
  const role = await head.getByTestId('member-panel-role').innerText().catch(() => '');
  ok('(a) head: name "Meta", role "The UA Manager"', name.trim() === 'Meta' && /The UA Manager/.test(role), `${name} | ${role}`);
  const sum = await panel.getByTestId('member-panel-summary').innerText().catch(() => '');
  ok('(a) the summary line is his description, never the raw prompt', /paid acquisition on Meta Ads/.test(sum) && !/\*\*|##/.test(sum), sum);
  ok('(a) rating chip 1.0', await until(page, async () => /1\.0/.test(await head.innerText()), 8000), (await head.innerText()).replace(/\s+/g, ' '));
  const tabs = (await panel.getByTestId('member-tabs').locator('[role="tab"]').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
  ok('(a) tabs Overview, Tasks, Routines, Learned, Profile', ['Overview', 'Tasks', 'Routines', 'Learned', 'Profile'].every((w, i) => (tabs[i] ?? '').startsWith(w)), JSON.stringify(tabs));
  const fit = await panel.getByTestId("member-tabs").evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, fs: getComputedStyle(el.firstElementChild).fontSize, w: [...el.children].map((c) => Math.round(c.getBoundingClientRect().width)), pad: getComputedStyle(el).paddingLeft + "/" + getComputedStyle(el).paddingRight }));
  ok("(a) all five tabs fit, none cut (1440)", fit.sw <= fit.cw + 1, JSON.stringify(fit));
  const chipRows = await head.getByTestId("member-panel-chips").evaluate((el) => new Set([...el.children].map((c) => Math.round(c.getBoundingClientRect().top))).size);
  ok("(a) the status and rating chips sit on one row", chipRows === 1, `rows ${chipRows}`);

  // (b) the goal card.
  const card = panel.getByTestId('sc-goal-card');
  ok('(b) the goal card is drawn', await until(page, async () => (await card.count()) === 1 && (await card.getAttribute('data-lower')) !== null, 10000), await card.innerText().catch(() => '(none)'));
  const cardText = (await card.innerText()).replace(/\s+/g, ' ');
  ok('(b) value $29.82, target $20, lower is better, still to go, start $65.64', /\$29\.82/.test(cardText) && /\$20/.test(cardText) && /lower is better/i.test(cardText) && /still to go/i.test(cardText) && /\$65\.64/.test(cardText), cardText);
  ok('(b) the trend line and last read', (await card.locator('svg').count()) >= 1 && (await card.getByTestId('sc-goal-read').count()) === 1, cardText);
  const firstSec = await panel.evaluate((el) => { const c = el.querySelector('[data-testid="sc-goal-card"]'); const tabs = el.querySelector('[data-testid="member-tabs"]'); return !!c && !!tabs && !!(tabs.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING); });
  ok('(b) the goal card sits under the tabs', firstSec);
  await calm(page, 1200);
  for (const theme of ['dark', 'light']) {
    await applyTheme(page, theme); await calm(page, 700);
    await shot(page, `01-overview-1440-${theme}`);
    const bad = await lowContrast(page, '[data-testid="super-page-panel"]');
    ok(`(f) Overview AA contrast (${theme})`, bad.length === 0, bad.slice(0, 8).join(' | '));
  }
  await applyTheme(page, 'dark');

  // (c) Learned.
  ok('(c) the Learned tab opens', await onTab('learned'));
  const learned = panel.getByTestId('member-learned');
  const rows = learned.getByTestId('ml-row');
  ok('(c) rules, fixes and the rating are listed', await until(page, async () => (await rows.count()) >= 4, 10000), (await learned.innerText().catch(() => '')).slice(0, 600));
  const lt = (await learned.innerText()).replace(/\s+/g, ' ');
  ok('(c) his words are shown with each rule', /You said/.test(lt) && /infografik/.test(lt), lt.slice(0, 600));
  ok('(c) the Super fix and his own edit are told apart', /Super Agent/.test(lt) && /You changed/.test(lt), lt.slice(0, 600));
  ok('(c) the 1-star rating with Add a note', (await learned.getByTestId('ml-add-note').count()) >= 1, lt.slice(0, 600));
  const chips = (await learned.locator('[data-testid^="ml-filter-"]').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ').trim());
  ok('(c) four filter chips with counts', chips.length === 4 && chips.every((c) => /\d/.test(c)), JSON.stringify(chips));
  const segRows = await learned.locator(".ml-seg").evaluate((el) => new Set([...el.children].map((c) => Math.round(c.getBoundingClientRect().top))).size);
  ok("(c) the four filter chips sit on one row (1440)", segRows === 1, `rows ${segRows} ${JSON.stringify(await learned.locator(".ml-seg").evaluate((el) => ({ cw: el.clientWidth, w: [...el.children].map((c) => Math.round(c.getBoundingClientRect().width)) })))}`);
  for (const theme of ['dark', 'light']) {
    await applyTheme(page, theme); await calm(page, 700);
    await shot(page, `02-learned-1440-${theme}`);
    const bad = await lowContrast(page, '[data-testid="super-page-panel"]');
    ok(`(f) Learned AA contrast (${theme})`, bad.length === 0, bad.slice(0, 8).join(' | '));
  }
  await applyTheme(page, 'dark');
  const all = await rows.count();
  await learned.getByTestId('ml-filter-yours').click(); await calm(page, 400);
  const yours = await rows.count();
  ok('(c) Your rules narrows the list', yours >= 2 && yours < all, `${yours} of ${all}`);
  await learned.getByTestId('ml-filter-all').click();

  // (d) Profile.
  ok('(d) the Profile tab opens', await onTab('profile'));
  const list = panel.getByTestId('member-profile-list');
  ok('(d) Model chip, About, How it works, Reach and access, Delete', await until(page, async () => (await list.getByTestId('mp-model-chip').count()) === 1, 8000)
    && (await list.getByTestId('mp-about').count()) === 1 && (await list.getByTestId('mp-row-instructions').count()) === 1 && (await list.getByTestId('mp-row-files').count()) === 1 && (await list.getByTestId('tw-delete').count()) === 1,
  (await list.innerText().catch(() => '')).slice(0, 600));
  const insV = (await list.getByTestId('mp-row-instructions').innerText()).replace(/\s+/g, ' ');
  ok('(d) Instructions row counts its sections', /\d+ sections/.test(insV), insV);
  for (const theme of ['dark', 'light']) {
    await applyTheme(page, theme); await calm(page, 700);
    await shot(page, `03-profile-1440-${theme}`);
    const bad = await lowContrast(page, '[data-testid="super-page-panel"]');
    ok(`(f) Profile AA contrast (${theme})`, bad.length === 0, bad.slice(0, 8).join(' | '));
  }
  await applyTheme(page, 'dark');

  // (e) the model picker.
  await list.getByTestId('mp-model-chip').click();
  const picker = page.getByTestId('mp-model-chip-picker');
  ok('(e) the chip opens the composer\'s model picker', await until(page, async () => (await picker.count()) === 1, 5000));
  await calm(page, 500); await shot(page, '04-model-picker-1440-dark');
  await applyTheme(page, 'light'); await calm(page, 500); await shot(page, '04-model-picker-1440-light'); await applyTheme(page, 'dark');
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  if (await picker.count()) await page.mouse.click(5, 5);

  // (e) Instructions sub-page and editor.
  await list.getByTestId('mp-row-instructions').click();
  const sub = panel.getByTestId('mp-sub');
  ok('(e) Instructions opens its sub-page', await until(page, async () => (await sub.getAttribute('data-sub').catch(() => null)) === 'instructions', 5000));
  const md = sub.getByTestId('mp-instructions-md');
  ok('(e) rendered as markdown: headings, a table, code', (await md.locator('h2, h3').count()) >= 2 && (await md.locator('table').count()) === 1 && (await md.locator('code').count()) >= 1, (await md.innerHTML().catch(() => '')).slice(0, 300));
  ok('(e) the table of contents chips', (await sub.getByTestId('mp-toc').locator('button, a').count()) >= 3);
  const tbl = await md.evaluate((el) => { const t = el.querySelector("table"); const box = el.getBoundingClientRect(); return t ? { t: Math.round(t.getBoundingClientRect().right), box: Math.round(box.right), sw: t.parentElement.scrollWidth, cw: t.parentElement.clientWidth } : null; });
  ok("(e) the table fits its box (cells wrap, no sideways scroll)", !!tbl && tbl.t <= tbl.box + 1 && tbl.sw <= tbl.cw + 1, JSON.stringify(tbl));
  for (const theme of ['dark', 'light']) { await applyTheme(page, theme); await calm(page, 600); await shot(page, `05-instructions-1440-${theme}`); }
  await applyTheme(page, 'dark');
  await sub.locator('.mp-editbtn').click();
  const ed = panel.getByTestId('md-editor');
  ok('(e) Edit opens the markdown editor with the text', await until(page, async () => (await ed.count()) === 1 && /### Every job starts/.test(await ed.getByTestId('md-editor-input').inputValue()), 5000));
  ok('(e) the editor has Write/Preview and Save', (await ed.getByTestId('md-preview-tab').count()) === 1 && (await ed.getByTestId('md-editor-save').count()) === 1);
  for (const theme of ['dark', 'light']) { await applyTheme(page, theme); await calm(page, 600); await shot(page, `06-instructions-editor-1440-${theme}`); }
  await applyTheme(page, 'dark');
  await ed.getByTestId('md-editor-input').focus(); await page.keyboard.press('Escape');
  ok('(e) Esc cancels the editor', await until(page, async () => (await ed.count()) === 0, 5000));
  await sub.getByTestId('mp-back').click();

  // (f) the phone width: the panel through the switch.
  await onTab('overview');
  await page.setViewportSize({ width: 390, height: 844 }); await calm(page, 1000);
  const sw = st.locator('[data-testid="super-page-switch-today"]:visible');
  if (await sw.count()) { await sw.click(); await calm(page, 600); }
  ok('(f) 390: the panel shows', await until(page, async () => await head.isVisible().catch(() => false), 8000));
  for (const [k, n] of [['overview', '07-phone-overview'], ['learned', '08-phone-learned'], ['profile', '09-phone-profile']]) {
    await onTab(k);
    for (const theme of ['dark', 'light']) { await applyTheme(page, theme); await calm(page, 600); await shot(page, `${n}-390-${theme}`); }
    await applyTheme(page, 'dark');
  }
  const w = await page.evaluate(() => document.documentElement.scrollWidth);
  ok('(f) 390: no sideways scroll', w <= 390, `scrollWidth ${w}`);

  ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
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
