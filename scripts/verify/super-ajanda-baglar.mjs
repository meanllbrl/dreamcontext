#!/usr/bin/env node
/**
 * verify:super-ajanda-baglar — an agenda line's messages said BEFORE a handoff (field 2026-11-26:
 * "ajandadaki maddelere tıkladığımda asla düzgün filtre olmuyor"). The harness of
 * super-ajanda-mesaj-bagi.mjs (this worktree's dist/, a stand-in claude, a scratch HOME). The
 * Super's conversation is given a predecessor by a handoff (a transcript + the vault's handoff log
 * line), holding his message and the Super's answer; the line is noted with `--origin <that ref>`.
 *  - before: the earlier conversations are not read (the `earlier=` request answered empty, what
 *    the old build did by never asking): pressing the line shows nothing;
 *  - after: pressing it shows his message and the answer from before the handoff, never the
 *    unrelated message of the same old conversation or of this one.
 * Then a line added in his turn without --origin ties no message (it took the turn's before).
 *
 * Run: npm run build && node scripts/verify/super-ajanda-baglar.mjs [width]. Output: tmp/super-ajanda-baglar/.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-super-ajanda-baglar-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'pocket-ledger');
const CODE = join(SCRATCH, 'ledger-app');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = join(REPO, 'tmp', 'super-ajanda-baglar');
const FRAMES = join(SCRATCH, 'frames.ndjson');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const VAULT = 'pocket-ledger';
/** 0.34.5's measured picture areas for two wide 1600x960 mockups in compare (olcum/results.json). */
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const BASELINE = { 1440: 407 * 244, 2000: 642 * 385 };

// ─── the stand-in `claude`: the super runs `GO-SUPER <verb> <args…>` (args split on spaces; a
// spec file for --json); a child given `ASKPIC:<src>` asks AskUserQuestion with that picture ──
const STANDIN = `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
let brief = '';
try { brief = readFileSync(at('--append-system-prompt-file'), 'utf-8'); } catch {}
const role = /(^|\\n)# Mode: Super Agent\\s*\\n/.test(brief) ? 'super' : 'child';
const sid = 'verify-askshow-' + process.pid;
const cli = (...args) => {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
  let json = null; try { json = JSON.parse(r.stdout || r.stderr); } catch {}
  return { args: args.join(' '), status: r.status, json, out: (r.stdout || '') + (r.stderr || '') };
};
const report = (o) => appendFileSync(${JSON.stringify(REPORTS)}, JSON.stringify({ role, pid: process.pid, cwd: process.cwd(), t: Date.now(), ...o }) + '\\n');
let awaiting = null;
let seq = 0;
const ask = (input) => new Promise((resolve) => {
  const id = 'toolu_' + (++seq) + '_' + process.pid;
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input }] } });
  out({ type: 'control_request', request_id: 'req-' + process.pid + '-' + seq, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', display_name: 'AskUserQuestion', input, tool_use_id: id, requires_user_interaction: true } });
  awaiting = (r) => { out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'answered' }] }] } }); resolve(r); };
});
async function superTurn(text, all = text) {
  if (text.startsWith('[super handover]')) { report({ kind: 'handover' }); return 'arranged'; }
  if (text.startsWith('[super answer]')) { report({ kind: 'answer', text }); return 'noted'; }
  if (text.startsWith('[super')) { report({ kind: 'event', text: text.slice(0, 400) }); return 'ok'; }
  const m = text.match(/GO-SUPER\\s+(.+)$/m);
  if (m) { const step = cli('super', ...m[1].trim().split(/\\s+/)); report({ kind: 'super', step }); return 'did ' + m[1].slice(0, 60); }
  report({ kind: 'owner', text });
  const said = text.match(/MSG (.*)$/m);
  if (said) { const r = /<owner-msg ref=\\"([0-9a-z]{6})\\"/.exec(all); return (r ? '<!-- re:' + r[1] + ' -->\\n' : '') + 'Answered: ' + said[1].slice(0, 60); }
  if (text.trim() === 'LONG') return Array.from({ length: 40 }, (_, i) => 'Line ' + (i + 1) + ' of a long report the super wrote after asking.').join('\\n\\n');
  return 'ok';
}
async function childTurn(text) {
  const m = text.match(/ASKPIC:(\\S+)/);
  if (m) {
    const r = await ask({ questions: [{ question: 'Which header picture?', header: 'Picture', multiSelect: false, options: [{ label: 'This one', description: 'the shot', preview: '<img src="' + m[1] + '">' }, { label: 'Neither' }] }] });
    report({ kind: 'answered', response: r });
    return 'got answer';
  }
  return 'ok';
}
let running = false;
let chain = Promise.resolve();
async function turn(blocks) {
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: ['compact', 'review'] });
  let said = 'ok';
  try { said = role === 'super' ? await superTurn(blocks[0] ?? '', blocks.join('\\n')) : await childTurn(blocks.join('')); } catch (e) { said = 'error ' + e; }
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  report({ kind: 'turn-end', said });
}
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_response') { if (awaiting) { const r = awaiting; awaiting = null; r(o.response && o.response.response); } continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const content = (o.message && o.message.content) || [];
    const blocks = typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text);
    if (!blocks.length) continue;
    appendFileSync(${JSON.stringify(FRAMES)}, JSON.stringify({ role, pid: process.pid, t: Date.now(), blocks, folded: running }) + '\\n');
    if (running) continue;
    running = true;
    chain = chain.then(() => turn(blocks)).finally(() => { running = false; });
  }
});
process.stdin.on('end', () => chain.then(() => process.exit(0)));
`;

