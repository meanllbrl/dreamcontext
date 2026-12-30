import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { boxEmpty, commentBox, escAction, putPlace, readPlace, showSend, watchPlace } from '../../dashboard/src/pages/design/studio/commentDrafts';
import { postOf } from '../../dashboard/src/pages/design/studio/CommentComposer';
import { addAttachments, dropScratch, type Attachment } from '../../dashboard/src/components/sleepy/chat/composerScratch';

const pic = (id: string, path?: string): Attachment => ({ id, kind: 'image', name: `${id}.png`, path } as Attachment);

describe('an unsent Studio comment', () => {
  afterEach(() => dropScratch('box-pic'));

  it('a second click moves where it goes and keeps what he wrote', () => {
    putPlace('flow-a', { x: 1 });
    commentBox('flow-a').draft = 'make this bigger';
    putPlace('flow-a', { x: 2 });
    expect(readPlace('flow-a')).toEqual({ x: 2 });
    expect(commentBox('flow-a').draft).toBe('make this bigger');
    expect(readPlace('flow-b')).toBeNull();
  });
  it('a post finishing after the stage went away clears the place, and the live stage hears it', () => {
    putPlace('flow-c', { x: 1 });
    let heard = 0;
    const stop = watchPlace('flow-c', () => { heard++; });
    putPlace('flow-c', null);
    stop();
    putPlace('flow-c', { x: 3 });
    expect(heard).toBe(1);
  });
  it('a box with words or a picture is not empty', () => {
    expect(boxEmpty(null, 'box-new')).toBe(true);
    commentBox('box-words').draft = ' hi ';
    expect(boxEmpty(null, 'box-words')).toBe(false);
    addAttachments('box-pic', [pic('p1', '/p/1.png')]);
    expect(boxEmpty(null, 'box-pic')).toBe(false);
  });
  it('Esc leaves the field when something is written and closes only an empty composer', () => {
    expect(escAction(false)).toBe('blur');
    expect(escAction(true)).toBe('close');
  });
  it('a written comment never blocks the Esc chain of the stage', () => {
    const src = readFileSync('dashboard/src/pages/design/ScreenStage.tsx', 'utf8');
    expect(src).toContain('if (spot.dismiss()) return true;');
    expect(src).toContain('else if (commenting) setCommenting(false);');
  });
  it('the send button is hidden with no open comment', () => {
    expect(showSend(0)).toBe(false);
    expect(showSend(2)).toBe(true);
  });
});

describe('what the composer posts', () => {
  it('his words, line breaks kept, and the uploaded pictures by path', () => {
    expect(postOf('first line\nsecond line', [pic('a', '/p/a.png'), pic('b', '/p/b.png')]))
      .toEqual({ text: 'first line\nsecond line', pictures: ['/p/a.png', '/p/b.png'] });
  });
  it('a file that is not a picture is refused, never dropped quietly', () => {
    expect(postOf('see', [{ ...pic('d', '/p/d.pdf'), kind: 'file' }])).toBeNull();
  });
});
