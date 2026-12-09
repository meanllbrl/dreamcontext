#!/usr/bin/env node
/**
 * A written answer closes the question, through Telegram (case b of written-answer.mjs).
 *
 *   npm run build && node scripts/verify/written-answer-telegram.mjs [--out <dir>]
 *
 * The REAL dashboard server (tsx, scratch HOME, never the owner's app) with main's Super on and
 * its Telegram bot bound; a fake Telegram (scripts/verify/fixtures/telegram-uyandirma/preload.mjs
 * answers api.telegram.org from files). `claude` is a Super stand-in that runs `super ask` on
 * GO-ASK and, when his next message carries `<super-ask-still-open>`, `queue answer` (or `queue
 * keep` for ABOUT-ELSE) exactly as the brief tells it.
 *
 *   1. he writes GO-ASK on Telegram: the Super asks (card + buttons reach his bot);
 *   2. he WRITES the answer on Telegram: the Super sees the block beside it (via telegram), runs
 *      `queue answer`, and the question is closed in the record;
 *   3. a second question, then a message about something else: `queue keep`, it stays open.
 *
 * Writes a Telegram-style transcript of the captured traffic as PNG (the fake bot's real calls).
 * Exit 0 iff every check passes.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const FIX = join(HERE, 'fixtures', 'telegram-written-answer');
const PRELOAD = join(HERE, 'fixtures', 'telegram-uyandirma', 'preload.mjs');
const argOut = process.argv.indexOf('--out');
const OUT = argOut >= 0 ? process.argv[argOut + 1] : join(REPO, 'tmp', 'verify-written-answer-telegram');
const TOKEN = '111111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((done, fail) => {
  const s = createServer(); s.once('error', fail);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});
const fails = [];
const ok = (label, cond, detail) => { console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail ? `\n      ${String(detail).slice(0, 900)}` : ''}`); if (!cond) fails.push(label); return !!cond; };
const until = async (fn, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await Promise.resolve(fn()).catch(() => false)) return true; await sleep(300); } return false; };

const scratch = mkdtempSync(join(tmpdir(), 'dc-verify-wa-tg-'));
const home = join(scratch, 'home');
const proj = join(scratch, 'proj');
const V = join(home, '.verify');
mkdirSync(OUT, { recursive: true });
mkdirSync(join(home, '.dreamcontext'), { recursive: true });
mkdirSync(join(proj, '_dream_context', 'state'), { recursive: true });
mkdirSync(V, { recursive: true });
spawnSync('git', ['init', '-q'], { cwd: proj });
const bin = join(home, '.local', 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${join(FIX, 'claude.mjs')}" "$@"\n`);
chmodSync(join(bin, 'claude'), 0o755);
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k)));
const DIST = join(REPO, 'dist', 'index.js');
const env = {
  ...clean, HOME: home, PATH: `${bin}:${process.env.PATH}`, npm_config_cache: join(process.env.HOME ?? home, '.npm'),
  DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_AUTO_DASHBOARD: '0', WA_CLI: DIST,
};
const TSX = ['--yes', 'tsx'];
const tsxCli = (args) => spawnSync('npx', [...TSX, join(REPO, 'src', 'cli', 'index.ts'), ...args], { cwd: proj, env, encoding: 'utf-8' });
const harness = (why) => { console.log(`HARNESS: ${why}`); stop(); process.exit(78); };
let server = null;
const stop = () => {
  if (server) { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } }
  spawnSync('pkill', ['-f', join(FIX, 'claude.mjs')]);
};
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { stop(); process.exit(1); });
const readNd = (f) => { try { return readFileSync(join(V, f), 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const outbox = () => readNd('tg-outbox.jsonl');
const turns = () => readNd('turns.ndjson');
const plain = (t) => String(t ?? '').replace(/<[^>]+>/g, '');
// The record itself: the Super's state file in the scratch project (the CLI from outside has no caller).
const queue = () => {
  try { return JSON.parse(readFileSync(join(proj, '_dream_context', 'state', '.super-agent.json'), 'utf-8')).queue ?? []; } catch { return []; }
};
const openAsks = () => queue().filter((q) => (q.kind === 'ask' || q.kind === 'question') && q.state !== 'done');
let uid = 9000;
const push = (text) => appendFileSync(join(V, 'tg-inbox.jsonl'), `${JSON.stringify({ token: TOKEN, update: { update_id: ++uid, message: { message_id: uid, date: Math.floor(Date.now() / 1000), chat: { id: 777, type: 'private' }, from: { id: 777, is_bot: false, first_name: 'Owner' }, text } } })}\n`);

try {
  if (!existsSync(DIST)) harness('no dist/index.js: build first (npm run build)');
  const add = tsxCli(['vaults', 'add', 'proj', proj]);
  if (add.status !== 0) harness(`vaults add failed: ${(add.stderr || add.stdout).slice(-300)}`);
  const set = spawnSync('npx', [...TSX, join(FIX, 'setup.ts'), REPO, proj], { cwd: proj, env, encoding: 'utf-8' });
  if (set.status !== 0) harness(`setup failed: ${(set.stderr || set.stdout).slice(-400)}`);
  const port = await freePort();
  server = spawn('npx', [...TSX, join(REPO, 'src', 'cli', 'index.ts'), 'dashboard', '--no-open', '-p', String(port)], {
    cwd: proj, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, NODE_OPTIONS: `--import=${pathToFileURL(PRELOAD).href}` },
  });
  server.stdout.on('data', (d) => appendFileSync(join(V, 'server.log'), d));
  server.stderr.on('data', (d) => appendFileSync(join(V, 'server.log'), d));
  if (!(await until(async () => { try { return (await fetch(`http://127.0.0.1:${port}/api/health`)).status < 500; } catch { return false; } }, 90000))) harness('the server did not come up');
  if (!(await until(() => outbox().some((c) => c.token === '111111'), 60000))) harness('the Telegram hub never served the bot');
  await sleep(1500);

  console.log('\n── b. Telegram: the Super asks, he WRITES the answer, the question closes');
  push('GO-ASK please');
  ok('the Super asked (`super ask`, exit 0)', await until(() => turns().some((t) => t.did?.some((d) => d.args.startsWith('super ask') && d.status === 0)), 90000), JSON.stringify(turns().slice(-2)));
  ok('the question is open in the record', await until(() => openAsks().length === 1, 20000), JSON.stringify(queue()));
  ok('the question reached his Telegram (message with buttons)', await until(() => outbox().some((c) => c.method === 'sendMessage' && /Ship the login fix now\?/.test(plain(c.params.text)) && JSON.stringify(c.params.reply_markup ?? '').includes('inline_keyboard')), 30000), JSON.stringify(outbox().slice(-3)));
  const before = turns().length;
  push('Yes, ship it tonight but tell QA first');
  let t = null;
  ok('his written message came with the open-question block (via telegram) and the Super ran `queue answer` (exit 0)', await until(() => {
    t = turns().slice(before).find((x) => x.stillOpen);
    return !!t && t.via === 'telegram' && t.did.length > 0 && t.did.every((d) => d.args.startsWith('super queue answer') && d.status === 0);
  }, 90000), JSON.stringify(t ?? turns().slice(-2)));
  console.log(`      stand-in did: ${JSON.stringify(t?.did)}`);
  ok('the question is closed in the record', await until(() => openAsks().length === 0, 20000), JSON.stringify(queue()));
  ok('the Super\'s reply reached Telegram', await until(() => outbox().some((c) => c.method === 'sendMessage' && /closed your question/.test(plain(c.params.text))), 30000));

  console.log('\n── b2. Telegram: a message about something else leaves a new question open');
  push('GO-ASK again');
  ok('a new question is open', await until(() => openAsks().length === 1, 90000), JSON.stringify(queue()));
  const before2 = turns().length;
  push('What is the weather like ABOUT-ELSE');
  ok('the Super decided `queue keep` (exit 0)', await until(() => turns().slice(before2).some((x) => x.did?.length && x.did.every((d) => d.args.startsWith('super queue keep') && d.status === 0)), 90000), JSON.stringify(turns().slice(-2)));
  await sleep(2500);
  ok('the question is STILL open', openAsks().length === 1, JSON.stringify(queue()));

  // The transcript of what the fake bot captured, drawn Telegram-style (the real calls, not a mock).
  const log = [];
  for (const e of readNd('tg-inbox.jsonl')) log.push({ at: e.update.message.date * 1000, me: true, text: e.update.message.text });
  for (const c of outbox().filter((c) => c.method === 'sendMessage')) log.push({ at: c.at, me: false, text: plain(c.params.text), keys: JSON.stringify(c.params.reply_markup ?? '').match(/"text":"[^"]+"/g)?.map((x) => x.slice(8, -1)) ?? [] });
  log.sort((a, b) => a.at - b.at);
  const esc = (s) => String(s).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  const html = `<body style="margin:0;background:#0e1621;font:15px -apple-system,Helvetica;color:#fff;padding:16px;width:390px">`
    + `<div style="opacity:.6;margin-bottom:10px">acme_super_bot (fake Telegram, captured traffic)</div>`
    + log.map((m) => `<div style="display:flex;justify-content:${m.me ? 'flex-end' : 'flex-start'};margin:6px 0"><div style="max-width:290px;padding:8px 12px;border-radius:14px;background:${m.me ? '#2b5278' : '#182533'}">${esc(m.text).slice(0, 300)}${m.keys?.length ? `<div style="margin-top:6px">${m.keys.map((k) => `<span style="display:inline-block;margin:2px;padding:4px 10px;border-radius:8px;background:#2b3b4d">${esc(k)}</span>`).join('')}</div>` : ''}</div></div>`).join('')
    + `</body>`;
  const browser = await chromium.launch();
  const pg = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await pg.setContent(html);
  await pg.screenshot({ path: join(OUT, 'b-telegram-transcript-390.png'), fullPage: true });
  await browser.close();
} catch (err) {
  ok('the run completed', false, String(err?.stack ?? err));
}
stop();
console.log(`\n${fails.length ? `✗ ${fails.length} failed` : '✓ all passed'} — screenshots in ${OUT}`);
if (!fails.length) { await sleep(1500); try { rmSync(scratch, { recursive: true, force: true }); } catch { /* left in tmp */ } }
process.exit(fails.length ? 1 : 0);
