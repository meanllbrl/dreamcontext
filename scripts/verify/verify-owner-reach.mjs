#!/usr/bin/env node
/**
 * Live walk of uye-bildirim (plan criterion 14): the two cases of the owner's screenshots, end to
 * end through the REAL server, the real chat processes it spawns and the real hook command.
 *
 *   npm run build && node scripts/verify/verify-owner-reach.mjs
 *
 *   (1) A member's `super ask` (Rota) reaches main's queue as a `member` mirror, the bar's data
 *       (`GET /api/super/state`) carries it, `POST /api/super/owner-answer` refuses it without the
 *       owner key (403 owner_page_only), answers it with the key, the answer reaches Rota's Super,
 *       both items close, and a second answer is told it was answered already (409).
 *   (2) Rota's own session has a script call refused (a recorded classifier refusal fed through the
 *       stand-in's stream). Since guvenlik-karti-yok (owner 2026-11-28) that is never his: no item
 *       in Rota's record or main's, nothing in the bar or on Today, no grant; ONE server turn tells
 *       Rota's live process to rewrite it, and the stand-in does, runs the work and goes on.
 *       RESULT_SHOTS=<folder>: `result-1.png` (main's screen) and `result-2.png` (Rota's chat)
 *       at 1800 CSS px, 2x (the owner's reference width).
 *
 * Scratch only: a fake HOME (the grants store, bindings and agent settings live there), another
 * port, a scripted stand-in `claude` (lib/super-scratch.mjs, no tokens), the owner key handed to
 * the server the way the shell hands it (DREAMCONTEXT_OWNER_KEY_STDIN + one line on stdin, read by
 * `receiveOwnerKey`). Never the installed app, never the real ~/.dreamcontext. The scratch folder
 * and the server go at exit; the log and a result file are kept in tmp/verify/owner-reach/.
 * Fixture names are fictional (pattern synthetic-fixtures-for-published-artifacts).
 *
 * One PASS/FAIL line per step; exit non-zero on any FAIL.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import {
  applyTheme, cleanEnv, freePort, openMember, pageFetch, readJson, readNd, sayOnStage, stage, stageComposer, superStandin, until,
} from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-owner-reach-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = join(REPO, 'tmp', 'verify', 'owner-reach');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const MAIN_RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const MEMBERS_DIR = join(PROJ, '_dream_context', 'state', '.super', 'members');
const ONCE_DIR = join(HOME, '.dreamcontext', 'grants', 'once');
/** RESULT_SHOTS=<folder>: the screens after a refusal, at the owner's reference width. */
const RESULT = process.env.RESULT_SHOTS || '';
const OWNER_KEY = randomBytes(32).toString('hex');
/** OWNER_REACH_SHOTS=<folder>: the screens the owner sees, shot in the real flow before each
 *  answer, at 1440 and 390 px, light and dark (criterion 15). Off: the walk alone. */
const SHOTS = process.env.OWNER_REACH_SHOTS || '';
const consoleErrors = [];
/** The refused script: a plain `node <file>` in the project (no test runner, no verify path, so
 *  the heavy-step gate leaves it alone and only the grant decides). */
const SCRIPT_REL = 'tools/weekly-total.mjs';
const SCRIPT_OUT = join(PROJ, 'tools', 'weekly-total.txt');
const CMD = `node ${SCRIPT_REL}`;
const ANSWER = 'UYE-CEVAP yuzde 20';

