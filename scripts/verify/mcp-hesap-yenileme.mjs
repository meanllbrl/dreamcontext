#!/usr/bin/env node
/**
 * /verify for the MCP sign-in that reaches every Claude account (super/mcp-hesap-yeniden-baglan).
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/mcp-hesap-yenileme.mjs
 *
 * The owner's field case, on a scratch HOME (lib/app.mjs), at 1440 and 390 px:
 *   two accounts: `me` (the project's sessions run on it) holds an OLD sign-in for the server that
 *   the server already revoked, with an expiry 150 hours ahead; `otto` holds none.
 *   §1  Settings → Tools (MCP) checks every account: `me` reads "needs sign-in" from a live probe
 *       with its own token, not "connected" from its far expiry.
 *   §2  Connect on `otto` (as the owner did): the stand-in CLI signs in on otto; the note says the
 *       sign-in was written to me as well; both cells read connected; `me`'s credentials file now
 *       carries the new token (only its mcpOAuth entry changed: the rest of the blob is the same).
 *   §3  no token value in anything the app wrote besides the credential files; no console error.
 *
 * Nothing touches the keychain items of this Mac: every account has its own scratch config dir,
 * whose keychain service has no item, so the store falls back to the account's own
 * `.credentials.json` (mcp-signin-store.ts machineStore). The server is a loopback stand-in that
 * accepts only the newest token; the `claude` on the server's PATH is a scripted stand-in.
 */
import { createServer } from 'node:http';
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';

// DC_MCP_ACCOUNTS=3|4 adds scratch accounts for the layout check only (§0); the sign-in steps
// (§1-§3) run with the two field accounts.
const EXTRA = Math.max(0, Math.min(2, Number(process.env.DC_MCP_ACCOUNTS ?? 2) - 2));
const FIT_DIR = process.env.DC_MCP_SHOTS ?? '';

const NAME = 'verify-ph';
const KEY = `${NAME}|0a1b2c3d4e5f6a7b`;
const OLD_TOKEN = `old-tok-${process.pid}-revoked`;
const FIXTURES = join(tmpdir(), `dc-verify-mcp-hesap-fixtures-${process.pid}`);
const VALID = join(FIXTURES, 'valid-token');
mkdirSync(FIXTURES, { recursive: true });
// The server already moved on: no token anyone holds is valid until a sign-in runs.
writeFileSync(VALID, `nobody-${process.pid}`);

// ── The MCP server: accepts the newest token only (a new sign-in revokes the old one) ──
const mcp = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const auth = String(req.headers.authorization ?? '');
    if (auth !== `Bearer ${readFileSync(VALID, 'utf-8').trim()}`) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"invalid_token"}'); return; }
    let msg = {}; try { msg = JSON.parse(body); } catch { /* empty */ }
    if (msg.id === undefined) { res.writeHead(202); res.end(); return; }
    const result = msg.method === 'initialize'
      ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'verify-ph', version: '1' } }
      : msg.method === 'tools/list' ? { tools: [{ name: 'projects-get', inputSchema: { type: 'object' } }, { name: 'insights-list', inputSchema: { type: 'object' } }] }
        : {};
    res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'verify-session' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
  });
});
await new Promise((r) => mcp.listen(0, '127.0.0.1', r));
const SERVER_URL = `http://127.0.0.1:${mcp.address().port}/mcp`;

// ── The stand-in `claude`: mcp_status from its own account's credentials file; a sign-in
//    writes a fresh token there (and the server now accepts only that one) ──
const FAKE = join(FIXTURES, 'claude');
writeFileSync(FAKE, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
if (!process.argv.includes('stream-json')) process.exit(0);
const dir = process.env.CLAUDE_CONFIG_DIR;
const file = dir ? path.join(dir, '.credentials.json') : null;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const blob = () => { try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return null; } };
const signedIn = () => { const b = blob(); return !!(b && b.mcpOAuth && Object.keys(b.mcpOAuth).some((k) => k.startsWith(${JSON.stringify(`${NAME}|`)}))); };
const row = () => ({ name: ${JSON.stringify(NAME)}, status: signedIn() ? 'connected' : 'needs-auth', scope: 'dynamic', transport: 'http', config: { type: 'http', url: ${JSON.stringify(SERVER_URL)} }, tools: signedIn() ? [{ name: 'projects-get' }] : [] });
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'control_request') continue;
    const ok = (response) => out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response } });
    const sub = o.request && o.request.subtype;
    if (sub === 'mcp_status') ok({ mcpServers: [row()] });
    else if (sub === 'mcp_authenticate') {
      ok({ authUrl: 'https://auth.verify.invalid/authorize?state=verify' });
      // The owner finishes the browser step two seconds later.
      setTimeout(() => {
        if (!file) return;
        const token = 'new-tok-' + process.pid + '-' + Date.now();
        const b = blob() || { claudeAiOauth: { accessToken: 'acct-scratch', refreshToken: 'acct-scratch-r', expiresAt: 0 } };
        b.mcpOAuth = b.mcpOAuth || {};
        b.mcpOAuth[${JSON.stringify(KEY)}] = { serverName: ${JSON.stringify(NAME)}, serverUrl: ${JSON.stringify(SERVER_URL)}, accessToken: token, refreshToken: token + '-r', expiresAt: Date.now() + 3600e3, scope: 'read' };
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify(b), { mode: 0o600 });
        fs.writeFileSync(${JSON.stringify(VALID)}, token);
      }, 2000);
    } else ok({});
  }
});
process.stdin.on('end', () => process.exit(0));
`);
chmodSync(FAKE, 0o755);

const app = await openApp({ suite: 'mcp-hesap-yenileme', claude: FAKE, target: '/?vault=proj&page=settings' });
const { home, shots, findings } = app;
const acctDir = (id) => join(home, '.dreamcontext', 'claude-accounts', id);
const check = (label, cond, detail = '') => { console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail ? ` — ${detail}` : ''}`); if (!cond) findings.push(`${label}${detail ? `: ${detail}` : ''}`); };

