#!/usr/bin/env node
/**
 * How long a switch between Supers takes to put the target stage on screen (desktop, 1440):
 *   - member stage -> main Super (the drawer's "Super Agent" row),
 *   - main Super -> member stage (the Team list's member press, `requestOpenAgents`),
 *   - project A's Super -> project B's Super (B's "Super Agent" row) and back.
 * Real dashboard from dist (scratch HOME), real Chromium, a stand-in `claude` (no tokens).
 *
 *   npm run build && node scripts/verify/super-switch-timing.mjs [--tag before] [--rounds 6] [--turns 12]
 *
 * `paint` = click to the first frame (rAF, measured on the page) where the target stage is visible,
 * its composer is visible and no loading skeleton shows inside it. `remount` = the target stage's
 * DOM node is a new one (the old one was thrown away while the other stage showed).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { cleanEnv, freePort, openMember, startServer, superStandin, until, stage } from './lib/super-scratch.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const REPO = resolve(arg('repo', join(dirname(fileURLToPath(import.meta.url)), '..', '..')));
const TAG = arg('tag', 'after');
const ROUNDS = Number(arg('rounds', 6));
const TURNS = Number(arg('turns', 60));
const CHILDREN = Number(arg('children', 9));
const CPU = Number(arg('cpu', 1));
const PROFILE = process.argv.includes('--profile');
const BROWSER = arg('browser', 'chromium'); // webkit: the Mac app's engine (no CDP: no --cpu, --profile, --trace)
const SCRATCH = join(tmpdir(), `dc-super-switch-${TAG}-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const CLI = join(REPO, 'dist', 'index.js');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const A = 'acme-storefront';
const B = 'bolt-studio';
const SLUG = 'meta';

/** A real-sized turn: a paragraph, a list of links, a code block (the owner's Super reads like this). */
const LONG = (who) => `return ${JSON.stringify('')} + '**' + ${JSON.stringify(who)} + ' answer.** ' + 'Staging needs the admin token before the placements show; the list below is what changed. '.repeat(3) + '\\n\\n' + Array.from({ length: 6 }, (_, i) => '- Flow ' + i + ': [https://app.example.io/flows/' + i + 'abc-def/builder](https://app.example.io/flows/' + i + 'abc-def/builder) checked, copy fixed.').join('\\n') + '\\n\\n\\x60\\x60\\x60ts\\nconst placement = await api.get(\\'/placements\\');\\nconsole.log(placement.items.length);\\n\\x60\\x60\\x60\\n\\nNext I check the phone preview.';`;
const STANDIN = superStandin({
  reports: REPORTS, cli: CLI,
  // "SEED" fills main's stage like a real one: 9 child chat cards (each with a long answer) and 2 pictures.
  main: `
    if (/SEED the stage/.test(text)) {
      const rs = [];
      for (let i = 0; i < ${CHILDREN}; i++) rs.push(cli('super', 'delegate', '--model', 'sonnet', '--prompt', 'Job ' + i + ': check the placement flow and report').out.slice(0, 300));
      rs.push(cli('super', 'open', 'image', 'shots/one.png', 'shots/two.png').out.slice(0, 300));
      report({ kind: 'seeded', rs });
      return 'Seeded.';
    }
    ${LONG('Main')}`,
  member: LONG('Member'),
  child: LONG('Child'),
});

