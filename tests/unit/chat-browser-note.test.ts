/**
 * What a chat is told about its browser and when its process is replaced (plan
 * uye-kendi-tarayicisi C4, D9, AC8).
 */
import { describe, it, expect } from 'vitest';
import { browserNote, heldBrowserVariant, reconcileBrowser, type BrowserState } from '../../src/server/chat-browser-note.js';
import type { BrowserIdentity } from '../../src/lib/browser-profiles.js';

const AYSE: BrowserIdentity = { kind: 'member', slug: 'ayse', scope: 'project' };
const PROJECT: BrowserIdentity = { kind: 'project' };

const user = (text: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
const compact = JSON.stringify({ type: 'system', subtype: 'compact_boundary' });

describe('heldBrowserVariant', () => {
  it('reads the last note the server wrote, and forgets it at a compaction', () => {
    const has = browserNote('has', AYSE)!;
    const off = browserNote('off', AYSE)!;
    expect(heldBrowserVariant('')).toBeNull();
    expect(heldBrowserVariant([user('hi'), user(off)].join('\n'))).toBe('off');
    expect(heldBrowserVariant([user(off), user(has)].join('\n'))).toBe('has');
    expect(heldBrowserVariant([user(has), compact].join('\n'))).toBeNull();
    expect(heldBrowserVariant([user(has), compact, user(off)].join('\n'))).toBe('off');
  });

  it('never from conversation text, a tool result or a compaction summary', () => {
    const has = browserNote('has', AYSE)!;
    expect(heldBrowserVariant(user(`he pasted: ${has}`))).toBeNull();
    expect(heldBrowserVariant(user(has, { isCompactSummary: true }))).toBeNull();
    const toolResult = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: has }] } });
    expect(heldBrowserVariant(toolResult)).toBeNull();
    const assistant = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: has }] } });
    expect(heldBrowserVariant(assistant)).toBeNull();
  });
});

describe('browserNote', () => {
  it('has, off, and none for no identity', () => {
    expect(browserNote('has', AYSE)).toMatch(/^<dc-browser variant=has>/);
    expect(browserNote('has', AYSE)).toContain('dreamcontext browser login ayse <url>');
    expect(browserNote('off', PROJECT)).toMatch(/^<dc-browser variant=off>/);
    expect(browserNote('off', PROJECT)).toContain('dreamcontext browser login --project <url>');
    expect(browserNote('none', AYSE)).toBeNull();
    expect(browserNote('has', null)).toBeNull();
  });
});

const S = (resolution: BrowserState['resolution'], on: boolean): BrowserState => ({ resolution, on });

describe('reconcileBrowser (C4)', () => {
  it('no identity owes nothing', () => {
    expect(reconcileBrowser({ identity: null, spawned: S('none', false), now: S('none', true), variant: 'none', held: null }))
      .toEqual({ respawn: false, note: null });
  });

  it('under none the switch owes a respawn; under found it owes nothing', () => {
    expect(reconcileBrowser({ identity: AYSE, spawned: S('none', false), now: S('none', true), variant: 'off', held: 'off' }))
      .toEqual({ respawn: true, note: null });
    expect(reconcileBrowser({ identity: AYSE, spawned: S('none', true), now: S('none', false), variant: 'has', held: 'has' }).respawn).toBe(true);
    expect(reconcileBrowser({ identity: AYSE, spawned: S('found', false), now: S('found', true), variant: 'has', held: 'has' }))
      .toEqual({ respawn: false, note: null });
    expect(reconcileBrowser({ identity: AYSE, spawned: S('none', false), now: S('found', false), variant: 'off', held: 'off' }).respawn).toBe(true);
  });

  it('the note rides exactly when the transcript holds another variant, never the same', () => {
    const at = (variant: 'has' | 'off' | 'none', held: 'has' | 'off' | null) =>
      reconcileBrowser({ identity: AYSE, spawned: S('none', variant === 'has'), now: null, variant, held }).note;
    expect(at('has', null)).toMatch(/variant=has/); // first spawn, or dropped by a compaction
    expect(at('has', 'off')).toMatch(/variant=has/); // OFF to HAS
    expect(at('off', 'has')).toMatch(/variant=off/); // HAS to OFF
    expect(at('off', null)).toMatch(/variant=off/);
    expect(at('has', 'has')).toBeNull();
    expect(at('off', 'off')).toBeNull();
    expect(at('none', 'has')).toBeNull(); // owner-attached, name-taken: no note
  });
});
