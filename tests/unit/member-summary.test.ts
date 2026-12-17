import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyReadMarks, markSeen, noteReply, readReadMarks, sanitizeReadMarks } from '../../src/lib/super/read-marks.js';
import { clipLine, firstLineOf, lastLineOf, LAST_LINE_MAX } from '../../src/lib/super/last-line.js';
import { noteMemberTurnEnd } from '../../src/lib/super/inbox.js';
import { summarizeMember } from '../../src/lib/super/member-summary.js';
import { superKey, superReadMarksPath } from '../../src/lib/super/store.js';
import { liveChatLastLine } from '../../src/server/routes/agent-chat.js';
import type { SuperState } from '../../src/lib/super/types.js';

// ekip-penceresi-v2 C8: the Team list row's last line is server-backed, written at a member's
// owner-origin turn end, kept in its read marks, carried by the summary.

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'member-summary-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const facts = { global: false, enabled: true, approval: false };
const state = (queue: SuperState['queue'] = []): SuperState => ({ children: {}, queue } as unknown as SuperState);

describe('the shared line helper', () => {
  it('collapses whitespace and clips to 140 with an ellipsis', () => {
    expect(clipLine('  a \t b  ')).toBe('a b');
    expect(clipLine('   ')).toBeNull();
    const long = 'x'.repeat(300);
    const cut = clipLine(long)!;
    expect(cut).toHaveLength(LAST_LINE_MAX);
    expect(cut.endsWith('…')).toBe(true);
  });
  it('a reply gives its last non-empty line, a question its first', () => {
    expect(lastLineOf('Done.\n\nThe PR is ready.\n  ')).toBe('The PR is ready.');
    expect(firstLineOf('\nWhich one?\nA or B')).toBe('Which one?');
    expect(lastLineOf(undefined)).toBeNull();
    // A reply ending in a code block gives its last prose line, never a bare fence (2026-12-17).
    expect(lastLineOf('Bunu yaptım:\n```\nnpm i\n```')).toBe('Bunu yaptım:');
    expect(lastLineOf('```\nnpm i\n```')).toBe('npm i');
    expect(firstLineOf('```\n```\nSoru?')).toBe('Soru?');
  });
  it('the phone live line keeps its old behaviour on the shared helper', () => {
    expect(liveChatLastLine([{ status: 'idle', pendingQuestion: undefined, lastAssistantText: ['one\ntwo'] } as never])).toBe('two');
    expect(liveChatLastLine([{ status: 'asking', pendingQuestion: { isPermission: false, text: 'Pick?\nmore', toolName: 'x' }, lastAssistantText: ['a'] } as never])).toBe('Pick?');
    expect(liveChatLastLine([{ status: 'asking', pendingQuestion: { isPermission: true, text: 'rm -rf', toolName: 'Bash' }, lastAssistantText: [] } as never])).toBe('Bash');
  });
});

describe('the stored last line', () => {
  it('is written at an owner-origin turn end, clipped, and survives a read-marks merge and a seen', async () => {
    const entry = { sessionId: 'sess-ls-1', status: 'idle' as const, lastTurn: undefined, lastAssistantText: ['older', `Working on it.\nShipped: ${'y'.repeat(200)}`] };
    await noteMemberTurnEnd(superKey(root, 'm:rota'), entry, 'working', 1000);
    let m = await readReadMarks(root, 'm:rota');
    expect(m!.lastLine!.at).toBe(1000);
    expect(m!.lastLine!.text.startsWith('Shipped: y')).toBe(true);
    expect(m!.lastLine!.text).toHaveLength(LAST_LINE_MAX);
    await applyReadMarks(root, { read: [{ key: 'k', ts: 1100 }] }, 1100, 'm:rota');
    await markSeen(root, 'm:rota', 1200);
    m = await readReadMarks(root, 'm:rota');
    expect(m!.lastLine!.at).toBe(1000);
  });

  it('an interrupted turn, a turn still working, or main writes no line', async () => {
    await noteMemberTurnEnd(superKey(root, 'm:rota'), { sessionId: 's2', status: 'idle', lastTurn: { interrupted: true } as never, lastAssistantText: ['x'] }, 'working', 5);
    await noteMemberTurnEnd(superKey(root, 'm:rota'), { sessionId: 's2', status: 'working' as never, lastTurn: undefined, lastAssistantText: ['x'] }, 'working', 6);
    expect(await readReadMarks(root, 'm:rota')).toBeNull();
    expect(noteMemberTurnEnd(superKey(root, 'main'), { sessionId: 's3', status: 'idle', lastTurn: undefined, lastAssistantText: ['x'] }, 'working', 7)).toBeNull();
  });

  it('a turn with no text keeps the older line; an older time never overwrites a newer one', async () => {
    await noteReply(root, 'm:rota', 10, false, 'first answer');
    await noteReply(root, 'm:rota', 20, false, null);
    expect((await readReadMarks(root, 'm:rota'))!.lastLine).toEqual({ text: 'first answer', at: 10 });
    await noteReply(root, 'm:rota', 30, false, 'second');
    await noteReply(root, 'm:rota', 25, false, 'late write');
    expect((await readReadMarks(root, 'm:rota'))!.lastLine).toEqual({ text: 'second', at: 30 });
  });

  it('a broken or hostile stored line reads as none, never a crash or a long string', async () => {
    expect(sanitizeReadMarks({ since: 0, read: [], lastLine: { text: 7, at: 1 } })!.lastLine).toBeUndefined();
    expect(sanitizeReadMarks({ since: 0, read: [], lastLine: { text: 'ok', at: Infinity } })!.lastLine).toBeUndefined();
    expect(sanitizeReadMarks({ since: 0, read: [], lastLine: 'nope' })!.lastLine).toBeUndefined();
    expect(sanitizeReadMarks({ since: 0, read: [], lastLine: { text: 'z'.repeat(5000), at: 1 } })!.lastLine!.text).toHaveLength(LAST_LINE_MAX);
    const p = superReadMarksPath(root, 'm:rota');
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '{ broken');
    expect(await readReadMarks(root, 'm:rota')).toBeNull();
    expect(summarizeMember('rota', state(), facts, () => false, null).lastLine).toBeUndefined();
  });
});

describe('the summary line', () => {
  it('carries the stored reply line, also with no record', () => {
    const marks = { since: 0, read: [], lastLine: { text: 'The deck is ready.', at: 9 } };
    expect(summarizeMember('rota', null, facts, () => false, marks).lastLine).toBe('The deck is ready.');
    expect(summarizeMember('rota', state(), facts, () => false, marks).lastLine).toBe('The deck is ready.');
  });
  it('an open owner-facing question wins with its first line', () => {
    const marks = { since: 0, read: [], lastLine: { text: 'old reply', at: 9 } };
    const s = state([{ id: 'q1', sessionId: 'x', kind: 'owner', state: 'pending', ownerText: 'Which price?\nA or B', createdAt: 10 } as never]);
    const sum = summarizeMember('rota', s, facts, () => false, marks, () => false);
    expect(sum.asking).toBe(true);
    expect(sum.lastLine).toBe('Which price?');
  });
  it('a done question does not win', () => {
    const marks = { since: 0, read: [], lastLine: { text: 'old reply', at: 9 } };
    const s = state([{ id: 'q1', sessionId: 'x', kind: 'owner', state: 'done', ownerText: 'Which price?', createdAt: 10 } as never]);
    expect(summarizeMember('rota', s, facts, () => false, marks, () => false).lastLine).toBe('old reply');
  });
});
