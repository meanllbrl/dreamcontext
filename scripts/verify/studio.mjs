/**
 * Studio's Library, images and videos in the real app (task studio-video-bolumu-...): a scratch vault
 * is seeded through the CLI the agent uses, and every view state of C8 is opened by clicking, as the
 * owner would, then photographed at 1440 and 390 px in light and dark:
 *   lib-empty       the Library with nothing in it (New, Add existing)
 *   lib-results     search "mavi terminal" finds the video by its tags
 *   lib-no-results  a search with no hit (Clear search)
 *   lib-empty-kind  the Images chip before any image ("No images yet")
 *   img-region      an image: a region comment drawn with C + drag, posted, its box lit; strip of 2 versions
 *   img-old         the strip's v1 picked: the comment says "on v2"
 *   gen-no-key      Generate without FAL_KEY (the key state)
 *   gen-proposed    Claude's proposal from the region comment: the cost card ("Claude suggests"); gen-prompt its full prompt opened
 *   video-comment   a video: paused, C + click, a comment at its second, the numbered mark on the bar
 *   layers-no-map   Layers on a video without a layer map
 *   layers-writable a layer map the code reads: rows, a picked music clip, Mute pressed (Live mix)
 *   layers-readonly a describing map ("Ask Claude to change")
 *   asset-rendering a render in progress (banner with progress)
 *   asset-failed    a failed render (Render again)
 *   asset-problem   an asset whose repo does not resolve (the fix)
 * and what the owner does with them (criteria 1, 2, 5, 7-9, 14, 18, 21):
 *   lib-empty-video, ask-open, ask-sent   "No videos yet"; New opens the ask box; sending opens a chat named "New video"
 *   lib-groups, lib-screen-open           no query: This week / Last week, a Design screen tile opening in Design; the tree's rows
 *   old-link, whiteboards-list            #wb=<asset> lands on Studio; asset boards are not on the Whiteboard page
 *   img-region-lit                        clicking a region comment lights its box
 *   gen-changed, gen-dismissed            Change re-prices with another model (its name and price on the card); Dismiss turns it down
 *   gen-running, gen-done, gen-failed     each card in the server's C8 words (failed with fal's answer and Change); gen-states, gen-idle
 *   video-seeked                          Space plays with sound and pauses, Shift+→ / Shift+← 1 s, → / ← 1 frame, mark and comment seek and stop
 *   layers-solo, layers-mix-off           Solo is heard live; all off returns to the render's sound
 *   asset-no-version, layers-map-problem  the rest of C8
 *   phone-open-on-mac                     the phone's answer: Render off, Generate "Open on the Mac"
 * Console errors, failed requests and sideways overflow are findings.
 *   node scripts/verify/studio.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FFMPEG = process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg';

const app = await openApp({ suite: 'studio', ownerKey: true });
// The owner's own window (the app's shell hands it his key): only the looks whose clicks are his.
const asOwner = (dark) => `${theme(dark)}
${app.ownerShell}`;
// A step that throws is a finding of its own look, never the end of the whole report.
{
  const look = app.look.bind(app);
  app.look = (path, act, opts) => look(path, async (page, w) => {
    page.setDefaultTimeout(15_000);
    try { await act(page, w); } catch (e) { app.findings.push(`${opts?.name ?? 'look'}@${w.name} threw: ${String(e?.message ?? e).split('\n')[0].slice(0, 200)}`); }
  }, opts);
}
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
});
const ff = (args) => execFileSync(FFMPEG, ['-nostdin', '-y', '-loglevel', 'error', ...args], { stdio: 'ignore' });
const src = join(app.proj, '..', 'studio-src');
mkdirSync(src, { recursive: true });

// The media: a 3 s blue video with a tone, two images, three sounds.
const mp4 = join(src, 'mavi.mp4');
ff(['-f', 'lavfi', '-i', 'color=c=0x1e3a8a:s=360x640:d=3:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
  '-vf', 'drawbox=x=40:y=200:w=280:h=160:color=0x0ea5e9@0.9:t=fill', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', mp4]);
const png1 = join(src, 'kapak1.png');
const png2 = join(src, 'kapak2.png');
ff(['-f', 'lavfi', '-i', 'color=c=0xf8fafc:s=800x600', '-vf', 'drawbox=x=120:y=140:w=360:h=220:color=0x6d28d9:t=fill', '-frames:v', '1', png1]);
ff(['-f', 'lavfi', '-i', 'color=c=0xf8fafc:s=800x600', '-vf', 'drawbox=x=120:y=140:w=360:h=220:color=0x0ea5e9:t=fill', '-frames:v', '1', png2]);

const theme = (dark) => `try { if (window === window.top) localStorage.setItem('dreamcontext-theme', '${dark ? 'dark' : 'light'}'); } catch (e) {}`;
let dark = false;
const shot = async (page, w, n) => {
  await sleep(900);
  const f = join(out, `${n}${w.name === 'phone' ? '-phone' : ''}${dark ? '-dark' : ''}.png`);
  await page.screenshot({ path: f });
  app.taken.push(f);
};
const need = async (page, sel, w, what, timeout = 20_000) => {
  const ok = await page.locator(sel).first().waitFor({ state: 'visible', timeout }).then(() => true, () => false);
  if (!ok) app.findings.push(`${what}: not shown (${w.name}${dark ? ', dark' : ''})`);
  return ok;
};
const openStudio = async (page) => {
  await goPage(page, 'design', /Studio/);
  await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
  await sleep(900);
};
/** The Library with a chip: the tree's row on a wide window, the head's picker on a phone. */
const openLibrary = async (page, filter = 'all') => {
  await openStudio(page);
  const picker = page.locator('[data-testid="dsn-picker"]');
  if (await picker.isVisible().catch(() => false)) await picker.selectOption(filter === 'all' ? 'library' : `library:${filter}`);
  else await page.locator(`[data-testid="${filter === 'all' ? 'dsn-library' : filter === 'image' ? 'dsn-images' : 'dsn-videos'}"] button`).first().click({ timeout: 15_000 });
  await page.locator('[data-testid="std-library"]').waitFor({ state: 'visible', timeout: 20_000 });
  await sleep(700);
};
const openAsset = async (page, slug) => {
  await openLibrary(page);
  await page.locator(`[data-testid="std-tile-${slug}"]`).first().click({ timeout: 15_000 });
  await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible', timeout: 20_000 });
  await sleep(1200);
};
const search = async (page, q) => {
  await page.locator('[data-testid="std-search"]').fill(q);
  await sleep(900);
};
const themes = [false, true];