const env = () => ({ ...cleanEnv(HOME), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` });
const dc = (cwd, args) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: env(), encoding: 'utf-8', timeout: 120000 });

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  for (const v of [A, B]) {
    const p = join(SCRATCH, v);
    mkdirSync(join(p, '_dream_context', 'state'), { recursive: true });
    spawnSync('git', ['-C', p, 'init', '-q']);
    const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', v, p], { env: cleanEnv(HOME), encoding: 'utf-8' });
    if (r.status !== 0) throw new Error(`vaults add ${v}: ${r.stderr}`);
  }
  mkdirSync(join(SCRATCH, A, 'shots'), { recursive: true });
  for (const n of ['one', 'two']) writeFileSync(join(SCRATCH, A, 'shots', `${n}.png`), readFileSync(join(REPO, 'dashboard', 'public', 'logo.png')));
  const m = dc(join(SCRATCH, A), ['agents', 'create', SLUG, '--title', 'Meta · The UA Manager', '--prompt', 'You run paid acquisition.']);
  if (m.status !== 0) throw new Error(`agents create: ${m.stderr || m.stdout}`);
}

const drawerSuper = (page, vault) => page.locator(`.ns-dr-project[data-drawer-project="${vault}"] [data-testid="drawer-super-row"]`).first();

async function say(page, superId, text) {
  const s = stage(page, superId);
  const input = s.locator('.chat-cmp-input').first();
  await input.click();
  await input.fill(text);
  await page.keyboard.press('Enter');
}

/** Hand the project's chats over to its Super (start a chat first, as member-watch does). */
async function handOver(page, vault) {
  await drawerSuper(page, vault).click();
  await page.waitForTimeout(800);
  if (!(await stage(page, 'main').count())) {
    if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
    await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
    const input = page.locator('.chat-cmp-input:visible').first();
    await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
    await page.waitForTimeout(1500);
    await drawerSuper(page, vault).click();
    await page.waitForTimeout(800);
    if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  }
  if (!(await until(page, async () => (await stage(page, 'main').count()) > 0, 60000))) throw new Error(`${vault}: the main Super never showed`);
  await page.waitForTimeout(1500);
}

/** Click (or run `act`) and time, on the page's own frames, until `sel` is on screen and ready. */
async function timed(page, { clickSel, event, sel, mark }) {
  return page.evaluate(async ({ clickSel, event, sel, mark }) => {
    // A stage kept warm behind the shown one (data-warm) is not on screen.
    const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[data-warm]');
    const find = () => [...document.querySelectorAll(sel)].find(vis) ?? null;
    let skeleton = false;
    const t0 = performance.now();
    if (clickSel) document.querySelector(clickSel)?.click();
    if (event) window.dispatchEvent(new CustomEvent(event.name, { detail: event.detail }));
    return new Promise((resolveP) => {
      const tick = () => {
        const el = find();
        const sk = el && [...el.querySelectorAll('[data-testid="loading-skeleton"]')].some(vis);
        if (sk) skeleton = true;
        const composer = el && [...el.querySelectorAll('.chat-cmp-input')].some(vis);
        if (el && composer && !sk) {
          const ms = Math.round(performance.now() - t0);
          const remount = !el[mark];
          el[mark] = true;
          // The stage on screen is the one a click reaches (a warm one stays behind it).
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          resolveP({ ms, remount, skeleton, onTop: !!hit && el.contains(hit), hitAt: hit ? (hit.className || hit.tagName).toString().slice(0, 60) : null });
          return;
        }
        if (performance.now() - t0 > 15000) { resolveP({ ms: -1, remount: null, skeleton }); return; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }, { clickSel, event, sel, mark });
}

const surf = (id) => `[data-testid="super-surface"][data-super-id="${id}"]`;
const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

async function main() {
  let srv = null;
  const rows = {};
  const add = (k, r) => { (rows[k] ??= []).push(r); };
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: join(SCRATCH, A), home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const pw = await import('playwright');
    const browser = await pw[BROWSER].launch();
    const base = `http://127.0.0.1:${port}`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
    await markAnnouncementsSeen(context, base);
    const page = await context.newPage();
    await page.goto(`${base}/?vault=${A}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }

    await handOver(page, A);
    for (let i = 0; i < TURNS; i++) { await say(page, 'main', `main turn ${i}`); await page.waitForTimeout(250); }
    if (CHILDREN) {
      await say(page, 'main', 'SEED the stage');
      await until(page, async () => (await stage(page, 'main').locator('[data-container-id]').count()) >= CHILDREN, 90000);
      await page.waitForTimeout(4000);
      console.log('main stage cards:', await stage(page, 'main').locator('[data-container-id]').count());
      try { console.log(readFileSync(REPORTS, 'utf-8').split('\n').filter((l) => /"kind":"seeded"/.test(l) || /SEED the stage/.test(l)).slice(0, 6).join('\n').slice(0, 1500)); } catch { console.log('(no reports)'); }
    }
    await openMember(page, SLUG);
    await until(page, async () => (await stage(page, `m:${SLUG}`).count()) > 0, 60000);
    await page.waitForTimeout(1500);
    for (let i = 0; i < TURNS; i++) { await say(page, `m:${SLUG}`, `member turn ${i}`); await page.waitForTimeout(250); }
    await page.waitForTimeout(1000);

    const NOHAS = arg('nohas', '');
    if (NOHAS) console.log('removed :has rules:', await page.evaluate((mode) => {
      // An experiment: drop the :has() rules (mode "doc": only those on html/body/:root/#root;
      // "all": every one) and see what the switch costs without them.
      let n = 0;
      const walk = (list, owner) => {
        for (let i = list.length - 1; i >= 0; i--) {
          const r = list[i];
          if (r.cssRules && !r.selectorText) { walk(r.cssRules, r); continue; }
          const sel = r.selectorText || '';
          if (!sel.includes(':has(')) continue;
          if (mode === 'doc' && !/(^|,\s*)(html|body|:root|#root)[^\s,]*:has\(/.test(sel)) continue;
          if (mode.startsWith('re:') && !new RegExp(mode.slice(3)).test(sel)) continue;
          if (mode.startsWith('list')) { (window.__hasList ??= []).push(sel); continue; }
          owner.deleteRule(i); n++;
        }
      };
      for (const sh of document.styleSheets) { try { walk(sh.cssRules, sh); } catch { /* cross-origin */ } }
      return mode.startsWith('list') ? (window.__hasList ?? []).join('\n') : n;
    }, NOHAS));
    const cdp = BROWSER === 'chromium' ? await context.newCDPSession(page) : null;
    if (cdp && CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
    if (cdp && PROFILE) {
      // One member -> Super switch under the profiler: where its main-thread time goes.
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
      await cdp.send('Profiler.start');
      const r = await timed(page, { clickSel: `.ns-dr-project[data-drawer-project="${A}"] [data-testid="drawer-super-row"]`, sel: surf('main'), mark: '__dcProf' });
      await page.waitForTimeout(300);
      const { profile } = await cdp.send('Profiler.stop');
      const byId = new Map(profile.nodes.map((n) => [n.id, n]));
      const self = new Map();
      const dt = profile.timeDeltas; let i = 0;
      for (const sid of profile.samples) { const n = byId.get(sid); const f = n.callFrame; const k = `${f.functionName || '(anon)'} ${(f.url || '').split('/').pop()}:${f.lineNumber}`; self.set(k, (self.get(k) || 0) + (dt[i++] || 0) / 1000); }
      const top = [...self.entries()].filter(([k]) => !/^\(idle\)|^\(program\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 25);
      console.log(`profiled switch: ${r.ms} ms`);
      // Who forces layout: the callers (3 frames up) of every getBoundingClientRect / scrollWidth / offset* sample.
      const parent = new Map();
      for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
      const callers = new Map(); let j = 0;
      for (const sid of profile.samples) {
        const n = byId.get(sid); const w = (dt[j++] || 0) / 1000;
        if (!/getBoundingClientRect|scrollWidth|scrollHeight|offsetHeight|offsetWidth|clientWidth|clientHeight|getComputedStyle/.test(n.callFrame.functionName)) continue;
        const chain = []; let p2 = parent.get(n.id);
        while (p2 && chain.length < 4) { const f = byId.get(p2).callFrame; chain.push(`${f.functionName || '(anon)'}@${(f.url || '').split('/').pop()}:${f.lineNumber}:${f.columnNumber}`); p2 = parent.get(p2); }
        const k = `${n.callFrame.functionName} <- ${chain.join(' <- ')}`;
        callers.set(k, (callers.get(k) || 0) + w);
      }
      for (const [k, ms] of [...callers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  LAYOUT ${ms.toFixed(1).padStart(7)} ms  ${k}`);
      for (const [k, ms] of top) console.log(`  ${ms.toFixed(1).padStart(7)} ms  ${k}`);
      await page.waitForTimeout(500);
      await timed(page, { event: { name: 'dreamcontext-open-agents', detail: { slug: SLUG } }, sel: surf(`m:${SLUG}`), mark: '__dcProf2' });
      await page.waitForTimeout(700);
    }
    if (cdp && process.argv.includes('--trace')) {
      // One member -> Super switch in a Chromium trace: every style recalc and layout with its size.
      const events = [];
      cdp.on('Tracing.dataCollected', (d) => events.push(...d.value));
      const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
      await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.invalidationTracking', transferMode: 'ReportEvents' });
      const r = await timed(page, { clickSel: `.ns-dr-project[data-drawer-project="${A}"] [data-testid="drawer-super-row"]`, sel: surf('main'), mark: '__dcTrace' });
      await page.waitForTimeout(400);
      await cdp.send('Tracing.end');
      await done;
      console.log(`traced switch: ${r.ms} ms`);
      const seenInv = new Map();
      for (const e of events.filter((x) => (x.name === 'Layout' || x.name === 'UpdateLayoutTree' || x.name === 'ScheduleStyleRecalculation' || x.name === 'InvalidateLayout' || x.name === 'StyleRecalcInvalidationTracking' || x.name === 'LayoutInvalidationTracking') && (x.dur ?? 0) >= 0).slice(0, 100000)) {
        const d = e.args?.beginData ?? e.args?.data ?? {};
        const big = (e.dur ?? 0) > 2000 || (e.name.endsWith('Tracking') && (d.stackTrace ?? []).length);
        if (!big) continue;
        if (e.name.endsWith('Tracking')) {
          const k = `${e.name} ${d.reason ?? d.changedClass ?? d.changedAttribute ?? d.changedPseudo ?? ''} ${d.nodeName ?? ''} @ ${(d.stackTrace ?? []).slice(0, 3).map((f) => `${f.functionName}@${(f.url || '').split('/').pop()}:${f.lineNumber}:${f.columnNumber}`).join(' < ')}`;
          seenInv.set(k, (seenInv.get(k) ?? 0) + 1);
          continue;
        }
        console.log(`  ${e.name} ${((e.dur ?? 0) / 1000).toFixed(1)}ms dirty=${d.dirtyObjects ?? ''}/${d.totalObjects ?? ''} elements=${e.args?.elementCount ?? ''} reason=${d.reason ?? ''} node=${d.nodeName ?? ''} stack=${(d.stackTrace ?? []).slice(0, 2).map((f) => `${f.functionName}@${(f.url || '').split('/').pop()}:${f.lineNumber}`).join(' < ')}`.slice(0, 300));
      }
      for (const [k, n] of [...seenInv.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  INV x${n} ${k}`.slice(0, 400));
      await page.waitForTimeout(500);
      await timed(page, { event: { name: 'dreamcontext-open-agents', detail: { slug: SLUG } }, sel: surf(`m:${SLUG}`), mark: '__dcTrace2' });
      await page.waitForTimeout(700);
    }
    // Member <-> main, in project A.
    const superRowA = `.ns-dr-project[data-drawer-project="${A}"] [data-testid="drawer-super-row"]`;
    for (let r = 0; r < ROUNDS; r++) {
      add('member -> Super', await timed(page, { clickSel: superRowA, sel: surf('main'), mark: '__dcMain' }));
      await page.waitForTimeout(700);
      add('Super -> member', await timed(page, { event: { name: 'dreamcontext-open-agents', detail: { slug: SLUG } }, sel: surf(`m:${SLUG}`), mark: '__dcMember' }));
      if (r === 0) console.log('warm main stage holds its chat:', await page.evaluate(() => {
        const st = document.querySelector('.super-surface[data-super-id="main"]');
        return { warm: st?.getAttribute('data-warm') ?? null, centreKids: st?.querySelector('[data-super-slot="centre"]')?.childElementCount ?? -1, garage: document.querySelector('.agent-garage')?.childElementCount ?? -1 };
      }));
      await page.waitForTimeout(700);
    }

    if (process.argv.includes('--diag')) {
      // On the member's stage, main's warm behind it: flip only the attributes (no React) and time
      // the forced layout; then the same through the app, with the main stage's centre measured.
      await timed(page, { event: { name: 'dreamcontext-open-agents', detail: { slug: SLUG } }, sel: surf(`m:${SLUG}`), mark: '__dcDiag' });
      await page.waitForTimeout(1500);
      console.log('diag:', JSON.stringify(await page.evaluate(() => {
        const main = document.querySelector('.super-surface[data-super-id="main"]');
        const mem = document.querySelector('.super-surface[data-super-id^="m:"]');
        const slot = main.querySelector('[data-super-slot="centre"]');
        const before = slot.getBoundingClientRect().width;
        let t = performance.now(); document.body.getBoundingClientRect(); const idle = performance.now() - t;
        main.removeAttribute('data-warm'); mem.setAttribute('data-warm', 'true');
        t = performance.now(); document.body.getBoundingClientRect(); const flip = performance.now() - t;
        const after = slot.getBoundingClientRect().width;
        main.setAttribute('data-warm', 'true'); mem.removeAttribute('data-warm');
        document.body.getBoundingClientRect();
        // Other ways to choose the stage on top, from the same state (main warm, member shown).
        const time = (fn) => { fn(); const t0 = performance.now(); document.body.getBoundingClientRect(); return performance.now() - t0; };
        const visOff = time(() => { main.style.visibility = 'visible'; });
        const order = time(() => { main.style.order = '2'; });
        const orderBack = time(() => { main.style.order = ''; });
        const inertOff = time(() => { main.inert = false; });
        const inertOn = time(() => { main.inert = true; });
        const aria = time(() => { main.removeAttribute('aria-hidden'); });
        main.style.visibility = ''; main.setAttribute('aria-hidden', 'true');
        return { idle, flip, before, after, visOff, order, orderBack, inertOff, inertOn, aria };
      })));
    }
    // Project A's Super <-> project B's Super.
    await page.locator(`.ns-dr-project[data-drawer-project="${B}"] [data-testid="drawer-project-row"]`).first().click().catch(() => {});
    await page.waitForTimeout(2500);
    if (!(await drawerSuper(page, B).count())) console.log('B drawer:', (await page.locator(`.ns-dr-project[data-drawer-project="${B}"]`).first().innerHTML().catch(() => '(no B row)')).slice(0, 600));
    await handOver(page, B).catch((e) => console.log('B hand-over:', e.message));
    const superRowB = `.ns-dr-project[data-drawer-project="${B}"] [data-testid="drawer-super-row"]`;
    await page.locator(superRowA).first().click().catch(() => {});
    await page.waitForTimeout(1500);
    for (let r = 0; r < ROUNDS; r++) {
      add('Super A -> Super B', await timed(page, { clickSel: superRowB, sel: `[data-vault-instance="${B}"] ${surf('main')}, ${surf('main')}`, mark: '__dcB' }));
      await page.waitForTimeout(700);
      add('Super B -> Super A', await timed(page, { clickSel: superRowA, sel: `[data-vault-instance="${A}"] ${surf('main')}, ${surf('main')}`, mark: '__dcA' }));
      await page.waitForTimeout(700);
    }
    await page.screenshot({ path: join(SCRATCH, '..', `super-switch-${TAG}.png`) }).catch(() => {});
    await browser.close();
  } catch (e) {
    console.log('FAILED:', e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-1500)); } catch { /* none */ }
  } finally {
    srv?.kill();
    try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* late writer */ }
  }
  console.log(`\n[${TAG}] switch timings (ms, first round is the cold one):`);
  for (const [k, rs] of Object.entries(rows)) {
    const ms = rs.map((r) => r.ms);
    console.log(`  ${k.padEnd(20)} median ${String(med(ms.slice(1).length ? ms.slice(1) : ms)).padStart(5)}  all ${ms.join(', ')}  remounts ${rs.filter((r) => r.remount).length}/${rs.length}  skeleton ${rs.filter((r) => r.skeleton).length}/${rs.length}  on top ${rs.filter((r) => r.onTop).length}/${rs.length}  hit ${rs[0].hitAt}`);
  }
  void existsSync;
}

main();
