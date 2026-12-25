#!/usr/bin/env node
/**
 * Finished work under "Up next" (a teammate, 24 Dec: "finished jobs also stay on the right as up
 * next, they do not close"). What the Today column shows after a job ends, by what the Super does:
 *
 *   npm run build && node scripts/verify/super-up-next-biten.mjs [outDir] [prefix]
 *
 * Real dashboard server from dist (scratch HOME), stand-in `claude` as the Super and its children,
 * a fictional project "lumen". Every job is started with its agenda line, ends clean, and its
 * result is told to the owner under its ref. Then the Super:
 *   close  = `note done --reached`      keep = `note keep`      silent = nothing (at its target)
 *   short  = nothing, and the job ended short of its target (an owed last step)
 *   noplace = nothing, and the job's reply never said where it ended
 *   going  = short of its target, and a new job works on its last step (it holds its turn)
 * The column is read and shot the same day, then with the record moved one day back, then with an
 * older record's pile put in it: kept lines days old, told and untold results, old last steps.
 * With `check` as the prefix's start the run also asserts what each shot must show.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, readJson, readNd, reporter, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-up-next-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify-up-next'));
const PREFIX = process.argv[3] || 'run';
const REPORTS = join(SCRATCH, 'reports.ndjson');
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const { ok, summary } = reporter();

const JOBS = [
  { key: 'close', line: 'Coupon field on the checkout', target: 'live', where: 'live' },
  { key: 'keep', line: 'Receipt e-mail in two languages', target: 'live', where: 'live' },
  { key: 'silent', line: 'Search by seller name', target: 'live', where: 'live' },
  { key: 'short', line: 'New pricing page', target: 'live', where: 'test' },
  { key: 'noplace', line: 'Invoice footer text', target: '', where: '' },
  { key: 'going', line: 'Login lock e-mail', target: 'live', where: 'test' },
];

const MAIN = `
  const JOBS = ${JSON.stringify(JOBS)};
  const rec = () => JSON.parse(readFileSync(${JSON.stringify(RECORD)}, 'utf-8'));
  if (/^SEED/.test(text.trim())) {
    const r = JOBS.map((j) => cli('super', 'delegate', '--model', 'sonnet', '--prompt', 'JOB-' + j.key, '--brief', j.line, '--note', j.line, ...(j.target ? ['--target', j.target] : [])));
    report({ kind: 'seed', r: r.map((x) => x.out.slice(0, 160)) });
    return 'Five jobs started.';
  }
  if (!text.includes('[super')) return 'Noted.';
  report({ kind: 'event', text });
  const did = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8');
  const step = (rec().owed ?? []).find((d) => d.kind === 'step' && !d.closed && d.gist === JOBS[5].line);
  if (step && !did.includes('"what":"going"')) report({ kind: 'did', what: 'going', out: cli('super', 'delegate', '--model', 'sonnet', '--prompt', 'HOLD', '--brief', 'Put the login lock e-mail live', '--step', step.id, '--target', 'live').out.slice(0, 160) });
  // The Super's own choices on the agenda notice, once per line.
  if (text.includes('[agenda]')) {
    for (const p of rec().pad ?? []) {
      if (p.by !== 'auto') continue;
      if (p.text === JOBS[0].line) report({ kind: 'did', what: 'close', out: cli('super', 'note', 'done', p.id, '--reached', 'The coupon field is live').out.slice(0, 120) });
      if (p.text === JOBS[1].line) report({ kind: 'did', what: 'keep', out: (() => { const r = cli('super', 'note', 'keep', p.id, '--left', 'German text, the translator sends it on Friday'); return /unknown option/.test(r.out) ? cli('super', 'note', 'keep', p.id) : r; })().out.slice(0, 120) });
    }
  }
  // Every result is told to the owner, each under its own ref.
  const refs = [...text.matchAll(/(?:event=done|kind=result)[^\\n]*? ref=([a-z0-9]{6})/g)].map((m) => m[1]);
  // The stand-in writes a word before a reply: the first section starts on its own line.
  return refs.length ? '\\n' + refs.map((r) => '<!-- re:' + r + ' -->\\nThe job finished; here is its result.').join('\\n\\n') : 'Noted.';
`;
const CHILD = `
  const JOBS = ${JSON.stringify(JOBS)};
  const j = JOBS.find((x) => text.includes('JOB-' + x.key));
  if (text.includes('HOLD')) return null;
  await sleep(1500);
  return j ? j.line + ' is ready.' + (j.where ? '\\n\\nWhere: ' + j.where + '\\nUnchecked: none' : '') : 'Noted.';
`;

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN, child: CHILD }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

const pad = () => (readJson(RECORD, {}).pad ?? []);
/** Every time in the record (ms), `days` back: the same record as it stands on the next day. */
function ageRecord(days) {
  const shift = days * 86_400_000;
  const old = Date.parse('2020-01-01');
  const walk = (v) => (typeof v === 'number' && v > old && v < Date.now() + shift ? v - shift
    : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  writeFileSync(RECORD, JSON.stringify(walk(JSON.parse(readFileSync(RECORD, 'utf-8')))));
}

/** An older record's pile, in the shapes a real one had after three weeks (fictional words). */
function pileUp() {
  const s = JSON.parse(readFileSync(RECORD, 'utf-8'));
  const old = (d) => Date.now() - d * 86_400_000;
  const base = Object.values(s.children)[0];
  const seq = () => { s.owedSeq = (s.owedSeq ?? 0) + 1; return s.owedSeq; };
  const job = (sid, d, extra) => { const { outcome: _o, step: _s, task: _t, target: _g, workingSince: _w, ...b } = base; s.children[sid] = { ...b, sessionId: sid, brief: sid, startedAt: old(d) - 60_000, finishedAt: old(d), endedAt: old(d), row: 'done', ...extra }; };
  const line = (text, d, extra = {}) => { s.padSeq = (s.padSeq ?? 0) + 1; s.pad.push({ id: `n${s.padSeq}`, section: 'now', text, at: old(d), bornAt: old(d), toldAt: old(d), ...extra }); };
  const owe = (d, extra) => { const n = seq(); s.owed.push({ id: `o${n}`, seq: n, ref: String(100000 + n), at: old(d), nudges: 2, ...extra }); };
  for (const [i, t] of ['Pricing table colours', 'Welcome e-mail copy', 'Refund flow review', 'Icons for the new menu', 'Slow list on old phones', 'Help page search'].entries()) line(t, 9 - i);
  for (const [i, t] of ['Export to CSV', 'Dark theme for receipts'].entries()) { job(`told-${i}`, 3, { target: 'live' }); line(t, 3, { for: `told-${i}`, by: 'auto', why: 'done' }); s.queue.push({ id: `q-told-${i}`, sessionId: `told-${i}`, kind: 'done', state: 'done', createdAt: old(3) }); owe(3, { kind: 'result', gist: t, item: `q-told-${i}`, child: `told-${i}`, nudges: 0, closed: { at: old(3) + 5000, by: 'mark' } }); }
  job('untold', 3, { target: 'live' }); line('Seller badges', 3, { for: 'untold', by: 'auto', why: 'done' });
  line('Try the new logo on the van', 4, { author: 'owner' });
  for (const [i, t] of ['Tax rules for Spain', 'Card reader text', 'Photo upload limit'].entries()) { job(`lost-${i}`, 2, { target: 'live' }); owe(2, { kind: 'step', gist: t, child: `lost-${i}`, target: 'live', where: 'unknown' }); }
  job('ready', 2, { target: 'device' }); owe(2, { kind: 'step', gist: 'New onboarding pictures', child: 'ready', target: 'device', where: 'test', unchecked: 'the real phone' });
  writeFileSync(RECORD, JSON.stringify(s));
}

/** Open every closed section, then read each section's heading and rows as drawn. */
async function readColumn(page) {
  // Each click takes its heading out of the match, so the first one is always the next to open.
  const closed = page.locator('.today-col .today-sec-h[aria-expanded="false"]');
  for (let i = 0; i < 8 && await closed.count(); i++) { await closed.first().click().catch(() => {}); await page.waitForTimeout(150); }
  await page.waitForTimeout(400);
  return page.evaluate(() => [...document.querySelectorAll('.today-col .today-sec')].map((s) => ({
    head: s.querySelector('.today-sec-h > span:nth-child(2)')?.textContent ?? '',
    rows: [...s.children].slice(1).map((r) => r.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean),
  })));
}

/** The tab strip above the lists: is its whole height drawn, which tabs are cut, does it say so. */
const readStrip = (page) => page.evaluate(() => {
  const seg = document.querySelector('.today-col .today-seg');
  const box = seg.getBoundingClientRect();
  const tabs = [...seg.querySelectorAll('.today-seg-btn')].map((b) => ({ name: b.innerText.replace(/\s+/g, ' ').trim(), r: b.getBoundingClientRect() }));
  return {
    room: Math.round(box.width),
    squeezed: tabs.some((x) => x.r.bottom > box.bottom || x.r.top < box.top),
    cut: tabs.filter((x) => x.r.right > box.right + 0.5 || x.r.left < box.left - 0.5).map((x) => x.name),
    more: seg.hasAttribute('data-more'),
  };
});

async function main() {
  let srv = null;
  let browser = null;
  try {
    setup();
    const port = await freePort();
    const start = () => startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(OUT, `${PREFIX}-server.log`) });
    srv = await start();
    const base = `http://127.0.0.1:${port}`;
    browser = await (await import('playwright')).chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await markAnnouncementsSeen(context, base);
    const page = await context.newPage();
    const watch = watchPage(page, 'today');
    const open = async () => {
      await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
      await applyTheme(page, 'dark');
      await page.waitForTimeout(2500);
      for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
      await toMainStage(page);
      return until(page, async () => (await page.locator('.today-col').count()) > 0, 30000);
    };
    const must = PREFIX.startsWith('check');
    const rowsIn = (cols, head) => (cols.find((c) => c.head === head)?.rows ?? []).join('\n');
    const shoot = async (when) => {
      const cols = await readColumn(page);
      console.log(`\n  == ${when} ==`);
      for (const c of cols) { console.log(`  ${c.head}`); for (const r of c.rows) console.log(`     - ${r}`); }
      await page.mouse.move(5, 5);
      await page.waitForTimeout(400);
      await page.locator('.today-col').first().screenshot({ path: join(OUT, `${PREFIX}-${when}.png`) });
      return cols;
    };
    ok('the column opens', await open());
    const composer = page.locator('[data-super-slot="centre"] .chat-cmp-input').first();
    await composer.fill('SEED: start the jobs');
    await page.keyboard.press('Enter');
    ok('the five jobs started', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'seed'), 60000));
    ok('every job ended', await until(page, async () => { const c = Object.values(readJson(RECORD, {}).children ?? {}); return c.length >= 6 && c.filter((x) => x.row === 'done').length >= 6; }, 90000));
    ok('the Super was told and acted', await until(page, async () => readNd(REPORTS).filter((r) => r.kind === 'did').length >= 3, 60000));
    // The last step's reminders run out before its row shows.
    await until(page, async () => (readJson(RECORD, {}).owed ?? []).some((d) => d.kind === 'step' && d.nudges >= 2), 25000);
    await page.waitForTimeout(4000);
    const day1 = await shoot('today');
    if (must) {
      const [openRows, doneRows] = [rowsIn(day1, 'Still open'), rowsIn(day1, 'Done today')];
      ok('no section is called Up next', !day1.some((c) => c.head === 'Up next'));
      ok('told and nothing left: closed by itself', doneRows.includes(JOBS[2].line) && !openRows.includes(JOBS[2].line));
      ok('kept: says what is left', openRows.includes('Left: German text'));
      ok('short of its target: one row, what is left', openRows.split(JOBS[3].line).length === 2 && /On test · not live yet/.test(openRows));
      ok('place never said: the Super still has to check', /Job finished, the Super still has to check/.test(openRows));
      ok('a last step a job works on is only in Working', !openRows.includes(JOBS[5].line) && /login lock/i.test(rowsIn(day1, 'Working')));
    }
    const dump = () => { console.log('  pad:', JSON.stringify(pad().map(({ id, section, text, by, why, for: f, toldAt }) => ({ id, section, text, by, why, tied: !!f, told: !!toldAt })))); console.log('  owed:', JSON.stringify((readJson(RECORD, {}).owed ?? []).map(({ id, kind, gist, where, target, closed, nudges }) => ({ id, kind, gist, where, target, closed: closed?.by, nudges })))); };
    dump();
    srv.kill();
    await new Promise((r) => setTimeout(r, 1500));
    ageRecord(1);
    const events = readNd(REPORTS).length;
    srv = await start();
    await open();
    await page.waitForTimeout(6000);
    await shoot('next-day');
    dump();
    srv.kill();
    await new Promise((r) => setTimeout(r, 1500));
    pileUp();
    srv = await start();
    await open();
    await page.waitForTimeout(5000);
    const pile = await shoot('pile');
    const strip = await readStrip(page);
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.waitForTimeout(1200);
    await page.locator('.today-col').first().screenshot({ path: join(OUT, `${PREFIX}-narrow.png`) });
    const narrow = await readStrip(page);
    await page.locator('.today-col .today-seg').evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    await page.waitForTimeout(300);
    const end = await readStrip(page);
    console.log('  strip:', JSON.stringify({ strip, narrow, end }));
    if (must) {
      ok('a long list never squeezes the tab strip', !strip.squeezed && !narrow.squeezed);
      ok('every tab is in sight in the usual column', strip.cut.length === 0 && !strip.more, JSON.stringify(strip));
      ok('narrower: a cut tab is announced, and the end shows the last one', narrow.more === (narrow.cut.length > 0) && !end.more && !end.cut.some((n) => /Scorecard/.test(n)), JSON.stringify({ narrow, end }));
    }
    dump();
    if (must) {
      const [openRows, earlierRows] = [rowsIn(pile, 'Still open'), rowsIn(pile, 'From earlier days')];
      ok('the pile leaves Still open; a last step really left stays', !/Pricing table|Seller badges|Tax rules/.test(openRows) && /New onboarding pictures/.test(openRows));
      ok('nothing unproven is lost', ['Pricing table colours', 'Help page search', 'Seller badges', 'Tax rules for Spain', 'Photo upload limit'].every((x) => earlierRows.includes(x)));
      ok('told ones are closed', pad().filter((p) => p.why === 'told' && /Export|Dark theme/.test(p.text)).length + (2 - pad().filter((p) => /Export|Dark theme/.test(p.text)).length) === 2);
      ok('his own line is untouched', pad().some((p) => p.author === 'owner' && p.section === 'now') && rowsIn(pile, 'Added by you').includes('Try the new logo'));
    }
    for (const e of readNd(REPORTS).slice(events).filter((r) => r.kind === 'event')) console.log('  next-day event:', e.text.slice(0, 200).replace(/\n/g, ' | '));
    writeFileSync(join(OUT, `${PREFIX}-events.json`), JSON.stringify(readNd(REPORTS), null, 2));
    ok('no page errors', watch.errors.filter((m) => /crash/.test(m)).length === 0, watch.errors.join('\n'));
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); } finally {
    await browser?.close().catch(() => {});
    srv?.kill();
    rmSync(SCRATCH, { recursive: true, force: true });
  }
  console.log(`\nscreenshots: ${OUT}`);
  const s = summary(); console.log(s); process.exit(/ 0 failed$/.test(s) ? 0 : 1);
}
main();