// ── lib-empty ────────────────────────────────────────────────────────────────
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openLibrary(page);
    if (await need(page, '[data-testid="std-state-empty"]', w, 'empty Library')) await shot(page, w, 'lib-empty');
  }, { name: `lib-empty${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// ── an image only: Videos says "No videos yet"; New opens the ask box, sending opens a named chat ──
dc(['studio', 'add', 'Kapak', '--kind', 'image', '--import', png1, '--tags', 'kapak,mor kutu']);
const boardsDir = join(app.proj, '_dream_context', 'whiteboards');
const walk = (d) => { try { return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])); } catch { return []; } };
const boardFile = (slug) => walk(boardsDir).find((f) => f.endsWith(`/${slug}.excalidraw.md`));
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openLibrary(page);
    await page.locator('[data-testid="std-chip-video"]').click();
    await sleep(800);
    if (await need(page, '[data-testid="std-state-empty-kind"]', w, 'Videos empty-kind state')) {
      const text = await page.locator('[data-testid="std-state-empty-kind"]').innerText().catch(() => '');
      if (!/No videos yet/.test(text)) app.findings.push(`Videos empty-kind says "${text.slice(0, 60)}" (${w.name})`);
      await shot(page, w, 'lib-empty-video');
    }
    // New (the empty block's own button) opens the ask box with a starting sentence.
    await page.locator('[data-testid="std-state-empty-kind"] [data-testid="std-btn-new"], [data-testid="std-new"]').first().click();
    if (!(await need(page, '[data-testid="std-ask"] textarea', w, 'the ask box after New'))) return;
    const start = await page.locator('[data-testid="std-ask"] textarea').inputValue();
    if (!start.trim()) app.findings.push(`the ask box opened empty, no starting sentence (${w.name})`);
    await shot(page, w, 'ask-open');
    await page.locator('[data-testid="std-ask-send"]').click();
    // The brief opens a NEW chat named for the job ("New video").
    const named = await page.locator('.agent-tab-title, [data-testid*="tab"]', { hasText: 'New video' }).first().waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
    if (!named) app.findings.push(`sending the ask box opened no chat named "New video" (${w.name})`);
    await shot(page, w, 'ask-sent');
  }, { name: `ask${dark ? '-dark' : ''}`, init: () => asOwner(dark) });
}
// Kapak steps out while the Images chip is shown empty below, and comes back before its own section.
const kapakBoard = boardFile('kapak');
if (kapakBoard) renameSync(kapakBoard, `${kapakBoard}.aside`);
else app.findings.push('seed: the kapak board file was not found');

// ── seed: a local video, two Remotion videos with layer maps, a missing repo ─────
dc(['studio', 'add', 'Mavi terminal', '--kind', 'video', '--import', mp4, '--tags', 'mavi terminal,notch,tanitim', '--description', 'Mavi terminalli notch tanitimi']);
const remotion = join(app.home, 'remotion');
const timeline = (drives) => JSON.stringify({
  version: 1, drives, unmappedAudio: !drives, fps: 30, size: [360, 640], durationInFrames: 90,
  layers: [
    { id: 'bg', kind: 'video', name: 'Background', from: 0, dur: 90, src: 'bg.mp4' },
    { id: 'title', kind: 'text', name: 'Title', from: 0, dur: 45, text: 'Mavi terminal' },
    { id: 'logo', kind: 'image', name: 'Logo', from: 45, dur: 45, src: 'logo.png' },
    { id: 'voice', kind: 'audio', role: 'voice', name: 'Voice', from: 15, dur: 60, src: 'voice.wav' },
    { id: 'music', kind: 'audio', role: 'music', name: 'Music', from: 0, dur: 90, src: 'music.wav', volume: 0.6 },
    { id: 'click', kind: 'audio', name: 'Click', from: 30, dur: 6, src: 'click.wav' },
  ],
}, null, 2);
for (const [dir, drives] of [['demo', true], ['demo2', false]]) {
  const p = join(remotion, dir);
  mkdirSync(join(p, 'public'), { recursive: true });
  mkdirSync(join(p, 'src'), { recursive: true });
  writeFileSync(join(p, 'src', 'index.ts'), '// the Remotion entry (never rendered here)\n');
  writeFileSync(join(p, 'timeline.json'), timeline(drives));
  writeFileSync(join(p, 'package.json'), '{"name":"demo","private":true}\n');
  for (const [name, hz, dur] of [['voice.wav', 300, 2], ['music.wav', 220, 3], ['click.wav', 900, 0.2]]) ff(['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${dur}`, join(p, 'public', name)]);
}
dc(['studio', 'add', 'Demo katmanlar', '--kind', 'video', '--repo', '~remotion', '--dir', 'demo', '--composition', 'Main', '--timeline', 'timeline.json', '--import', mp4, '--tags', 'demo']);
dc(['studio', 'add', 'Demo okunur', '--kind', 'video', '--repo', '~remotion', '--dir', 'demo2', '--composition', 'Main', '--timeline', 'timeline.json', '--import', mp4, '--tags', 'demo']);
dc(['studio', 'add', 'Kayip', '--kind', 'video', '--repo', 'yok-boyle-repo', '--dir', 'x', '--composition', 'Main']);