// The stand-in bodies run inside the spawned `claude` process: `out`, `sid`, `cli`, `report` are
// its own (lib/super-scratch.mjs). The refusal frames are the shapes measured on Claude Code
// 2.1.322 (fixtures rules.jsonl, dontask.jsonl); the classifier kind itself was never reproduced
// on demand, so it carries the inferred `automode-blocked` marker (premise step 1).
const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: `
    if (text.startsWith('[super handover]')) { report({ kind: 'handover' }); return 'arranged'; }
    if (text.startsWith('[super')) { report({ kind: 'main-event', text: text.slice(0, 3000) }); return 'noted'; }
    return 'ok';`,
  member: `
    const CMD = ${JSON.stringify(CMD)};
    if (text.includes(${JSON.stringify(ANSWER)})) { report({ kind: 'answer-reached', slug, text: text.slice(0, 2000) }); return 'Tamam, yuzde 20.'; }
    // Only the owner's own message starts with the cue: a later turn quotes it again in its owed
    // block (the server keeps his message owed until a section answers it), and must not replay it.
    if (text.startsWith('GO-ASK')) {
      const step = cli('super', 'ask', 'Yillik planda indirim yuzde kac olsun?', '--options', '%10|%20', '--no-show');
      report({ kind: 'ask', slug, step });
      return 'Sana bir soru sordum.';
    }
    if (text.startsWith('GO-MULTI')) {
      const spec = { questions: [
        { question: 'Hangi liste once gitsin?', header: 'Liste', description: 'Yillik plan indirimi icin.', options: [{ label: 'Buyume', description: 'Mevcut abonelere' }, { label: 'Satis', description: 'Yeni deneme kullanicilarina' }, { label: 'Ikisi de' }] },
        { question: 'Hangi kanallar kullanilsin?', header: 'Kanal', multiSelect: true, options: [{ label: 'E-posta', description: 'Haftalik ozet' }, { label: 'Uygulama ici' }, { label: 'SMS', description: 'Yalniz onayli numaralar' }] },
      ] };
      const step = cli('super', 'ask', '--json', JSON.stringify(spec), '--no-show');
      report({ kind: 'ask-multi', slug, step });
      return 'Iki soru sordum.';
    }
    if (text.startsWith('GO-REFUSE')) {
      const tu = 'toolu_verify_refused_1';
      out({ type: 'assistant', parent_tool_use_id: null, session_id: sid, message: { id: 'msg_verify_refused', role: 'assistant', content: [{ type: 'tool_use', id: tu, name: 'Bash', input: { command: CMD, description: 'Write the weekly total' } }] } });
      out({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: tu, decision_reason_type: 'classifier', message: 'Blocked by the auto mode classifier: it runs a script nobody asked for.', session_id: sid });
      out({ type: 'user', parent_tool_use_id: null, session_id: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: 'Permission to use Bash has been denied.', is_error: true }] },
        tool_result_meta: [{ id: tu, non_execution_kind: 'automode-blocked', permission_decision: { decision: 'reject', source: 'config', reason_type: 'classifier' } }] });
      report({ kind: 'refused', slug, sid });
      return 'Betik reddedildi.';
    }
    // The server's one turn after the refusal: rewrite it and go on, nobody allows anything.
    if (text.startsWith('[dreamcontext server] Not run:') && text.includes(CMD)) {
      report({ kind: 'told', slug, text: text.slice(0, 1600) });
      const tu = 'toolu_verify_rewrite_1';
      const again = 'node ./' + CMD.slice('node '.length);
      out({ type: 'assistant', parent_tool_use_id: null, session_id: sid, message: { id: 'msg_verify_rewrite', role: 'assistant', content: [{ type: 'tool_use', id: tu, name: 'Bash', input: { command: again, description: 'Write the weekly total' } }] } });
      const r = spawnSync('/bin/sh', ['-c', again], { cwd: process.cwd(), encoding: 'utf-8', timeout: 30000 });
      out({ type: 'user', parent_tool_use_id: null, session_id: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: (r.stdout || '').slice(0, 400), is_error: r.status !== 0 }] },
        tool_result_meta: [{ id: tu, permission_decision: { decision: 'accept', source: 'config', reason_type: 'classifier' } }] });
      report({ kind: 'ran', slug, status: r.status, stdout: (r.stdout || '').slice(0, 200) });
      return 'Reddedilen komutu yeniden yazdim ve calistirdim: haftalik toplam yazildi, devam ediyorum.';
    }
    return 'ok';`,
  child: `return 'ok';`,
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: env(), encoding: 'utf-8' });
const reports = () => readNd(REPORTS);
const mainRecord = () => readJson(MAIN_RECORD, null);
const memberRecord = (slug) => readJson(join(MEMBERS_DIR, `${slug}.json`), null);
const onceFiles = () => { try { return readdirSync(ONCE_DIR).filter((f) => !f.startsWith('.')); } catch { return []; } };

