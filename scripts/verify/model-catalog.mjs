#!/usr/bin/env node
/**
 * The model catalog end to end (task: model names stay current by themselves).
 *
 *   dreamcontext builder heavy -- node scripts/verify/model-catalog.mjs
 *
 * Scratch HOME and vault (lib/app.mjs, no build). `claude` and `codex` are stand-ins written
 * here: each answers only the read-only handshake the probes send (Claude's `initialize` control
 * request, Codex app-server's `initialize` + `model/list`) from a JSON file this script rewrites
 * between steps, and logs its argv and every stdin line. Two made-up Claude accounts and two
 * made-up Codex accounts; no credential exists anywhere.
 *
 * Checks:
 *   1. a refresh with opus -> claude-opus-5-6 'Opus 5.6' makes model-config, the picker, the chip
 *      and Settings > Models read 'Opus 5.6' with no rebuild;
 *   2. per-model efforts are served (Opus 4.6 has no xhigh);
 *   3. a 'No capacity available' answer leaves the list exactly as it was (only lastError moves);
 *   4. removing fable from the answer removes the Fable row;
 *   5. the second Codex account is served its own list through ?account=;
 *   6. the probes sent no user message and no MCP / hook flags (stand-in logs);
 *   7. the look at 390 and 1440 px, console errors and failed requests recorded.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLAUDE_A = 'acct-aa11';
const CLAUDE_B = 'acct-bb22';
const CODEX_B = 'acct-cc33';

const app = await openApp({ suite: 'model-catalog' });
const { home, base, findings, shots, taken } = app;
const bin = join(home, '.local', 'bin');
const stubDir = join(home, 'stubs');
mkdirSync(stubDir, { recursive: true });
const claudeAnswer = join(stubDir, 'claude-answer.json');
const codexAnswer = join(stubDir, 'codex-answer.json');
const claudeLog = join(stubDir, 'claude.log');
const codexLog = join(stubDir, 'codex.log');

// ── The stand-ins ────────────────────────────────────────────────────────────────────────
const CLAUDE_STUB = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const acct = process.env.CLAUDE_CONFIG_DIR ? 'b' : 'a';
fs.appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ argv: args, acct }) + '\\n');
if (args.includes('--help')) { process.stdout.write('  --effort <level>  reasoning effort\\n'); process.exit(0); }
if (!args.includes('-p')) process.exit(0);
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    fs.appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ stdin: line }) + '\\n');
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') {
      const a = JSON.parse(fs.readFileSync(${JSON.stringify(claudeAnswer)}, 'utf-8'));
      if (a.mode === 'capacity') {
        process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'No capacity available' } }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {
          models: a.models[acct] || a.models.a, account: { email: 'someone@example.test', subscriptionType: 'Claude Max' }, claude_code_version: '9.9.9' } } }) + '\\n');
      }
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const CODEX_STUB = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const acct = (process.env.CODEX_HOME || '').includes(${JSON.stringify(CODEX_B)}) || args.join(' ').includes(${JSON.stringify(CODEX_B)}) ? 'b' : 'a';
fs.appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify({ argv: args, acct }) + '\\n');
if (!args.includes('app-server')) process.exit(0);
let buf = '';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    fs.appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify({ stdin: line }) + '\\n');
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex_cli_rs/0.99.0 (stub)' } });
    else if (msg.method === 'model/list') {
      const a = JSON.parse(fs.readFileSync(${JSON.stringify(codexAnswer)}, 'utf-8'));
      send({ jsonrpc: '2.0', id: msg.id, result: { data: a[acct] || a.a, nextCursor: null } });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

for (const [name, body] of [['claude', CLAUDE_STUB], ['codex', CODEX_STUB]]) {
  const p = join(bin, name);
  rmSync(p, { force: true });
  writeFileSync(p, body);
  chmodSync(p, 0o755);
}

// ── Made-up accounts (no credentials: Codex sign-in is the presence of a placeholder file) ──
const dc = join(home, '.dreamcontext');
mkdirSync(join(dc, 'claude-accounts', CLAUDE_B), { recursive: true });
writeFileSync(join(dc, 'claude-accounts.json'), JSON.stringify({ accounts: [
  { id: CLAUDE_A, email: 'a@example.test', configDir: null, preferred: true },
  { id: CLAUDE_B, email: 'b@example.test', configDir: join(dc, 'claude-accounts', CLAUDE_B) },
] }));
mkdirSync(join(home, '.codex'), { recursive: true });
mkdirSync(join(dc, 'codex-accounts', CODEX_B), { recursive: true });
writeFileSync(join(home, '.codex', 'auth.json'), '{"note":"verify placeholder"}');
writeFileSync(join(dc, 'codex-accounts', CODEX_B, 'auth.json'), '{"note":"verify placeholder"}');
writeFileSync(join(dc, 'codex-accounts.json'), JSON.stringify({ accounts: [
  { id: 'primary', email: 'codex-a@example.test', planType: 'plus', addedAt: 0 },
  { id: CODEX_B, email: 'codex-b@example.test', planType: 'pro', addedAt: 1 },
] }));

const row = (value, resolvedModel, displayName, efforts) => ({ value, resolvedModel, displayName, supportedEffortLevels: efforts });
const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];
const claudeRows = (withFable) => [
  row('default', 'claude-opus-5-6', 'Default (recommended)', ALL),
  row('opus', 'claude-opus-5-6', 'Opus 5.6', ALL),
  row('sonnet', 'claude-sonnet-5-5', 'Sonnet 5.5', ALL),
  row('haiku', 'claude-haiku-5-5', 'Haiku 5.5', ['low', 'medium', 'high']),
  ...(withFable ? [row('fable', 'claude-fable-5-2', 'Fable 5.2', ALL)] : []),
  row('claude-opus-4-6', 'claude-opus-4-6', 'Opus 4.6', ['low', 'medium', 'high', 'max']),
];
const writeClaude = (o) => writeFileSync(claudeAnswer, JSON.stringify(o));
const codexRow = (model, displayName, efforts, isDefault = false) => ({ id: model, model, displayName, hidden: false, isDefault, defaultReasoningEffort: 'medium', supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })) });
writeFileSync(codexAnswer, JSON.stringify({
  a: [codexRow('gpt-6-luna', 'GPT-6 Luna', ['low', 'medium', 'high'], true)],
  b: [codexRow('gpt-6-luna', 'GPT-6 Luna', ['low', 'medium', 'high'], true), codexRow('gpt-6-sol', 'GPT-6 Sol', ['low', 'medium', 'high', 'ultra'])],
}));

const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_|CODEX_)/.test(k))), HOME: home, PATH: `${bin}:${process.env.PATH}`, npm_config_cache: join(process.env.HOME ?? home, '.npm') };
const cli = (...args) => {
  const r = spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], { cwd: app.proj, env, encoding: 'utf-8', timeout: 120_000 });
  return { status: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
};
const check = (label, ok, detail = '') => {
  process.stdout.write(`  ${ok ? 'PASS' : 'FAIL'} ${label}${!ok && detail ? ` :: ${String(detail).slice(0, 300)}` : ''}\n`);
  if (!ok) findings.push(`${label}${detail ? `: ${String(detail).slice(0, 300)}` : ''}`);
};
const json = async (path) => (await fetch(`${base}/api${path}`)).json().catch(() => null);
const refresh = (tool) => {
  const r = cli('models', '--tool', tool, '--refresh', '--json');
  try { return JSON.parse(r.out); } catch { check(`models --tool ${tool} --refresh --json answers JSON`, false, r.err || r.out); return { accounts: [] }; }
};

try {
  // 1. Opus 5.6 from the tool, no rebuild.
  writeClaude({ mode: 'ok', models: { a: claudeRows(true), b: claudeRows(true) } });
  const c1 = refresh('claude');
  const a1 = c1.accounts.find((x) => x.account === CLAUDE_A);
  check('claude account A listed from the tool', a1?.source === 'tool' && !!a1?.asOf && Date.now() - Date.parse(a1.asOf) < 3_600_000, JSON.stringify(a1)?.slice(0, 300));
  check('claude account B listed too', c1.accounts.some((x) => x.account === CLAUDE_B && x.source === 'tool'), JSON.stringify(c1.accounts.map((x) => [x.account, x.source, x.lastError])));
  check("no 'default' row", !a1?.models?.some((m) => m.id === 'default'));
  check('no email stored in the catalog', !readFileSync(join(dc, 'model-catalog.json'), 'utf-8').includes('example.test'));
  const mc = await json(`/agent/model-config?account=${CLAUDE_A}`);
  const opus = mc?.models?.find((m) => m.id === 'opus');
  check("model-config names opus 'Opus 5.6'", opus?.label === 'Opus 5.6', JSON.stringify(mc?.models)?.slice(0, 300));
  check('model-config puts claude-opus-4-6 under Legacy', mc?.legacyModels?.some((m) => m.id === 'claude-opus-4-6'), JSON.stringify(mc?.legacyModels)?.slice(0, 200));
  // 2. Per-model efforts.
  const e46 = mc?.modelEfforts?.['claude-opus-4-6'];
  check('Opus 4.6 is served without xhigh', Array.isArray(e46) && !e46.includes('xhigh') && e46.includes('max'), JSON.stringify(mc?.modelEfforts));
  check('unknown account is refused with 400', (await fetch(`${base}/api/agent/model-config?account=nobody-here`)).status === 400);

  // 3. A capacity answer changes nothing but lastError.
  const before = JSON.parse(readFileSync(join(dc, 'model-catalog.json'), 'utf-8'));
  writeClaude({ mode: 'capacity' });
  refresh('claude');
  const after = JSON.parse(readFileSync(join(dc, 'model-catalog.json'), 'utf-8'));
  const strip = (e) => { const { lastError, lastErrorAt, ...rest } = e ?? {}; return JSON.stringify(rest); };
  const ea = after.claude?.[CLAUDE_A] ?? after.tools?.claude?.[CLAUDE_A] ?? after.entries?.claude?.[CLAUDE_A];
  const eb = before.claude?.[CLAUDE_A] ?? before.tools?.claude?.[CLAUDE_A] ?? before.entries?.claude?.[CLAUDE_A];
  check("'No capacity available' leaves the list as it was", !!ea && strip(ea) === strip(eb), `${strip(eb).slice(0, 150)} vs ${strip(ea).slice(0, 150)}`);
  check("the capacity answer is noted as lastError 'capacity'", ea?.lastError === 'capacity', JSON.stringify(ea?.lastError));

  // 4. Fable leaves when the tool stops listing it.
  writeClaude({ mode: 'ok', models: { a: claudeRows(false), b: claudeRows(true) } });
  refresh('claude');
  const mc2 = await json(`/agent/model-config?account=${CLAUDE_A}`);
  check('Fable row gone for account A', !mc2?.models?.some((m) => m.id === 'fable'), JSON.stringify(mc2?.models?.map((m) => m.id)));
  const mcB = await json(`/agent/model-config?account=${CLAUDE_B}`);
  check('account B still offers Fable', mcB?.models?.some((m) => m.id === 'fable'), JSON.stringify(mcB?.models?.map((m) => m.id)));

  // 5. Codex: each account its own list.
  const cx = refresh('codex');
  check('both Codex accounts listed from the tool', ['primary', CODEX_B].every((id) => cx.accounts.some((x) => x.account === id && x.source === 'tool')), JSON.stringify(cx.accounts.map((x) => [x.account, x.source, x.lastError])));
  const toolsB = await json(`/agent/tools?account=${CODEX_B}`);
  const codexB = (toolsB?.tools ?? toolsB ?? []).find?.((t) => t.id === 'codex' || t.tool === 'codex');
  const sol = codexB?.models?.find((m) => m.id === 'gpt-6-sol');
  check('second Codex account is served GPT-6 Sol with ultra', !!sol && (sol.efforts ?? []).includes('ultra'), JSON.stringify(codexB?.models)?.slice(0, 300));
  const toolsA = await json('/agent/tools');
  const codexA = (toolsA?.tools ?? toolsA ?? []).find?.((t) => t.id === 'codex' || t.tool === 'codex');
  check('the start Codex account is not served GPT-6 Sol', !!codexA && !codexA.models?.some((m) => m.id === 'gpt-6-sol'), JSON.stringify(codexA?.models)?.slice(0, 200));
  const cat = await json('/agent/model-catalog');
  check('model-catalog serves claude and codex entries', (cat?.tools?.claude?.length ?? 0) >= 2 && (cat?.tools?.codex?.length ?? 0) >= 2, JSON.stringify(cat)?.slice(0, 200));
  check('model-catalog carries no email', !JSON.stringify(cat).includes('example.test'));

  // 6. No turn, no MCP, no hooks: what the stand-ins saw.
  const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const cl = lines(claudeLog);
  const cStdin = cl.filter((l) => l.stdin).map((l) => JSON.parse(l.stdin));
  check('claude probes wrote only initialize requests', cStdin.length > 0 && cStdin.every((m) => m.type === 'control_request' && m.request?.subtype === 'initialize' && !m.request.hooks && !m.request.mcpServers && !m.request.systemPrompt), JSON.stringify(cStdin).slice(0, 300));
  const pArgv = cl.filter((l) => l.argv?.includes('-p')).map((l) => l.argv);
  check('claude probe argv: no session, local settings, strict MCP, no --mcp-config', pArgv.length > 0 && pArgv.every((a) => a.includes('--no-session-persistence') && a.includes('--strict-mcp-config') && a[a.indexOf('--setting-sources') + 1] === 'local' && !a.includes('--mcp-config')), JSON.stringify(pArgv[0]));
  const xStdin = lines(codexLog).filter((l) => l.stdin).map((l) => JSON.parse(l.stdin));
  check('codex probes sent only initialize / initialized / model/list', xStdin.length > 0 && xStdin.every((m) => ['initialize', 'initialized', 'model/list'].includes(m.method)), JSON.stringify(xStdin.map((m) => m.method)));
  const xArgv = lines(codexLog).filter((l) => l.argv?.includes('app-server')).map((l) => l.argv.join(' '));
  check('codex probe argv carries mcp_servers={}', xArgv.length > 0 && xArgv.every((a) => a.includes('mcp_servers={}')), xArgv[0]);
  check('no Claude transcript written', !existsSync(join(home, '.claude', 'projects')) || spawnSync('find', [join(home, '.claude', 'projects'), '-name', '*.jsonl'], { encoding: 'utf-8' }).stdout.trim() === '');

  // 7. The screens.
  const shot = async (page, name) => { await page.waitForTimeout(300); const f = join(shots, `${name}.png`); await page.screenshot({ path: f }); taken.push(f); };
  const dismiss = async (page) => {
    const got = page.getByRole('button', { name: 'Got it' });
    if (await got.isVisible().catch(() => false)) await got.click();
    for (let i = 0; i < 3; i += 1) { if (await page.locator('.announcements-modal-scrim').count()) await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
  };
  await app.look('/?vault=proj', async (page, w) => {
    await dismiss(page);
    const vis = (sel) => page.locator(`${sel}:visible`);
    if (!(await vis('.chat-cmp-input').count())) {
      const start = page.getByRole('button', { name: /Start chat/ }).first();
      if (await start.count()) await start.click().catch(() => {});
    }
    await vis('.chat-cmp-input').first().waitFor({ timeout: 20_000 }).catch(() => {});
    const trigger = vis('.chat-cmp-modeltrigger[title^="Model and reasoning effort"]').first();
    const chip = ((await trigger.innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
    check(`${w.name}: the composer chip reads Opus 5.6`, /Opus 5\.6/.test(chip), chip);
    await trigger.click().catch(() => {});
    await page.waitForTimeout(500);
    const menu = ((await vis('.chat-cmp-modelmenu').first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
    check(`${w.name}: the picker offers Opus 5.6`, /Opus 5\.6/.test(menu), menu.slice(0, 300));
    check(`${w.name}: the picker shows no Opus 5.5`, !/Opus 5\.5/.test(menu), menu.slice(0, 300));
    check(`${w.name}: the picker shows no Fable (account A dropped it)`, !/Fable/.test(menu), menu.slice(0, 300));
    await shot(page, `picker-${w.name}`);
    await page.keyboard.press('Escape');
    // Settings > Models > Claude Code, then Codex.
    const rail = page.getByTestId('ns-rail-settings');
    if (await rail.isVisible().catch(() => false)) await rail.click();
    else await page.goto(`${base}/?vault=proj&page=settings`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('settings-window').waitFor({ state: 'visible', timeout: 10_000 }).catch(() => findings.push(`${w.name}: settings window did not open`));
    await page.click('[data-sw-nav="models"]').catch(() => findings.push(`${w.name}: no Models page in Settings`));
    await page.waitForTimeout(400);
    await page.click('[data-sw-tab="claude"]').catch(() => {});
    const lineA = page.getByTestId(`account-models-claude-${CLAUDE_A}`);
    await lineA.waitFor({ timeout: 10_000 }).catch(() => {});
    await lineA.scrollIntoViewIfNeeded().catch(() => {});
    const textA = ((await lineA.innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
    check(`${w.name}: Settings line of Claude account A reads 'Opus 5.6 ... from Claude Code, HH:MM'`, /Opus 5\.6/.test(textA) && /from Claude Code, \d\d:\d\d/.test(textA), textA);
    await shot(page, `settings-claude-${w.name}`);
    await page.click('[data-sw-tab="codex"]').catch(() => {});
    const lineB = page.getByTestId(`account-models-codex-${CODEX_B}`);
    await lineB.waitFor({ timeout: 10_000 }).catch(() => {});
    await lineB.scrollIntoViewIfNeeded().catch(() => {});
    const textB = ((await lineB.innerText().catch(() => '')) || '').replace(/\s+/g, ' ');
    check(`${w.name}: Settings line of the second Codex account names GPT-6 Sol`, /GPT-6 Sol/.test(textB) && /from Codex/.test(textB), textB);
  }, { name: 'settings-codex' });
} catch (err) {
  findings.push(`script error: ${err instanceof Error ? err.stack?.split('\n').slice(0, 3).join(' ') : err}`);
}
// The Super's first-read answers 403 off the desktop shell in every scratch app (as in wb-sol-panel.mjs):
// drop that 403 and its paired console line, nothing else.
for (let i = findings.length - 1; i >= 0; i -= 1) {
  const f = findings[i];
  const firstRead = /403: \/api\/super\/first-read/.test(f);
  const paired = /console: Failed to load resource: the server responded with a status of 403/.test(f)
    && findings.some((g) => g.startsWith(f.split(' console:')[0]) && /\/api\/super\/first-read/.test(g));
  if (firstRead || paired) findings.splice(i, 1);
}
process.exit(await app.finish());
