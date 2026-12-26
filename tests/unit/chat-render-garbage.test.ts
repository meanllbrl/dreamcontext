/**
 * The Mac app's window grew to 1.5 GB (owner, 24 and 25 Dec 2026), most of it garbage waiting for
 * a collection: every streamed token had each chat pane work out the words, the failures and the
 * folding of every step it holds, again. A step is read ONCE while it stays the same object, and
 * again when it changes; what is drawn is the same.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { liveLabel, sameLine, stepChanges, stepFailed, stepPhrase } from '../../dashboard/src/components/sleepy/super/superSteps.js';
import { teamDoneRepeats } from '../../dashboard/src/components/sleepy/chat/dreamCommand.js';
import {
  drawnBoardOf, guardedCommandOf, isQuestStep, sameQuestItems, teamDoneOf,
} from '../../dashboard/src/components/sleepy/chat/itemFacts.js';
import { jobProgress, sameProgressItems } from '../../dashboard/src/components/sleepy/super/jobSteps.js';
import { parseChatLine } from '../../dashboard/src/lib/chatProtocol.js';
import type { ChatItem, ChatToolItem } from '../../dashboard/src/components/sleepy/chatSession.js';

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

/** A Bash step that counts how often its command is read. */
function counted(id: string, command: string): { item: ChatToolItem; reads: () => number } {
  let n = 0;
  const input = { get command() { n += 1; return command; } };
  const item = { kind: 'tool', id, toolUseId: id, name: 'Bash', input, status: 'done', startedAt: 0, endedAt: 1, result: 'ok' } as unknown as ChatToolItem;
  return { item, reads: () => n };
}

/** What one render of a pane asks of its steps. */
function drawOnce(items: ChatToolItem[]): string {
  const t = (k: string) => k;
  const steps = items.filter((i) => !stepPhrase(i).quiet);
  const failed = items.filter(stepFailed);
  for (const i of items) { drawnBoardOf(i); guardedCommandOf(i); isQuestStep(i); teamDoneOf(i); }
  teamDoneRepeats(items);
  return [steps.length, failed.length, stepChanges(items).join(), liveLabel(items, false, t)].join('|');
}

describe('a step that returned a picture', () => {
  it('keeps the words and what the picture was, never its bytes', () => {
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(400_000) } };
    const words = { type: 'text', text: 'Took a screenshot' };
    const frame = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [words, picture] }] } };
    const ev = parseChatLine(JSON.stringify(frame)) as { kind: string; content: unknown[] };
    expect(ev.kind).toBe('tool-result');
    expect(JSON.stringify(ev).length).toBeLessThan(1000);
    expect(ev.content).toEqual([words, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: '[picture, 293 KB]' } }]);
  });
});

describe('a chat pane reads a step once', () => {
  it('does not read an unchanged step again, however often the pane renders', () => {
    const steps = Array.from({ length: 60 }, (_, i) => counted(`s${i}`, i % 2 ? 'dreamcontext tasks log x "y"' : 'npm test | tail -5'));
    const items = steps.map((s) => s.item);
    const first = drawOnce(items);
    const reads = steps.map((s) => s.reads());
    for (let i = 0; i < 20; i++) expect(drawOnce([...items])).toBe(first);
    expect(steps.map((s) => s.reads())).toEqual(reads);
  });

  it('reads a changed step afresh', () => {
    const { item } = counted('a', 'dreamcontext tasks log x "y"');
    const running = { ...item, input: { command: 'dreamcontext tasks log x "y"' }, status: 'running' } as ChatToolItem;
    const failed = { ...running, status: 'error' } as ChatToolItem;
    const landed = { ...running, status: 'done' } as ChatToolItem;
    expect(stepPhrase(running).text).not.toBe(stepPhrase(landed).text);
    expect([running, failed, landed].map(stepFailed)).toEqual([false, true, false]);
    expect(stepChanges([running])).toEqual([]);
    expect(stepChanges([landed, { ...landed }])).toHaveLength(1);
    expect(stepChanges([landed, { ...landed }])[0]).toMatch(/^2× /);
  });

  it('keeps a line that folds the same steps, and redraws it for any other difference', () => {
    const a = counted('a', 'ls').item;
    const b = counted('b', 'pwd').item;
    const open = () => {};
    const line = { items: [a, b], stillAccruing: false, onOpenFile: open };
    expect(sameLine(line, { ...line, items: [a, b] })).toBe(true);
    for (const other of [
      { items: [a] }, { items: [a, { ...b }] }, { stillAccruing: true }, { hidden: true }, { waiting: true },
      { startedAt: 5 }, { replyGroup: 'g' }, { onOpenFile: () => {} },
    ]) expect(sameLine(line, { ...line, ...other })).toBe(false);
  });

  it('tells a streamed token from a change the quest model reads', () => {
    const text = { kind: 'text', id: 't', text: 'Hel', done: false } as unknown as ChatItem;
    const tool = counted('a', 'ls').item;
    const base = [tool, text];
    expect(sameQuestItems(base, [tool, { ...text, text: 'Hello' } as ChatItem])).toBe(true);
    expect(sameQuestItems(base, [tool, { ...text, done: true } as ChatItem])).toBe(false);
    expect(sameQuestItems(base, [tool, { ...text, replyTo: ['m1'] } as unknown as ChatItem])).toBe(false);
    expect(sameQuestItems(base, [{ ...tool, status: 'running' } as ChatItem, text])).toBe(false);
    expect(sameQuestItems(base, [...base, { ...tool, id: 'b' } as ChatItem])).toBe(false);
  });

  it('redraws a job row for a step, never for a token of its text', () => {
    const text = { kind: 'text', id: 't', text: 'Hel', done: false } as unknown as ChatItem;
    const tool = counted('a', 'ls').item;
    const base = [tool, text];
    const longer = [tool, { ...text, text: 'Hello' } as ChatItem];
    expect(sameProgressItems(base, longer)).toBe(true);
    expect(jobProgress(longer)).toEqual(jobProgress(base));
    expect(sameProgressItems([tool, { ...text, text: ' ' } as ChatItem], base)).toBe(false);
    expect(sameProgressItems(base, [{ ...tool, status: 'running' } as ChatItem, text])).toBe(false);
    expect(sameProgressItems(base, [...base, tool])).toBe(false);
  });

  it('has the pane ask the kept answers', () => {
    const pane = src('dashboard/src/components/sleepy/ChatPane.tsx');
    expect(pane).not.toMatch(/\b(isQuestOnlyCommand|isGuardedCommand|presentRowOf|teamDoneText)\(/);
    expect(pane).toContain('if (!sameQuestItems(questLive.current, conv.items)) questLive.current = conv.items;');
  });
});
