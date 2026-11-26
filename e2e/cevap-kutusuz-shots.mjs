/**
 * Chat reading-column screenshots (before/after) in the real built app: a scratch vault in a fake
 * HOME, a `claude` stand-in that answers with long prose, a table, code and an open question card.
 *   npm run build
 *   OUT_DIR=<dir> node e2e/sohbet-genislik-shots.mjs
 * "before" is the previous layout re-applied by an injected stylesheet (card 680, line 960,
 * full-width transcript and composer); "after" is the build as it stands.
 * SHOT_WIDTHS=1440x900,1920x1080  SHOT_THEMES=dark,light
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { markAnnouncementsSeen, setTheme } from '../scripts/verify/lib/measure.mjs';

const ROOT = mkdtempSync(join(realpathSync(tmpdir()), 'dc-sohbet-genislik-'));
const HOME = join(ROOT, 'home');
const PROJ = join(ROOT, 'proj');
const CLI = resolve('dist/index.js');
const OUT = resolve(process.env.OUT_DIR ?? join(ROOT, 'shots'));
const THEMES = (process.env.SHOT_THEMES ?? 'dark,light').split(',');
const SIZES = (process.env.SHOT_WIDTHS ?? '1440x900,1920x1080,1800x1169').split(',').map((s) => s.split('x').map(Number));
for (const d of [OUT, PROJ, join(HOME, '.local', 'bin'), join(HOME, '.dreamcontext')]) mkdirSync(d, { recursive: true });

const run = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
spawnSync('git', ['init', '-q'], { cwd: PROJ });
run(['init', '-y', '--name', 'orbit']);
run(['vaults', 'add', 'orbit', PROJ]);

const LONG = [
  'Haklısın, o bir kural değildi. Geri aldım. Ajanda ekranı için verdiğin bir tasarım notuydu, o işe iletmek yeterliydi. Hatayı ben yaptım ama kural kaydı da bunu kabul etti, yani asıl eksik orada. Bunun için bir iş başlattım. Bir ekranın rengi, düğmesi ya da yerleşimi gibi notları kalıcı kuraldan ayıracak, bunları kural yapmak yerine ilgili işe yönlendirecek.',
  '- **Telegram defteri:** kod yazıldı, son incelemesi yapılıyor. Her resim artık tek bir kez gidiyor.\n- **Sunumun tek sekmesi:** testler ve tip kontrolü yapılıyor, her yeni sunum doğrudan yeni bir sekme olarak açılacak.\n- **Ajanda:** üstüne gelince her zaman "Ask" demesi de ajanda işine gitti. Düğme satıra göre doğru şeyi söyleyecek.',
  '| Ekran | Durum | Not |\n|---|---|---|\n| Sohbet | okuma sütunu | 800 px ortada, pencere daralınca daralır |\n| Soru kartı | aynı sütun | başlık, açıklama, seçenekler |\n| Composer | aynı sütun | kenarlar sütunla hizalı |',
  '```ts\nconst column = "var(--chat-column)"; // 800px: Claude Code\'un okuma sütunu, uzun satırlar yorar ve bu satır bilerek çok uzun tutuldu ki kaydığını görelim.\n```',
].join('\n\n');

const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { out({}); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || ('stand-in-' + process.pid);
const LONG = ${JSON.stringify(LONG)};
let inited = false; let buf = ''; let turn = 0;
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    turn++;
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: LONG }] } });
    if (turn >= 2) {
      const qin = { questions: [{ header: 'Düzen', question: 'Ajandanın yeni düzeni bu maketteki gibi kodlansın mı?', multiSelect: false, options: [{ label: 'Evet, maketteki gibi kodla', description: 'İş kodlamaya geçer, test ve incelemeden sonra sıradaki yerel kuruluma girer' }, { label: 'Önce değiştir', description: 'Kartın notuna neyin değişeceğini yaz, maket yeniden çizilir' }] }] };
      out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_q' + turn, name: 'AskUserQuestion', input: qin }] } });
      out({ type: 'control_request', request_id: 'req_q' + turn, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', requires_user_interaction: true, input: qin, tool_use_id: 'toolu_q' + turn } });
      continue;
    }
    out({ type: 'result', subtype: 'success', is_error: false, result: LONG, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;
writeFileSync(join(HOME, '.local', 'bin', 'claude'), STANDIN);
chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, chatView: true, screenMigrated: true, chatPermissionMode: 'auto', lightMode: 'off', superAgent: false }));

const BEFORE_CSS = `.chat-msg-assistant-body{align-self:flex-start !important;width:fit-content !important;padding:var(--space-5) var(--space-6) !important;border-radius:var(--radius-xl) !important;background:var(--color-bg-secondary) !important;border:1px solid var(--color-border) !important;box-shadow:var(--shadow-sm) !important}
.chat-msg-assistant-body .md-preview .markdown-body{font-size:var(--font-size-base) !important;line-height:1.5 !important}
.chat-msg-assistant-body .md-preview .markdown-body li{line-height:1.5 !important}
.chat-msg-assistant-body .md-preview .markdown-body :is(p,ul,ol){margin-bottom:var(--space-3) !important}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => res(p)); }); });
const BASE = `http://127.0.0.1:${port}`;
const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
const server = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', (d) => appendFileSync(join(ROOT, 'server.log'), d));
server.stderr.on('data', (d) => appendFileSync(join(ROOT, 'server.log'), d));
for (let end = Date.now() + 30000, up = false; !up;) {
  try { up = (await fetch(`${BASE}/`)).ok; } catch { /* not up */ }
  if (!up) { if (Date.now() > end) { server.kill(); throw new Error('server did not come up'); } await sleep(300); }
}

