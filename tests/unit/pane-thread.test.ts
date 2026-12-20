/**
 * One thread across tools (owner 2026-12-15: "bu sessiona da devam eder misin"): a chat moved from
 * Claude to Codex (or back, or to Gemini) keeps its id and reads as ONE conversation, and the
 * Super's wake answers on the tool its picker names.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergePaneThread, pastParts, paneThreadRev } from '../../src/lib/pane-thread.js';
import * as map from '../../src/lib/agent-session-map.js';
import { superConversationTool, _resetSuperStartToolForTests } from '../../src/lib/super/start-tool.js';
import { superToolMoveNote } from '../../src/server/routes/agent-tool-handoff.js';
import type { ChatHistoryItem } from '../../src/lib/transcript-history.js';

const PANE = '5800cda1-1eb6-4638-86a0-3f1a7ff77492';
const ROT = 'b2ca0456-4b79-4c5f-9c36-c824eedf5609';
const CODEX = '01a2769e-4cd8-7481-b0e5-3dad9644a023';
const fresh = () => { const root = join(mkdtempSync(join(tmpdir(), 'pane-thread-')), '_dream_context'); mkdirSync(join(root, 'state'), { recursive: true }); return root; };
const u = (text: string, at?: number): ChatHistoryItem => ({ kind: 'user', text, ...(at ? { at } : {}) });
const a = (text: string, at?: number): ChatHistoryItem => ({ kind: 'text', text, ...(at ? { at } : {}) });

describe('mergePaneThread', () => {
  it('interleaves the parts by time: Claude, then Codex, then Claude again on the same transcript', () => {
    const claude = [u('c1', 100), a('c1r', 110), u('c3', 300), a('c3r', 310)];
    const codex = [u('x2', 200), a('x2r', 210)];
    expect(mergePaneThread([codex], claude).map((i) => i.text)).toEqual(['c1', 'c1r', 'x2', 'x2r', 'c3', 'c3r']);
  });

  it('a row without a time keeps its place after the row before it', () => {
    const claude = [u('c1', 100), { kind: 'tool', name: 'Read' } as ChatHistoryItem, a('c1r', 110)];
    const codex = [u('x2', 200)];
    expect(mergePaneThread([codex], claude).map((i) => i.text ?? i.name)).toEqual(['c1', 'Read', 'c1r', 'x2']);
  });

  it('no past part is the current part unchanged', () => {
    const cur = [u('only', 1)];
    expect(mergePaneThread([], cur)).toEqual(cur);
    expect(mergePaneThread([[]], cur)).toEqual(cur);
  });

  it('keeps the newest rows, never fewer than the current part has', () => {
    const past = [Array.from({ length: 10 }, (_, i) => u(`p${i}`, i + 1))];
    const cur = Array.from({ length: 4 }, (_, i) => u(`c${i}`, 100 + i));
    const out = mergePaneThread(past, cur, 6);
    expect(out.map((i) => i.text)).toEqual(['p8', 'p9', 'c0', 'c1', 'c2', 'c3']);
    expect(mergePaneThread(past, cur, 2)).toHaveLength(4);
  });
});

describe('pastParts', () => {
  it('a pane moved in place keeps its id: its Claude part is shown under a Codex pane, by tool', () => {
    const segs = [{ tool: '', id: PANE }];
    expect(pastParts(segs, 'codex', [CODEX])).toEqual(segs);
    // back on Claude, the same transcript is the current one, never read twice
    expect(pastParts(segs, '', [PANE])).toEqual([]);
    expect(pastParts([{ tool: 'claude', id: PANE }], '', [PANE])).toEqual([]);
  });
});

describe('paneThreadRev', () => {
  it('differs from the bare rev once a past part joins, and keeps the rev shape', () => {
    expect(paneThreadRev('ab12:1:2:3', 0)).toBe('ab12:1:2:3');
    const r = paneThreadRev('ab12:1:2:3', 1);
    expect(r).not.toBe('ab12:1:2:3');
    expect(r).toMatch(/^[0-9a-f]+:[0-9]+:[0-9]+:[0-9]+$/);
  });
});

describe('the tab map keeps the parts a pane lived in, across every later record', () => {
  it('lists each conversation once, oldest first, and survives the tool\'s own records', () => {
    const ctx = fresh();
    map.notePaneLeft(ctx, PANE, '', PANE);
    map.recordAgentSession(ctx, PANE, CODEX);          // Codex records its thread
    map.notePaneLeft(ctx, PANE, 'codex', CODEX);        // moved back to Claude
    map.notePaneLeft(ctx, PANE, '', PANE);              // and to Codex again: listed once
    map.recordAgentSession(ctx, PANE, ROT);
    expect(map.resolvePaneSegments(ctx, PANE)).toEqual([{ tool: '', id: PANE }, { tool: 'codex', id: CODEX }]);
    expect(map.resolveAgentSession(ctx, PANE)).toBe(ROT);
  });

  it('refuses a part that is not a conversation id or a tool name', () => {
    const ctx = fresh();
    map.notePaneLeft(ctx, PANE, '', '../../etc');
    map.notePaneLeft(ctx, PANE, 'Codex; rm', CODEX);
    expect(map.resolvePaneSegments(ctx, PANE)).toEqual([]);
  });

  it('an entry holding only the pane itself still resolves as unmapped', () => {
    const ctx = fresh();
    map.notePaneTool(ctx, PANE, 'codex');
    expect(map.resolveAgentSession(ctx, PANE)).toBe('');
    expect(map.resolvePaneTool(ctx, PANE)).toBe('codex');
  });
});

describe('a Super moved to Codex wakes on Codex, even before Codex\'s first turn', () => {
  beforeEach(() => _resetSuperStartToolForTests());
  const home = mkdtempSync(join(tmpdir(), 'pane-thread-home-'));

  it('its Claude transcript under its id no longer outranks the tool it was moved to', () => {
    const ctx = fresh();
    const claudeHas = (id: string) => id === PANE;
    expect(superConversationTool(ctx, PANE, claudeHas, home, { memo: false })).toBe('');
    map.notePaneTool(ctx, PANE, 'codex');
    expect(superConversationTool(ctx, PANE, claudeHas, home, { memo: false })).toBe('codex');
  });

  it('moved back to Claude: the transcript rules decide again', () => {
    const ctx = fresh();
    map.notePaneTool(ctx, PANE, 'codex');
    map.notePaneTool(ctx, PANE, '');
    expect(superConversationTool(ctx, PANE, (id) => id === PANE, home, { memo: false })).toBe('');
  });

  it('the window records the tool every Super pane starts on', () => {
    const src = readFileSync(new URL('../../src/server/routes/agent-chat.ts', import.meta.url), 'utf-8');
    expect(src).toMatch(/if \(isSuper\) notePaneTool\(contextRoot, resumeId \|\| sessionId, /);
  });
});

describe('the Super carried to another tool is told where its open work is', () => {
  it('names its handoff file and the brief state, outside the history fence', () => {
    const note = superToolMoveNote('Claude', 'Codex', '_dream_context/state/.super/handoff.md');
    expect(note).toContain('_dream_context/state/.super/handoff.md');
    expect(note).toContain('dreamcontext super state --brief');
    expect(note).not.toMatch(/dreamcontext-history/);
  });
});