// ─── harness ────────────────────────────────────────────────────────────────────────────
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
const env = () => ({ ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1' });
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: env(), encoding: 'utf-8' });
const readNd = (p) => { try { return readFileSync(p, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const reports = () => readNd(REPORTS);
const frames = () => readNd(FRAMES);
const record = () => { try { return JSON.parse(readFileSync(RECORD, 'utf-8')); } catch { return { containers: [], groups: [], view: { mode: 'float' }, queue: [] }; } };

/** A solid PNG of any size, written without an image library. */
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { const edge = x < 8 || x >= w - 8; row[1 + x * 3] = edge ? 20 : r; row[2 + x * 3] = edge ? 20 : g; row[3 + x * 3] = edge ? 20 : b; }
  const rows = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
/** An Exif APP1 with Orientation = 6, little-endian. */
function exif6() {
  const t = Buffer.alloc(26);
  t.write('II', 0, 'ascii'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4); t.writeUInt16LE(1, 8);
  t.writeUInt16LE(0x0112, 10); t.writeUInt16LE(3, 12); t.writeUInt32LE(1, 14); t.writeUInt16LE(6, 18);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
  const h = Buffer.from([0xff, 0xe1, 0, 0]); h.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([h, payload]);
}
const WIDE = [['wide-a.png', [238, 130, 51]], ['wide-b.png', [64, 148, 220]], ['wide-c.png', [90, 180, 120]], ['wide-d.png', [180, 90, 200]], ['wide-e.png', [200, 180, 60]], ['wide-f.png', [60, 170, 170]]];
const TALL = [['tall-a.png', [220, 90, 90]], ['tall-b.png', [90, 90, 220]]];
const POSTERS = [['poster-a.png', [240, 200, 200]], ['poster-b.png', [200, 240, 200]]];

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'mockups'), CODE, OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  for (const [name, rgb] of WIDE) writeFileSync(join(PROJ, 'mockups', name), png(1600, 960, rgb));
  for (const [name, rgb] of TALL) writeFileSync(join(PROJ, 'mockups', name), png(900, 1600, rgb));
  for (const [name, rgb] of POSTERS) writeFileSync(join(PROJ, 'mockups', name), png(1200, 800, rgb));
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  // A linked code repo with one commit: the worktree child's pictures live there (V4b).
  spawnSync('git', ['-C', CODE, 'init', '-q', '-b', 'main']);
  writeFileSync(join(CODE, 'shot.png'), png(400, 300, [10, 10, 10]));
  writeFileSync(join(CODE, 'README.md'), '# ledger app\n');
  spawnSync('git', ['-C', CODE, 'add', '-A']);
  spawnSync('git', ['-C', CODE, '-c', 'user.email=v@example.invalid', '-c', 'user.name=verify', 'commit', '-q', '-m', 'init']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
  const l = dc('link', 'add', 'ledger-app', CODE, '--url', 'example/ledger-app');
  if (l.status !== 0) throw new Error(`link add failed: ${l.stderr || l.stdout}`);
  for (const t of ['Ship the ledger export', 'Fix the totals row', 'Write the release note']) if (dc('tasks', 'create', t, '-w', 'A task card.').status !== 0) throw new Error('task create failed');
}

async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...env(), PATH, DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_OWNER_KEY_STDIN: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  srv.stdin.write(`${KEY}\n`);
  const log = createWriteStream(join(SCRATCH, 'server.log'), { flags: 'a' });
  srv.stdout.pipe(log);
  srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}
async function api(base, method, path, body) {
  const r = await fetch(`${base}${path}`, { method, headers: { 'X-Dreamcontext-Vault': VAULT, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

const results = { pass: 0, fails: [], notes: [], shots: [], measures: {} };
const ok = (label, cond, detail) => {
  if (cond) { results.pass++; console.log(`  ✓ ${label}`); }
  else { results.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${String(detail).slice(0, 900)}` : ''}`); }
  return !!cond;
};
const note = (m) => { results.notes.push(m); console.log(`  · ${m}`); };
const until = async (page, fn, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(200); }
  return false;
};
const shot = async (page, name) => { const p = join(OUT, name); await page.screenshot({ path: p }); results.shots.push(p); return p; };

const centre = (page) => page.locator('[data-super-slot="centre"]');
const composer = (page) => centre(page).locator('.chat-cmp-input').first();
async function sayToSuper(page, text) {
  const input = composer(page);
  await input.click();
  await input.fill(text);
  await page.keyboard.press('Enter');
}
/** Runs `super <args>` through the stand-in super (the owner's message `GO-SUPER …`). */
async function superVerb(page, args) {
  const before = reports().filter((r) => r.kind === 'super').length;
  await sayToSuper(page, `GO-SUPER ${args}`);
  await until(page, async () => reports().filter((r) => r.kind === 'super').length > before, 40000);
  const step = reports().filter((r) => r.kind === 'super').at(-1)?.step;
  await until(page, async () => reports().filter((r) => r.role === 'super' && r.kind === 'turn-end').length > 0, 2000);
  await page.waitForTimeout(700);
  return { status: step?.status, json: step?.json?.result ?? step?.json ?? {}, out: step?.out };
}
let specN = 0;
function spec(questions, title = 'Header mockups') {
  const p = join(SCRATCH, `spec-${++specN}.json`);
  writeFileSync(p, JSON.stringify({ title, questions }));
  return `@${p}`;
}
const pictureQuestion = (srcs, question = 'Which header?') => [{
  question, header: 'Header', multiSelect: false,
  options: srcs.map((src, i) => ({ label: `Option ${String.fromCharCode(65 + i)}`, description: 'a mockup', preview: `<img src="${src}" alt="">` })),
}];
const settle = (page) => until(page, async () => (await page.locator('[data-super-motion="running"]').count()) === 0, 8000).then(() => page.waitForTimeout(900));
const presenting = async (page) => (await page.locator('[data-testid="super-surface"][data-presenting]:visible').count()) > 0;
const layoutOf = (page) => page.locator('[data-testid="super-surface"]:visible').first().getAttribute('data-layout');
const openQuestionCard = (page) => centre(page).locator('[data-testid="super-question-card"][data-state="open"]');
const imgCards = () => record().containers.filter((c) => c.kind === 'image');
const byRef = (ref) => record().containers.find((c) => c.kind === 'image' && c.ref === ref);

/** The drawn geometry of presented picture cards, measured the way olcum/ did: the picture rect
 *  from naturalWidth/Height under object-fit contain inside the img box. */
function measure(page, ids) {
  return page.evaluate((ids) => ids.map((id) => {
    const el = document.querySelector(`[data-testid="super-container"][data-container-id="${id}"]`);
    if (!el) return { id, missing: true };
    const r = el.getBoundingClientRect();
    const clip = el.querySelector('.super-card-clip')?.getBoundingClientRect() ?? r;
    const head = el.querySelector('.super-card-head')?.getBoundingClientRect();
    const img = el.querySelector('img');
    const out = { id, where: el.getAttribute('data-where'), card: { x: r.x, y: r.y, w: r.width, h: r.height } };
    if (!img || !head) return out;
    const ir = img.getBoundingClientRect();
    const nw = img.naturalWidth; const nh = img.naturalHeight;
    const s = Math.min(ir.width / nw, ir.height / nh);
    const pic = { x: ir.x + (ir.width - nw * s) / 2, y: ir.y + (ir.height - nh * s) / 2, w: nw * s, h: nh * s };
    const content = { x: clip.x + 1, y: head.bottom, w: clip.width - 2, h: clip.bottom - 1 - head.bottom };
    const gaps = [pic.x - content.x, content.x + content.w - (pic.x + pic.w), pic.y - content.y, content.y + content.h - (pic.y + pic.h)];
    return { ...out, natural: [nw, nh], complete: img.complete, pic, area: pic.w * pic.h, fill: (pic.w * pic.h) / (r.width * r.height), band: Math.max(...gaps) };
  }), ids);
}
async function measured(page, ids) {
  await until(page, async () => (await page.evaluate((ids) => ids.every((id) => {
    const img = document.querySelector(`[data-testid="super-container"][data-container-id="${id}"] img`);
    return !!img && img.complete && img.naturalWidth > 0;
  }), ids)), 15000);
  return measure(page, ids);
}

async function openChat(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    const rail = page.locator('[data-testid="ns-rail-chat"]');
    if (await rail.count()) { await rail.first().click().catch(() => {}); await page.waitForTimeout(1500); }
  }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
}

/** Answer the open question card by clicking one option. */
async function clickAnswer(page, label) {
  const card = openQuestionCard(page).first();
  // A preview question is a board of tiles; a plain one a list of options.
  await card.locator('.chat-surveycard-tile, .chat-surveycard-opt').filter({ hasText: label }).first().click();
  await card.locator('.chat-btn.primary').first().click();
}

/** The pictures' group tile (or the cards) are drawn inside the Others pile, not on the stage. */
async function inOthersPile(page, groupId, ids) {
  const pile = await page.locator('[data-testid="super-others"]').first().boundingBox();
  if (!pile) return { ok: false, why: 'no Others pile' };
  const tiles = groupId ? [page.locator(`[data-testid="super-group"][data-group-id="${groupId}"]`).first()] : ids.map((id) => page.locator(`[data-testid="super-container"][data-container-id="${id}"]`).first());
  for (const t of tiles) {
    if (!(await t.count())) continue;
    const where = await t.getAttribute('data-where');
    if (where !== 'others') return { ok: false, why: `drawn ${where}` };
    const b = await t.boundingBox();
    if (b && !(b.x + b.width / 2 >= pile.x - 4 && b.x + b.width / 2 <= pile.x + pile.width + 4 && b.y + b.height / 2 >= pile.y - 40 && b.y + b.height / 2 <= pile.y + pile.height + 40)) return { ok: false, why: `tile at ${JSON.stringify(b)} vs pile ${JSON.stringify(pile)}` };
  }
  const onStage = await page.locator('[data-testid="super-container"][data-where="present"]').count();
  return { ok: onStage === 0, why: `${onStage} cards still presented` };
}

// ─── the flow ───────────────────────────────────────────────────────────────────────────
const agendaCard = (page) => page.locator('[data-testid="super-container"][data-kind="agenda"]');
// The pad line itself (data-kind note), never the "Your message" row of the turn that noted it.
const rowWith = (page, text) => agendaCard(page).locator('[data-testid="super-agenda-row"][data-kind="note"]').filter({ hasText: text }).first();
const chip = (page) => centre(page).locator('[data-testid="super-thread-chip"]');
const transcriptText = (page) => centre(page).locator('.chat-scroll').first().innerText();
const draft = (page) => composer(page).inputValue();
const scrollTopOf = (page) => page.evaluate(() => document.querySelector('[data-super-slot="centre"] .chat-scroll')?.scrollTop ?? -1);
const atBottomOf = (page) => page.evaluate(() => { const el = document.querySelector('[data-super-slot="centre"] .chat-scroll'); return !!el && el.scrollHeight - el.scrollTop - el.clientHeight <= 4; });
const qline = (page) => centre(page).locator('[data-testid="super-question-line"]');
async function owner(page, body) {
  return page.evaluate(async ([b, v]) => (await fetch('/api/super/layout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dreamcontext-Vault': v }, body: JSON.stringify(b) })).status, [body, VAULT]);
}
async function setSize(page, size) {
  await agendaCard(page).hover();
  await agendaCard(page).locator('[data-testid="super-card-size-btn"], [data-testid="super-card-more"]').first().click();
  const opt = page.getByTestId(`super-size-${size}`);
  if (await opt.isDisabled()) { await page.keyboard.press('Escape'); return false; }
  await opt.click();
  const done = await until(page, async () => (await agendaCard(page).getAttribute('data-size')) === size, 8000);
  await settle(page);
  await page.mouse.move(5, 5);
  return done;
}
/** The agenda row whose words are exactly `text` (an unanswered-message row may quote them). */
const exactRow = (page, text) => page.locator('[data-testid="super-agenda-row"]:visible').filter({ has: page.locator('.super-agenda-name', { hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).first();
async function pressRow(page, text) {
  // Pressed with the focus elsewhere (a real press from the stage); the hover strip sits over the
  // row's right end, so the press lands on the words.
  await page.evaluate(() => document.activeElement?.blur?.());
  await exactRow(page, text).locator('.super-agenda-name').click({ position: { x: 8, y: 6 } });
  await page.waitForTimeout(700);
}
const LINE_A = 'Telegram bots move to rich cards';
const LINE_B = 'Board export splits for the phone';
const LINE_C = 'Write the beta price idea';


/** Rows with source or date chips: how much of the row the words get (owner 2026-11-17). */
async function rowLayout(page, scope) {
  return page.evaluate((sel) => [...document.querySelectorAll(`${sel} [data-testid="super-agenda-row"]`)].filter((r) => r.getClientRects().length && r.querySelector('.super-agenda-meta, .agenda-time')).map((r) => {
    const btn = r.querySelector('.super-agenda-row-btn');
    const name = r.querySelector('.super-agenda-name');
    const meta = [...r.querySelectorAll('.super-agenda-meta, .agenda-time')].find((m) => m.getClientRects().length && m.getBoundingClientRect().width > 0);
    const cs = getComputedStyle(btn);
    const inner = btn.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const nb = name.getBoundingClientRect();
    const mb = meta ? meta.getBoundingClientRect() : { top: Infinity };
    return { text: name.textContent.slice(0, 30), ratio: +(nb.width / inner).toFixed(2), metaBelow: mb.top >= nb.bottom - 1, size: r.closest('.super-agenda')?.getAttribute('data-size') };
  }), scope);
}



const MSG_REF_SPACE = 2_176_782_336;
async function ownerSays(page, text) {
  await sayToSuper(page, text);
  await until(page, async () => reports().some((r) => r.kind === 'turn-end' && String(r.said).includes(text.slice(4, 40))), 30000);
  await page.waitForTimeout(1200);
}
const OLD_ASK = 'Redesign the question card so it looks like a normal chat question';
const OLD_OTHER = 'Unrelated: how are the weekly ledger numbers';
const NEW_OTHER = 'MSG how does the agenda filter work at all';
const LINE = 'Question card is being redesigned';
const LINE2 = 'Members get their own browser';
const WIDTH = Number(process.argv[2]) || 1280;

/** The predecessor conversation: his two messages and the Super's answers, an hour ago. */
/** The server's message ref (src/lib/super/types.ts msgRef): FNV-1a of the trimmed words. */
function msgRef(text) {
  let h = 0x811c9dc5;
  const s = (text ?? '').trim();
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return (h % MSG_REF_SPACE).toString(36).padStart(6, '0');
}
async function seedHandoff(tip) {
  const E = 'eeeeeeee-1111-4222-8333-444444444444';
  const dir = join(HOME, '.claude', 'projects', '-verify-earlier');
  mkdirSync(dir, { recursive: true });
  const t0 = Date.now() - 60 * 60_000;
  const iso = (ms) => new Date(ms).toISOString();
  const rows = [
    { type: 'user', uuid: 'e-u1', timestamp: iso(t0), message: { role: 'user', content: OLD_ASK } },
    { type: 'assistant', uuid: 'e-a1', timestamp: iso(t0 + 5000), message: { role: 'assistant', content: [{ type: 'text', text: `<!-- re:${msgRef(OLD_ASK)} -->\nMockups of the new question card are on their way.` }] } },
    { type: 'user', uuid: 'e-u2', timestamp: iso(t0 + 60_000), message: { role: 'user', content: OLD_OTHER } },
    { type: 'assistant', uuid: 'e-a2', timestamp: iso(t0 + 65_000), message: { role: 'assistant', content: [{ type: 'text', text: `<!-- re:${msgRef(OLD_OTHER)} -->\nThe ledger numbers are up 4 percent.` }] } },
  ];
  writeFileSync(join(dir, `${E}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const log = join(PROJ, '_dream_context', 'state', '.handoff-log.jsonl');
  writeFileSync(log, JSON.stringify({ title: 'Super', at: iso(t0 + 70_000), contextTokens: null, fromSession: E, toSession: tip, consumedAt: iso(t0 + 71_000) }) + '\n');
  return msgRef(OLD_ASK);
}

async function flow(pw, base) {
  const browser = await pw.chromium.launch();
  const errors = [];
  const context = await browser.newContext({ viewport: { width: WIDTH, height: 900 }, colorScheme: 'light' });
  await markAnnouncementsSeen(context, base).catch(() => {});
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[desk] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[desk] ${e}`));
  page.on('response', (r) => { if (r.status() >= 400) note(`${r.status()} ${r.request().method()} ${r.url().replace(base, '')}`); });
  // BEFORE: the old build never read earlier conversations; answer that request empty.
  let before = true;
  let earlierAsked = 0;
  await page.route(/\/api\/agent\/chat-history\?.*earlier=/, async (route) => {
    earlierAsked++;
    if (before) await route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
    else await route.continue();
  });
  await openChat(page, base);
  ok('a chat opens', await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0));
  const first = page.locator('.chat-cmp-input:visible').first();
  await first.click(); await first.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => frames().some((f) => f.role === 'child'), 30000);
  await page.waitForTimeout(1500);
  await page.locator('[data-testid="drawer-super-row"]:visible, [data-testid="super-handover-btn"]:visible').first().click();
  ok('the super took the hand-over', await until(page, async () => reports().some((r) => r.kind === 'handover'), 60000));
  await until(page, async () => (await composer(page).count()) > 0, 20000);
  await settle(page);
  const tip = record().session;
  ok('the super has a session', typeof tip === 'string' && tip.length > 0, JSON.stringify(tip));
  const ref = await seedHandoff(tip);
  note(`predecessor conversation seeded; his old ask ref ${ref}`);

  await ownerSays(page, NEW_OTHER);
  const a = await superVerb(page, `note add now ${LINE} --origin ${ref}`);
  ok('the line is noted with --origin <the old ask>', a.status === 0, a.out);
  // The new shell: the agenda is the Today column beside the Super chat; "Up next" may be folded.
  const anyRow = (text) => exactRow(page, text);
  const unfold = async () => { const f = page.getByText(/^Up next/).first(); if (await f.count()) await f.click().catch(() => {}); await page.waitForTimeout(400); };
  if (!(await until(page, async () => (await anyRow(LINE).count()) === 1, 4000))) await unfold();
  if (!(await until(page, async () => (await anyRow(LINE).count()) === 1, 8000))) await shot(page, 'debug-agenda.png');
  ok('the line is on the agenda', await until(page, async () => (await anyRow(LINE).count()) === 1, 15000));

  console.log('\n── before: earlier conversations not read');
  await pressRow(page, LINE);
  ok('before: press shows the Only strip', await until(page, async () => (await chip(page).count()) === 1, 5000));
  await page.waitForTimeout(1200);
  let text = await transcriptText(page);
  ok('before: his old ask is NOT shown (the bug)', !text.includes(OLD_ASK), text.slice(0, 600));
  await shot(page, 'result-before.png');
  await chip(page).getByTestId('super-thread-clear').click();
  await until(page, async () => (await chip(page).count()) === 0, 5000);

  console.log('\n── after: the filter reads the conversation before the handoff');
  before = false;
  // A fresh page load: the earlier items are fetched anew on the press.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await until(page, async () => (await anyRow(LINE).count()) === 1, 6000))) await unfold();
  await until(page, async () => (await anyRow(LINE).count()) === 1, 15000);
  await settle(page);
  const asked0 = earlierAsked;
  await pressRow(page, LINE);
  ok('after: press shows the Only strip', await until(page, async () => (await chip(page).count()) === 1, 5000));
  ok('after: his old ask (before the handoff) is shown', await until(page, async () => (await transcriptText(page)).includes(OLD_ASK), 10000), (await transcriptText(page)).slice(0, 600));
  text = await transcriptText(page);
  ok('after: the Super\'s answer to it is shown', text.includes('Mockups of the new question card'), text.slice(0, 800));
  ok('after: the unrelated old message stays out', !text.includes(OLD_OTHER) && !text.includes('ledger numbers are up'), text.slice(0, 800));
  ok('after: this conversation\'s unrelated message stays out', !text.includes(NEW_OTHER.slice(4)), text.slice(0, 800));
  ok('after: the earlier conversation was asked for', earlierAsked > asked0, String(earlierAsked));
  await shot(page, 'result-after.png');
  await chip(page).getByTestId('super-thread-clear').click();
  await until(page, async () => (await chip(page).count()) === 0, 5000);
  text = await transcriptText(page);
  ok('the full chat never draws the earlier conversation', !text.includes(OLD_ASK), text.slice(0, 400));

  console.log('\n── a line added in his turn ties no message by itself');
  const b = await superVerb(page, `note add now ${LINE2}`);
  ok('note add without --origin answers ok', b.status === 0, b.out);
  const p2 = (record().pad ?? []).find((p) => p.text === LINE2);
  ok('…and its line carries no message', p2 && !p2.refs, JSON.stringify(p2));
  if (!(await until(page, async () => (await anyRow(LINE2).count()) === 1, 6000))) await unfold();
  await until(page, async () => (await anyRow(LINE2).count()) === 1, 15000);
  await pressRow(page, LINE2);
  await page.waitForTimeout(800);
  text = await transcriptText(page);
  ok('pressing it shows none of the turn\'s messages', !text.includes(NEW_OTHER.slice(4)) && !text.includes(`GO-SUPER note add now ${LINE2}`), text.slice(0, 600));
  await shot(page, 'result-no-turn-tie.png');
  await context.close();
  await browser.close();
  return { errors };
}

// ─── main ───────────────────────────────────────────────────────────────────────────────
let server = null;
try {
  if (!existsSync(CLI)) throw new Error('dist/index.js is missing: npm run build first');
  const pw = await import('@playwright/test');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  const r = await flow(pw, `http://127.0.0.1:${port}`);
  ok('zero console and page errors', r.errors.length === 0, r.errors.slice(0, 8).join('\n'));
} catch (err) {
  results.fails.push(`crashed: ${err?.stack || err}`);
  console.error(err);
} finally {
  server?.kill();
  spawnSync('pkill', ['-f', join(HOME, '.local', 'bin', 'claude')]);
}
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.fails.length ? 'FAIL' : 'PASS'}: ${results.pass} passed, ${results.fails.length} failed${results.fails.length ? `\n  - ${results.fails.join('\n  - ')}` : ''}`);
process.exit(results.fails.length ? 1 : 0);
