/**
 * A child the server started with no window (headless-child.ts) is adopted by the Mac window
 * (field 2026-11-26, another project: a permission row "A permission is waiting in that chat" whose chat
 * showed only the read-only transcript, so nothing could answer it).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unopenedChildren } from '../../dashboard/src/components/sleepy/super/superHandover.js';
import type { SuperState } from '../../dashboard/src/lib/superTypes.js';

type Kids = SuperState['children'];
const kid = (sessionId: string, over: Partial<Kids[string]> = {}): Kids[string] => ({ sessionId, brief: '', adopted: false, startedAt: 1, ...over });

describe('unopenedChildren: which children this window has no tab for', () => {
  it('a running child with no tab here is listed (the headless case)', () => {
    const children: Kids = { 'c-headless': kid('c-headless', { row: 'asking' }) };
    expect(unopenedChildren(children, new Set())).toEqual(['c-headless']);
  });

  it('a child with any tab here (live, dormant or parked) is not: its own path opens it', () => {
    const children: Kids = { a: kid('a'), b: kid('b') };
    expect(unopenedChildren(children, new Set(['a', 'b']))).toEqual([]);
    expect(unopenedChildren(children, new Set(['a']))).toEqual(['b']);
  });

  it('an ended child is history, never reopened', () => {
    const children: Kids = { done: kid('done', { endedAt: 5 }) };
    expect(unopenedChildren(children, new Set())).toEqual([]);
  });

  it('a child on another tool is left alone (only a window starts one)', () => {
    const children: Kids = { cx: kid('cx', { tool: 'codex' }) };
    expect(unopenedChildren(children, new Set())).toEqual([]);
  });

  it('the Super\'s own session is never a child to adopt', () => {
    const children: Kids = { sup: kid('sup'), c: kid('c') };
    expect(unopenedChildren(children, new Set(), 'sup')).toEqual(['c']);
  });

  it('is stable (sorted), so the window keys its check on it without churn', () => {
    const children: Kids = { z: kid('z'), a: kid('a'), m: kid('m') };
    expect(unopenedChildren(children, new Set())).toEqual(['a', 'm', 'z']);
  });
});

describe('the window adopts only what really runs, passively, after its roster is restored', () => {
  const src = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/AgentSurface.tsx'), 'utf8');
  const start = src.indexOf('A child the server started with no window here is adopted');
  const block = src.slice(start, src.indexOf('// ── The owner-activity lease', start));

  it('the effect exists', () => {
    expect(start).toBeGreaterThan(0);
  });
  it('asks the server which conversations run (a passive open of a stopped one would restart it)', () => {
    expect(block).toContain("'/agent/live-chats'");
    expect(block).toMatch(/if \(!live\.has\(child\)\) continue;/);
  });
  it('opens it as a passive reattach (never evicts a live holder), marked a Super child', () => {
    expect(block).toMatch(/spawn\([^;]*'passive'\)/);
    expect(block).toContain('s.setSuperChild(true)');
  });
  it('waits for the roster (a relaunch reopens its own child tabs) and never runs on a phone or remote screen', () => {
    expect(block).toContain('!rosterKnown');
    expect(block).toContain('hydratedRef.current');
    expect(block).toContain('isMacPhoneSurface()');
  });
  it('only main\'s children (a member child needs the crew ticket its own delegate mints)', () => {
    expect(block).toContain('r.superId === MAIN_SUPER');
  });
});
