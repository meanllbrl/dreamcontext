#!/usr/bin/env node
/**
 * A member's page (task "AI Team üyesinin ekranı Jakob yasasına göre", plan uye-ekrani-jakob W2).
 *
 *   npm run build && node scripts/verify/uye-sayfasi.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME, DREAMCONTEXT_DESKTOP=1), real Chromium, members made
 * with `dreamcontext agents create`, a stand-in `claude` (lib/super-scratch.mjs, no tokens spent).
 * Fictional fixture: project acme-storefront; Philip (live: a routine run three times, two tasks,
 * two rated runs), Gantt (a task of his own), Pera (off), Quill (hand-edited: waits for approval).
 * Asserts, by criterion:
 *   (1)  Philip opens as the chat full page with his panel at the right; no floating member card;
 *   (2)  the head, the profile's tabs (Overview, Tasks, Routines, Instructions; counts), Overview's
 *        sections top to bottom; no day nav, filter, Done today, Others for his cards;
 *   (3)  the Tasks tab: his tasks in their groups, never Gantt's;
 *   (5)  a task row opens the TaskStrip above the chat;
 *   (6)  the Routines tab: a routine's switch turns it off and on through the route;
 *   (7)  the Instructions tab: Edit opens its dialog;
 *   (8)  no unrated count; Recent jobs: Rate -> 2 stars stored, the note field, Save -> lesson,
 *        What Philip follows shows it, All N › opens Instructions; no row named after the member;
 *        All work › opens the full Scorecard tab; ⌘W back to the panel;
 *   (14) the note box: a note saved is stored as his line, listed with Undo; Undo removes it;
 *   (10) Pera (off): no composer, head + Instructions only; Quill: the approval band;
 *   (12) < 720 px: the "Chat · Philip" switch; 1280 and 1440, dark and light;
 *   (13) ⋯ -> Profile opens Üyeleri yönet with Philip selected.
 * Console errors and failed requests are a FAIL. Screenshots: <outDir>/<nn>-<what>.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, readNd, reporter, stage, stageComposer, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-uye-sayfasi-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'uye-sayfasi'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'philip';
const RUN = 'ad-budget-check';
const NOTE = 'Bütçeyi bana sormadan artırma';
const TASKS = [['launch-spring-ads', 'Launch the spring ads', SLUG], ['audit-ad-spend', 'Audit last month\'s ad spend', SLUG], ['write-onboarding-mail', 'Write the onboarding mail', 'gantt']];

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "if (text.startsWith('[super handover]')) return 'arranged'; return 'ok';",
  member: "return 'Hello, I run the paid ads.';",
  headless: `
    let p = prompt;
    if (!p || p.startsWith('--')) { try { p = readFileSync(0, 'utf-8'); } catch { p = ''; } }
    if (p.includes('Turn the note into ONE instruction')) {
      const m = p.match(/--- HIS NOTE \\(verbatim\\) [0-9a-f]+ ---\\n([\\s\\S]*?)\\n--- END HIS NOTE/);
      return JSON.stringify({ lesson: m ? m[1] : null });
    }
    if (p.includes('You check one finished run')) return JSON.stringify({ verdicts: [] });
    return 'Budgets checked: three ad sets within limits, one paused.';
  `,
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });

function taskFile(slug, name) {
  return ['---', `id: task_${slug.replace(/-/g, '')}`, `name: ${name}`, `description: ${name}`, 'priority: high', 'urgency: medium', 'status: todo',
    "created_at: '2026-11-01'", "updated_at: '2026-11-01'", 'tags: []', 'parent_task: null', 'related_feature: null', '---', '', '## Why', '', `${name}.`, '', '## Changelog', '', ''].join('\n');
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['philip', dc('agents', 'create', SLUG, '--title', 'Philip Ads', '--prompt', 'Runs the paid ads and keeps every budget inside its limit. Reports twice a day.')],
    ['gantt', dc('agents', 'create', 'gantt', '--title', 'Gantt', '--prompt', 'Writes the onboarding mails.')],
    ['pera', dc('agents', 'create', 'pera', '--title', 'Pera', '--prompt', 'Studies competitor prices.')],
    ['routine', dc('automations', 'create', RUN, '--title', 'Ad budget check', '--agent', SLUG, '--job', 'Check every ad set budget.', '--days', 'daily', '--at', '03:00')],
    ['approve', dc('automations', 'approve', RUN, '-y')],
    ['run 1', dc('automations', 'run', RUN, '--force')],
    ['run 2', dc('automations', 'run', RUN, '--force')],
    ['run 3', dc('automations', 'run', RUN, '--force')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  for (const [slug, name, who] of TASKS) {
    writeFileSync(join(PROJ, '_dream_context', 'state', `${slug}.md`), taskFile(slug, name));
    const a = dc('tasks', 'assign-agent', slug, who, '--at', new Date(Date.now() + 86_400_000).toISOString());
    if (a.status !== 0) throw new Error(`assign ${slug} failed: ${a.stderr || a.stdout}`);
  }
  // Quill: a manifest written by hand (a teammate's copy), never approved on this Mac: it waits for his card.
  const agents = join(PROJ, '_dream_context', 'agents');
  const body = readFileSync(join(agents, 'pera.md'), 'utf-8');
  if (!body.includes('Studies competitor prices.')) throw new Error('pera.md: prompt line not found');
  writeFileSync(join(agents, 'quill.md'), body.replace(/^title: .*$/m, 'title: Quill').replace(/^enabled: false$/m, 'enabled: true').replace('Studies competitor prices.', 'Tests the checkout flows.'));
}

async function handOver(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'spawn'), 20000);
  await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await page.waitForTimeout(800);
  if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  return until(page, async () => (await page.locator('[data-testid="super-surface"]:visible').count()) > 0, 60000);
}

/** Moves the first-given time of the member's `stars` rating `days` back, on disk (the trend's "before"). */
function ageRating(stars, days) {
  const local = join(HOME, '.dreamcontext', 'local');
  let moved = false;
  for (const f of readdirSync(local, { recursive: true }).map(String).filter((x) => x.endsWith('agent-scorecards.json'))) {
    const path = join(local, f);
    const doc = JSON.parse(readFileSync(path, 'utf-8'));
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (o.stars === stars && typeof o.firstAt === 'string' && !moved) { o.firstAt = new Date(Date.now() - days * 86_400_000).toISOString(); moved = true; return; }
      for (const v of Object.values(o)) walk(v);
    };
    walk(doc);
    if (moved) { writeFileSync(path, JSON.stringify(doc, null, 2)); break; }
  }
  return moved;
}