// ── lib-results, lib-no-results, lib-empty-kind ──────────────────────────────
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openLibrary(page);
    await search(page, 'mavi terminal');
    if (await need(page, '[data-testid="std-tile-mavi-terminal"]', w, 'search "mavi terminal" finds the video')) await shot(page, w, 'lib-results');
    await search(page, 'zzzz yok');
    if (await need(page, '[data-testid="std-state-no-results"]', w, 'no-results state')) await shot(page, w, 'lib-no-results');
    await page.locator('[data-testid="std-btn-clear-search"]').click().catch(() => {});
    await page.locator('[data-testid="std-chip-image"]').click();
    await sleep(800);
    if (await need(page, '[data-testid="std-state-empty-kind"]', w, 'Images empty-kind state')) {
      const text = await page.locator('[data-testid="std-state-empty-kind"]').innerText().catch(() => '');
      if (!/No images yet/.test(text)) app.findings.push(`empty-kind says "${text.slice(0, 60)}" (${w.name})`);
      await shot(page, w, 'lib-empty-kind');
    }
  }, { name: `lib${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

if (kapakBoard) renameSync(`${kapakBoard}.aside`, kapakBoard);

// ── the tree and the Library by date: a Design system with a screen, an archived board, an image of last week ──
const master = (name, meta, html) => { const f = join(src, `${name}.html`); writeFileSync(f, `<script type="application/json" data-dc-master>${JSON.stringify(meta)}</script>\n${html}`); return f; };
dc(['whiteboard', 'create', 'Eski tasarim']);
const oldBoard = boardFile('eski-tasarim');
if (oldBoard) writeFileSync(oldBoard, readFileSync(oldBoard, 'utf-8').replace(/^---\n/, '---\narchive-of: eski-ui\n'));
else app.findings.push('seed: the archived board was not created');
dc(['design', 'system', 'init', '--json']);
dc(['design', 'flow', 'create', 'Takvim']);
dc(['design', 'master', 'takvim', 'hafta', '--file', master('hafta', { level: 'screen', size: [390, 844], screens: { '*': { group: 'Hafta', step: 1 } } },
  '<main style="min-height:100%;padding:var(--space-5);background:var(--bg);color:var(--text);font:var(--text-body)"><h1 style="font:var(--text-h2);margin:0">Bu hafta</h1></main>'), '--level', 'screen']);
dc(['whiteboard', 'design', 'use', 'takvim', 'hafta', '--theme', 'light,dark']);
dc(['studio', 'add', 'Eski afis', '--kind', 'image', '--import', png2, '--tags', 'afis']);
{
  // Its only version was made a week ago (the Library groups by the newest version's time).
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const meta = walk(join(app.proj, '.studio', 'eski-afis')).filter((f) => /\/v1\.json$/.test(f));
  if (!meta.length) app.findings.push('seed: eski-afis v1.json not found');
  for (const f of meta) { const m = JSON.parse(readFileSync(f, 'utf-8')); m.at = weekAgo; writeFileSync(f, JSON.stringify(m)); }
}
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openLibrary(page);
    const groups = await page.locator('.std-lib .dsn-group').allInnerTexts().catch(() => []);
    for (const label of ['This week', 'Last week']) if (!groups.some((g) => g.includes(label))) app.findings.push(`Library without a query has no "${label}" group (${w.name})`);
    if (!groups.some((g) => g.includes('Last week') && g.includes('Eski afis'))) app.findings.push(`the image of last week is not under "Last week" (${w.name})`);
    await need(page, '.std-tile[data-kind="screen"]', w, 'a Design screen in the Library grid');
    if (w.name === 'desktop') {
      // The tree: Overview, Library (All, Images, Videos), Design's own sections (Flows with the screen, Components with Theme), Archive.
      for (const [sel, what] of [['[data-testid="dsn-overview"]', 'Overview'], ['[data-testid="dsn-library"]', 'Library All'], ['[data-testid="dsn-images"]', 'Images'], ['[data-testid="dsn-videos"]', 'Videos'], ['[data-testid="dsn-theme"]', 'Theme'], ['[data-testid="dsn-archive"]', 'Archive']]) await need(page, sel, w, `tree row ${what}`);
      const tree = await page.locator('[data-testid="dsn-tree"]').innerText().catch(() => '');
      for (const word of ['Flows', 'Takvim', 'Components']) if (!tree.toLowerCase().includes(word.toLowerCase())) app.findings.push(`the tree lacks "${word}" (desktop)`);
      if (/Mavi terminal|Kapak/.test(tree.replace(/Library[\s\S]*?Flows/i, ''))) app.findings.push('an asset board shows in the Design part of the tree (desktop)');
      // The tree's Videos row opens the Library with that chip.
      await page.locator('[data-testid="dsn-videos"] button').first().click();
      await sleep(900);
      if ((await page.locator('[data-testid="std-chip-video"]').getAttribute('aria-selected')) !== 'true') app.findings.push('the tree\'s Videos row did not open the Library on the Videos chip');
      await page.locator('[data-testid="dsn-images"] button').first().click();
      await sleep(900);
      if ((await page.locator('[data-testid="std-chip-image"]').getAttribute('aria-selected')) !== 'true') app.findings.push('the tree\'s Images row did not open the Library on the Images chip');
      await page.locator('[data-testid="dsn-library"] button').first().click();
      await sleep(900);
    }
    await shot(page, w, 'lib-groups');
    // A screen opens in Design, at its place.
    await page.locator('.std-tile[data-kind="screen"]').first().click();
    await sleep(1500);
    const picker = await page.locator('[data-testid="dsn-picker"]').inputValue().catch(() => '');
    const crumbs = await page.locator('.dsn-crumbs').innerText().catch(() => '');
    if (!(picker.startsWith('screen') || /Takvim/.test(crumbs))) app.findings.push(`a screen tile did not open the screen in Design (picker "${picker}", crumbs "${crumbs.slice(0, 60)}") (${w.name})`);
    await shot(page, w, 'lib-screen-open');
  }, { name: `tree${dark ? '-dark' : ''}`, init: () => theme(dark) });
}
// Asset boards are not on the Whiteboard page; an old link to one lands on its Studio page.
for (dark of themes) await app.look('/?vault=proj#wb=kapak', async (page, w) => {
  // The hash is read when the Whiteboard page first opens (boardHash.ts): open it as an old link would.
  await goPage(page, 'whiteboards', /Whiteboard/);
  const landed = await page.locator('[data-testid="std-asset"]:visible').first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
  if (!landed) app.findings.push(`an old board link (#wb=kapak) did not land on the Studio asset page (${w.name})`);
  await shot(page, w, 'old-link');
  if (w.name === 'desktop') {
    await goPage(page, 'whiteboards', /Whiteboard/);
    await sleep(2000);
    const listed = await page.locator('.wbp-explorer, [data-testid="board-explorer"], .wbx').allInnerTexts().catch(() => []);
    const text = listed.join('\n');
    if (!text.trim()) app.findings.push('the Whiteboard list did not show (desktop)');
    for (const name of ['Mavi terminal', 'Kapak', 'Demo katmanlar']) if (text.includes(name)) app.findings.push(`the asset board "${name}" shows in the Whiteboard list`);
    await shot(page, w, 'whiteboards-list');
  }
}, { name: `old-link${dark ? '-dark' : ''}`, init: () => theme(dark) });

