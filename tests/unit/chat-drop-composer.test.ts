/**
 * A file dropped on a chat window's composer attaches like on the Super's (owner, Telegram
 * 2026-12-09: "Chat window'daki composer'a sürükle bırakta dosya alamıyor ama super'de alıyor").
 *
 * Root cause: the surface's drop resolved its target through the LIVE session only. A chat parked
 * under machine load has none (its process is stopped) yet draws the same composer over its
 * transcript, so its drops were taken and lost; the Super is never parked, so it always took them.
 * `dropComposerKey` is now the one answer for every chat a drop can land on, and
 * `stageDroppedFiles` the one way the files become chips. Browser proof:
 * scripts/verify/chat-window-drop.mjs.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { dropComposerKey, stageDroppedFiles, readScratch, dropScratch } from '../../dashboard/src/components/sleepy/chat/composerScratch';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

describe('dropComposerKey: which composer a dropped file goes into', () => {
  it('a live chat: its conversation (its own scratch bucket first)', () => {
    expect(dropComposerKey({ live: { kind: 'chat', claudeId: 'c-1' } })).toBe('c-1');
    expect(dropComposerKey({ live: { kind: 'chat', claudeId: 'c-1', scratchId: 'board:x' } })).toBe('board:x');
  });

  it('a chat parked under load, with no live session: its conversation, the composer it draws', () => {
    expect(dropComposerKey({ live: null, meta: { dormant: true, parked: { transport: 'chat' }, claudeId: 'c-parked' } })).toBe('c-parked');
  });

  it('no chat composer: a terminal, a parked terminal, a dormant tab with no park', () => {
    expect(dropComposerKey({ live: { kind: 'agent', claudeId: 'a-1' } })).toBeNull();
    expect(dropComposerKey({ live: null, meta: { dormant: true, parked: { transport: 'agent' }, claudeId: 'a-2' } })).toBeNull();
    expect(dropComposerKey({ live: null, meta: { dormant: true, claudeId: 'c-3' } })).toBeNull();
    expect(dropComposerKey({ live: null, meta: null })).toBeNull();
  });
});

describe('stageDroppedFiles: every file a chip now, the bytes one at a time', () => {
  beforeEach(() => { dropScratch('drop-conv'); });

  it('stages a chip per file and uploads them in order, never together', async () => {
    let running = 0;
    let most = 0;
    const order: string[] = [];
    const upload = async (f: File) => {
      running += 1; most = Math.max(most, running);
      await new Promise((r) => { setTimeout(r, 5); });
      order.push(f.name);
      running -= 1;
      return `/tmp/${f.name}`;
    };
    stageDroppedFiles('drop-conv', [new File(['a'], 'a.txt'), new File(['b'], 'b.png', { type: 'image/png' })], upload);
    expect(readScratch('drop-conv').attachments.map((a) => a.name)).toEqual(['a.txt', 'b.png']);
    await new Promise((r) => { setTimeout(r, 60); });
    expect(order).toEqual(['a.txt', 'b.png']);
    expect(most).toBe(1);
    expect(readScratch('drop-conv').attachments.map((a) => a.path)).toEqual(['/tmp/a.txt', '/tmp/b.png']);
  });
});

describe('the surface takes every drop through the one path', () => {
  it('AgentSurface resolves the target with dropComposerKey, never the live session alone', () => {
    const src = readFileSync(join(ROOT, 'dashboard/src/components/sleepy/AgentSurface.tsx'), 'utf-8');
    const at = src.indexOf('const deliverDrops = useCallback(');
    expect(at).toBeGreaterThan(0);
    const body = src.slice(at, src.indexOf('}, [vault]);', at));
    expect(body).toContain('dropComposerKey(');
    expect(body).toContain('stageDroppedFiles(');
    expect(body).not.toContain('stageUpload(');
  });
});