const pw = await import('@playwright/test');
const b = await pw.chromium.launch();
const results = [];
const measures = [];
try {
  for (const theme of THEMES) {
    for (const [w, h] of SIZES) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: theme });
      await setTheme(ctx, theme);
      await markAnnouncementsSeen(ctx, BASE);
      const page = await ctx.newPage();
      page.setDefaultTimeout(20000);
      const logs = [];
      page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text()); });
      await page.goto(`${BASE}/?vault=orbit`, { waitUntil: 'domcontentloaded' });
      await sleep(2500);
      for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await sleep(200); }
      const chatNav = page.locator('nav button, a, [role="tab"], button').filter({ has: page.locator('.sidebar-label', { hasText: /^\s*Chat\s*$/i }) }).first();
      if (await chatNav.count()) { await chatNav.click(); await sleep(1500); }
      if (await page.getByRole('button', { name: /Start chat/ }).count()) await page.getByRole('button', { name: /Start chat/ }).first().click().catch(() => {});
      await sleep(1500);
      const input = page.locator('.chat-cmp-input:visible').first();
      const say = async (t) => { await input.click(); await input.fill(t); await page.keyboard.press('Enter'); await sleep(2500); };
      await say('bu proje kuralları çok kötü çalışıyor bu bir kural değil ki??');
      await say('devam et, ne yapıyoruz şimdi?');
      const tag = `${w}-${theme}`;
      await page.evaluate(() => { const e = document.querySelector('.chat-scroll'); if (e) e.scrollTop = 0; });
      await sleep(3500);
      await page.waitForSelector('.chat-msg-assistant-body .markdown-body li', { timeout: 15000 }).catch(async () => { });
      const meas = async () => page.evaluate(() => { const e = [...document.querySelectorAll('.chat-msg-assistant-body')].find((x) => x.querySelector('li')) || document.querySelector('.chat-msg-assistant-body'); const c = e.querySelector('.markdown-body') || e; const p = c.querySelector('p'); const li = c.querySelector('li'); const cs = (x) => getComputedStyle(x); const rows = [...document.querySelectorAll('.chat-msg-assistant-row')]; return { bodyBox: { bg: cs(e).backgroundColor, border: cs(e).borderTopWidth, shadow: cs(e).boxShadow, padL: cs(e).paddingLeft }, fontPx: cs(c).fontSize, lineH: cs(c).lineHeight, lineRatio: (parseFloat(cs(c).lineHeight) / parseFloat(cs(c).fontSize)).toFixed(2), pGapPx: p ? cs(p).marginBottom : null, liGapPx: li ? cs(li).marginBottom : null, ulPadL: c.querySelector('ul') ? cs(c.querySelector('ul')).paddingLeft : null, strongW: c.querySelector('strong') ? cs(c.querySelector('strong')).fontWeight : null, color: cs(c).color, floor: cs(document.querySelector('.chat-pane')).backgroundColor, rowGap: rows.length > 1 ? Math.round(rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().bottom) : null }; });
      for (const kind of ['before', 'after']) {
        if (kind === 'before') await page.evaluate((css) => { const st = document.createElement('style'); st.id = 'sg-before'; st.textContent = css; document.head.appendChild(st); }, BEFORE_CSS);
        await sleep(500);
        measures.push({ tag, kind, ...(await meas()) });
        await page.screenshot({ path: join(OUT, `${kind}-chat-${tag}.png`) });
        await page.evaluate(() => document.getElementById('sg-before')?.remove());
      }
      // Scene 2 (reviewer follow-up): the real answer row cloned into the recap card shell and
      // the AI Team thread-answer shell, so the real built CSS cascade decides how they look.
      await page.evaluate(() => {
        const inner = document.querySelector('.chat-scroll-inner');
        const ans = [...document.querySelectorAll('.chat-msg-assistant-row')].find((r) => r.querySelector('li'));
        const usr = document.querySelector('.chat-msg-user-row');
        const short = () => { const c = ans.cloneNode(true); c.querySelectorAll('table, pre, .chat-codeblock').forEach((x) => x.remove()); c.querySelectorAll('.chat-m-hoverbar').forEach((x) => x.remove()); return c; };
        const recap = document.createElement('div');
        recap.className = 'super-recap-card'; recap.dataset.open = 'true';
        recap.innerHTML = '<div class="super-recap-card-head"><span class="super-recap-card-mark">◆</span><span class="super-recap-card-title">While you were away</span></div><div class="super-recap-card-body"></div>';
        recap.querySelector('.super-recap-card-body').appendChild(short());
        const team = document.createElement('div');
        team.style.cssText = 'width:100%;max-width:var(--chat-line-width);margin-top:24px';
        team.innerHTML = '<div class="agent-thread-post agent-thread-post--agent agent-thread-answer"><div class="agent-thread-post-main"><div class="agent-thread-post-head"><span class="agent-thread-post-who">Herodot</span></div></div></div>';
        team.querySelector('.agent-thread-post-main').appendChild(short());
        inner.replaceChildren(short(), recap, usr.cloneNode(true), team);
      });
      await sleep(600);
      await page.screenshot({ path: join(OUT, `scene2-${tag}.png`) });
      await page.evaluate(() => { const e = document.querySelector('.chat-scroll'); e.scrollTop = e.scrollHeight; });
      await sleep(500);
      await page.screenshot({ path: join(OUT, `scene3-${tag}.png`) });
      const m2 = await page.evaluate(() => { const c = document.querySelector('.super-recap-card-body .markdown-body'); const t = document.querySelector('.agent-thread-answer .chat-msg-assistant-body'); const cs = getComputedStyle; return { recapFont: cs(c).fontSize, recapLine: cs(c).lineHeight, recapPGap: cs(c.querySelector('p')).marginBottom, teamPad: cs(t).padding, teamBox: cs(t).borderTopWidth }; });
      measures.push({ tag, kind: 'scene2', ...m2 });
      const m = await page.evaluate(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width)]; }; return { inner: r('.chat-scroll-inner'), composer: r('.chat-cmp-card'), scrollW: document.querySelector('.chat-scroll')?.scrollWidth, scrollC: document.querySelector('.chat-scroll')?.clientWidth }; });
      results.push({ tag, ...m, consoleErrors: logs.slice(0, 5) });
      await ctx.close();
    }
  }
} finally {
  await b.close();
  server.kill();
}
console.log(JSON.stringify({ out: OUT, measures, results }, null, 2));
