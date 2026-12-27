/**
 * Threads on the phone (owner 2026-12-15): "Threads kısmı klavye açılışında kompozör takibi
 * bozuluyor" and "trede ses kaydı bıraktım gönderilmedi, gittiği gözükmedi".
 *
 * Keyboard: every fixed full-screen phone layer is pinned like the chat's window (top + measured
 * height), never by its bottom edge, which lags the keyboard on a Home Screen app.
 * Voice: the Threads box works under a project (a phone with several projects open refuses a voice
 * take that names none) and draws its voice notes sent first, as the chat does.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const src = (rel: string) => readFileSync(join(here, '../../dashboard/src', rel), 'utf8');

const LAYERS: Array<[string, string]> = [
  ['components/threads/threads.css', '.threads-instance--phone:not([hidden])'],
  ['components/phone/phoneHome.css', 'body[data-phone-glass] .pg-home-host'],
  ['components/phone/phoneHome.css', 'body[data-phone-glass] .pg-opening'],
  ['components/phone/phoneChat.css', 'body[data-phone-glass] .pg-msg-menu-layer'],
  ['components/phone/phoneChat.css', 'body[data-phone-glass] .pg-present'],
  ['components/sleepy/super/PhoneSheet.css', '.phone-agenda-layer'],
];

function ruleOf(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
}

describe('phone layers follow the keyboard like the chat window', () => {
  it.each(LAYERS)('%s %s: top + --app-h, never bottom: --app-bottom', (file, selector) => {
    const rule = ruleOf(src(file), selector);
    // A page also gives way to a banner over it (--phone-top/--phone-h); an overlay does not.
    expect(rule).toMatch(/top: var\(--app-top, 0px\)[\s\S]*height: var\(--app-h, 100dvh\)|top: var\(--phone-top\)[\s\S]*height: var\(--phone-h\)/);
    expect(rule).not.toMatch(/bottom:/);
    expect(rule).not.toMatch(/inset: 0/);
  });

  it('a page\'s own top and height still come from the measured area, minus the banners', () => {
    const tokens = src('styles/tokens.css');
    expect(tokens).toContain('--phone-top: calc(var(--app-top, 0px) + var(--chrome-banners-height, 0px));');
    expect(tokens).toContain('--phone-h: calc(var(--app-h, 100dvh) - var(--chrome-banners-height, 0px));');
  });

  it('no stylesheet pins a layer by --app-bottom', () => {
    for (const [file] of LAYERS) expect(src(file), file).not.toMatch(/bottom: var\(--app-bottom/);
  });

  it('the tablet home column drops the phone height (it is a column in the flow there)', () => {
    expect(ruleOf(src('components/phone/phoneHome.css'), "body[data-phone-glass='tablet'] .pg-home-host")).toMatch(/height: auto/);
  });
});

describe('the Threads box sends voice notes under a project and shows them', () => {
  const box = src('components/threads/ThreadSendBox.tsx');

  it('its Composer runs under the post\'s or the screen\'s project', () => {
    expect(box).toMatch(/<AppApiScope vault=\{boxVault\}>\{composerEl\}<\/AppApiScope>/);
    // Pinned for the box's life: a project changing under it never splits its draft in two.
    expect(box).toMatch(/useState<string \| null>\(\(\) => project \?\? outerVault\)/);
    expect(box).toMatch(/if \(boxVault == null && /);
    expect(src('components/threads/ThreadPanel.tsx')).toMatch(/project=\{post \? post\.project \|\| project : null\}/);
    expect(src('components/threads/ChannelComposer.tsx')).toMatch(/project=\{project\}/);
    expect(src('components/layout/WindowChrome.tsx').match(/<ThreadsInstance [^>]*project=\{activeVault \?\? null\}/g)).toHaveLength(2);
  });

  it('draws the voice notes sent first, as the chat does', () => {
    expect(box).toMatch(/<PendingVoiceBubbles session=\{composer\.host\} reasonFirst unsent=\{keptWhy \|\| t\('threads\.say\.failed'\)\} \/>/);
  });
});
