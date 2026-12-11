// The phone never zooms on a double tap and never wobbles sideways on a vertical drag
// (owner, 2026-12-10). Pinch stays (AC17 in handsfree-pwa.test.ts keeps the viewport meta open).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('double-tap zoom is off, pinch is kept', () => {
  it('the dashboard root is touch-action: manipulation with no sideways overscroll', () => {
    const css = read('dashboard/src/styles/global.css');
    expect(css).toMatch(/html,\s*body\s*\{[^}]*touch-action:\s*manipulation[^}]*overscroll-behavior-x:\s*none/s);
  });

  it('the phone face sets manipulation on every element at zero specificity', () => {
    expect(read('dashboard/src/styles/phoneGlass.css')).toMatch(/:where\(body\[data-phone-glass\] \*\)\s*\{\s*touch-action:\s*manipulation/);
  });

  it('no phone rule pins touch-action to pan-* without pinch-zoom', () => {
    for (const f of ['phoneHome.css', 'phoneChat.css', 'phoneSuperDoors.css']) {
      for (const m of read(`dashboard/src/components/phone/${f}`).matchAll(/touch-action:\s*([^;}]+)/g)) {
        const v = m[1]!.trim();
        if (v === 'none' || v === 'manipulation') continue;
        expect(v, `${f}: ${v}`).toContain('pinch-zoom');
      }
    }
  });

  it('the App kit base carries both, so every App that links /__dc/kit.css gets them', () => {
    const css = read('src/lib/apps/sdk/kit.css');
    expect(css).toMatch(/html\s*\{[^}]*touch-action:\s*manipulation[^}]*overscroll-behavior-x:\s*none[^}]*overflow-x:\s*hidden/s);
  });
});

describe('no automatic focus zoom: fields are 16px on a touch phone', () => {
  const re = /@media \(hover: none\) and \(pointer: coarse\) and \(max-width: 960px\)\s*\{[^}]*textarea:not\(\.excalidraw-wysiwyg\),\s*\[contenteditable="true"\],\s*select\s*\{\s*font-size:\s*16px\s*!important/s;
  it.each(['dashboard/src/styles/phoneGlass.css', 'src/lib/apps/sdk/kit.css'])('%s', (file) => {
    expect(read(file)).toMatch(re);
  });
  it('the viewport meta still lets the owner pinch', () => {
    expect(read('dashboard/index.html')).not.toMatch(/maximum-scale|user-scalable\s*=\s*no/);
  });
});

describe('a vertical phone scroller cannot move sideways', () => {
  const scrollers: Array<[string, RegExp]> = [
    ['dashboard/src/components/phone/phoneHome.css', /\.pg-home-scroll\s*\{[^}]*overflow-x:\s*hidden[^}]*overflow-y:\s*auto[^}]*overscroll-behavior-x:\s*none/s],
    ['dashboard/src/components/phone/phoneSuperDoors.css', /\.pg-super-stage\)\s*\{[^}]*overflow-x:\s*hidden[^}]*overflow-y:\s*auto[^}]*overscroll-behavior-x:\s*none/s],
    ['dashboard/src/components/sleepy/super/PhoneSheet.css', /\.phone-agenda-body\s*\{[^}]*overflow-x:\s*hidden[^}]*overflow-y:\s*auto[^}]*overscroll-behavior-x:\s*none/s],
  ];
  it.each(scrollers)('%s', (file, re) => {
    expect(read(file)).toMatch(re);
  });
});
