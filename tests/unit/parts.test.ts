/**
 * telefon-kucuk-paket C2: the parts registry. A registered part renders in the same commit (the
 * desk), an unregistered one shows its caller's fallback until it loads (the phone); a load is
 * shared by every caller and a failed untapped load leaves the next call free to try again.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
// The dashboard's own React (the registry's hooks are its hooks), as app-card-phone-open.test.ts does.
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToString } from '../../dashboard/node_modules/react-dom/server.node.js';
import {
  PART_NAMES, Part, loadPart, partNow, registerPart, resetPartsForTests, setPartLoaderForTests, type PartModules,
} from '../../dashboard/src/lib/parts';

const SRC = join(__dirname, '../../dashboard/src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

afterEach(() => { resetPartsForTests(); });

describe('parts registry', () => {
  it('names every part once, chat first, each with its own module and loader', () => {
    expect(PART_NAMES[0]).toBe('chat');
    expect(new Set(PART_NAMES).size).toBe(PART_NAMES.length);
    const src = read('lib/parts.ts');
    for (const n of PART_NAMES) {
      expect(existsSync(join(SRC, 'parts', `${n}.ts`))).toBe(true);
      expect(src).toContain(`${n}: () => import('../parts/${n}')`);
      expect(src).toContain(`${n}: typeof import('../parts/${n}')`);
    }
  });

  it('the desk entry loads every part before its first render, never statically (one chunk each)', () => {
    const desk = read('entries/desk.tsx');
    // A static import would fold the parts into the desk chunk (the 13 Dec build did exactly that).
    expect(desk).not.toMatch(/from '\.\.\/parts\//);
    expect(desk).toContain('return boot(() => Promise.all(PART_NAMES.map((n) => loadPart(n))));');
  });

  it('the phone entry imports no part statically', () => {
    expect(read('entries/phone.tsx')).not.toMatch(/from '\.\.\/parts\//);
  });

  it('a one-shot intent bridge lives inside the part whose component listens to it', () => {
    expect(read('parts/chat.ts')).toContain('DrawerIntentBridge');
  });

  it('a registered part renders in the same commit; an absent one shows the fallback', () => {
    const fake = { Hello: () => createElement('b', null, 'chat here') } as unknown as PartModules['chat'];
    const view = () => createElement(Part, {
      of: 'chat',
      render: (m: PartModules['chat']) => createElement((m as unknown as { Hello: () => null }).Hello),
      fallback: createElement('i', null, 'waiting'),
    });
    expect(renderToString(view())).toBe('<i>waiting</i>');
    registerPart('chat', fake);
    expect(partNow('chat')).toBe(fake);
    expect(renderToString(view())).toBe('<b>chat here</b>');
  });

  it('two callers share one load', async () => {
    let calls = 0;
    const mod = {} as PartModules['threads'];
    setPartLoaderForTests('threads', async () => { calls += 1; return mod; });
    const [a, b] = await Promise.all([loadPart('threads'), loadPart('threads')]);
    expect(a).toBe(mod);
    expect(b).toBe(mod);
    expect(calls).toBe(1);
    expect(partNow('threads')).toBe(mod);
    await loadPart('threads');
    expect(calls).toBe(1);
  });

  it('a deferred part that failed tries again when the page is visible, reload once included, and leaving the app does not use the wait up', () => {
    const src = read('lib/parts.ts');
    const retry = src.slice(src.indexOf('const attempt = (tapped: boolean)'), src.indexOf('if (defer) cancelWait'));
    expect(retry).not.toMatch(/once:\s*true/);
    expect(retry).toMatch(/visibilityState !== 'visible'\) return;/);
    expect(retry).toMatch(/off\(\);\s*attempt\(true\);/);
    expect(src).toMatch(/afterFirstPaint\(\(\) => attempt\(false\)\)/);
  });

  it('a failed untapped load rejects, and the next call tries again', async () => {
    let calls = 0;
    const mod = {} as PartModules['insight'];
    setPartLoaderForTests('insight', async () => {
      calls += 1;
      if (calls === 1) throw new Error('offline');
      return mod;
    });
    await expect(loadPart('insight')).rejects.toThrow('offline');
    expect(partNow('insight')).toBeNull();
    await expect(loadPart('insight')).resolves.toBe(mod);
    expect(calls).toBe(2);
  });
});
