import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { kitAdvice } from '../../src/cli/commands/apps.js';

/** `apps validate` kit advice (app-kiti K6): warnings only, read from public/** alone. */

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function app(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'dc-kit-adv-'));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const codes = (root: string) => kitAdvice(root).map((a) => a.code).sort();

describe('kit advice', () => {
  it('flags kit_unused, theme_ignored and page_lang on a page that has them', () => {
    const root = app({
      'public/index.html': '<!doctype html><html lang="en"><head><link rel="stylesheet" href="app.css"></head><body><h1>Borç takibi</h1><script type="module" src="/app.js"></script></body></html>',
      'public/app.js': "const r = await fetch('/api/list');",
      'public/app.css': 'body { background: #fff; }',
    });
    expect(codes(root)).toEqual(['kit_unused', 'page_lang', 'theme_ignored']);
    for (const a of kitAdvice(root)) expect(a.message).toMatch(/Fix: .*references\/kit\.md/);
  });

  it('is silent on a page that uses the kit, follows the theme and says its language', () => {
    expect(codes(app({
      'public/index.html': '<html lang="tr"><body>Çalışıyor<script type="module" src="/app.js"></script></body></html>',
      'public/app.js': "import { api } from '/__dc/kit.js'; fetch('/x');",
      'public/app.css': ':root[data-theme="dark"] { --kit-bg: black; }',
    }))).toEqual([]);
    // A deliberately one-theme App says so with color-scheme.
    expect(codes(app({ 'public/index.html': '<html lang="en"><body>x</body></html>', 'public/a.css': ':root { color-scheme: dark; }' }))).toEqual([]);
    // No CSS at all: the browser's own look follows the system.
    expect(codes(app({ 'public/index.html': '<html lang="en"><body>x</body></html>' }))).toEqual([]);
  });

  it('reads public/** only: lib/, node_modules, symlinks and the backend are skipped', () => {
    const root = app({
      'server.mjs': "fetch('https://api.example')",
      'lib/dc.mjs': "fetch('/x')",
      'public/node_modules/x/index.js': "fetch('/x')",
      'public/lib/vendor.js': "fetch('/x')",
      'public/index.html': '<html lang="en"><body>x</body></html>',
    });
    symlinkSync(join(root, 'server.mjs'), join(root, 'public', 'linked.js'));
    expect(codes(root)).toEqual([]);
  });

  it('the /apps template gets no advice (apps new is green with no K6 warning)', () => {
    expect(kitAdvice(resolve('skill-apps/template'))).toEqual([]);
  });
});
