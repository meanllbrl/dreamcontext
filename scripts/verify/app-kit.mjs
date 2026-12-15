#!/usr/bin/env node
/**
 * app-kiti, criterion 9 (what the owner sees): an App made by `apps new` runs on the page kit,
 * through the REAL gateway (`/__dc/kit.js`, `/__dc/kit.css`), in Chromium at 390 and 1440 px, in
 * light and dark. Needs a build: `dreamcontext builder heavy -- npm run build` first.
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/app-kit.mjs
 *
 * The scratch App's backend is the template plus a test switch the template never ships: a
 * `fixture.json` in its data folder says `slow`, `empty`, `fail` or `ok`, and `ok` seeds 120 rows.
 * Per width and theme it shows: loading, empty, an error whose "Tekrar dene" recovers, 120 rows
 * where "Daha fazla" loads page two, an add that shows at once, and a reload a day later with the backend
 * refusing that keeps the stored numbers with a stamp naming the day and a "Tekrar dene" that recovers.
 * The fixture's own 500s are expected and left out of the findings; any other console error,
 * failed request or sideways overflow is one. Fixtures are fictional.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const app = await openApp({ suite: 'app-kit', build: true, desktop: true });
const hostEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k)));
const cli = (...args) => {
  const r = spawnSync(process.execPath, [join(REPO, 'dist', 'index.js'), ...args], { cwd: app.proj, env: { ...hostEnv, HOME: app.home }, encoding: 'utf-8' });
  if (r.status !== 0) app.findings.push(`dreamcontext ${args.join(' ')} failed: ${(r.stdout + r.stderr).slice(-300)}`);
  return r.stdout;
};

async function windowUrl() {
  const file = JSON.parse(readFileSync(join(app.home, '.dreamcontext', 'desktop-server.json'), 'utf-8'));
  const r = await fetch(`${app.base}/api/apps/launch-window`, {
    method: 'POST',
    headers: { authorization: `Bearer ${file.launchToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ projectRoot: realpathSync(app.proj), slug: 'demo' }),
  });
  if (!r.ok) throw new Error(`launch-window ${r.status}: ${await r.text()}`);
  return (await r.json()).url;
}

/** The test switch: the template's routes, answering what fixture.json says. */
const FIXTURE_ROUTES = `
// ─── KIT_FIXTURE: the verify script's test switch, never in the template ──────────
const FIX = join(DATA, 'fixture.json');
async function fixture() { try { return JSON.parse(await readFile(FIX, 'utf-8')).state; } catch { return 'ok'; } }
const SEED = Array.from({ length: 120 }, (_, i) => ({ id: 'seed-' + i, text: 'Örnek kayıt ' + (i + 1), at: new Date(Date.now() - (i + 1) * 3600e3).toISOString() }));
async function fixtureRows(state) { return state === 'empty' ? [] : [...(await readItems()), ...SEED]; }
async function fixtureGate(res) {
  const state = await fixture();
  if (state === 'slow') await new Promise((r) => setTimeout(r, 4000));
  if (state === 'fail') { json(res, 500, { error: 'fixture_down', message: 'Sunucu şu an cevap vermiyor.' }); return null; }
  return state;
}
`;
const ITEMS_ROUTE = "  'GET /api/items': async (req, res, url) => json(res, 200, dc.page(await readItems(), url)),";
const ITEMS_FIXTURE = "  'GET /api/items': async (req, res, url) => { const s = await fixtureGate(res); if (s !== null) json(res, 200, dc.page(await fixtureRows(s), url)); },";
const SUMMARY_START = "  'GET /api/summary': async (_req, res) => {";
const SUMMARY_FIXTURE = "  'GET /api/summary': async (_req, res) => { const s = await fixtureGate(res); if (s !== null) json(res, 200, { items: (await fixtureRows(s)).length, tasks: 3 }); },\n  'GET /api/summary-template': async (_req, res) => {";

// A 500 is expected only from a GET the fixture failed on purpose, and only while it was failing.
const EXPECTED = /\b500: \/api\/(?:items|summary)\b|status of 500/;
const failing = []; // [from, to) ranges of app.findings indexes written while the fixture failed
const failFrom = () => failing.push([app.findings.length, Infinity]);
const failTo = () => { const last = failing[failing.length - 1]; if (last && last[1] === Infinity) last[1] = app.findings.length; };
const THEMES = ['light', 'dark'];