// ── an image with two versions: region comment, old version ─────────────────
dc(['studio', 'version', 'add', 'kapak', png2, '--prompt', 'the box in blue']);
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openAsset(page, 'kapak');
    await page.keyboard.press('c');
    await sleep(300);
    const box = await page.locator('[data-testid="std-overlay"]').boundingBox();
    if (!box) { app.findings.push(`image overlay missing (${w.name})`); return; }
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.23);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45, { steps: 6 });
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 6 });
    await page.mouse.up();
    if (!(await need(page, '[data-testid="std-draft"] input', w, 'the region draft'))) return;
    await page.locator('[data-testid="std-draft"] input').fill(`Kutu daha koyu olsun (${w.name}${dark ? ' dark' : ''})`);
    await page.keyboard.press('Enter');
    await sleep(1200);
    if (await need(page, '.std-region', w, 'the posted region box')) await shot(page, w, 'img-region');
    // A phone opens the comments sheet after a post (as Design does): the owner closes it to reach the strip.
    const sheet = page.locator('[data-testid="std-sheet-toggle"]');
    if (await sheet.isVisible().catch(() => false) && (await sheet.getAttribute('aria-expanded')) === 'true') { await sheet.click(); await sleep(400); }
    await page.locator('[data-testid="std-version-1"]').click();
    await sleep(800);
    if (await sheet.isVisible().catch(() => false)) { await sheet.click(); await sleep(400); }
    const said = await page.locator('[data-testid="std-comments"]').innerText().catch(() => '');
    if (!/on v2/.test(said)) app.findings.push(`a comment left on v2 does not say "on v2" while v1 shows (${w.name})`);
    await shot(page, w, 'img-old');
    await page.locator('[data-testid="std-generate"]').click();
    if (await need(page, '[data-testid="std-gen-no-key"]', w, 'Generate without a key')) await shot(page, w, 'gen-no-key');
  }, { name: `image${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// ── Claude proposes from the region comment (nothing is spent) ──────────────
writeFileSync(join(app.proj, '.env'), 'FAL_KEY=verify-placeholder-not-a-key\n');
const listed = JSON.parse(dc(['whiteboard', 'comments', 'list', 'kapak', '--json']));
const regionComment = (listed.comments ?? listed).find((c) => typeof c.w === 'number');
if (regionComment) dc(['studio', 'gen', 'propose', 'kapak', '--comment', regionComment.id]);
else app.findings.push('seed: no region comment to propose from');
/** The comments list on screen: a phone keeps it in a sheet the owner opens. */
const openComments = async (page) => {
  const sheet = page.locator('[data-testid="std-sheet-toggle"]');
  if (await sheet.isVisible().catch(() => false) && (await sheet.getAttribute('aria-expanded')) !== 'true') { await sheet.click(); await sleep(400); }
};
const closeComments = async (page) => {
  const sheet = page.locator('[data-testid="std-sheet-toggle"]');
  if (await sheet.isVisible().catch(() => false) && (await sheet.getAttribute('aria-expanded')) === 'true') { await sheet.click(); await sleep(400); }
};
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openAsset(page, 'kapak');
    // Clicking the region comment lights its box (nothing is focused on load).
    if (regionComment) {
      if (await page.locator('.std-region[data-focus]').count()) app.findings.push(`a region box is lit before any click (${w.name})`);
      await openComments(page);
      await page.locator(`[data-testid="std-thread-${regionComment.id}"]`).click();
      await sleep(500);
      await closeComments(page);
      await need(page, '.std-region[data-focus]', w, 'the region box lit by clicking its comment');
      await shot(page, w, 'img-region-lit');
    }
    await page.locator('[data-testid="std-generate"]').click();
    if (await need(page, '.std-cost[data-by="agent"]', w, 'Claude\'s cost card')) {
      const text = await page.locator('.std-cost[data-by="agent"]').first().innerText();
      for (const word of ['Claude suggests', 'Unit price', 'Total', 'Worst case', 'uploaded to fal', 'Generate · $']) if (!text.includes(word)) app.findings.push(`cost card lacks "${word}" (${w.name})`);
      await shot(page, w, 'gen-proposed');
      const card = page.locator('.std-cost[data-by="agent"]').first();
      await card.locator('.std-cost-prompt summary').click();
      const full = await card.locator('.std-cost-prompt p').innerText().catch(() => '');
      if (!full.trim() || !(await card.locator('.std-cost-prompt p').isVisible())) app.findings.push(`the full prompt does not open on the cost card (${w.name})`);
      await card.locator('.std-cost-prompt').scrollIntoViewIfNeeded();
      await shot(page, w, 'gen-prompt');
    }
  }, { name: `gen${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// ── Change re-prices Claude's card with another model; Dismiss turns a card down (nothing is spent) ──
for (dark of themes) await app.look('/?vault=proj', async (page, w) => {
  if (regionComment) dc(['studio', 'gen', 'propose', 'kapak', '--comment', regionComment.id]);
  await openAsset(page, 'kapak');
  await page.locator('[data-testid="std-generate"]').click();
  const agentCard = page.locator('.std-cost[data-by="agent"][data-state="proposed"]').first();
  if (!(await need(page, '.std-cost[data-by="agent"][data-state="proposed"]', w, 'Claude\'s card before Change'))) return;
  const agentId = (await agentCard.getAttribute('data-testid'))?.replace('std-card-', '');
  const agentTotal = await agentCard.locator('.std-cost-rows dd b').innerText().catch(() => '');
  await agentCard.locator('button', { hasText: 'Change' }).click();
  await sleep(400);
  const models = await page.locator('[data-testid="std-gen-model"] option').evaluateAll((os) => os.map((o) => o.value));
  const current = await page.locator('[data-testid="std-gen-model"]').inputValue();
  const other = models.find((m) => m !== current);
  if (!other) { app.findings.push(`Change: no other model to pick (${w.name})`); return; }
  await page.locator('[data-testid="std-gen-model"]').selectOption(other);
  const label = await page.locator('[data-testid="std-gen-price"]').innerText();
  if (!/new cost|re-?price/i.test(label)) app.findings.push(`Change: the button says "${label}", not a re-price (${w.name})`);
  await page.locator('[data-testid="std-gen-price"]').click();
  await sleep(1500);
  if (await page.locator('.dsn-error[role="alert"]').isVisible().catch(() => false)) app.findings.push(`Change to ${other}: ${await page.locator('.dsn-error[role="alert"]').innerText()} (${w.name})`);
  const ownerCard = page.locator('.std-cost[data-by="owner"][data-state="proposed"]').first();
  if (!(await need(page, '.std-cost[data-by="owner"][data-state="proposed"]', w, `the re-priced card for ${other}`))) return;
  if (agentId && await page.locator(`[data-testid="std-card-${agentId}"]`).isVisible().catch(() => false)) app.findings.push(`Change left Claude's card ${agentId} standing beside the new price (${w.name})`);
  const priced = await ownerCard.innerText();
  if (!/Total/.test(priced)) app.findings.push(`the re-priced card shows no total (${w.name})`);
  const otherLabel = await page.locator(`[data-testid="std-gen-model"] option[value="${other}"]`).innerText();
  const chip = await ownerCard.locator('.std-cost-head .dsn-chip').innerText();
  if (chip.trim() !== otherLabel.trim()) app.findings.push(`the re-priced card says "${chip}", not the picked model "${otherLabel}" (${w.name})`);
  const cardTotal = await ownerCard.locator('.std-cost-rows dd b').innerText();
  const button = await ownerCard.locator('[data-testid="std-card-run"]').innerText();
  if (!button.includes(cardTotal.trim())) app.findings.push(`the button "${button}" does not carry the re-priced total ${cardTotal} (${w.name})`);
  if (agentTotal && cardTotal.trim() === agentTotal.trim()) app.findings.push(`Change to ${otherLabel} kept Claude's price ${agentTotal} (${w.name})`);
  await ownerCard.scrollIntoViewIfNeeded();
  await shot(page, w, 'gen-changed');
  await ownerCard.locator('[data-testid="std-card-dismiss"]').click();
  await sleep(1200);
  if (await page.locator('.std-cost[data-by="owner"][data-state="proposed"]').count()) app.findings.push(`Dismiss left the card (${w.name})`);
  await shot(page, w, 'gen-dismissed');
}, { name: `gen-change${dark ? '-dark' : ''}`, init: () => asOwner(dark) });

// ── the other Generate states: running, done (a new version in the strip), failed; idle on an asset with none ──
{
  dc(['studio', 'version', 'add', 'kapak', png1, '--prompt', 'the box darker']);
  const genJson = walk(join(app.proj, '.studio', 'kapak')).find((f) => f.endsWith('/gen.json'));
  const now = new Date().toISOString();
  const base = { asset: 'kapak', target: 'new-version', model: 'nano-banana', params: {}, refs: [], createdAt: now };
  const extra = [
    { ...base, id: 'gverifyrun1', prompt: 'a running job', state: 'running', startedAt: new Date(Date.now() + 3_600_000).toISOString(), usd: 0.0398 },
    { ...base, id: 'gverifydone1', prompt: 'the box darker', state: 'done', usd: 0.0398, result: { file: 'v3.png', version: 3 } },
    { ...base, id: 'gverifyfail1', prompt: 'a failed job', state: 'failed', usd: 0.0398, error: 'fal answered FAILED' },
  ];
  if (!genJson) app.findings.push('seed: kapak gen.json not found');
  else { const g = JSON.parse(readFileSync(genJson, 'utf-8')); g.proposals = [...(g.proposals ?? []), ...extra]; writeFileSync(genJson, JSON.stringify(g, null, 2)); }
}
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openAsset(page, 'kapak');
    await need(page, '[data-testid="std-version-3"]', w, 'the generated v3 in the version strip');
    await page.locator('[data-testid="std-generate"]').click();
    const said = { running: ['Generating', 'paid once'], done: ['Done', 'v3 is the current version'], failed: ['The generation failed', 'fal said: fal answered FAILED', 'change it and approve again'] };
    for (const [st, words] of Object.entries(said)) {
      if (!(await need(page, `[data-testid="std-card-${st}"]`, w, `a ${st} Generate card`))) continue;
      const box = page.locator(`[data-testid="std-card-${st}"]`).first();
      const text = await box.innerText();
      for (const word of words) if (!text.includes(word)) app.findings.push(`the ${st} card lacks "${word}" (${w.name})`);
      if (st === 'failed' && !(await box.locator('[data-testid="std-card-change"]').isVisible())) app.findings.push(`the failed card has no Change (${w.name})`);
      await box.scrollIntoViewIfNeeded();
      await shot(page, w, `gen-${st}`);
    }
    await shot(page, w, 'gen-states');
    await openAsset(page, 'mavi-terminal');
    await page.locator('[data-testid="std-generate"]').click();
    if (await need(page, '[data-testid="std-gen-form"]', w, 'the Generate form (idle)')) {
      if (await page.locator('.std-cost').count()) app.findings.push(`idle Generate shows cards (${w.name})`);
      const idle = await page.locator('[data-testid="std-gen-idle"]').innerText().catch(() => '');
      if (!idle.includes('the card shows what it costs')) app.findings.push(`idle Generate does not say the table's words ("${idle}") (${w.name})`);
      await shot(page, w, 'gen-idle');
    }
  }, { name: `gen-states${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// ── a video: a comment at its second, Layers without a map ──────────────────
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openAsset(page, 'mavi-terminal');
    if (!(await need(page, '[data-testid="std-video"]', w, 'the video'))) return;
    await page.waitForFunction(() => (document.querySelector('[data-testid="std-video"]')?.readyState ?? 0) >= 1, null, { timeout: 15_000 }).catch(() => {});
    await page.locator('[data-testid="std-range"]').fill('1.5').catch(() => {});
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('c');
    await sleep(300);
    const box = await page.locator('[data-testid="std-overlay"]').boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
      if (await need(page, '[data-testid="std-draft"] input', w, 'the video draft')) {
        await page.locator('[data-testid="std-draft"] input').fill('Burada yazi gec geliyor');
        await page.keyboard.press('Enter');
        await sleep(1200);
      }
    }
    if (await need(page, '[data-testid="std-mark-1"]', w, 'the numbered mark on the time bar')) await shot(page, w, 'video-comment');
    // The player: Space plays with sound and pauses, Shift+→ a second, → a frame, a mark or the
    // comment seeks to the comment's second and stops there (±1 frame).
    const vid = () => page.evaluate(() => { const e = document.querySelector('[data-testid="std-video"]'); return { t: e.currentTime, paused: e.paused, muted: e.muted, vol: e.volume, bytes: e.webkitAudioDecodedByteCount ?? null }; });
    const at = async (s) => { await page.locator('[data-testid="std-range"]').fill(String(s)); await sleep(400); await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined)); };
    await closeComments(page);
    const where = `(${w.name}${dark ? ', dark' : ''})`;
    await at(0.2);
    await page.keyboard.press(' ');
    await sleep(900);
    const playing = await vid();
    if (playing.paused) app.findings.push(`Space did not play ${where}`);
    if (playing.muted || playing.vol === 0) app.findings.push(`the video plays muted ${where}`);
    if (playing.bytes === 0) app.findings.push(`no sound was decoded while playing ${where}`);
    await page.keyboard.press(' ');
    await sleep(300);
    if (!(await vid()).paused) app.findings.push(`Space did not pause ${where}`);
    await at(0.5);
    let t0 = (await vid()).t;
    await page.keyboard.press('Shift+ArrowRight');
    await sleep(400);
    let t1 = (await vid()).t;
    if (Math.abs(t1 - t0 - 1) > 0.05) app.findings.push(`Shift+→ moved ${(t1 - t0).toFixed(3)} s, not 1 s ${where}`);
    t0 = t1;
    await page.keyboard.press('ArrowRight');
    await sleep(400);
    t1 = (await vid()).t;
    if (Math.abs(t1 - t0 - 1 / 30) > 0.02) app.findings.push(`→ moved ${(t1 - t0).toFixed(3)} s, not one frame ${where}`);
    t0 = t1;
    await page.keyboard.press('ArrowLeft');
    await sleep(400);
    t1 = (await vid()).t;
    if (Math.abs(t0 - t1 - 1 / 30) > 0.02) app.findings.push(`← moved ${(t1 - t0).toFixed(3)} s, not one frame back ${where}`);
    t0 = t1;
    await page.keyboard.press('Shift+ArrowLeft');
    await sleep(400);
    t1 = (await vid()).t;
    if (Math.abs(t0 - t1 - 1) > 0.05) app.findings.push(`Shift+← moved ${(t1 - t0).toFixed(3)} s, not 1 s back ${where}`);
    const mine = ((j) => j.comments ?? j)(JSON.parse(dc(['whiteboard', 'comments', 'list', 'mavi-terminal', '--json']))).find((c) => c.text === 'Burada yazi gec geliyor' && typeof c.t === 'number');
    if (mine) {
      const want = mine.t / 1000;
      await at(0);
      await page.keyboard.press(' ');
      await sleep(300);
      // Every look leaves its comment at the same second: their marks overlap, the top one is clicked.
      await page.locator('[data-testid^="std-mark-"]').last().click();
      await sleep(700);
      let s = await vid();
      if (!s.paused || Math.abs(s.t - want) > 1 / 30 + 0.01) app.findings.push(`the mark seeks to ${s.t.toFixed(3)} s (paused ${s.paused}), not the comment's ${want} s ${where}`);
      await at(0);
      await openComments(page);
      await page.locator(`[data-testid="std-thread-${mine.id}"]`).click();
      await sleep(700);
      await closeComments(page);
      s = await vid();
      if (!s.paused || Math.abs(s.t - want) > 1 / 30 + 0.01) app.findings.push(`the comment seeks to ${s.t.toFixed(3)} s (paused ${s.paused}), not ${want} s ${where}`);
      await shot(page, w, 'video-seeked');
    } else app.findings.push(`no stored comment with a second on mavi-terminal ${where}`);
    await page.locator('[data-testid="std-mode-layers"]').click();
    if (await need(page, '[data-testid="std-layers-no-map"]', w, 'Layers without a map')) await shot(page, w, 'layers-no-map');
  }, { name: `video${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// The second a comment was left at reaches the agent in ms (the player was past 1 s).
{
  const got = JSON.parse(dc(['whiteboard', 'comments', 'list', 'mavi-terminal', '--json']));
  for (const c of got.comments ?? got) if (!(typeof c.t === 'number' && c.t >= 1000)) app.findings.push(`video comment ${c.id} stored t=${c.t}: not the player's second in ms`);
}