// ── Scratch accounts, the server in this computer's store ──
const OTHER_BLOB = `{"claudeAiOauth":{"accessToken":"acct-scratch-me","refreshToken":"acct-scratch-me-r","expiresAt":1,"scopes":["user:inference"]},"mcpOAuth":{${JSON.stringify(KEY)}:${JSON.stringify({ serverName: NAME, serverUrl: SERVER_URL, accessToken: OLD_TOKEN, refreshToken: `${OLD_TOKEN}-r`, expiresAt: Date.now() + 150 * 3600e3, scope: 'read' })}},"organizationUuid":"org-scratch"}`;
function seed() {
  const ids = ['me', 'otto', 'mia', 'kai'].slice(0, 2 + EXTRA);
  for (const id of ids) mkdirSync(acctDir(id), { recursive: true, mode: 0o700 });
  writeFileSync(join(acctDir('me'), '.credentials.json'), OTHER_BLOB, { mode: 0o600 });
  writeFileSync(join(home, '.dreamcontext', 'claude-accounts.json'), JSON.stringify({
    autoSwitch: false,
    accounts: [
      { id: 'me', email: 'me@personal.test', configDir: acctDir('me'), preferred: true },
      { id: 'otto', email: 'otto@studio.test', configDir: acctDir('otto') },
      ...ids.slice(2).map((id) => ({ id, email: `${id}@team.test`, configDir: acctDir(id) })),
    ],
  }));
  writeFileSync(join(home, '.dreamcontext', 'mcp.json'), JSON.stringify({ version: 1, mcpServers: { [NAME]: { type: 'http', url: SERVER_URL } }, ledger: {} }), { mode: 0o600 });
  chmodSync(join(home, '.dreamcontext', 'mcp.json'), 0o600);
}

const W = (page, ms = 300) => page.waitForTimeout(ms);
async function openMcp(page) {
  await page.getByTestId('settings-window').waitFor({ state: 'visible', timeout: 15_000 });
  await page.click('[data-sw-nav="mcp"]');
  await page.locator('.mcpm-dot[aria-label^="otto@studio.test:"]').first().waitFor({ state: 'visible', timeout: 15_000 });
}
/** §0 The table fits its card: no sideways scroll, every button inside the card, nothing shifts. */
async function fits(page, w) {
  await page.locator('.mcpm-row button', { hasText: /^Connect/ }).first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {});
  const r = await page.evaluate(() => {
    const box = document.querySelector('.mcpm-scroll'); const b = box.getBoundingClientRect();
    const out = [...box.querySelectorAll('button, .mcpm-dot, .mcpm-chip')].filter((e) => e.offsetParent).filter((e) => { const x = e.getBoundingClientRect(); return x.right > b.right + 0.5 || x.left < b.left - 0.5; }).length;
    return { over: box.scrollWidth - box.clientWidth, out };
  });
  check(`${w.name} §0 the table fits the card (no sideways scroll, ${r.out} controls outside)`, r.over <= 1 && r.out === 0, `scrollWidth over by ${r.over}`);
  if (FIT_DIR) { mkdirSync(FIT_DIR, { recursive: true }); await page.locator('.mcpm-scroll').first().screenshot({ path: join(FIT_DIR, `${process.env.DC_MCP_TAG ?? 'run'}-${2 + EXTRA}acc-${w.width}.png`) }); }
}
/** Scroll the table sideways so the first account column sits just right of the sticky Server column. */
const showAccounts = (page) => page.locator('.mcpm-dot[aria-label^="me@personal.test:"]').first().evaluate((el) => {
  const td = el.closest('td'); const row = el.closest('tr');
  let box = td?.parentElement; while (box && !(box.scrollWidth > box.clientWidth + 1 && getComputedStyle(box).overflowX !== 'visible')) box = box.parentElement;
  const first = row?.querySelector('th, td');
  if (box && td && first) box.scrollLeft += td.getBoundingClientRect().left - first.getBoundingClientRect().right - 4;
}).catch(() => {});
const cell = (page, label) => page.locator(`.mcpm-dot[aria-label^="${label}:"]`).first();
const statusOf = (page, label) => cell(page, label).getAttribute('data-status').catch(() => null);
async function until(fn, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 300)); }
  return false;
}

