/**
 * Today › a working job (owner 26 Nov): a click on a job opens THAT job's live session in the
 * page's panel, where he can read and write (before: a summary card, because the shown slot
 * read the server's view, which a page tab never sets), and the panel widens and narrows by a
 * slide, never in one jump.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PAGE_SLIDE, runPageSlide, slides } from '../../dashboard/src/components/sleepy/super/pageSlide.js';

const superDir = 'dashboard/src/components/sleepy/super';
const read = (p: string) => readFileSync(p, 'utf8');

describe('slides', () => {
  const on = { reduced: false, light: false };
  it('an open or a close slides; a re-measure, reduced motion and Light mode snap', () => {
    expect(slides(908, 568, on)).toBe(true);
    expect(slides(568, 908, on)).toBe(true);
    expect(slides(908, 908 - PAGE_SLIDE.minDelta + 1, on)).toBe(false);
    expect(slides(908, 568, { reduced: true, light: false })).toBe(false);
    expect(slides(908, 568, { reduced: false, light: true })).toBe(false);
    expect(slides(Number.NaN, 568, on)).toBe(false);
  });
});

describe('runPageSlide', () => {
  type Call = { frames: Keyframe[]; cancelled: boolean };
  const fake = () => {
    const calls: Call[] = [];
    const el = {
      animate: vi.fn((frames: Keyframe[]) => {
        const call: Call = { frames, cancelled: false };
        calls.push(call);
        return { finished: Promise.resolve(), cancel: () => { call.cancelled = true; } };
      }),
    } as unknown as HTMLElement;
    return { el, calls };
  };

  it('the panel starts where the edge was and slides home by transform alone; all end cancelled', async () => {
    const panel = fake();
    const card = fake();
    const run = runPageSlide({ panel: [panel.el, card.el], fromX: 908, toX: 568 });
    expect(panel.calls[0].frames).toEqual([{ transform: 'translateX(340px)' }, { transform: 'translateX(0)' }]);
    expect(card.calls[0].frames).toEqual(panel.calls[0].frames);
    await run.finished;
    expect([...panel.calls, ...card.calls].every((c) => c.cancelled)).toBe(true);
  });

  it('never animates a layout property (the chat transcript is not virtualized)', () => {
    const src = read(`${superDir}/pageSlide.ts`);
    expect(src).not.toMatch(/\{ width:|\{ left:|\{ height:/);
  });
});

describe('the wiring', () => {
  it('on the page the shown child is the one the active tab draws, never the server view', () => {
    const src = read(`${superDir}/SuperSurface.tsx`);
    expect(src).toMatch(/const shownCard = props\.page\s+\? ptabs\.show\.map/);
    expect(src).toMatch(/onPageShown\?\.\(pageShownCid === undefined \? null : \{ cid: pageShownCid, write: jobTab \}\)/);
    // Only a job's own tab is writable; a presentation holding a child's chat stays read only.
    expect(src).toMatch(/const jobTab = !!props\.page && ptabs\.active\?\.kind === 'job'/);
    // The panel (its own file since sag-panel) carries the attribute the stage motion slides.
    expect(read(`${superDir}/PagePanelView.tsx`)).toMatch(/data-page-side="panel"/);
  });

  it('the shell homes that child and gives it a composer', () => {
    const shell = read('dashboard/src/components/sleepy/AgentSurface.tsx');
    expect(shell).toMatch(/const cid = pageShown \? pageShown\.cid : shownChild\(superState\);/);
    expect(shell).toMatch(/readOnly=\{marked\.has\(cs\.claudeId\) && !\(pageShown\?\.write && pageShown\.cid === cs\.claudeId\)\}/);
    expect(shell).toMatch(/onPageShown=\{onPageShown\}/);
  });

  it('a job tab is the slot alone (the tab names it); the stage keeps its read-only head', () => {
    const frame = read(`${superDir}/SuperContainer.tsx`);
    expect(frame).toMatch(/\{p\.shownSlot !== 'page' && !panel && <div className="super-card-large-head">/);
  });

  it('the stage motion slides the page panel instead of flying it', () => {
    const motion = read(`${superDir}/StageMotion.tsx`);
    expect(motion).toMatch(/if \('slide' in snap\)/);
    expect(motion).toMatch(/runPageSlide\(\{ panel, fromX: snap\.slide\.fromX, toX: now\.rect\.x \}\)/);
    // A change that leaves the edge in place lets a running slide finish.
    expect(motion).toMatch(/if \(this\.slide && !\('slide' in snap\) && !snap\.snap\) return;/);
  });
});
