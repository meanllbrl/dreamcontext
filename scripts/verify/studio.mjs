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
 *   gen-proposed    Claude's proposal from the region comment: the cost card ("Claude suggests")
 *   video-comment   a video: paused, C + click, a comment at its second, the numbered mark on the bar
 *   layers-no-map   Layers on a video without a layer map
 *   layers-writable a layer map the code reads: rows, a picked music clip, Mute pressed (Live mix)
 *   layers-readonly a describing map ("Ask Claude to change")
 *   asset-rendering a render in progress (banner with progress)
 *   asset-failed    a failed render (Render again)
 *   asset-problem   an asset whose repo does not resolve (the fix)
 * Console errors, failed requests and sideways overflow are findings.
 *   node scripts/verify/studio.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FFMPEG = process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg';

const app = await openApp({ suite: 'studio' });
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

// ── an image with two versions: region comment, old version ─────────────────
dc(['studio', 'add', 'Kapak', '--kind', 'image', '--import', png1, '--tags', 'kapak,mor kutu']);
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
for (dark of themes) {
  await app.look('/?vault=proj', async (page, w) => {
    await openAsset(page, 'kapak');
    await page.locator('[data-testid="std-generate"]').click();
    if (await need(page, '.std-cost[data-by="agent"]', w, 'Claude\'s cost card')) {
      const text = await page.locator('.std-cost[data-by="agent"]').first().innerText();
      for (const word of ['Claude suggests', 'Unit price', 'Total', 'Worst case', 'uploaded to fal', 'Generate · $']) if (!text.includes(word)) app.findings.push(`cost card lacks "${word}" (${w.name})`);
      await shot(page, w, 'gen-proposed');
    }
  }, { name: `gen${dark ? '-dark' : ''}`, init: () => theme(dark) });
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
      await shot(page, w, 'layers-writable');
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
