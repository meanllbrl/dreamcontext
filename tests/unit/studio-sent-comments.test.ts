/**
 * Studio comments sent to an agent (owner 14 Dec): the send carries its own `[Studio comments …]`
 * tag (never the board's), the agent's read command stays whole, the chat takes the tag and the
 * app's canned line out of his bubble and draws the card, and the card's click opens the asset at
 * the comment. Fictional names throughout.
 */
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { studioCommentsMessage, studioTitleWord, commentsMessage, assetPointerLine } from '../../dashboard/src/components/whiteboard/commentsAskLogic.js';
import { splitCommentsTag } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';
import { replyQuote } from '../../dashboard/src/components/sleepy/chat/replyQuote.js';
import { parseViewId, viewId } from '../../dashboard/src/pages/design/designModel.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (f: string) => readFileSync(join(ROOT, f), 'utf-8');

describe('the Studio send message', () => {
  it('an asset: its title in the line, the same read command plus studio show', () => {
    const m = studioCommentsMessage('asset', 'acme-ad', ['caaaaaa1', 'bad id', 'caaaaaa2'], 'Acme ad · spring')!;
    expect(m.startsWith('Answer these Studio comments on "Acme ad · spring", each under its own thread.')).toBe(true);
    expect(m).toContain('[Studio comments asset=acme-ad ids=caaaaaa1,caaaaaa2 · read: dreamcontext whiteboard comments list acme-ad --ids caaaaaa1,caaaaaa2 · see: dreamcontext studio show acme-ad]');
    expect(m).not.toContain('[Board comments');
    expect(m).not.toContain('these board');
    expect(m).not.toContain('bad id');
  });
  it('a design: no studio show; a bad slug or no good id sends nothing', () => {
    const m = studioCommentsMessage('design', 'acme-flow', ['caaaaaa1'], 'Settings')!;
    expect(m).toContain('[Studio comments design=acme-flow ids=caaaaaa1 · read: dreamcontext whiteboard comments list acme-flow --ids caaaaaa1]');
    expect(studioCommentsMessage('asset', 'Bad Slug', ['caaaaaa1'], 'x')).toBeNull();
    expect(studioCommentsMessage('asset', 'ok', ['nope'], 'x')).toBeNull();
  });
  it('a title with quotes or new lines is one safe line', () => {
    expect(studioTitleWord('A "quoted"\nname')).toBe('A quoted name');
    expect(studioCommentsMessage('asset', 'a', ['caaaaaa1'], '')!.startsWith('Answer these Studio comments, each under its own thread.')).toBe(true);
  });
});

describe('the chat reads it', () => {
  it('takes the tag and the canned line out, keeps his words, names the asset', () => {
    const m = studioCommentsMessage('asset', 'acme-ad', ['caaaaaa1', 'caaaaaa2'], 'Acme ad')!;
    expect(splitCommentsTag(m)).toEqual({ text: '', board: 'acme-ad', ids: ['caaaaaa1', 'caaaaaa2'], studio: { kind: 'asset', title: 'Acme ad' } });
    expect(splitCommentsTag(`${m}\n\nCan you finish tonight?`)?.text).toBe('Can you finish tonight?');
    expect(splitCommentsTag('[Studio comments asset=x ids=nope · read: y]')).toBeNull();
    // A send with no Super carries the agent's pointer line (askAboutAsset): never in his bubble.
    expect(splitCommentsTag(`${m}\n\n${assetPointerLine('acme-ad')}`)?.text).toBe('');
    const long = `a${'b'.repeat(120)}`;
    expect(splitCommentsTag(`${studioCommentsMessage('asset', 'acme-ad', ['caaaaaa1'], 'x')!}\n\n${assetPointerLine(long)}`)?.text).toBe('');
    expect(read('dashboard/src/pages/design/studio/StudioAsk.tsx')).toContain('assetPointerLine(slug)');
  });
  it('a board send is untouched (its chip, its words)', () => {
    const b = splitCommentsTag(commentsMessage('acme-board', ['caaaaaa1'])!);
    expect(b?.studio).toBeUndefined();
    expect(b?.board).toBe('acme-board');
  });
  it('a reply to it quotes what was sent, never the tag', () => {
    const q = replyQuote(studioCommentsMessage('asset', 'acme-ad', ['caaaaaa1'], 'Acme ad')!);
    expect(JSON.stringify(q)).toContain('1 comment · Acme ad');
    expect(JSON.stringify(q)).not.toContain('Studio comments asset=');
  });
  it('the transcript draws the card from one shared component', () => {
    const src = read('dashboard/src/components/sleepy/chat/TranscriptItem.tsx');
    expect(src).toContain('<SentStudioComments');
    expect(src).toContain('boardComments && !boardComments.studio');
  });
});

describe('the card opens the asset at the comment', () => {
  it('asset view ids round-trip with and without a comment', () => {
    expect(parseViewId(viewId({ kind: 'asset', slug: 'acme-ad', comment: 'caaaaaa1' }))).toEqual({ kind: 'asset', slug: 'acme-ad', comment: 'caaaaaa1' });
    expect(parseViewId('asset:acme-ad')).toEqual({ kind: 'asset', slug: 'acme-ad' });
    expect(parseViewId('asset:acme-ad~bad')).toEqual({ kind: 'overview', tab: 'flows' });
  });
  it('every Studio surface sends through the Studio message', () => {
    const panel = read('dashboard/src/pages/design/studio/CommentsPanel.tsx');
    expect(panel).toContain('studioCommentsMessage(kind, board');
    expect(panel).not.toMatch(/\bcommentsMessage\(/);
    expect(read('dashboard/src/pages/design/studio/AssetPage.tsx')).toMatch(/askAboutAsset\(bus, vault, slug, a\.title, msg\) : Promise\.resolve\(false\)\), 'asset'[,)]/);
  });
});

describe('a design send names where its comments sit', () => {
  it('the tag carries at=<view> and the chat reads it back', () => {
    const m = studioCommentsMessage('design', 'acme-flow', ['caaaaaa1'], 'Settings', 'screen:acme-flow/settings')!;
    expect(m).toContain('[Studio comments design=acme-flow at=screen:acme-flow/settings ids=caaaaaa1 · read: dreamcontext whiteboard comments list acme-flow --ids caaaaaa1]');
    expect(splitCommentsTag(m)?.studio).toEqual({ kind: 'design', title: 'Settings', at: 'screen:acme-flow/settings' });
    expect(parseViewId('screen:acme-flow/settings').kind).toBe('screen');
  });
  it('a bad view is left out, never breaks the tag; an asset never carries one', () => {
    expect(studioCommentsMessage('design', 'acme-flow', ['caaaaaa1'], 'x', 'Bad View!')).not.toContain(' at=');
    expect(studioCommentsMessage('asset', 'acme-ad', ['caaaaaa1'], 'x', 'theme')).not.toContain(' at=');
  });
  it('screens, parts and theme each send their view', () => {
    expect(read('dashboard/src/pages/design/ScreenStage.tsx')).toContain("'design', `screen:${flow}/${screenKey}`)");
    const sys = read('dashboard/src/pages/design/SystemPages.tsx');
    expect(sys).toContain("'design', `component:${name}`)");
    expect(sys).toContain("'design', 'theme')");
  });
  it('the card opens the view a design send names', () => {
    expect(read('dashboard/src/components/sleepy/chat/SentStudioComments.tsx')).toContain("parseViewId(studio.at).kind !== 'overview' ? studio.at : ''");
  });
});