const scorecard = async (page) => (await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/scorecard`)).json;
const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };

/** Shots of the current screen at the given widths and both themes. */
async function shots(page, name, widths = [1280, 1440]) {
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const theme of ['dark', 'light']) {
      await applyTheme(page, theme);
      await calm(page, 700);
      await shot(page, `${name}-${w}-${theme}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await applyTheme(page, 'dark');
}

/** WCAG contrast of every text node's colour on its nearest opaque background, inside `sel`. */
const lowContrast = (page, sel) => page.evaluate((s) => {
  const lum = (c) => { const m = c.match(/[\d.]+/g); if (!m) return null; const unit = /^color\(srgb/.test(c) ? 1 : 255; const [r, g, b] = m.slice(0, 3).map((v) => { const x = Number(v) / unit; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return { l: 0.2126 * r + 0.7152 * g + 0.0722 * b, a: m[3] === undefined ? 1 : Number(m[3]) }; };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const v = lum(c); if (v && v.a > 0.9) { bgOf.c = c; return v.l; } } bgOf.c = 'none'; return 1; };
  const root = document.querySelector(s); if (!root) return ['(no panel)'];
  const bad = [];
  for (const el of root.querySelectorAll('*')) {
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own || !el.getClientRects().length) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) continue;
    const fg = lum(cs.color); if (!fg) continue;
    const bg = bgOf(el); const ratio = (Math.max(fg.l, bg) + 0.05) / (Math.min(fg.l, bg) + 0.05);
    const big = parseFloat(cs.fontSize) >= 18.66 || (parseFloat(cs.fontSize) >= 14 && Number(cs.fontWeight) >= 700);
    // A star glyph is an icon, not text: WCAG 1.4.11 (non-text) asks 3:1 of it.
    const icon = el.classList.contains('sc-glyph');
    if (ratio < (big || icon ? 3 : 4.5) && !el.closest('button:disabled')) bad.push(`${el.textContent.trim().slice(0, 30)} ${ratio.toFixed(2)} (${cs.color} on ${bgOf.c}${el.closest('button') ? ', button' : ''})`);
  }
  return bad;
}, sel);

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  const off = await pageFetch(page, VAULT, 'POST', '/agents/pera/enabled', { enabled: false });
  ok('setup: Pera off', off.status === 200, JSON.stringify(off).slice(0, 200));
  // Two ratings first, so the head has an average.
  const runs0 = (await scorecard(page))?.runs ?? [];
  ok('setup: three finished runs of the routine', runs0.length >= 3, JSON.stringify(runs0).slice(0, 300));
  for (const [i, r] of runs0.slice(1, 3).entries()) await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/rate`, { run: r.key, stars: i ? 5 : 4 });
  // The 4-star rating first given three weeks ago, so the head draws its trend line ("up from 4.0").
  ok('setup: one rating aged three weeks (the trend line has a "before")', ageRating(4, 21), 'no 4-star rating on disk');
  ok('setup: the head\'s trend has a before', (await scorecard(page))?.trend?.before === 4, JSON.stringify((await scorecard(page))?.trend));
  ok('setup: main Super handed over', await handOver(page, base));
  await applyTheme(page, 'dark');
  await calm(page, 1200);
  await shot(page, '00-main-super-1440-dark');

  // (1) Philip: the chat full page and his panel.
  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  ok('(1) Philip\'s page opens with a composer', await until(page, async () => (await st.count()) > 0 && (await (await stageComposer(page, `m:${SLUG}`)).isVisible().catch(() => false)), 30000));
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  const panel = st.locator('[data-testid="super-page-panel"]');
  const head = panel.locator('[data-testid="member-panel-head"]');
  ok('(1) the member panel is at the right', await until(page, async () => (await head.count()) === 1, 15000));
  const geo = await page.evaluate(() => { const p = document.querySelector('[data-testid="super-page-panel"]')?.getBoundingClientRect(); return p ? { left: p.left, right: p.right, w: innerWidth } : null; });
  ok('(1) …its right edge at the window\'s right', !!geo && geo.right >= geo.w - 24 && geo.left > geo.w / 2, JSON.stringify(geo));
  const floating = await st.locator('[data-testid="super-container"][data-kind="member"]:visible').count();
  ok('(1) no floating member card on his page', floating === 0, `floating ${floating}`);
  await until(page, async () => (await head.locator('[data-testid="sc-headline"]').count()) === 1, 10000);
  await shots(page, '01-philip-page');

  // (2) The head, the tabs, Overview's sections and what it does not draw.
  const tabBar = panel.getByTestId('member-tabs');
  const tab = (k) => panel.getByTestId(`member-tab-${k}`);
  const onTab = async (k) => { await tab(k).click(); return until(page, async () => (await tab(k).getAttribute('aria-selected')) === 'true', 5000); };
  ok('(2) the profile\'s four tabs, Overview open', (await tabBar.count()) === 1 && (await tabBar.locator('[role="tab"]').count()) === 4 && (await tab('overview').getAttribute('aria-selected')) === 'true', await tabBar.innerText().catch(() => '(none)'));
  ok('(2) Tasks and Routines tabs show their counts', await until(page, async () => /Tasks\s*2/.test(await tab('tasks').innerText()) && /Routines\s*1/.test(await tab('routines').innerText()), 8000), (await tabBar.innerText()).replace(/\s+/g, ' '));
  const order = await panel.evaluate((el) => [...el.querySelectorAll('[data-testid="member-panel-head"], [data-testid="member-tabs"], [data-testid^="member-section-"]')].map((n) => n.getAttribute('data-testid') === 'member-panel-head' ? 'head' : n.getAttribute('data-testid') === 'member-tabs' ? 'tabs' : n.getAttribute('data-section')).filter((v, i, a) => a.indexOf(v) === i));
  const want = ['head', 'tabs', 'scorecard', 'follows'];
  const pos = want.map((w) => order.indexOf(w));
  ok('(2) Overview: head, tabs, Recent jobs, What Philip follows, in that order', pos.every((p) => p >= 0) && pos.every((p, i) => !i || p > pos[i - 1]), JSON.stringify(order));
  ok('(2) Overview has no Tasks, Routines or Instructions section (they are tabs)', !order.includes('routines') && !order.includes('instructions') && !order.includes('tasks'), JSON.stringify(order));
  const headText = (await head.innerText()).replace(/\s+/g, ' ');
  ok('(2) head: name, role sentence, rating, model', /Philip Ads/.test(headText) && /Runs the paid ads/.test(headText) && /4\.5/.test(headText) && (await head.getByTestId('member-panel-model').count()) === 1, headText);
  ok('(2) head: the trend line is drawn (so its contrast is measured below)', (await head.getByTestId('sc-headline-trend').count()) === 1, headText);
  ok('(2) head carries his on/off switch', (await head.getByTestId('member-head-switch').count()) === 1);
  const absent = { day: await panel.getByTestId('super-agenda-day').count(), pastbar: await panel.getByTestId('super-agenda-pastbar').count(), filter: await panel.locator('[data-testid^="super-agenda-filter"]').count(), done: await panel.locator('[data-section="done"]').count(), add: await panel.locator('[data-testid="super-agenda-pad-add"], [data-testid="today-add"]').count() };
  ok('(2) no day nav, filter, Done today, Add to agenda', Object.values(absent).every((n) => n === 0), JSON.stringify(absent));
  const others = await st.locator('[data-testid="super-others-btn"]:visible, [data-testid="super-others"]:visible').count();
  ok('(2) no Others button for his own cards', others === 0, `others ${others}`);
  const panelText = await panel.innerText();
  ok('(8) no unrated count, no "to rate" anywhere on the panel', !/to rate|unrated|Rate its work/i.test(panelText), panelText.slice(0, 600));
  const sec = panel.locator('[data-testid="member-section-scorecard"]');
  const recentTitles = await sec.locator('[data-testid="sc-recent-row"] .member-row-name').allInnerTexts();
  ok('(8) Recent jobs: at most three, none named after the member', recentTitles.length >= 1 && recentTitles.length <= 3 && !recentTitles.some((x) => /^Philip Ads$/.test(x.trim())), JSON.stringify(recentTitles));
  const contrast = await lowContrast(page, '[data-testid="super-page-panel"]');
  ok('(12) panel text AA contrast (dark)', contrast.length === 0, contrast.slice(0, 8).join(' | '));
  await applyTheme(page, 'light'); await calm(page, 600);
  const contrastL = await lowContrast(page, '[data-testid="super-page-panel"]');
  ok('(12) panel text AA contrast (light)', contrastL.length === 0, contrastL.slice(0, 8).join(' | '));
  await applyTheme(page, 'dark');

  // (8) Rate a recent job from Overview.
  const unrated = sec.locator('[data-testid="sc-recent-row"][data-rated="false"]').first();
  ok('(8) Recent jobs has a job to rate', await until(page, async () => (await unrated.count()) >= 1, 8000), (await sec.innerText()).slice(0, 400));
  const runKey = await unrated.getAttribute('data-run');
  await unrated.getByTestId('sc-rate').click();
  await calm(page, 300); await sec.screenshot({ path: join(OUT, '03-rate-a-recent-job.png') }).catch(() => {});
  await sec.locator(`[data-testid="sc-recent-row"][data-run="${runKey}"]`).getByTestId('sc-star-2').click();
  ok('(8) two stars stored', await until(page, async () => Object.values((await scorecard(page))?.card?.ratings ?? {}).filter((r) => r.stars === 2).length === 1, 8000));
  const held = sec.locator(`[data-testid="sc-held-row"][data-run="${runKey}"]`);
  const noteIn = held.getByTestId('sc-held-note-input');
  ok('(8) 1-2 stars open the note on the held row', await until(page, async () => (await noteIn.count()) === 1, 8000), (await sec.innerText()).slice(0, 400));
  ok('(8) the head average updates', await until(page, async () => /3\.7/.test(await head.innerText()), 8000), (await head.innerText()).replace(/\s+/g, ' '));
  await noteIn.fill(NOTE);
  await calm(page, 400); await sec.screenshot({ path: join(OUT, '04-note-typed.png') }).catch(() => {});
  await held.getByTestId('sc-held-note-save').click();
  ok('(8) the note is stored, byte for byte', await until(page, async () => Object.values((await scorecard(page))?.card?.ratings ?? {}).some((r) => r.note === NOTE), 8000));
  const lessonShown = await until(page, async () => (await held.locator('[data-testid="sc-run-lesson"], [data-testid="sc-lesson-undo"], [data-testid="sc-lesson-use"]').count()) >= 1, 45000);
  ok('(8) after Save the held row shows the lesson with Undo or Use it', lessonShown, (await held.innerText().catch(() => '')).slice(0, 300));
  const follows = panel.locator('[data-testid="member-section-follows"]');
  ok('(8) What Philip follows shows the lesson and All 1', await until(page, async () => (await follows.getByTestId('sc-learned-line').count()) === 1 && /1/.test(await follows.getByTestId('sc-follows-all').innerText().catch(() => '')), 8000), (await follows.innerText().catch(() => '')).slice(0, 400));
  await calm(page); await panel.screenshot({ path: join(OUT, '05-lesson-learned.png') }).catch(() => {});
  await shot(page, '05b-after-rating-1440-dark');
  const downDark = await lowContrast(page, '[data-testid="super-page-panel"]');
  await applyTheme(page, 'light'); await calm(page, 600);
  const downLight = await lowContrast(page, '[data-testid="super-page-panel"]');
  await shot(page, '05c-after-rating-1440-light');
  await applyTheme(page, 'dark');
  ok('(12) after rating: the falling trend, the held row and What follows keep AA contrast (both themes)', (await head.locator('[data-testid="sc-headline-trend"].is-down').count()) === 1 && !downDark.length && !downLight.length, [...downDark, ...downLight].slice(0, 8).join(' | '));

  // (8) All work › opens the full Scorecard tab; ⌘W back to the panel.
  await sec.getByTestId('sc-all-work').click();
  const full = page.locator('[data-testid="sc-full"]:visible');
  ok('(8) All work › opens the full Scorecard as a tab', await until(page, async () => (await full.count()) === 1, 8000));
  await calm(page); await shot(page, '07-scorecard-tab-1440-dark');
  await page.keyboard.press('Meta+w'); await page.waitForTimeout(800);
  ok('(8) ⌘W returns to the panel', await until(page, async () => (await full.count()) === 0 && (await head.isVisible().catch(() => false)), 6000));


  // Owner 26 Nov: no sub-line on the panel is cut (a date chip at the right edge, a reason mid-word).
  // Measured at 1280 and 1440: every row sub-line part shows whole (it wraps instead).
  const clipped = async () => {
    const out = [];
    for (const w of [1280, 1440]) {
      await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(300);
      out.push(...await panel.locator('.member-row-sub').evaluateAll((els, w) => els.flatMap((el) => {
        const box = el.getBoundingClientRect();
        const parts = [el, ...el.children];
        return parts.filter((p) => p.scrollWidth > p.clientWidth + 1 || p.getBoundingClientRect().right > box.right + 1)
          .map((p) => `${w}: ${(p.textContent || '').trim().slice(0, 60)}`);
      }), w));
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    return out;
  };

  // (3) The Tasks tab: his two, in their groups, never Gantt's.
  ok('(3) the Tasks tab opens', await onTab('tasks'));
  const taskRows = panel.locator('[data-testid="member-agenda-task"]');
  await until(page, async () => (await taskRows.count()) >= 2, 8000);
  const taskIds = await taskRows.evaluateAll((els) => els.map((e) => e.getAttribute('data-task')));
  ok('(3) his two tasks are listed', TASKS.filter((t) => t[2] === SLUG).every((t) => taskIds.includes(t[0])), JSON.stringify(taskIds));
  ok('(3) Gantt\'s task is not on his page', !taskIds.includes('write-onboarding-mail'), JSON.stringify(taskIds));
  ok('(3) the tasks sit in their status groups', (await panel.locator('[data-testid^="member-section-tasks-"]').count()) >= 1);
  { const c = await clipped(); ok('(15) Tasks tab: no row sub-line is cut (1280, 1440)', c.length === 0, c.slice(0, 4).join(' | ')); }
  ok('(3) the Tasks tab draws no Waiting on you / Working lists', (await panel.locator('[data-section="waiting"], [data-section="working"]').count()) === 0);
  await calm(page); await shot(page, '02a-tasks-tab-1440-dark');

  // (5) A task row opens the TaskStrip above the chat.
  await taskRows.first().click();
  const strip = st.locator('[data-testid="super-task-strip"]:visible');
  ok('(5) a task row opens the TaskStrip', await until(page, async () => (await strip.count()) >= 1, 8000));
  await calm(page); await shot(page, '02-task-strip-1440-dark');
  await strip.first().locator('button[aria-label], .super-task-strip-close').last().click().catch(() => {});

  // (6) The Routines tab: a routine's switch through the route.
  ok('(6) the Routines tab opens', await onTab('routines'));
  const routineSwitch = panel.locator('[data-testid="member-routine-switch"]').first();
  const autoOn = async () => { const r = dc('automations', 'list', '--json'); try { const j = JSON.parse(r.stdout); return (Array.isArray(j) ? j : j.automations ?? []).find((a) => a.slug === RUN || a.id === RUN)?.enabled; } catch { return undefined; } };
  ok('(6) the routine row has a switch', await until(page, async () => (await routineSwitch.count()) === 1, 5000));
  await calm(page); await shot(page, '02b-routines-tab-1440-dark');
  const before = await autoOn();
  await routineSwitch.click();
  ok('(6) the switch turns the routine off', await until(page, async () => (await autoOn()) === !before, 8000), `before ${before} now ${await autoOn()}`);
  await routineSwitch.click();
  ok('(6) …and on again', await until(page, async () => (await autoOn()) === before, 8000));

  // (8) Overview's All N › opens the Instructions tab with the list.
  await onTab('overview');
  await follows.getByTestId('sc-follows-all').click();
  ok('(8) All N › opens the Instructions tab', await until(page, async () => (await tab('instructions').getAttribute('aria-selected')) === 'true', 5000));
  const notes = panel.locator('[data-testid="member-section-notes"]');
  { const c = await clipped(); ok('(15) Instructions tab: no row sub-line is cut (1280, 1440)', c.length === 0, c.slice(0, 4).join(' | ')); }
  ok('(8) …its list has the lesson with Undo or Use it', await until(page, async () => (await notes.locator('[data-testid="sc-follow-row"][data-kind="lesson"]').count()) === 1 && (await notes.locator('[data-testid="sc-lesson-undo"], [data-testid="sc-lesson-use"]').count()) >= 1, 8000), (await notes.innerText().catch(() => '')).slice(0, 300));

  // (14) The note box: saved as his line, listed with Undo, Undo removes it.
  const box = notes.getByTestId('sc-note-box-input');
  const LINE = 'TEST_ ile başlayan kampanyalara dokunma';
  await box.fill(LINE);
  await calm(page, 300); await shot(page, '06a-instructions-tab-note-1440-dark');
  await notes.getByTestId('sc-note-box-save').click();
  const lines = async () => ((await scorecard(page))?.card?.criteria ?? []).filter((c) => !c.removedAt).map((c) => c.text);
  ok('(14) the note is stored as his line, byte for byte', await until(page, async () => (await lines()).includes(LINE), 8000), JSON.stringify(await lines()));
  const noteRow = notes.locator('[data-testid="sc-follow-row"][data-kind="note"]').filter({ hasText: LINE });
  ok('(14) the box empties and the note is listed first with Undo', await until(page, async () => (await box.inputValue()) === '' && (await noteRow.count()) === 1 && (await notes.locator('[data-testid="sc-follow-row"]').first().getAttribute('data-kind')) === 'note', 8000));
  await calm(page); await shot(page, '06b-instructions-tab-1440-dark');
  await applyTheme(page, 'light'); await calm(page, 600);
  const insLight = await lowContrast(page, '[data-testid="super-page-panel"]');
  await shot(page, '06c-instructions-tab-1280-light');
  await applyTheme(page, 'dark');
  ok('(12) the Instructions tab keeps AA contrast (light)', insLight.length === 0, insLight.slice(0, 8).join(' | '));
  await noteRow.getByTestId('sc-note-undo').click();
  ok('(14) Undo removes the line', await until(page, async () => !(await lines()).includes(LINE) && (await noteRow.count()) === 0, 8000));

  // (7) Instructions' Edit opens its dialog.
  await panel.getByTestId('member-instructions-edit').click();
  const dlg = page.locator('[role="dialog"]:visible').filter({ hasText: /Instructions|Talimat|Philip/ });
  ok('(7) Edit opens the Instructions dialog', await until(page, async () => (await dlg.count()) >= 1, 8000));
  await calm(page); await shot(page, '06-instructions-dialog-1440-dark');
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  if (await dlg.count()) await dlg.first().getByRole('button', { name: /Cancel|Vazgeç|Close|Kapat/ }).first().click().catch(() => {});
  await onTab('overview');

  // (13) ⋯ -> Profile -> Üyeleri yönet with Philip selected.
  await st.locator('[data-testid="super-head-more"]:visible').first().click();
  const prof = page.locator('[data-testid="super-head-profile"]:visible');
  ok('(13) the ⋯ menu has Profile', await until(page, async () => (await prof.count()) === 1, 5000));
  await prof.click();
  const mm = page.locator('[data-testid="manage-members-modal"]:visible');
  ok('(13) Profile opens Üyeleri yönet', await until(page, async () => (await mm.count()) === 1, 8000));
  const sel = await mm.locator('[data-testid="manage-members-member"].is-cur').getAttribute('data-slug').catch(() => null);
  ok('(13) …with Philip selected', sel === SLUG, `selected ${sel}`);
  await calm(page); await shot(page, '08-profile-manage-members-1440-dark');
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);

  // (12) < 720: the switch.
  await page.setViewportSize({ width: 700, height: 900 }); await calm(page, 1000);
  const sw = st.locator('[data-testid="super-page-switch-today"]:visible');
  ok('(12) < 720: the "Chat · Philip" switch', (await sw.count()) === 1 && /Philip/.test(await sw.innerText()), (await st.locator('[data-testid="super-page-switch"]').innerText().catch(() => '(none)')));
  await shot(page, '09-narrow-700-dark-chat');
  if (await sw.count()) { await sw.click(); await calm(page, 600); await shot(page, '09b-narrow-700-dark-panel'); }
  await page.setViewportSize({ width: 1440, height: 900 }); await calm(page, 600);

  // (10) Pera (off) and Quill (waiting for approval).
  await openMember(page, 'pera');
  const ps = stage(page, 'm:pera');
  ok('(10) Pera\'s page opens', await until(page, async () => (await ps.locator('[data-testid="member-panel-head"]').count()) === 1, 15000));
  await calm(page, 1200);
  const pComposer = await ps.locator('.chat-cmp-input:visible').count();
  const pSecs = await ps.locator('[data-testid="super-page-panel"] [data-testid^="member-section-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-section')));
  ok('(10) off: no composer', pComposer === 0, `composers ${pComposer}`);
  ok('(10) off: the panel is head + Instructions', JSON.stringify(pSecs) === '["instructions"]', JSON.stringify(pSecs));
  ok('(10) off: the head switch is live', (await ps.locator('[data-testid="member-head-switch"]:not([disabled])').count()) === 1);
  const offLine = await ps.getByTestId('member-refusal').innerText().catch(() => '');
  ok('(10) off: its line points at the switch, never a Member card', /switch/.test(offLine) && !/Member card/.test(offLine), offLine);
  await shots(page, '10-pera-off', [1440]);
  await ps.locator('[data-testid="member-head-switch"]').click();
  ok('(10) the head switch turns Pera on: her composer arrives', await until(page, async () => (await ps.locator('.chat-cmp-input:visible').count()) === 1, 30000));
  await calm(page, 800); await shot(page, '10b-pera-turned-on-1440-dark');
  await openMember(page, 'quill');
  const qs = stage(page, 'm:quill');
  const band = await until(page, async () => (await page.locator('[data-testid="member-approval-band"]:visible').count()) === 1, 15000);
  ok('(10) Quill (hand-edited): the approval band', band);
  await calm(page, 1000);
  ok('(10) Quill: no composer', (await qs.locator('.chat-cmp-input:visible').count()) === 0);
  await shot(page, '11-quill-unapproved-1440-dark');

  // (11) Main is the Super page it was.
  await toMainStage(page); await calm(page, 1200);
  ok('(11) main shows no member panel', (await stage(page, 'main').locator('[data-testid="member-panel-head"]').count()) === 0);
  await shot(page, '12-main-super-after-1440-dark');

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await context.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try { await desk(browser, base); } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
