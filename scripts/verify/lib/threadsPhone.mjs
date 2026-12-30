/**
 * The threads-phone harness (scripts/verify/harness/threads-phone) served by Vite, with a browser
 * and the checks' bookkeeping: one place for the scripts that walk the phone's Threads tab.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'threads-phone');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openThreadsPhone(out) {
  const fromDash = (p) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
  const { createServer } = await fromDash('vite/dist/node/index.js');
  const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;
  mkdirSync(out, { recursive: true });
  const mod = (find, ...to) => ({ find, replacement: join(DASH, 'node_modules', ...to) });
  const server = await createServer({
    configFile: false, root: HARNESS, logLevel: 'error', plugins: [react()],
    define: { __DC_VERSION__: JSON.stringify('0.0.0-harness') },
    resolve: {
      alias: [mod(/^react$/, 'react'), mod(/^react\/(.*)$/, 'react', '$1'), mod(/^react-dom$/, 'react-dom'), mod(/^react-dom\/(.*)$/, 'react-dom', '$1'),
        mod(/^@tanstack\/react-query$/, '@tanstack', 'react-query')],
      dedupe: ['react', 'react-dom'],
    },
    server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO] } },
    optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
  });
  await server.listen();
  const base = server.resolvedUrls.local[0];
  const browser = await chromium.launch();
  let safari = null;
  const errors = [];
  let failed = 0;
  const shots = [];
  return {
    errors,
    check(name, cond, detail = '') {
      console.log(`  ${cond ? '✓' : '✗'} ${name}${detail !== '' ? ` (${detail})` : ''}`);
      if (!cond) failed++;
    },
    async page(query, { width = 390, height = 844, touch = true, scheme = 'dark', init, engine } = {}) {
      // WebKit: the engine of the Mac app's window and of the iPhone.
      const ctx = await (engine === 'webkit' ? await (safari ??= webkit.launch()) : browser).newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: touch, colorScheme: scheme });
      const page = await ctx.newPage();
      if (init) await page.addInitScript(init);
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(`${base}?${query}${query.includes('theme=') ? '' : `&theme=${scheme}`}`, { timeout: 120000 });
      return page;
    },
    async shot(page, name) {
      const path = join(out, `${name}.png`);
      await page.screenshot({ path });
      shots.push(path);
    },
    async done() {
      await browser.close().catch(() => {});
      await (await safari)?.close().catch(() => {});
      await server.close();
      console.log(`\nshots:\n${shots.join('\n')}`);
      console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
      process.exit(failed ? 1 : 0);
    },
  };
}
