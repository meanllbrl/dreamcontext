/**
 * A switch between Supers keeps the stage it left mounted and hidden (super/warmStages.ts), so
 * going back is instant (owner rule ke3yf6j767; the member page -> Super row took ~1.2 s). Pinned:
 * the order never changes while a stage is kept (a moved node is laid out again), main's stage is
 * always kept, members beyond the limit leave least recently shown first, a hidden copy is reused
 * while its stage's element is the same (React skips it), and the wiring that keeps a warm stage's
 * chat in its own slot and off the Esc and job-row paths. `AgentSurface` cannot mount in a unit
 * test: its wiring is pinned by source.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement, type ReactElement } from 'react';
import { createWarmStages } from '../../dashboard/src/components/sleepy/super/warmStages.js';

const el = (id: string, n = 0): ReactElement => createElement('div', { key: id, 'data-id': id, 'data-n': n });
const hide = (e: ReactElement): ReactElement => createElement('div', { ...(e.props as object), key: e.key, 'data-warm': 'true' });
const ids = (list: ReactElement[]) => list.map((e) => `${(e.props as Record<string, string>)['data-id']}${(e.props as Record<string, string>)['data-warm'] ? '*' : ''}`);

describe('warm Super stages', () => {
  it('keeps the stage left behind, hidden, in its first place', () => {
    const w = createWarmStages({ main: 'main', hide });
    expect(ids(w.render('main', el('main')))).toEqual(['main']);
    expect(ids(w.render('m:meta', el('m:meta')))).toEqual(['main*', 'm:meta']);
    // Back to main: nothing moves, the member waits behind.
    expect(ids(w.render('main', el('main')))).toEqual(['main', 'm:meta*']);
    expect(w.hiddenIds('main')).toEqual(['m:meta']);
  });

  it('always keeps main; the members beyond the limit go least recently shown first', () => {
    const w = createWarmStages({ main: 'main', hide, members: 2 });
    w.render('main', el('main'));
    w.render('m:a', el('m:a'));
    w.render('m:b', el('m:b'));
    w.render('m:a', el('m:a'));
    expect(ids(w.render('m:c', el('m:c')))).toEqual(['main*', 'm:a*', 'm:c']);
    expect(w.hiddenIds('m:c')).toEqual(['main', 'm:a']);
  });

  it('reuses one hidden copy while its stage is unchanged, so React skips it', () => {
    let made = 0;
    const w = createWarmStages({ main: 'main', hide: (e) => { made += 1; return hide(e); } });
    const mainEl = el('main');
    w.render('main', mainEl);
    const a = w.render('m:x', el('m:x', 1))[0];
    const b = w.render('m:x', el('m:x', 2))[0];
    expect(a).toBe(b);
    expect(made).toBe(1);
  });

  it('clear drops every stage', () => {
    const w = createWarmStages({ main: 'main', hide });
    w.render('main', el('main'));
    w.render('m:x', el('m:x'));
    w.clear();
    expect(ids(w.render('m:x', el('m:x')))).toEqual(['m:x']);
  });
});

describe('warm stage wiring', () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL(`../../dashboard/src/components/${p}`, import.meta.url)), 'utf-8');
  const surface = read('sleepy/AgentSurface.tsx');
  const stage = read('sleepy/super/SuperSurface.tsx');
  const css = read('sleepy/super/SuperSurface.css');

  it('renders the stages through the cache, in one grid cell', () => {
    expect(surface).toMatch(/handedOver && stageView \? warmStages\(activeSuperId, \(/);
    expect(surface).toMatch(/className="super-stages"/);
    expect(css).toMatch(/\.super-stages > \.super-surface \{ grid-area: 1 \/ 1;/);
  });

  it('hides a warm stage under the shown one by z-index only: nothing inherited, nothing that drops its layout, no `order` (WebKit ignores it)', () => {
    const rule = css.match(/\.super-stages > \.super-surface\[data-warm\] \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/z-index: -1/);
    expect(rule).not.toMatch(/order|visibility|display|pointer-events|content-visibility/);
    expect(stage).not.toMatch(/inert=\{props\.warm/);
  });

  it('keeps a warm stage chat in its slot and places only into the active stage', () => {
    expect(surface).toMatch(/!homed\.has\(s\.id\) && !keptWarm\.has\(s\.id\)/);
    expect(surface).toMatch(/\.super-surface\[data-super-id="\$\{CSS\.escape\(activeSuperIdRef\.current\)\}"\]:not\(\[data-warm\]\)/);
  });

  it('a warm stage owns no Esc, no job row and no shared handle', () => {
    expect(surface).toMatch(/'\.super-surface\[data-presenting\]:not\(\[data-warm\]\)'/);
    expect(stage).toMatch(/onOpenJobRow\(\(row\) => !warmRef\.current &&/);
    expect(stage).toMatch(/if \(props\.stageShowChild && !props\.warm\)/);
  });

  it('the phone recorder is an attribute on the card, never a :has(.pg-rec) rule', () => {
    const phone = read('phone/phoneChat.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(phone).not.toMatch(/:has\(\.pg-rec/);
    expect(phone).toMatch(/\.chat-cmp-card\[data-rec\]/);
    expect(read('sleepy/chat/Composer.tsx')).toMatch(/data-rec=\{phoneRecOn \? '' : undefined\}/);
  });
});