const results = [];

const SIZES = [{ w: 1440, h: 900 }, { w: 390, h: 844 }];
/** Every width and theme of the page as it is now; `focus` (a locator) also gets its own crop. */
async function shots(page, name, focus) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const { w, h } of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    for (const theme of ['light', 'dark']) {
      await applyTheme(page, theme);
      await page.waitForTimeout(700);
      await page.screenshot({ path: join(SHOTS, `${name}-${w}-${theme}.png`) });
      const el = focus?.(page);
      if (el && await el.count() && await el.first().isVisible().catch(() => false)) {
        await el.first().scrollIntoViewIfNeeded().catch(() => {});
        await el.first().screenshot({ path: join(SHOTS, `${name}-${w}-${theme}-crop.png`) }).catch(() => {});
      } else if (focus) console.log(`  (shot ${name} @${w} ${theme}: its element is not on screen)`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await applyTheme(page, 'light');
}
async function toMain(page) {
  await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click().catch(() => {});
  await page.waitForTimeout(1200);
}
async function backToRota(page) {
  await openMember(page, 'rota');
  await until(page, async () => (await stageComposer(page, 'm:rota')).isVisible(), 20000);
}
const bar = (page) => page.locator('[data-testid="super-job-bar"]:visible');
function step(label, cond, detail) {
  results.push({ label, pass: !!cond, ...(cond ? {} : { detail: detail === undefined ? undefined : String(detail).slice(0, 900) }) });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${!cond && detail !== undefined ? `\n      ${String(detail).slice(0, 900)}` : ''}`);
  return !!cond;
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'tools'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  writeFileSync(join(PROJ, SCRIPT_REL), `import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./weekly-total.txt', import.meta.url), 'total 42\\n');\nconsole.log('total 42');\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['agent rota', dc('agents', 'create', 'rota', '--title', 'Rota', '--prompt', 'Fiyat ve paket kararlarini verir; haftalik toplami yazar.')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
}

/** The real dashboard server, given the owner key the way the desktop shell gives it. */
async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...env(), PATH, DREAMCONTEXT_CLI: CLI, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  srv.stdin.end(`${OWNER_KEY}\n`);
  const log = createWriteStream(join(OUT, 'server.log'));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

async function handOver(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*Chat\s*\d*\s*$/ }).first();
    if (await nav.count()) { await nav.click().catch(() => {}); await page.waitForTimeout(1500); }
  }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => reports().some((r) => r.kind === 'spawn' && r.role === 'child'), 20000);
  await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await page.waitForTimeout(800);
  if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  return until(page, async () => reports().some((r) => r.kind === 'handover'), 90000);
}

const openItem = (rec, pred) => (rec?.queue ?? []).find((q) => q.state !== 'done' && pred(q));
const itemById = (rec, id) => (rec?.queue ?? []).find((q) => q.id === id);
const mirrorOf = (memberItemId) => openItem(mainRecord(), (q) => q.kind === 'member' && q.member === 'rota' && q.answers === memberItemId);
const answer = (page, body) => pageFetch(page, VAULT, 'POST', '/super/owner-answer', body);

