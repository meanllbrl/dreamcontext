/**
 * Board references read as chips (owner 2026-12-05): the composer's token and the sent bubble's
 * run name the element and its board, never the raw id; the bytes sent stay what they were.
 */
import { describe, expect, it } from 'vitest';
import {
  GLYPH_BOARD, boardTags, boardTagsAsWords, insertTokenAt, parseRefTokens, refLabel, refToken, stripTokens,
} from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import { composeOutgoing, type Attachment } from '../../dashboard/src/components/sleepy/chat/composerScratch.js';
import { inlineRuns } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';
import { refMirrorSegments } from '../../dashboard/src/components/sleepy/chat/ComposerRefLayer.js';
import { elementRefText, groupRefText } from '../../dashboard/src/components/whiteboard/boardComposerLogic.js';
import { commentsMessage } from '../../dashboard/src/components/whiteboard/commentsAskLogic.js';
import { readFileSync } from 'node:fs';

const ID = 'Cpb9y1XrNvmXCR0k_7D-C';
const BLOCK = elementRefText('finans-design', { id: ID, kind: 'HTML', label: 'ekran-p-finans' });
const att: Attachment = { id: 'att-1', kind: 'about', name: 'ekran-p-finans', text: BLOCK };

describe('board reference chips', () => {
  it('the composer token reads name and board, and the message is the tag byte for byte', () => {
    const { draft } = insertTokenAt('', 0, refToken(att));
    const [token] = parseRefTokens(draft);
    expect(token.glyph).toBe(GLYPH_BOARD);
    expect(token.label.replace(/ /g, ' ')).toBe('ekran-p-finans · finans-design');
    expect(draft).not.toContain(ID);
    const [seg] = refMirrorSegments(draft, [], [att]).filter((s) => s.kind === 'ref');
    expect(seg.muted?.replace(/ /g, ' ')).toBe(' · finans-design');
    const words = 'burada tartışmak istiyorum';
    const sent = composeOutgoing(`${draft}${words}`, [att], null, (p) => p).message;
    expect(sent).toBe(`[Board element ${ID} on finans-design: HTML "ekran-p-finans"]\n\n${words}`);
    expect(stripTokens(draft).trim()).toBe('');
  });

  it('the sent text draws as a chip where the tag stood, his words after it', () => {
    const runs = inlineRuns(`${BLOCK}\n\nilk satır\n\nikinci`)!;
    expect(runs[0]).toMatchObject({ kind: 'board', tag: { board: 'finans-design', ids: [ID], name: 'ekran-p-finans' } });
    expect(runs.slice(1).map((r) => (r.kind === 'text' ? r.text : '?')).join('')).toBe(' ilk satır\n\nikinci');
  });

  it('reads a group and a comments tag; a tag quoted mid-sentence stays words', () => {
    const group = groupRefText('plan', [{ id: 'a1', kind: 'Note', label: 'x' }, { id: 'b2', kind: 'Note', label: 'y' }], '2 shapes');
    expect(boardTags(group)[0]).toMatchObject({ kind: 'group', board: 'plan', ids: ['a1', 'b2'], name: '2 shapes' });
    expect(boardTags(commentsMessage('plan', ['caaaaaa1'])!)[0]).toMatchObject({ kind: 'comments', board: 'plan', ids: ['caaaaaa1'] });
    expect(inlineRuns(`see ${BLOCK}`)).toBeNull();
    expect(boardTagsAsWords(`${BLOCK} why`)).toBe(`${GLYPH_BOARD} ekran-p-finans why`);
  });

  it('a board ref put in at the caret keeps its board in its label (inline-geri review r1)', () => {
    // The caret door labels a pending ref from the WHOLE ref (its text names the board), never
    // from its name alone.
    expect(refLabel({ ...att, name: att.name }).replace(/\u00a0/g, ' ')).toBe('ekran-p-finans · finans-design');
    expect(refLabel({ name: att.name }).replace(/\u00a0/g, ' ')).toBe('ekran-p-finans');
    const composer = readFileSync(new URL('../../dashboard/src/components/sleepy/chat/Composer.tsx', import.meta.url), 'utf-8');
    expect(composer).toContain('chips[a.id] = refLabel({ ...a, name: attachedLabel(a, t) }, fits);');
  });
});
