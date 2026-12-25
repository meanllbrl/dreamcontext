#!/usr/bin/env node
/**
 * A Threads post's files open (threads-dosya-ac, 2026-12-15): an hourly status
 * post by ANOTHER project's Super, its PDF attachment and the path in its body.
 *
 *   npm run build && node scripts/verify/threads-dosya-ac.mjs --out <dir>
 *
 * The real server from dist on a scratch HOME, two invented projects: `orchard` (the window's) and
 * `harbor` (the poster, its PDF and a picture in ITS brain). Mac window at 1440 and the
 * phone (Mac mode, both projects exposed) at 390:
 *   the PDF card opens the PDF viewer, the body path is a chip and opens it too, the picture card
 *   opens the picture viewer; every file is read from harbor (`vault=harbor`). On the phone three
 *   times (threads-telefon-slack 12): from the agent's conversation, the post's channel and its thread.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, startServer, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-threads-dosya-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const ORCHARD = join(SCRATCH, 'orchard');
const HARBOR = join(SCRATCH, 'harbor');
const CLI = join(REPO, 'dist', 'index.js');
const KEY = 'verifyOwnerKey_threadsDosya_0123456789abcdefghij';
const TITLE = '14:00 status report';
const outArg = process.argv.indexOf('--out');
const OUT = resolve(outArg >= 0 ? process.argv[outArg + 1] : join(REPO, 'tmp', 'verify', 'threads-dosya-ac'));
const env = () => cleanEnv(HOME);
const dc = (cwd, ...a) => spawnSync(process.execPath, [CLI, ...a], { cwd, env: env(), encoding: 'utf-8' });

let failed = 0;
const check = (label, ok, detail = '') => { if (!ok) failed++; console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && detail ? `\n      ${String(detail).slice(0, 600)}` : ''}`); return ok; };
const shot = async (page, file) => { await page.screenshot({ path: join(OUT, file) }); console.log(`  shot ${join(OUT, file)}`); };

async function fixtures(browser) {
  const p = await browser.newPage();
  await p.setContent(`<html><body style="font-family:-apple-system,Helvetica;padding:48px;color:#1a1a2e">
    <h1 style="color:#5b3fd6">14:00 status report</h1><p style="font-size:18px"><b>Verdict:</b> today is below the line. Score 1.1 against a bar of 1.3.</p>
    <table style="border-collapse:collapse;font-size:16px;margin-top:24px">${['Group A|1.2', 'Group B|1.0', 'Group C|1.4'].map((r) => `<tr>${r.split('|').map((c) => `<td style="border:1px solid #ccc;padding:8px 16px">${c}</td>`).join('')}</tr>`).join('')}</table></body></html>`);
  await p.pdf({ path: join(SCRATCH, 'report.pdf'), format: 'A4' });
  await p.setViewportSize({ width: 800, height: 450 });
  await p.setContent(`<html><body style="margin:0;background:#fff;font-family:Helvetica"><div style="padding:24px"><h2 style="margin:0 0 16px">Hourly score</h2><div style="display:flex;align-items:flex-end;gap:12px;height:300px">${[0.8, 0.9, 0.84, 1.2, 1.42, 1.38, 1.1, 1.3].map((v) => `<div style="width:60px;height:${v * 190}px;background:${v < 1.3 ? '#e5484d' : '#5b3fd6'};border-radius:6px 6px 0 0"></div>`).join('')}</div></div></body></html>`);
  await p.screenshot({ path: join(SCRATCH, 'chart.png') });
  await p.close();
}

/** A post's drawn files: the picture group's cells and the chips (the phone draws a PDF as a cell too). */
const files = (root) => root.locator('.pg-present-preview-cell, [data-testid="answer-file"]');
const fileOf = (root, name) => root.locator(`.pg-present-preview-cell:has(img[src*="${name}"]), [data-testid="answer-file"]:has-text("${name}")`).first();