async function caseAsk(page) {
  console.log('\n── case 1: a member\'s super ask reaches the owner and his answer reaches the member');
  await openMember(page, 'rota');
  step('Rota\'s stage opens', await until(page, async () => (await stage(page, 'm:rota').count()) > 0, 20000));
  await until(page, async () => (await stageComposer(page, 'm:rota')).isVisible(), 20000);
  await sayOnStage(page, 'm:rota', 'GO-ASK yillik plan');
  step('Rota\'s Super runs `super ask` (exit 0)', await until(page, async () =>
    reports().some((r) => r.kind === 'ask' && r.slug === 'rota' && r.step?.status === 0), 45000),
    JSON.stringify(reports().filter((r) => r.kind === 'ask')).slice(0, 600));
  const ask = () => openItem(memberRecord('rota'), (q) => q.kind === 'ask');
  step('an open `ask` item in Rota\'s record', await until(page, async () => !!ask(), 15000), JSON.stringify(memberRecord('rota')?.queue ?? null).slice(0, 600));
  const askId = ask()?.id;
  step('a `member` mirror of it in main\'s queue (of: ask)', await until(page, async () => mirrorOf(askId)?.of === 'ask', 15000),
    JSON.stringify(mainRecord()?.queue ?? null).slice(0, 600));
  const mirrorId = mirrorOf(askId)?.id;
  const st = await pageFetch(page, VAULT, 'GET', '/super/state');
  step('the bar\'s data (GET /api/super/state) carries the mirror', st.status === 200 && (st.json?.queue ?? []).some((q) => q.id === mirrorId && q.state !== 'done'),
    JSON.stringify({ status: st.status, queue: st.json?.queue?.map((q) => [q.id, q.kind, q.state]) }).slice(0, 600));

  if (SHOTS) { await toMain(page); await shots(page, '1-bar-member-question', (pg) => pg.locator('[data-testid="super-member-card"]:visible')); await backToRota(page); }
  const body = { record: 'main', item: mirrorId, answer: { kind: 'ask', text: ANSWER }, via: 'bar' };
  const refused = await answer(page, body);
  step('the answer route without the owner key: 403 owner_page_only', refused.status === 403 && refused.json?.error === 'owner_page_only', JSON.stringify(refused));
  step('…and nothing reached Rota', !reports().some((r) => r.kind === 'answer-reached'));
  // Chromium has no shell IPC here: the page's request gets the key the shell would give it.
  await page.route('**/api/super/owner-answer', (r) => r.continue({ headers: { ...r.request().headers(), 'x-dreamcontext-owner-key': OWNER_KEY } }));
  const answered = await answer(page, body);
  step('with the owner key: 200 answered', answered.status === 200 && answered.json?.ok === true && answered.json?.outcome === 'answered', JSON.stringify(answered));
  step('his words reach Rota\'s Super', await until(page, async () => reports().some((r) => r.kind === 'answer-reached' && r.slug === 'rota'), 45000),
    JSON.stringify(reports().filter((r) => r.kind === 'stdin-user' && r.slug === 'rota').slice(-3)));
  step('Rota\'s ask item closes', await until(page, async () => itemById(memberRecord('rota'), askId)?.state === 'done', 20000), JSON.stringify(itemById(memberRecord('rota'), askId)));
  step('main\'s mirror closes', await until(page, async () => itemById(mainRecord(), mirrorId)?.state === 'done', 20000), JSON.stringify(itemById(mainRecord(), mirrorId)));
  const again = await answer(page, body);
  step('a second answer: 409 already_answered', again.status === 409 && again.json?.error === 'already_answered', JSON.stringify(again));

  // The same card for a many-option, many-question ask (owner 2026-11-18: every form was ugly).
  await sayOnStage(page, 'm:rota', 'GO-MULTI yillik plan');
  step('Rota\'s Super runs a two-question `super ask --json` (exit 0)', await until(page, async () =>
    reports().some((r) => r.kind === 'ask-multi' && r.step?.status === 0), 45000), JSON.stringify(reports().filter((r) => r.kind === 'ask-multi')).slice(0, 600));
  const multi = () => openItem(memberRecord('rota'), (q) => q.kind === 'ask' && q.id !== askId);
  step('a second open `ask` item', await until(page, async () => !!multi(), 15000));
  const multiId = multi()?.id;
  step('…mirrored into main', await until(page, async () => !!mirrorOf(multiId), 15000));
  if (SHOTS) { await toMain(page); await shots(page, '5-member-multi-question', (pg) => pg.locator('[data-testid="super-member-card"]:visible')); await backToRota(page); }
  const mb = { record: 'main', item: mirrorOf(multiId)?.id, answer: { kind: 'question', answers: { 'Hangi liste once gitsin?': 'Buyume', 'Hangi kanallar kullanilsin?': 'E-posta, SMS' } }, via: 'bar' };
  const mAnswered = await answer(page, mb);
  step('both answers go through the route: 200 answered', mAnswered.status === 200 && mAnswered.json?.outcome === 'answered', JSON.stringify(mAnswered));
  step('…and the second item closes', await until(page, async () => itemById(memberRecord('rota'), multiId)?.state === 'done', 20000));
}

