/**
 * Inspect on the agent's live browser (owner 2026-11-28: the Browser panel had lost the web card's
 * "pick an element and talk about it"). One page-side core serves both surfaces; the panel's
 * request goes through CDP; the window reads the pick with the web card's own checks and stages
 * the same chip.
 */
import { describe, it, expect } from 'vitest';
import { INSPECT_CORE } from '../../src/lib/super/inspect-core.js';
import { webBridgeScript, cookiePrefix } from '../../src/lib/super/web-bridge.js';
import { cropClip, inspectExpression, inspectOnPage } from '../../src/server/browser-inspect.js';
import { MIRROR_COMMANDS } from '../../src/server/browser-mirror.js';
import { pickBlock, pickChipName, readWebPick } from '../../dashboard/src/lib/webPick.js';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DESC = {
  href: 'http://localhost:5173/fiyat', title: 'Tilki', selector: 'main > button[data-testid="start"]', tag: 'button',
  attrs: { 'data-testid': 'start', class: 'cta' }, text: 'Ücretsiz başla', component: ['HeroCta'],
  box: { x: 40, y: 100, width: 200, height: 48 }, viewport: { width: 800, height: 600 }, scroll: { x: 0, y: 300 },
};

function fakePage(opts: { pick?: unknown; png?: string | null; throws?: boolean } = {}) {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const command = async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === 'Runtime.evaluate') {
      if (opts.throws) return { exceptionDetails: { text: 'x' } };
      const expr = String(params?.expression ?? '');
      const verb = /\["(\w+)"\]\(/.exec(expr)?.[1];
      if (verb === 'pick') return { result: { value: opts.pick === undefined ? { ...DESC } : opts.pick } };
      return { result: { value: true } };
    }
    if (method === 'Page.captureScreenshot') return opts.png === null ? null : { data: opts.png ?? PNG_B64 };
    return null;
  };
  return { calls, command };
}

describe('the shared page-side core', () => {
  it('is one copy: the web card bridge pastes it, the CDP expression wraps it, both parse', () => {
    const bridge = webBridgeScript({ parents: ['http://127.0.0.1:4173'], generation: 1, cookiePrefix: cookiePrefix('k') });
    expect(bridge).not.toContain('__INSPECT_CORE__');
    expect(bridge).toContain(INSPECT_CORE.trim());
    expect(bridge).toContain('var desc = describe(el);');
    expect(() => new Function(bridge)).not.toThrow();
    for (const verb of ['hover', 'pick', 'picked', 'off'] as const) {
      const expr = inspectExpression(verb, 12.6, 30);
      expect(expr).toContain(INSPECT_CORE);
      expect(expr).toContain(`[${JSON.stringify(verb)}](13, 30)`);
      expect(() => new Function(`return ${expr}`)).not.toThrow();
    }
  });

  it('the mirror allows the two CDP calls Inspect needs', () => {
    expect(MIRROR_COMMANDS.has('Runtime.evaluate')).toBe(true);
    expect(MIRROR_COMMANDS.has('Page.captureScreenshot')).toBe(true);
  });
});

