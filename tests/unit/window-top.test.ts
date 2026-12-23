/**
 * A viewer that fills the window starts UNDER the title bar (owner 2026-12-23, a Mac screenshot:
 * the PDF's name lay beneath the close and minimize buttons). One shared line, `--window-top`,
 * for every one of them; the phone has no title bar and keeps the whole screen.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(__dirname, '..', '..', 'dashboard', 'src');
const read = (p: string) => readFileSync(join(SRC, p), 'utf-8');
const rule = (css: string, sel: string) => {
  const at = css.indexOf(`\n${sel} {`);
  return at < 0 ? '' : css.slice(at, css.indexOf('}', at));
};

const VIEWERS: [string, string, string][] = [
  ['the PDF', 'components/sleepy/chat/overlays.css', '.pdf-viewer'],
  ['the picture viewer (and the page viewer, which wears its box)', 'components/layout/ImageViewer.css', '.image-viewer'],
  ['a task clip or file', 'components/tasks/TaskDetailPanel.css', '.mv-root'],
  ['a Lab page', 'components/lab/LabAppPage.css', '.lab-app-page--fullscreen'],
  ['a Lab card', 'components/lab/board/board.css', '.board-fullscreen'],
  ['the member files panel', 'components/sleepy/super/MemberFiles.css', '.mf-slide-host'],
  ['a Studio clip', 'pages/design/studio/Studio.css', '.std-asset[data-max]'],
];

describe('full-window viewers stay out of the title bar', () => {
  for (const [name, file, sel] of VIEWERS) {
    it(`${name} starts at --window-top`, () => {
      const r = rule(read(file), sel);
      expect(r).toMatch(/position: fixed/);
      // After `inset: 0`, or the shorthand would win.
      expect(r).toMatch(/inset: 0;[^}]*top: var\(--window-top\);/);
    });
  }
  it('the line is the title bar plus its banners, and 0 on the phone', () => {
    expect(read('styles/tokens.css')).toMatch(/--window-top: var\(--header-height\);/);
    expect(read('styles/global.css')).toMatch(/body\[data-phone\] \{ --window-top: 0px; \}/);
  });
  it('the page viewer wears the picture viewer box; boards open in FullscreenOverlay, already under the bar', () => {
    expect(read('components/layout/FrameViewer.tsx')).toMatch(/className="image-viewer frame-viewer"/);
    expect(read('components/layout/FullscreenOverlay.css')).toMatch(/top: var\(--header-height\);/);
  });
});
