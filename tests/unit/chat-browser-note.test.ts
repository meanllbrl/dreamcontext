/**
 * What a chat is told about its browser and when its process is replaced (plan
 * uye-kendi-tarayicisi C4, D9, AC8).
 */
import { describe, it, expect } from 'vitest';
import { browserNote, heldBrowserVariant, reconcileBrowser, type BrowserState } from '../../src/server/chat-browser-note.js';
import type { BrowserIdentity } from '../../src/lib/browser-profiles.js';

const AYSE: BrowserIdentity = { kind: 'member', slug: 'ayse', scope: 'project' };
const PROJECT: BrowserIdentity = { kind: 'project' };
const ROOT = '/Users/o/My Projects/shop';

const user = (text: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, ...extra });
const compact = JSON.stringify({ type: 'system', subtype: 'compact_boundary' });

describe('heldBrowserVariant', () => {
  it('reads the last note the server wrote, and forgets it at a compaction', () => {
    const has = browserNote('has', AYSE, ROOT)!;
    const off = browserNote('off', AYSE, ROOT)!;
    expect(heldBrowserVariant('')).toBeNull();
    expect(heldBrowserVariant([user('hi'), user(off)].join('\n'))).toBe('off');
    expect(heldBrowserVariant([user(off), user(has)].join('\n'))).toBe('has');
    expect(heldBrowserVariant([user(has), compact].join('\n'))).toBeNull();
    expect(heldBrowserVariant([user(has), compact, user(off)].join('\n'))).toBe('off');
    expect(heldBrowserVariant([user(has), user(browserNote('temp', AYSE, ROOT)!)].join('\n'))).toBe('temp');
  });

  it('never from conversation text, a tool result or a compaction summary', () => {
    const has = browserNote('has', AYSE, ROOT)!;
    expect(heldBrowserVariant(user(`he pasted: ${has}`))).toBeNull();
    expect(heldBrowserVariant(user(has, { isCompactSummary: true }))).toBeNull();
    const toolResult = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: has }] } });
    expect(heldBrowserVariant(toolResult)).toBeNull();
    const assistant = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: has }] } });
    expect(heldBrowserVariant(assistant)).toBeNull();
  });
});

describe('browserNote', () => {
  it('has, temp, off, and none for no identity', () => {
    expect(browserNote('has', AYSE, ROOT)).toMatch(/^<dc-browser variant=has>/);
    // A kept, logged-in browser carries the panel's confirm-before-acting rule (review r1).
    expect(browserNote('has', AYSE, ROOT)).toContain('never buy, send, post or delete on a site without asking him first');
    expect(browserNote('temp', AYSE, ROOT)).toMatch(/^<dc-browser variant=temp>/);
    expect(browserNote('off', PROJECT, ROOT)).toMatch(/^<dc-browser variant=off>/);
    expect(browserNote('none', AYSE, ROOT)).toBeNull();
    expect(browserNote('has', null, ROOT)).toBeNull();
  });

  it('every note that gives a browser says to use it, never a script of its own (owner 2026-11-28)', () => {
    for (const v of ['has', 'temp', 'panel'] as const) {
      const note = browserNote(v, AYSE, ROOT)!;
      expect(note).toContain('use THESE tools: he watches them');
      expect(note).toContain('Never a browser of your own');
      // Parallel sub-agents would fight over one selected tab (owner 2026-11-28, multi-tab ask).
      expect(note).toContain('give browser work to one sub-agent at a time');
      // Owner 2026-11-28: "playwright özellikle istenmedikçe kendi browser'unu kullansın".
      expect(note).toContain('unless the owner, or your own instructions, name that tool for that exact job');
      expect(note).toContain("the project's own browser script or Chrome debugging port");
    }
    expect(browserNote('off', AYSE, ROOT)).not.toContain('use THESE tools');
  });

  it('names the project by its root and the address quoted, so the card reaches this browser from any folder', () => {
    const root = "'/Users/o/My Projects/shop'";
    expect(browserNote('has', AYSE, ROOT)).toContain(`\`dreamcontext browser login ayse --project-root ${root} '<url>'\``);
    expect(browserNote('temp', AYSE, ROOT)).toContain(`\`dreamcontext browser login ayse --project-root ${root} '<url>'\``);
    expect(browserNote('off', PROJECT, ROOT)).toContain(`\`dreamcontext browser login --project --project-root ${root} '<url>'\``);
    expect(browserNote('off', PROJECT, ROOT)).toContain(`\`dreamcontext browser on --project --project-root ${root}\``);
    // The model runs it and sends the card the CLI prints, never one it writes by hand.
    for (const v of ['has', 'temp', 'off'] as const) expect(browserNote(v, AYSE, ROOT)).toContain('send that card exactly as printed');
  });

  it('has tells it the browser is shared by its sessions and what "already in use" really costs', () => {
    const has = browserNote('has', AYSE, ROOT)!;
    expect(has).toContain('close it (`browser_close`) as soon as a step no longer needs it');
    expect(has).toContain('10 minutes after its last use');
  });
});