describe('inspectOnPage', () => {
  it('refuses a bad verb or point; the owner never sends script', async () => {
    const { command, calls } = fakePage();
    expect((await inspectOnPage(command, { do: 'eval' })).status).toBe(400);
    expect((await inspectOnPage(command, { do: 'hover', x: -1, y: 2 })).body.field).toBe('x');
    expect((await inspectOnPage(command, { do: 'pick', x: 1, y: '2' })).body.field).toBe('y');
    expect((await inspectOnPage(command, { do: 'hover', x: 1, y: Number.NaN })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('hover outlines, off clears', async () => {
    const { command, calls } = fakePage();
    expect((await inspectOnPage(command, { do: 'hover', x: 10, y: 20 })).body).toEqual({ ok: true, hit: true });
    expect((await inspectOnPage(command, { do: 'off' })).body).toEqual({ ok: true });
    expect(calls.map((c) => c.method)).toEqual(['Runtime.evaluate', 'Runtime.evaluate']);
  });

  it('pick describes the element, crops Chrome\'s own picture of its box (page coordinates), then flashes it', async () => {
    const { command, calls } = fakePage();
    const r = await inspectOnPage(command, { do: 'pick', x: 50, y: 110 });
    expect(r.status).toBe(200);
    const pick = r.body.pick as Record<string, unknown>;
    expect(pick.crop).toBe(`data:image/png;base64,${PNG_B64}`);
    expect(pick.scroll).toBeUndefined();
    const shot = calls.find((c) => c.method === 'Page.captureScreenshot');
    expect(shot?.params?.clip).toEqual({ x: 40, y: 400, width: 200, height: 48, scale: 2 });
    expect(calls.map((c) => c.method)).toEqual(['Runtime.evaluate', 'Page.captureScreenshot', 'Runtime.evaluate']);
    // The window reads it with the web card's checks and gets the same chip and a browser block.
    const p = readWebPick(r.body.pick);
    expect(p).not.toBeNull();
    expect(pickChipName(p!)).toBe('HeroCta · “Ücretsiz başla”');
    const block = pickBlock(p!, 'browser', p!.href);
    expect(block.split('\n')[0]).toBe('[Selected element in your browser (the panel\'s Browser tab); the page is open there now]');
    expect(block).toContain('selector: main > button[data-testid="start"]');
    expect(block).toContain('page: http://localhost:5173/fiyat');
  });

  it('no element, no picture or a page that throws: an honest answer, never a crash', async () => {
    expect((await inspectOnPage(fakePage({ pick: null }).command, { do: 'pick', x: 1, y: 1 })).body).toEqual({ ok: false, error: 'no_element' });
    expect((await inspectOnPage(fakePage({ throws: true }).command, { do: 'pick', x: 1, y: 1 })).body.ok).toBe(false);
    const noShot = await inspectOnPage(fakePage({ png: null }).command, { do: 'pick', x: 1, y: 1 });
    expect((noShot.body.pick as { crop: unknown }).crop).toBeNull();
    expect(readWebPick(noShot.body.pick)?.crop).toBeNull();
  });
});

describe('cropClip', () => {
  it('clips the box to the viewport and caps the size', () => {
    expect(cropClip({ x: -20, y: 580, width: 100, height: 100 }, { width: 800, height: 600 }, { x: 0, y: 0 })).toEqual({ x: 0, y: 580, width: 80, height: 20, scale: 2 });
    expect(cropClip({ x: 0, y: 700, width: 100, height: 100 }, { width: 800, height: 600 }, { x: 0, y: 0 })).toBeNull();
    expect(cropClip({ x: 0, y: 0, width: 3200, height: 400 }, { width: 4000, height: 3000 }, { x: 0, y: 0 })?.scale).toBe(0.5);
  });
});

describe('readWebPick', () => {
  it('refuses anything that is not a pick', () => {
    expect(readWebPick(null)).toBeNull();
    expect(readWebPick([DESC])).toBeNull();
    expect(readWebPick({ ...DESC, tag: 'A B' })).toBeNull();
    expect(readWebPick({ ...DESC, selector: '' })).toBeNull();
  });

  it('takes a page the agent\'s browser shows on any scheme (a file or data page), bounded', () => {
    const p = readWebPick({ ...DESC, href: `data:text/html,${'x'.repeat(5000)}` });
    expect(p?.href.startsWith('data:text/html,')).toBe(true);
    expect(p!.href.length).toBeLessThanOrEqual(2048);
    // …and the block names an inline page instead of pasting it.
    expect(pickBlock(p!, 'browser', p!.href).split('\n')[1]).toBe('page: data:text/html (an inline page; it is open in the browser)');
  });
});
