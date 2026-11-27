/**
 * One editor per board in one window (task super-sag-panel C14): AgentSurface stays mounted while
 * the Whiteboard page shows, so the Super panel and the page can hold the same board at once. The
 * page always edits; else the first holder; the other is read-only (a note with the way to the
 * page) until the editing one releases. The compact (panel) editor never writes the URL hash.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { claimBoardEditor, boardEditorOwner, boardClaimKey } = await import('../../dashboard/src/components/whiteboard/boardEditorClaim.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

describe('claimBoardEditor', () => {
  it('two projects in one window each edit their own board of the same name', () => {
    const a = claimBoardEditor(boardClaimKey('/p/a', 'control-panel'), true);
    const b = claimBoardEditor(boardClaimKey('/p/b', 'control-panel'), true);
    expect(boardEditorOwner(boardClaimKey('/p/a', 'control-panel'))).toBe(a.id);
    expect(boardEditorOwner(boardClaimKey('/p/b', 'control-panel'))).toBe(b.id);
    a.release();
    b.release();
  });
  it('a second compact mount waits until the first releases', () => {
    const a = claimBoardEditor('plan');
    const b = claimBoardEditor('plan');
    expect(boardEditorOwner('plan')).toBe(a.id);
    a.release();
    expect(boardEditorOwner('plan')).toBe(b.id);
    b.release();
    expect(boardEditorOwner('plan')).toBeNull();
  });
  it('the Whiteboard page wins over a panel that held the board first, and gives it back', () => {
    const panel = claimBoardEditor('roadmap');
    const page = claimBoardEditor('roadmap', true);
    expect(boardEditorOwner('roadmap')).toBe(page.id);
    page.release();
    expect(boardEditorOwner('roadmap')).toBe(panel.id);
    panel.release();
  });
  it('boards are independent', () => {
    const a = claimBoardEditor('one');
    const b = claimBoardEditor('two');
    expect(boardEditorOwner('one')).toBe(a.id);
    expect(boardEditorOwner('two')).toBe(b.id);
    a.release(); b.release();
  });
});

describe('the shared editor (source)', () => {
  const src = readFileSync(join(ROOT, 'dashboard/src/components/whiteboard/WhiteboardEditor.tsx'), 'utf8');
  it('compact writes no hash and draws no title float', () => {
    expect(src).toContain('useBoardHash(compact ? null : slug)');
    expect(src).toMatch(/\{!compact && \(\s*<div className="wbp-float-left">/);
  });
  it('a held board shows the way to the page, never a second editor', () => {
    expect(src).toContain('useBoardClaim(boardClaimKey(vault, props.slug), !props.compact)');
    expect(src).toContain('data-testid="wb-editor-held"');
  });
  it('the page mounts the shared editor', () => {
    const page = readFileSync(join(ROOT, 'dashboard/src/pages/WhiteboardsPage.tsx'), 'utf8');
    expect(page).toContain("import { WhiteboardEditor } from '../components/whiteboard/WhiteboardEditor';");
    expect(page).not.toMatch(/^function WhiteboardEditor/m);
  });
});