// ── layers: writable (Mute → Live mix) and read-only ─────────────────────────
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openAsset(page, 'demo-katmanlar');
    await page.locator('[data-testid="std-mode-layers"]').click();
    if (await need(page, '[data-testid="std-layers-writable"]', w, 'the writable layer map')) {
      await page.locator('[data-testid="std-clip-music"]').click();
      await page.locator('[data-testid="std-mute"]').click();
      await need(page, '[data-testid="std-live-mix"]', w, 'Live mix after Mute');
      await need(page, '[data-testid="std-keep-muted"]', w, 'Keep muted on a map the code reads');
      // While the mix is live the render's own sound is off (the layers play instead).
      if (!(await page.evaluate(() => document.querySelector('[data-testid="std-video"]')?.muted))) app.findings.push(`Live mix on, but the render's own sound still plays (${w.name})`);
      await shot(page, w, 'layers-writable');
      await page.locator('[data-testid="std-mute"]').click();
      await page.locator('[data-testid="std-solo"]').click();
      await sleep(400);
      await need(page, '[data-testid="std-live-mix"]', w, 'Live mix after Solo');
      if ((await page.locator('[data-testid="std-solo"]').getAttribute('aria-pressed')) !== 'true') app.findings.push(`Solo is not shown pressed (${w.name})`);
      await shot(page, w, 'layers-solo');
      await page.locator('[data-testid="std-solo"]').click();
      await sleep(600);
      if (await page.locator('[data-testid="std-live-mix"]').isVisible().catch(() => false)) app.findings.push(`Live mix stays after Mute and Solo are off (${w.name})`);
      if (await page.evaluate(() => document.querySelector('[data-testid="std-video"]')?.muted)) app.findings.push(`all off, but the render's own sound stays muted (${w.name})`);
      await shot(page, w, 'layers-mix-off');
    }
    await openAsset(page, 'demo-okunur');
    await page.locator('[data-testid="std-mode-layers"]').click();
    if (await need(page, '[data-testid="std-layers-read-only"]', w, 'the read-only layer map')) {
      await page.locator('[data-testid="std-clip-title"]').click();
      await need(page, '[data-testid="std-ask-change"]', w, '"Ask Claude to change" on a describing map');
      await need(page, '[data-testid="std-unmapped"]', w, 'the unmapped audio warning');
      await shot(page, w, 'layers-readonly');
    }
  }, { name: `layers${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// ── no version yet; a layer map that does not read ─────────────────────────
dc(['studio', 'add', 'Bos video', '--kind', 'video', '--repo', '~remotion', '--dir', 'demo', '--composition', 'Main']);
{
  const p = join(remotion, 'demo3');
  mkdirSync(join(p, 'public'), { recursive: true });
  mkdirSync(join(p, 'src'), { recursive: true });
  writeFileSync(join(p, 'src', 'index.ts'), '// the Remotion entry (never rendered here)\n');
  writeFileSync(join(p, 'package.json'), '{"name":"demo3","private":true}\n');
  writeFileSync(join(p, 'timeline.json'), timeline(true));
  dc(['studio', 'add', 'Demo bozuk', '--kind', 'video', '--repo', '~remotion', '--dir', 'demo3', '--composition', 'Main', '--timeline', 'timeline.json', '--import', mp4]);
  writeFileSync(join(p, 'timeline.json'), '{ "version": 1, "layers": [ this is not json');
}
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openAsset(page, 'bos-video');
    if (await need(page, '[data-testid="std-state-no-version"]', w, 'the no-version state')) await shot(page, w, 'asset-no-version');
    await openAsset(page, 'demo-bozuk');
    await page.locator('[data-testid="std-mode-layers"]').click();
    if (await need(page, '[data-testid="std-layers-map-problem"]', w, 'the map-problem state')) await shot(page, w, 'layers-map-problem');
  }, { name: `c8-more${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// ── the phone: render and generate say "Open on the Mac" ────────────────────
// The server marks a read on the phone listener (studio-routes.test.ts "the phone"); here the
// loopback read is answered as the phone listener answers it, to see what the page draws with it.
const PHONE_LINE = 'Open on the Mac to render or generate';
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await page.route(/\/api\/studio\/assets\/demo-katmanlar(\?|$)/, async (route) => {
      const r = await route.fetch();
      const j = await r.json();
      delete j.project;
      await route.fulfill({ response: r, json: { ...j, canRender: false, phone: PHONE_LINE } });
    });
    await page.route(/\/api\/studio\/gen\?/, async (route) => {
      const r = await route.fetch();
      const j = await r.json();
      await route.fulfill({ response: r, json: { ...j, phone: PHONE_LINE } });
    });
    await openAsset(page, 'demo-katmanlar');
    if (await need(page, '[data-testid="std-phone-line"]', w, 'the phone line on the asset')) {
      const line = await page.locator('[data-testid="std-phone-line"]').innerText();
      if (!line.includes('Open on the Mac')) app.findings.push(`the phone line says "${line}" (${w.name})`);
    }
    if (await page.locator('[data-testid="std-render"]').isVisible().catch(() => false) && !(await page.locator('[data-testid="std-render"]').isDisabled())) app.findings.push(`Render is live on the phone (${w.name})`);
    await page.locator('[data-testid="std-generate"]').click();
    if (await need(page, '[data-testid="std-gen-phone"]', w, 'Generate on the phone')) {
      const said = await page.locator('[data-testid="std-gen-phone"]').innerText();
      if (!said.includes('Open on the Mac')) app.findings.push(`Generate on the phone says "${said}" (${w.name})`);
    }
    await shot(page, w, 'phone-open-on-mac');
  }, { name: `phone-line${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// ── render states: in progress, failed; a problem asset ─────────────────────
const jobOf = (state) => JSON.stringify({ pid: process.pid, kind: 'preview', n: 2, progress: 0.4, startedAt: new Date().toISOString(), by: 'owner', state, ...(state === 'failed' ? { error: 'Composition "Main" not found' } : {}) });
const versionsDir = join(remotion, 'demo', 'out', 'studio', 'demo-katmanlar');
for (const state of ['running', 'failed']) {
  writeFileSync(join(versionsDir, 'job.json'), jobOf(state));
  for (dark of themes) {
    await app.look('/?vault=proj', async (page, w) => {
      await openAsset(page, 'demo-katmanlar');
      const sel = `[data-testid="std-banner-${state === 'running' ? 'rendering' : 'failed'}"]`;
      if (await need(page, sel, w, `the ${state} render banner`)) await shot(page, w, state === 'running' ? 'asset-rendering' : 'asset-failed');
    }, { name: `render-${state}${dark ? '-dark' : ''}`, init: () => theme(dark) });
  }
}
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openAsset(page, 'kayip');
    if (await need(page, '[data-testid="std-state-problem"]', w, 'the problem state')) await shot(page, w, 'asset-problem');
  }, { name: `problem${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

process.exit(await app.finish());
