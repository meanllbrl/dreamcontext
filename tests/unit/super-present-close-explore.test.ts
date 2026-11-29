import { describe, it } from 'vitest';
import { emptySuperState, presentCards, type SuperContainer, type SuperState } from '../../src/lib/super/types.js';
import { sanitizeSuperState } from '../../src/lib/super/store.js';
import { applyOwnerLayout } from '../../src/server/routes/super.js';
import { activeTab, closeTabs, keptAfter, pageTabs } from '../../dashboard/src/components/sleepy/super/presentTabs.js';

const img = (id: string): SuperContainer => ({ id, kind: 'image', ref: `${id}.png`, shape: 'square', place: 'float' });
const store = (s: SuperState): SuperState => sanitizeSuperState(JSON.parse(JSON.stringify(s)));

describe('explore', () => {
  it('A shown, B queued; owner picks B, closes it, picks again', () => {
    let s: SuperState = { ...emptySuperState(), containers: [img('a1'), img('a2'), img('a3'), img('k')] };
    presentCards(s, ['a1', 'a2', 'a3']);
    s = store(s);
    presentCards(s, ['k']);
    s = store(s);
    const known = new Set(s.containers.map((c) => c.id));
    let kept = keptAfter([], s.view, known);
    const log = (label: string, pick: string | null) => {
      const tabs = pageTabs({ view: s.view, queue: s.presentQueue, kept, jobs: [], known });
      console.log(label, JSON.stringify(s.view), JSON.stringify(s.presentQueue), 'tabs', JSON.stringify(tabs.map((t) => [t.key, t.queued, t.live])), 'active', activeTab(tabs, pick)?.key);
      return tabs;
    };
    let tabs = log('start', null);
    // pick B
    const b = tabs.find((t) => t.cards[0] === 'k')!;
    s = store(applyOwnerLayout(s, { queue: { op: 'show', item: b.queued } }));
    kept = keptAfter(kept, s.view, known);
    tabs = log('after pick B', b.key);
    // close B (active)
    const intent = closeTabs(tabs, b.key, 'one', { kept, jobs: [], queue: s.presentQueue, active: b.key });
    console.log('intent', JSON.stringify(intent));
    const patch: Record<string, unknown> = {};
    if (intent.exit) patch.exit = { cards: s.view.mode === 'present' ? s.view.cards : [], closing: [] };
    if (intent.present) patch.view = { mode: 'present', cards: intent.present };
    if (intent.queue) patch.queue = intent.queue;
    s = store(applyOwnerLayout(s, patch));
    kept = intent.kept;
    tabs = log('after close B', intent.next ?? null);
  });
});