async function openThread(page, tag) {
  if (tag === 'phone-channel' || tag === 'phone-thread') { // from the home: the post's channel, then its thread
    await page.locator('[data-testid="pg-tab-threads"]:visible').click();
    await page.locator('[data-testid="threads-channel-status"]:visible').click();
    const post = page.locator('[data-testid="threads-place"] [data-testid="threads-post"]').filter({ hasText: TITLE }).first();
    await until(page, async () => (await files(post).count()) >= 2, 10000);
    if (tag === 'phone-channel') return post;
    await post.locator('[data-testid="threads-post-title"]').click();
    const thread = page.locator('[data-testid="threads-thread-panel"]');
    await until(page, async () => (await files(thread).count()) >= 2, 10000);
    return thread;
  }
  if (tag === 'phone') { // the phone's Threads home; an agent's row opens its conversation
    await page.locator('[data-testid^="threads-dm-"]:visible').first().click();
    const post = page.locator('[data-testid="threads-chat-post"]').filter({ hasText: TITLE }).first();
    await until(page, async () => (await files(post).count()) >= 2, 10000);
    return post;
  }
  const card = page.locator('[data-testid="threads-post"]').filter({ hasText: TITLE }).first();
  await until(page, async () => (await card.count()) === 1, 20000);
  await card.locator('[data-testid="threads-post-title"]').click();
  const panel = page.locator('[data-testid="threads-thread-panel"]');
  await until(page, async () => (await files(panel).count()) >= 2, 10000);
  return panel;
}

async function walk(page, tag) {
  const panel = await openThread(page, tag);
  check(`${tag}: the thread shows the post with its two files`, (await files(panel).count()) === 2);
  const reads = [];
  page.on('request', (r) => { if (/\/api\/(graph\/content|agent\/file)/.test(r.url())) reads.push(r.url()); });
  await page.waitForTimeout(900);
  await shot(page, `result-${tag}-1-thread.png`);
  // The PDF card.
  await fileOf(panel, 'status-1400.pdf').click();
  const pdf = page.locator('.pdf-viewer .pdf-page[data-drawn]');
  check(`${tag}: the PDF card opens the PDF viewer`, await until(page, async () => (await pdf.count()) > 0, 10000), await page.locator('body').innerText().then((s) => s.slice(0, 300)));
  check(`${tag}: …reading the file from harbor`, reads.some((u) => u.includes('vault=harbor') && u.includes('status-1400.pdf')), reads.join('\n'));
  await page.waitForTimeout(2500);
  await shot(page, `result-${tag}-2-pdf-card.png`);
  await page.keyboard.press('Escape');
  await page.locator('[aria-label="Close"]:visible').first().click().catch(() => {});
  await until(page, async () => (await pdf.count()) === 0, 5000);
  // The path in the body.
  const chip = panel.locator('code.chat-md-path').filter({ hasText: 'status-1400.pdf' }).first();
  check(`${tag}: the path in the body is a file chip`, (await chip.count()) === 1);
  await chip.click();
  check(`${tag}: the body chip opens the same PDF viewer`, await until(page, async () => (await pdf.count()) > 0, 10000));
  await page.keyboard.press('Escape');
  await page.locator('[aria-label="Close"]:visible').first().click().catch(() => {});
  await until(page, async () => (await pdf.count()) === 0, 5000);
  // The picture card.
  await fileOf(panel, 'hourly-chart.png').click();
  const img = page.locator('img[src*="hourly-chart.png"]:not(.pg-present-preview img)');
  check(`${tag}: the picture card opens the picture viewer`, await until(page, async () => (await img.count()) > 0 && await img.first().evaluate((el) => el.naturalWidth > 0), 10000));
  await page.waitForTimeout(600);
  await shot(page, `result-${tag}-3-picture.png`);
  await page.keyboard.press('Escape');
  await page.locator('[aria-label="Close"]:visible').first().click().catch(() => {});
  await until(page, async () => (await img.count()) === 0, 5000);
}