const S = (resolution: BrowserState['resolution'], on: boolean): BrowserState => ({ resolution, on });

describe('reconcileBrowser (C4)', () => {
  it('no identity owes nothing', () => {
    expect(reconcileBrowser({ identity: null, projectRoot: ROOT, spawned: S('none', false), now: S('none', true), variant: 'none', held: null }))
      .toEqual({ respawn: false, note: null });
  });

  it('the switch owes a respawn under none and under found; an owner-chosen profile owes nothing', () => {
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('none', false), now: S('none', true), variant: 'off', held: 'off' }))
      .toEqual({ respawn: true, note: null });
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('none', true), now: S('none', false), variant: 'has', held: 'has' }).respawn).toBe(true);
    // Under found the switch picks the profile: OFF today's folder browser, ON the member's own.
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('found', false), now: S('found', true), variant: 'temp', held: 'temp' }))
      .toEqual({ respawn: true, note: null });
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('found', true), now: S('found', false), variant: 'has', held: 'has' }).respawn).toBe(true);
    // The owner's own definition chose the profile (variant none): the switch changes nothing.
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('found', false), now: S('found', true), variant: 'none', held: null }))
      .toEqual({ respawn: false, note: null });
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('none', false), now: S('found', false), variant: 'off', held: 'off' }).respawn).toBe(true);
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('found', true), now: S('found', true), variant: 'has', held: 'has' }).respawn).toBe(false);
  });

  it('the note rides exactly when the transcript holds another variant, never the same', () => {
    const at = (variant: 'has' | 'off' | 'none', held: 'has' | 'off' | null) =>
      reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('none', variant === 'has'), now: null, variant, held }).note;
    expect(at('has', null)).toMatch(/variant=has/); // first spawn, or dropped by a compaction
    expect(at('has', 'off')).toMatch(/variant=has/); // OFF to HAS
    expect(at('off', 'has')).toMatch(/variant=off/); // HAS to OFF
    expect(at('off', null)).toMatch(/variant=off/);
    expect(at('has', 'has')).toBeNull();
    expect(at('off', 'off')).toBeNull();
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('found', false), now: null, variant: 'temp', held: null }).note).toMatch(/variant=temp/);
    expect(reconcileBrowser({ identity: AYSE, projectRoot: ROOT, spawned: S('found', false), now: null, variant: 'temp', held: 'temp' }).note).toBeNull();
    expect(at('none', 'has')).toBeNull(); // owner-attached, name-taken: no note
  });
});

describe('the panel browser note (super-sag-panel C9)', () => {
  const SUPER: BrowserIdentity = { kind: 'super' } as BrowserIdentity;
  it('names the Browser tab, never advises closing it and gives no login command', () => {
    const n = browserNote('panel', SUPER, ROOT)!;
    expect(n).toMatch(/^<dc-browser variant=panel>/);
    expect(n).toMatch(/Browser tab/);
    expect(n).not.toMatch(/browser_close/);
    expect(n).not.toMatch(/dreamcontext browser login/);
  });
  it('the transcript reads a held panel note', () => {
    expect(heldBrowserVariant(user(browserNote('panel', SUPER, ROOT)!))).toBe('panel');
  });
  it('the attach turning on or off respawns; while it holds the switch changes nothing', () => {
    const P = (panel: boolean, on = false): BrowserState => ({ resolution: 'none', on, panel });
    expect(reconcileBrowser({ identity: SUPER, projectRoot: ROOT, spawned: P(false), now: P(true), variant: 'panel', held: null }).respawn).toBe(true);
    expect(reconcileBrowser({ identity: SUPER, projectRoot: ROOT, spawned: P(true), now: P(false), variant: 'panel', held: 'panel' }).respawn).toBe(true);
    expect(reconcileBrowser({ identity: SUPER, projectRoot: ROOT, spawned: P(true, false), now: P(true, true), variant: 'panel', held: 'panel' })).toEqual({ respawn: false, note: null });
  });
});
