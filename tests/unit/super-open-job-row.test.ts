/**
 * A card's "Open job" (field 2026-12-09, a member's page: "open job çalışmıyor"). The press goes
 * through `openJobRow`, which every mounted stage answers. On the page the stage's old answer was
 * its side-by-side view, which adds no tab for a job whose tab is already open, so the panel fell
 * back to Today and the press did nothing. Now the stage opens the job's own tab (the verb a job
 * row's "Aç" runs) and `openJobRow` says whether any stage showed it, so the card says why when
 * none could. Fictional jobs (synthetic-fixtures pattern).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { onOpenJobRow, openJobRow } from '../../dashboard/src/components/sleepy/super/superJobsStore.js';
import { activeTab, pageTabs } from '../../dashboard/src/components/sleepy/super/presentTabs.js';

const CHILD = '0f0f0f0f-1111-4222-8333-444444444444';
const offs: Array<() => void> = [];
afterEach(() => { while (offs.length) offs.pop()!(); });

describe('openJobRow tells the card whether the job opened', () => {
  it('no stage mounted: false, so the card can say why instead of staying silent', () => {
    expect(openJobRow(`c:${CHILD}`)).toBe(false);
  });
  it('a stage that does not hold the child: false; the stage that holds it: true', () => {
    const seen: string[] = [];
    offs.push(onOpenJobRow(() => false));
    expect(openJobRow(`c:${CHILD}`)).toBe(false);
    offs.push(onOpenJobRow((row) => { seen.push(row); return row === `c:${CHILD}`; }));
    expect(openJobRow(`c:${CHILD}`)).toBe(true);
    expect(seen).toEqual([`c:${CHILD}`]);
  });
  it('a listener that answers nothing (void) never counts as shown', () => {
    offs.push(onOpenJobRow(() => undefined));
    expect(openJobRow(`c:${CHILD}`)).toBe(false);
  });
});

describe('on the page, a job whose tab is open opens by its tab, never by a side-by-side view', () => {
  const known = new Set(['card-job', 'card-other']);
  it('the old verb: a side-by-side view of a job already open as a tab adds no tab and the panel falls to Today', () => {
    const tabs = pageTabs({ view: { mode: 'half', card: 'card-job', by: 'owner', ownerAt: 2 }, kept: [], jobs: ['card-job'], known });
    expect(tabs.map((t) => t.key)).toEqual(['j:card-job']);
    // His press clears the pick (usePageTabs follows "the live tab"): none is live, so Today.
    expect(activeTab(tabs, null)).toBeNull();
  });
  it('the job tab verb picks the job tab itself', () => {
    const tabs = pageTabs({ view: { mode: 'float' }, kept: [], jobs: ['card-job'], known });
    expect(activeTab(tabs, 'j:card-job')).toMatchObject({ kind: 'job', cards: ['card-job'] });
  });
});
