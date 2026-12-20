// The phone never zooms on a double tap and never wobbles sideways on a vertical drag
// (owner, 2026-12-10). Since 2026-12-16 two fingers never zoom the PAGE either (lib/noPagePinch.ts,
// tested in no-page-pinch.test.ts): only a surface with its own zoom takes a pinch. The viewport
// meta stays open (AC17) for the Mac and an exported file; iOS ignores it for a pinch anyway.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('double-tap zoom is off', () => {
  it('the dashboard root is touch-action: manipulation with no sideways overscroll', () => {
    const css = read('dashboard/src/styles/global.css');
    expect(css).toMatch(/html,\s*body\s*\{[^}]*touch-action:\s*manipulation[^}]*overscroll-behavior-x:\s*none/s);
  });

  it('the phone face sets pan-x pan-y (no double tap, no page pinch) on every element at zero specificity', () => {
    expect(read('dashboard/src/styles/phoneGlass.css')).toMatch(/:where\(body\[data-phone-glass\], body\[data-phone-glass\] \*\)\s*\{\s*touch-action:\s*pan-x pan-y/);
  });

  it('no phone rule gives the page its pinch back', () => {
    for (const f of ['phoneHome.css', 'phoneChat.css', 'phoneSuperDoors.css', 'phoneWidgets.css']) {
      for (const m of read(`dashboard/src/components/phone/${f}`).matchAll(/touch-action:\s*([^;}]+)/g)) {
        const v = m[1]!.trim();
        expect(v, `${f}: ${v}`).not.toMatch(/pinch-zoom|manipulation|auto/);
      }
    }
  });

  it('the App kit base carries both, so every App that links /__dc/kit.css gets them', () => {
    const css = read('src/lib/apps/sdk/kit.css');
    expect(css).toMatch(/html\s*\{[^}]*touch-action:\s*manipulation[^}]*overscroll-behavior-x:\s*none[^}]*overflow-x:\s*hidden/s);
  });
});

describe('no automatic focus zoom: fields are 16px on a touch phone', () => {
  const re = (extra: string) => new RegExp(`@media \\(hover: none\\) and \\(pointer: coarse\\) and \\(max-width: 960px\\)\\s*\\{[^}]*textarea:not\\(\\.excalidraw-wysiwyg\\),\\s*\\[contenteditable="true"\\]${extra}[^}]*select\\s*\\{\\s*font-size:\\s*16px\\s*!important`, "s");
  // In global.css: a touch-device rule, not a glass one (phoneGlass.css is all under
  // body[data-phone-glass], phone-glass-scope.test.ts).
  it('global.css: also the composer mirror, and the two bigger titles keep their own size', () => {
    const css = read('dashboard/src/styles/global.css');
    expect(css).toMatch(re(':not\\(\\.detail-title\\),\\s*\\.chat-cmp-hl,\\s*'));
    expect(css).toContain(':not(.odp-title-input)');
  });
  it('kit.css: the App base', () => {
    expect(read('src/lib/apps/sdk/kit.css')).toMatch(re(',\\s*'));
  });
  it('the viewport meta stays open (the page pinch is refused in script, not here)', () => {
    expect(read('dashboard/index.html')).not.toMatch(/maximum-scale|user-scalable\s*=\s*no/);
  });
});

describe('a vertical phone scroller cannot move sideways', () => {
  const scrollers: Array<[string, RegExp]> = [
    ['dashboard/src/components/phone/phoneHome.css', /\.pg-home-scroll\s*\{[^}]*overflow-x:\s*hidden[^}]*overflow-y:\s*auto[^}]*overscroll-behavior-x:\s*none/s],
    // Every bottom sheet (the agenda, Stage, Your Mac, chat info, reorder) scrolls in this ONE body.
    ['dashboard/src/components/sleepy/super/PhoneSheet.css', /\.phone-sheet-body\s*\{[^}]*overflow-x:\s*hidden[^}]*overflow-y:\s*auto[^}]*overscroll-behavior-x:\s*none/s],
  ];
  it.each(scrollers)('%s', (file, re) => {
    expect(read(file)).toMatch(re);
  });
});