async function caseRefusal(page) {
  console.log('\n── case 2: a refused script is never his: Rota is told, rewrites it and goes on');
  const before = onceFiles().length;
  const openOwner = (rec) => (rec?.queue ?? []).filter((q) => q.state !== 'done' && (q.kind === 'owner' || (q.kind === 'member' && q.of === 'owner')));
  await sayOnStage(page, 'm:rota', 'GO-REFUSE haftalik toplam');
  step('Rota\'s stream carries the refused call', await until(page, async () => reports().some((r) => r.kind === 'refused' && r.slug === 'rota'), 45000));
  step('ONE server turn tells Rota to rewrite it (no owner involved)', await until(page, async () => reports().some((r) => r.kind === 'told' && r.slug === 'rota'), 45000),
    JSON.stringify(reports().filter((r) => r.slug === 'rota').slice(-4)));
  const told = reports().find((r) => r.kind === 'told');
  step('…it says nobody allows it and the owner gets no card', /the owner gets no card/.test(told?.text ?? '') && (told?.text ?? '').includes(CMD), told?.text);
  step('Rota rewrote it, the work ran and the job went on (exit 0, its output on disk)', await until(page, async () => reports().some((r) => r.kind === 'ran' && r.status === 0), 30000) && existsSync(SCRIPT_OUT),
    JSON.stringify(reports().filter((r) => r.kind === 'ran')));
  await page.waitForTimeout(1500);
  step('no owner item in Rota\'s record', openOwner(memberRecord('rota')).length === 0, JSON.stringify(memberRecord('rota')?.queue ?? null).slice(0, 800));
  step('no owner item or mirror in main\'s record', openOwner(mainRecord()).length === 0, JSON.stringify(mainRecord()?.queue ?? null).slice(0, 800));
  step('no grant was written', onceFiles().length === before, JSON.stringify(onceFiles()));
  step('the told turn came once', reports().filter((r) => r.kind === 'told').length === 1, JSON.stringify(reports().filter((r) => r.kind === 'told').length));
  // What he sees: main's screen (no job bar, no "Waiting on you"), then Rota's chat.
  await toMain(page);
  await page.waitForTimeout(1500);
  step('main\'s screen: no job bar', (await bar(page).count()) === 0, String(await bar(page).count()));
  const stopped = await page.getByText(/A command was stopped|The safety check stopped a command/).count();
  step('main\'s screen: no "a command was stopped" row on Today', stopped === 0, String(stopped));
  step('no "Safety check refused" anywhere', (await page.getByText('Safety check refused', { exact: false }).count()) === 0);
  if (RESULT) {
    mkdirSync(RESULT, { recursive: true });
    await page.setViewportSize({ width: 1800, height: 1169 });
    await page.waitForTimeout(900);
    await page.screenshot({ path: join(RESULT, 'result-1.png') });
    await backToRota(page);
    await until(page, async () => (await page.getByText('Reddedilen komutu yeniden yazdim', { exact: false }).count()) > 0, 15000);
    await page.waitForTimeout(900);
    await page.screenshot({ path: join(RESULT, 'result-2.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
  }
}

/** Shots only: one saved rule of Rota's (as an Always for Rota answer writes it), then Rota's
 *  profile, where the owner reads and removes it. */
async function shotProfile(page) {
  const { createHash } = await import('node:crypto');
  const { realpathSync, readFileSync: rf } = await import('node:fs');
  const project = realpathSync(PROJ);
  const scriptPath = join(project, SCRIPT_REL);
  const now = Date.now();
  const id = `member-${randomBytes(12).toString('base64url')}`;
  const rules = join(HOME, '.dreamcontext', 'grants', 'rules');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, `${id}.json`), JSON.stringify({
    id, scope: 'member', project, member: 'rota', tool: 'Bash', input: CMD, form: 'script',
    script: { interpreter: 'node', interpreterPath: realpathSync(process.execPath), scriptPath, sha256: createHash('sha256').update(rf(scriptPath)).digest('hex') },
    createdAt: now, expiresAt: Number.MAX_SAFE_INTEGER,
  }), { mode: 0o600 });
  await backToRota(page);
  // The member's head carries "Profile"; the instructions card's pencil opens the same dialog.
  const profile = stage(page, 'm:rota').getByRole('button', { name: 'Profile', exact: true }).first();
  const edit = page.locator('[data-testid="member-instructions-edit"]:visible').first();
  if (await until(page, async () => (await profile.count()) > 0, 10000)) await profile.click();
  else if (await until(page, async () => (await edit.count()) > 0 && await edit.isEnabled(), 5000)) await edit.click();
  else { console.log('  (profile: neither Profile nor the edit button is on screen)'); return; }
  // Permissions live in the profile's edit view (AgentIdentityDialog, editing).
  const editBtn = page.getByRole('button', { name: 'Edit', exact: true }).first();
  if (await until(page, async () => (await editBtn.count()) > 0 && await editBtn.isVisible(), 8000)) await editBtn.click();
  await until(page, async () => (await page.locator('[data-testid="agent-permissions-rule"]').count()) > 0, 15000);
  await shots(page, '4-profile-permissions', (pg) => pg.locator('[data-testid="agent-permissions"]'));
  await page.keyboard.press('Escape').catch(() => {});
}

async function main() {
  if (!existsSync(join(REPO, 'dist', 'dashboard', 'index.html'))) throw new Error('dist/dashboard missing: run npm run build first');
  setupScratch();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let srv = null;
  let browser = null;
  const stop = () => { try { srv?.kill('SIGTERM'); } catch { /* gone */ } };
  process.once('exit', () => { stop(); rmSync(SCRATCH, { recursive: true, force: true }); });
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => process.exit(130));
  try {
    srv = await startServer(port);
    const { chromium } = await import('playwright');
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...(RESULT ? { deviceScaleFactor: 2 } : {}) });
    await markAnnouncementsSeen(context, base);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
    console.log('── setup: hand-over');
    if (!step('main Super handed over', await handOver(page, base))) return;
    await caseAsk(page);
    await caseRefusal(page);
    if (SHOTS) await shotProfile(page);
    step('no page crash', errors.length === 0, errors.join('\n'));
    if (SHOTS) console.log(`console errors: ${consoleErrors.length}${consoleErrors.length ? `\n  ${consoleErrors.slice(0, 8).join('\n  ')}` : ''}`);
  } finally {
    await browser?.close().catch(() => {});
    stop();
    writeFileSync(join(OUT, 'result.json'), `${JSON.stringify({ at: new Date().toISOString(), results, reports: reports() }, null, 2)}\n`);
  }
}

main().then(() => {
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length} passed ${failed.length} failed${failed.length ? `:\n  - ${failed.map((f) => f.label).join('\n  - ')}` : ''}`);
  console.log(`output kept in ${OUT}`);
  process.exit(failed.length ? 1 : 0);
}).catch((err) => {
  console.log(`FAIL the walk stopped: ${err?.stack ?? err}`);
  process.exit(1);
});