async function main() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(ORCHARD, '_dream_context', 'state'), join(HARBOR, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({ enabled: true, chatView: true, screenMigrated: true, superAgent: true, lightMode: 'off' }, null, 2)}\n`);
  for (const p of [ORCHARD, HARBOR]) spawnSync('git', ['-C', p, 'init', '-q']);
  for (const [n, p] of [['orchard', ORCHARD], ['harbor', HARBOR]]) {
    const r = dc(p, 'vaults', 'add', n, p);
    if (r.status !== 0) throw new Error(`vaults add ${n}: ${r.stderr || r.stdout}`);
  }
  const pw = await import('playwright');
  const browser = await pw.chromium.launch({ channel: 'chromium' });
  let srv = null;
  try {
    await fixtures(browser);
    const seeded = JSON.parse(execFileSync('npx', ['--yes', 'tsx', join(REPO, 'scripts', 'verify', 'threads-dosya-ac-seed.ts'), HARBOR, join(SCRATCH, 'report.pdf'), join(SCRATCH, 'chart.png')], { env: env(), cwd: REPO, encoding: 'utf-8' }).trim().split('\n').pop());
    console.log(`  seeded ${seeded.ref}`);
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: ORCHARD, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY, extraEnv: { DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log') } });
    const base = `http://127.0.0.1:${port}`;

    console.log('\n── Mac window, 1440');
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await ctx.addInitScript(desktopShell(KEY));
    await markAnnouncementsSeen(ctx, base);
    const page = await ctx.newPage();
    const w = watchPage(page, 'mac');
    await page.goto(`${base}/?vault=orchard`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await applyTheme(page, 'light');
    const row = page.locator('[data-testid="drawer-threads"]:visible').first();
    if (!(await row.count())) await page.locator('[data-testid="ns-drawer-toggle"]:visible').first().click().catch(() => {});
    await until(page, async () => (await row.count()) > 0, 8000);
    await row.click();
    await until(page, async () => (await page.locator('[data-testid="threads-window"]:visible').count()) > 0, 15000);
    await walk(page, 'mac');

    console.log('\n── Phone, 390');
    const own = (m, p, b) => page.evaluate(async ([m, p, b, k]) => { const r = await fetch(`/api${p}`, { method: m, headers: { 'X-Dreamcontext-Owner-Key': k, 'X-Dreamcontext-Vault': 'orchard', 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch { /* */ } return { status: r.status, json: j }; }, [m, p, b ?? null, KEY]);
    await own('POST', '/handsfree/mac/setup', {});
    await own('POST', '/handsfree/mac/start', { vaults: ['orchard', 'harbor'] });
    const qr = (await own('POST', '/handsfree/mac/qr')).json?.url;
    check('phone: the Mac listener gave a sign-in link', typeof qr === 'string', String(qr));
    const pctx = await browser.newContext({ ...pw.devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    await markAnnouncementsSeen(pctx, base);
    const phone = await pctx.newPage();
    const pwch = watchPage(phone, 'phone');
    // The phone listener has no /favicon.ico (the browser asks for it on its own): not this walk's.
    let favicon = 0;
    phone.on('console', (m) => { if (m.type() === 'error' && /\/favicon\.ico$/.test(m.location()?.url ?? '')) favicon++; });
    await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await until(phone, async () => phone.url().includes('vault='), 25000);
    await applyTheme(phone, 'light');
    const entry = phone.locator('[data-testid="pg-tab-threads"]:visible, [data-testid="pg-threads"]:visible').first();
    check('phone: the Threads entry shows', await until(phone, async () => entry.isVisible().catch(() => false), 25000));
    await entry.click();
    check('phone: the home has harbor\'s row', await until(phone, async () => (await phone.locator('[data-testid^="threads-dm-"]').filter({ hasText: 'harbor' }).count()) > 0, 15000));
    await shot(phone, 'result-phone-0-feed.png');
    await walk(phone, 'phone');
    await walk(phone, 'phone-channel');
    await walk(phone, 'phone-thread');

    for (const [x, name, known] of [[w, 'mac', 0], [pwch, 'phone', favicon]]) {
      check(`${name}: no console errors (beside ${known} favicon 404)`, x.errors.length - known === 0, x.errors.join('\n'));
      check(`${name}: no failed requests`, x.failed.length === 0, x.failed.join('\n'));
    }
  } finally {
    await browser.close().catch(() => {});
    if (srv && srv.exitCode === null) { const gone = new Promise((r) => srv.once('exit', r)); srv.kill(); await gone; }
    if (!process.env.KEEP_SCRATCH) rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(failed ? `\nFAIL (${failed})` : '\nPASS');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
