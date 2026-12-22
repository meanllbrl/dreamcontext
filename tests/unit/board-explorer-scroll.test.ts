/**
 * The whiteboard sidebar (owner, 3 Ara 2026): the board list never jumps to the open board on the
 * owner's own actions, and a project being entered opens on its real folders, never on a flat
 * list that turns into them a moment later. The scroll rule is pure (scrollToOpen.ts); the
 * wiring is pinned in the source, which a pure test cannot reach.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCROLL_DEBT_MS, oweScroll, revealTop, settleScroll } from '../../dashboard/src/pages/whiteboards/scrollToOpen';

const src = (p: string) => readFileSync(join(__dirname, '../../dashboard/src', p), 'utf8');

/** The explorer's two effects, driven render by render: the board effect, then the list effect. */
function explorer() {
  let debt: ReturnType<typeof oweScroll> = null;
  let lastSlug: string | null | undefined;
  const scrolls: string[] = [];
  return {
    scrolls,
    /** One render: `slug` open, `rowDrawn` whether its row is in the list, at `now`. */
    render(slug: string | null, rowDrawn: boolean, now: number) {
      if (slug !== lastSlug) { lastSlug = slug; debt = oweScroll(slug, now); }
      const step = settleScroll(debt, rowDrawn, now);
      if (step === 'scroll' && slug) scrolls.push(slug);
      if (step !== 'wait') debt = null;
    },
  };
}

describe('the open board scrolls into view only when it changes', () => {
  it('scrolls once when a board opens, and never again while the owner opens and folds folders', () => {
    const e = explorer();
    e.render('plan', true, 0);
    expect(e.scrolls).toEqual(['plan']);
    // Opening a sub-folder up top, folding it, pinning, scrolling: every one re-renders the list.
    for (let i = 1; i <= 5; i++) e.render('plan', true, i * 100);
    expect(e.scrolls).toEqual(['plan']);
  });

  it('waits for the row when its folder opens a render later, then scrolls once', () => {
    const e = explorer();
    e.render('deep', false, 0);
    expect(e.scrolls).toEqual([]);
    e.render('deep', true, 50);
    e.render('deep', true, 900);
    expect(e.scrolls).toEqual(['deep']);
  });

  it('a debt nobody could pay lapses, so a later folder action never jumps the list', () => {
    const e = explorer();
    e.render('hidden', false, 0);
    e.render('hidden', true, SCROLL_DEBT_MS + 1);
    expect(e.scrolls).toEqual([]);
  });

  it('opening another board owes a new scroll', () => {
    const e = explorer();
    e.render('a', true, 0);
    e.render('b', true, 10);
    expect(e.scrolls).toEqual(['a', 'b']);
  });

  it('owes nothing with no board open', () => {
    expect(oweScroll(null, 0)).toBeNull();
    expect(settleScroll(null, true, 0)).toBe('none');
  });

  it('the explorer wires the rule: owed on a board change once the list loaded, paid in its own scroller', () => {
    const s = src('pages/whiteboards/BoardExplorer.tsx');
    expect(s).toContain('settleScroll(scrollDebt.current');
    expect(s).toContain('scrollDebt.current = listReady ? oweScroll(openSlug, Date.now()) : null; }, [openSlug, listReady]);');
    // scrollIntoView would also scroll the sidebar column, which the anchor layer reads as the owner's.
    expect(s).not.toContain('scrollIntoView');
    expect(s).toContain('box.scrollTop = revealTop(');
    // Under the accordion only the open project's body scrolls, never the column around it.
    expect(s).toContain("if (body) return body.scrollHeight > body.clientHeight ? body : null;");
  });
});

describe('revealTop: the row comes into its own scroller, moving as little as possible', () => {
  const box = { top: 100, bottom: 500 };
  it('leaves a row in sight where it is', () => {
    expect(revealTop(300, box, { top: 120, bottom: 150 })).toBe(300);
  });
  it('scrolls up to a row above the box, down to one below it', () => {
    expect(revealTop(300, box, { top: 40, bottom: 70 })).toBe(240);
    expect(revealTop(300, box, { top: 560, bottom: 590 })).toBe(390);
  });
  it('a row taller than the box shows its top', () => {
    expect(revealTop(0, box, { top: 520, bottom: 1200 })).toBe(420);
  });
});

describe('a project being entered opens on its real explorer', () => {
  it('the landing row gets an inert slot the landing project portals its explorer into', () => {
    const drawer = src('components/layout/newshell/ChatDrawer.tsx');
    expect(drawer).toContain('ref={row.active ? sb.setBoardsSlot : sb.setBoardsLandingSlot}');
    expect(drawer).toContain('inert={!row.active}');
    expect(drawer).toContain("data-testid={row.active ? 'sidebar-explorer' : 'sidebar-explorer-landing'}");
    expect(drawer).toContain('const landing = accordion && !row.active && busy');
    const page = src('pages/WhiteboardsPage.tsx');
    expect(page).toContain(': (chrome.preparingVault === vault ? slots.boardsLanding : null);');
    // At activation the explorer stays in the same element (no remount) until slots.boards catches up.
    expect(page).toContain('slots.boards ?? (chrome.preparingVault && chrome.preparingVault !== vault ? null : slots.boardsLanding ?? null)');
    // The landing explorer has no New board / New folder: those act on the project on screen.
    expect(page).toContain('footSlot={isActive ? (slots.boardsFoot ?? null) : null}');
    expect(src('components/layout/WindowChrome.tsx')).toContain('boardsLanding: boardsLandingSlot');
  });

  it('an empty slot shows the list skeleton, hidden once the explorer is in it', () => {
    const css = src('components/layout/newshell/ChatDrawer.css');
    expect(css).toContain('.ns-sb-explorer:not(:empty) + .ns-sb-explorer-wait { display: none; }');
  });
});