function reset() {
  seed();
  writeFileSync(VALID, `nobody-${process.pid}`);
  writeFileSync(join(home, '.dreamcontext', 'mcp-status.json'), '{}', { mode: 0o600 });
}

try {
  reset();
  await app.look('/?vault=proj&page=settings', async (page, w) => {
    console.log(`\n${w.name} (${w.width} px)`);
    await openMcp(page);
    await fits(page, w);
    if (EXTRA) { reset(); return; }
    // §1 Every account checked on open: `me`'s far expiry is not "connected".
    const checked = await until(async () => (await statusOf(page, 'me@personal.test')) === 'needs-auth' && (await statusOf(page, 'otto@studio.test')) === 'needs-auth');
    check(`${w.name} §1 me reads needs sign-in from the live probe (expiry 150 h ahead)`, checked, `me=${await statusOf(page, 'me@personal.test')} otto=${await statusOf(page, 'otto@studio.test')}`);
    await showAccounts(page);
    await W(page, 300);
    const first = join(shots, `live-status-${w.name}.png`);
    await page.screenshot({ path: first });
    app.taken.push(first);

    // §2 Connect on otto, as the owner did.
    const connect = page.locator('tr', { hasText: NAME }).locator('button', { hasText: /^Connect/ }).first();
    await connect.scrollIntoViewIfNeeded();
    await connect.click();
    const onOtto = page.getByRole('menuitem', { name: 'Connect on otto@studio.test' });
    if (await onOtto.isVisible().catch(() => false)) await onOtto.click();
    const noted = await until(async () => /written to|wrote/i.test(await page.locator('.mcpm-note, [role="status"]').allInnerTexts().then((t) => t.join(' '))) , 40_000);
    const note = (await page.locator('.mcpm-note, [role="status"]').allInnerTexts().catch(() => [])).join(' | ');
    check(`${w.name} §2 the note names the accounts written`, noted && /me@personal\.test/.test(note), note.slice(0, 300));
    const both = await until(async () => (await statusOf(page, 'me@personal.test')) === 'connected' && (await statusOf(page, 'otto@studio.test')) === 'connected', 20_000);
    check(`${w.name} §2 both accounts read connected`, both, `me=${await statusOf(page, 'me@personal.test')} otto=${await statusOf(page, 'otto@studio.test')}`);
    const valid = readFileSync(VALID, 'utf-8').trim();
    const meBlob = readFileSync(join(acctDir('me'), '.credentials.json'), 'utf-8');
    check(`${w.name} §2 me's credentials carry the new sign-in`, meBlob.includes(valid) && !meBlob.includes(OLD_TOKEN));
    check(`${w.name} §2 the rest of me's blob is byte-for-byte the same`, meBlob.startsWith(OTHER_BLOB.slice(0, OTHER_BLOB.indexOf('"mcpOAuth"'))) && meBlob.endsWith(',"organizationUuid":"org-scratch"}'));
    // The proof shot: the note and both account cells (the table scrolls sideways on a phone).
    await showAccounts(page);
    await page.locator('.mcpm-note').first().scrollIntoViewIfNeeded().catch(() => {});
    await W(page, 300);

    // §3 No token value anywhere the app wrote, besides the two credential files.
    const leaks = [];
    const walk = (d) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        let s; try { s = statSync(p); } catch { continue; }
        if (s.isDirectory()) { if (n !== 'node_modules' && n !== '.npm') walk(p); continue; }
        if (n === '.credentials.json' || s.size > 5_000_000) continue;
        const t = readFileSync(p, 'utf-8');
        if (t.includes(valid) || t.includes(OLD_TOKEN)) leaks.push(p.slice(home.length));
      }
    };
    walk(home);
    check(`${w.name} §3 no token value outside the credential files`, leaks.length === 0, leaks.join(', '));
    reset(); // the next width starts from the field case again
  }, { name: 'after-reconnect', init: () => 'window.open = () => null;' });
} catch (err) {
  findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
} finally {
  mcp.close();
}
process.exit(await app.finish());
