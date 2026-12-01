/**
 * One board open in two places of one window (task tahta-sag-panel, owner 28 Nov: a board shown in
 * a chat's right panel must be editable there, not a red "open on the Whiteboard page" box). Both
 * the page and the panel edit; a write in one makes the other poll at once (boardWriteSignal), and
 * the panel draws no board composer: a selection's chip goes to the chat's composer.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { announceBoardWrite, boardWriteKey, followBoardWrites } = await import('../../dashboard/src/hooks/boardWriteSignal.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('boardWriteSignal', () => {
  it('a write reaches every other editor of the board, never the writer', () => {
    const key = boardWriteKey('/p/a', 'roadmap');
    const got: string[] = [];
    const page = followBoardWrites(key, () => got.push('page'));
    const panel = followBoardWrites(key, () => got.push('panel'));
    announceBoardWrite(key, panel.id);
    expect(got).toEqual(['page']);
    announceBoardWrite(key, page.id);
    expect(got).toEqual(['page', 'panel']);
    page.stop(); panel.stop();
  });
  it('another project or board hears nothing; a stopped editor hears nothing', () => {
    const got: string[] = [];
    const a = followBoardWrites(boardWriteKey('/p/a', 'control-panel'), () => got.push('a'));
    const b = followBoardWrites(boardWriteKey('/p/b', 'control-panel'), () => got.push('b'));
    const other = followBoardWrites(boardWriteKey('/p/a', 'plan'), () => got.push('plan'));
    announceBoardWrite(boardWriteKey('/p/a', 'control-panel'), -1);
    expect(got).toEqual(['a']);
    a.stop();
    announceBoardWrite(boardWriteKey('/p/a', 'control-panel'), -1);
    expect(got).toEqual(['a']);
    b.stop(); other.stop();
  });
});

describe('the shared editor (source)', () => {
  const editor = read('dashboard/src/components/whiteboard/WhiteboardEditor.tsx');
  it('no one-editor lock: the claim and its red box are gone', () => {
    expect(existsSync(join(ROOT, 'dashboard/src/components/whiteboard/boardEditorClaim.ts'))).toBe(false);
    expect(editor).not.toContain('useBoardClaim');
    expect(editor).not.toContain('wb-editor-held');
    expect(read('dashboard/src/context/I18nContext.tsx')).not.toContain('whiteboard.panel.heldElsewhere');
  });
  it('compact writes no hash, draws no title float, and hands the chat its chips', () => {
    expect(editor).toContain('useBoardHash(compact ? null : slug)');
    expect(editor).toMatch(/\{!compact && \(\s*<div className="wbp-float-left">/);
    expect(editor).toContain('chatConv={compact ? chatConv : undefined}');
    const field = read('dashboard/src/components/whiteboard/BoardSuperField.tsx');
    expect(field).toContain('if (inChat) return null;');
  });
  it('every save announces itself and every editor follows the others', () => {
    const hook = read('dashboard/src/hooks/useWhiteboards.ts');
    expect(hook).toContain('announceBoardWrite(writeKey, follow.id)');
    expect(hook).toContain('follow.stop()');
  });
  it('the page mounts the shared editor', () => {
    const page = read('dashboard/src/pages/WhiteboardsPage.tsx');
    expect(page).toContain("import { WhiteboardEditor } from '../components/whiteboard/WhiteboardEditor';");
    expect(page).not.toMatch(/^function WhiteboardEditor/m);
  });
});