try {
  cli('apps', 'new', 'demo', '--name', 'Kit Demo');
  const root = join(`${app.proj}-apps`, 'demo');
  const dataDir = join(app.proj, '_dream_context', 'apps', 'demo');
  mkdirSync(dataDir, { recursive: true });
  const setState = (state) => writeFileSync(join(dataDir, 'fixture.json'), JSON.stringify({ state }));

  // The template exactly as written, plus the switch.
  let server = readFileSync(join(root, 'server.mjs'), 'utf-8');
  for (const needle of [ITEMS_ROUTE, SUMMARY_START, 'const routes = {']) if (!server.includes(needle)) throw new Error(`the template's server.mjs changed: "${needle}" is gone`);
  server = server.replace(ITEMS_ROUTE, ITEMS_FIXTURE).replace(SUMMARY_START, SUMMARY_FIXTURE).replace('const routes = {', `${FIXTURE_ROUTES}\nconst routes = {`);
  writeFileSync(join(root, 'server.mjs'), server);
  // A Turkish page: the kit's words and formatters follow <html lang>.
  const page = join(root, 'public', 'index.html');
  writeFileSync(page, readFileSync(page, 'utf-8').replace('<html lang="en">', '<html lang="tr">'));
  // The template page itself is checked as written: one stylesheet, the kit's.
  const kitAdvice = cli('apps', 'validate', 'demo');
  for (const code of ['kit_unused', 'theme_ignored', 'page_lang']) if (kitAdvice.includes(code)) app.findings.push(`apps validate on a new App warns ${code}`);

  for (const theme of THEMES) {
    await app.look('/?vault=proj', async (p, w) => {
      // The launch URL carries a one-open token: ask for a fresh one per width.
      const url = await windowUrl();
      const where = `${theme}@${w.name}`;
      // Every width and theme starts from the same 120 seed rows: the last run's add is dropped.
      writeFileSync(join(dataDir, 'items.json'), '[]');
      const shot = async (state) => { const f = join(app.shots, `kit-${state}-${theme}-${w.name}.png`); await p.screenshot({ path: f }); app.taken.push(f); };
      const see = async (text, state) => {
        const ok = await p.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
        if (!ok) app.findings.push(`${where} ${state}: "${text}" is not drawn`);
        return ok;
      };
      const themed = () => p.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      await p.emulateMedia({ colorScheme: theme });

      // Loading: the backend takes 4 s.
      setState('slow');
      await p.goto(url, { waitUntil: 'domcontentloaded' });
      await themed();
      await see('Yükleniyor', 'loading');
      await shot('loading');
      // Let the slow read land: a reload while it is pending aborts it (browser, not a finding).
      await see('Örnek kayıt 1', 'loading-landed');
      await p.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});

      // Empty.
      setState('empty');
      await p.evaluate(() => localStorage.clear());
      await p.reload({ waitUntil: 'domcontentloaded' });
      await themed();
      await see('No items yet', 'empty');
      await shot('empty');

      // Error with no data, and its Tekrar dene recovering.
      failFrom();
      setState('fail');
      await p.evaluate(() => localStorage.clear());
      await p.reload({ waitUntil: 'domcontentloaded' });
      await themed();
      await see('Sunucu şu an cevap vermiyor', 'error');
      await shot('error');
      setState('ok');
      await p.locator('#items .kit-button').first().click();
      await see('Örnek kayıt 1', 'error-recovered');
      await p.locator('#summary .kit-button').first().click().catch(() => {});
      await see('120 items', 'summary-recovered');
      failTo();

      // Data: 50 rows, "Daha fazla · 70 kaldı", then page two.
      await see('Daha fazla · 70 kaldı', 'data');
      const before = await p.locator('#items .kit-row').count();
      if (before !== 50) app.findings.push(`${where} data: ${before} rows on page one, not 50`);
      await shot('data');
      await p.getByText('Daha fazla', { exact: false }).first().click();
      await see('Daha fazla · 20 kaldı', 'more');
      const after = await p.locator('#items .kit-row').count();
      if (after !== 100) app.findings.push(`${where} more: ${after} rows after Daha fazla, not 100`);

      // An add shows at once, then stays after the server answers.
      await p.fill('#text', `Yeni kayıt ${theme} ${w.name}`);
      await p.click('#add button');
      await see(`Yeni kayıt ${theme} ${w.name}`, 'add');
      await p.waitForTimeout(800);
      const dupes = await p.getByText(`Yeni kayıt ${theme} ${w.name}`, { exact: true }).count();
      if (dupes !== 1) app.findings.push(`${where} add: the new row shows ${dupes}x`);
      await shot('more-and-add');

      // A later open with the backend refusing: the stored numbers, the stamp, Tekrar dene.
      await p.evaluate(() => {
        for (let i = 0; i < localStorage.length; i += 1) {
          const k = localStorage.key(i);
          if (!k || !k.startsWith('kit:')) continue;
          const e = JSON.parse(localStorage.getItem(k));
          e.at -= 24 * 3600_000; // yesterday: the stamp must carry the day, not only the time
          localStorage.setItem(k, JSON.stringify(e));
        }
      });
      failFrom();
      setState('fail');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await themed();
      await see('verisi · alınamadı', 'stale');
      const dayStamp = await p.locator('.kit-stamp', { hasText: /dün .* verisi/ }).count();
      if (!dayStamp) app.findings.push(`${where} stale: the stamp does not name the day (dün ... verisi)`);
      await see('Örnek kayıt 1', 'stale-data');
      await shot('stale');
      setState('ok');
      await p.locator('#summary .kit-link').first().click();
      await p.waitForTimeout(1500);
      const stampLeft = await p.locator('#summary .kit-stamp').count();
      failTo();
      if (stampLeft) app.findings.push(`${where} stale: Tekrar dene did not recover the summary`);
    }, { name: `kit-final-${theme}` });
  }
} catch (e) {
  app.findings.push(`run: ${e instanceof Error ? e.stack?.split('\n').slice(0, 3).join(' | ') : e}`);
}

// The fixture's deliberate 500s are the point of the error and stale states, not findings.
const kept = app.findings.filter((f, i) => !(EXPECTED.test(f) && failing.some(([a, b]) => i >= a && i < b)));
app.findings.length = 0;
app.findings.push(...kept);
process.exit(await app.finish());
