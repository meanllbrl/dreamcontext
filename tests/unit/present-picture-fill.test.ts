/**
 * A presented picture fills its box (owner 2026-12-03, a presentation of eight phone screens:
 * "the first is big, the second and third stay small"). The cause: the picture was only CAPPED
 * (max-width / max-height 100%), so a file smaller than the box kept its own pixel size, and a
 * 90x200 px screen stayed 90x200 while a larger file filled the card. The rule now, on both
 * surfaces that present (the Super stage's card, the chat's right panel): the picture is the
 * box's full size, drawn `object-fit: contain`, never capped by its file's pixels.
 * The runtime proof is scripts/verify/super-sunum-resim-boyu.mjs (measured in the real app).
 */
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (f: string) => readFileSync(join(ROOT, f), 'utf-8');

/** The declarations of the rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): Record<string, string> {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const at = flat.split('}').find((block) => block.split('{')[0].trim() === selector);
  expect(at, `no rule for ${selector}`).toBeTruthy();
  const body = at!.split('{')[1];
  return Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
    const i = d.indexOf(':');
    return [d.slice(0, i).trim(), d.slice(i + 1).trim()];
  }));
}

function expectFills(decl: Record<string, string>) {
  expect(decl.width).toBe('100%');
  expect(decl.height).toBe('100%');
  expect(decl['object-fit']).toBe('contain');
  // A cap alone is the bug: a small file never grows past its own pixels.
  expect(decl['max-width']).toBe('none');
  expect(decl['max-height']).toBe('none');
  expect(decl.position).toBe('absolute');
  expect(decl.inset).toBe('0');
}

describe('a presented picture fills its box, its ratio kept', () => {
  it('the Super stage: a picture card zoomed in place', () => {
    const css = read('dashboard/src/components/sleepy/super/SuperSurface.css');
    expectFills(rule(css, '.super-zoom-content > .super-card-view > .doc-reader > img.viewer-media'));
    const box = rule(css, '.super-zoom-content > .super-card-view > .doc-reader:has(> img.viewer-media)');
    expect(box.position).toBe('relative');
    expect(box.overflow).toBe('hidden');
    // The old cap-only rule is gone.
    expect(css).not.toMatch(/\.super-zoom-content img\.viewer-media\s*\{[^}]*max-width:\s*100%/);
  });

  it('the chat\'s right panel: a presented slide', () => {
    const css = read('dashboard/src/components/sleepy/chat/ChatSidePanel.css');
    expectFills(rule(css, '.chat-panel-slide > .doc-reader > img.viewer-media'));
    const box = rule(css, '.chat-panel-slide > .doc-reader:has(> img.viewer-media)');
    expect(box.position).toBe('absolute');
    expect(box.inset).toBe('0');
    expect(rule(css, '.chat-panel-slide').position).toBe('relative');
  });

  it('a filmstrip or tile picture keeps its own cover rule (not widened by the fill)', () => {
    const css = read('dashboard/src/components/sleepy/super/SuperSurface.css');
    expect(rule(css, '.super-tile-picture :is(img, .viewer-media)')['object-fit']).toBe('cover');
  });
});
