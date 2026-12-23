/**
 * K2 (task super-bir-isin-sonucunu…): "ready but not gone" belongs to someone. A job that finishes
 * short of the place the owner wants it opens a LAST-STEP debt that no Super text closes: only the
 * job reaching its target, its merge / publish / deploy going out, his answer on the card linked
 * to it, or his drop. Replays of the field (17-18 Dec, a gift paywall draft) on a fictional
 * project "Lumen": the draft was "stopped, not published", the Super said so in one sentence, the
 * result debt closed and the draft waited until the owner asked again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/super-step-home-`);
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetChatRegistry, registerChat, type ChatHandle } from '../../src/lib/assistant/chat-registry.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, sanitizeSuperState } from '../../src/lib/super/store.js';
import { emptySuperState, type SuperChild, type SuperState } from '../../src/lib/super/types.js';
import { closeByMarks, closeStepsByCard, closeStepsReached, closeStepsSent, decideOwed, dropDebt, linkStepCard, openDebts, openResultDebt, openStepDebt, owedForMessage, owedStillOpen, owedVisible, STEP_SENT_GRACE_MS } from '../../src/lib/super/owed.js';
import {
  STEP_LINE, _resetSuperInbox, _superInboxDrained, attachSuperInbox, owedTurnText, pumpSuper, startSuperInbox, superOwnerOwes, superSaid, writeSuper, type SuperEventFrame, type SuperInbox,
} from '../../src/lib/super/inbox.js';
import { resetWindowControl } from '../../src/lib/window-control.js';
import * as client from '../../dashboard/src/lib/superTypes.js';
import { superUnanswered } from '../../dashboard/src/components/sleepy/super/superHandover.js';

let dir: string;
let root: string;
const SUPER = 'sup-lumen';
const W = { timeout: 10_000 };

const child = (sid: string, over: Partial<SuperChild> = {}): SuperChild => ({ sessionId: sid, brief: `brief of ${sid}`, adopted: false, startedAt: 1, ...over } as SuperChild);
const bare = (over: Partial<SuperState> = {}): SuperState => sanitizeSuperState({ ...emptySuperState(), session: SUPER, enabled: true, ...over });
const reg = (sid: string, mode = 'basic'): ChatHandle => registerChat({ sessionId: sid, conversationId: null, vault: 'lumen', mode });
const say = (h: ChatHandle, text: string) => { h.userSent('go'); h.observe({ type: 'assistant', message: { content: [{ type: 'text', text }] } }); h.observe({ type: 'result' }); };

function makeVault(state: Partial<SuperState>): void {
  root = join(dir, 'lumen', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, enabled: true, ...state }));
}
async function boot(state: Partial<SuperState> = {}) {
  makeVault(state);
  await startSuperInbox([root]);
  const h = reg(SUPER, 'super');
  h.userSent(''); h.observe({ type: 'result' });
  const delivered: Array<{ text: string; event: SuperEventFrame }> = [];
  const inbox: SuperInbox = { id: `inbox-${Math.random()}`, sessionId: SUPER, attached: () => true, idle: () => true, deliver: async (text, event) => { delivered.push({ text, event }); return true; } };
  attachSuperInbox(inbox);
  return { delivered };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'super-step-'));
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
  resetWindowControl();
});
afterEach(async () => {
  let cap: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([_superInboxDrained(), new Promise((r) => { cap = setTimeout(r, 8_000); })]);
  clearTimeout(cap);
  _resetSuperInbox();
  rmSync(dir, { recursive: true, force: true });
});

describe('the step debt\'s rules (pure)', () => {
  it('a Super section never closes it; the job reaching its target does', () => {
    const s = bare({ children: { g1: child('g1', { target: 'live' }) } });
    const d = openStepDebt(s, { item: 'q-1', child: 'g1', gist: 'Gift paywall', target: 'live', where: { at: 'draft', unchecked: 'the real phone' } });
    expect(d.kind).toBe('step');
    expect(closeByMarks(s, [d.ref], 99)).toBe(0);
    expect(openDebts(s).map((x) => x.id)).toEqual([d.id]);
    // A later end still short of it: the same debt, its place updated (never a second one).
    const again = openStepDebt(s, { item: 'q-2', child: 'g1', gist: 'Gift paywall', target: 'live', where: { at: 'test' } });
    expect(again.id).toBe(d.id);
    expect(again.where).toBe('test');
    expect(again.unchecked).toBeUndefined();
    expect(closeStepsReached(s, { child: 'g1' }, { at: 'test' })).toBe(0);
    expect(closeStepsReached(s, { child: 'g1' }, { at: 'live' })).toBe(1);
    expect(s.owed!.find((x) => x.id === d.id)!.closed!.by).toBe('done');
  });

  it('a follow-up child started for the step closes it at the target', () => {
    const s = bare();
    const d = openStepDebt(s, { item: 'q-1', child: 'g1', gist: 'Gift paywall', target: 'live', where: { at: 'test' } });
    expect(closeStepsReached(s, { child: 'g2', step: d.id }, { at: 'live' })).toBe(1);
  });

  it('a merge, publish or deploy closes it; a push alone does not', () => {
    const s = bare();
    openStepDebt(s, { item: 'q-1', child: 'g1', gist: 'Gift paywall', target: 'live', where: { at: 'draft' } });
    expect(closeStepsSent(s, { child: 'g1' }, ['git push'])).toBe(0);
    expect(closeStepsSent(s, { child: 'g1' }, ['PR merge'])).toBe(1);
  });

  it('his answer on the linked card is his decision; while that card waits, no nudge', () => {
    const s = bare();
    const d = openStepDebt(s, { item: 'q-1', child: 'g1', gist: 'Gift paywall', target: 'live', where: { at: 'test' } });
    // No card yet: a natural turn end names it.
    expect(decideOwed(s, [{ ceiling: 99, stopped: false, exited: false, limited: false }], () => false)).toEqual([d.id]);
    s.queue.push({ id: 'q-card', sessionId: SUPER, kind: 'ask', state: 'escalated', createdAt: 1 });
    expect(linkStepCard(s, d.id, 'q-card')).toBe(true);
    expect(decideOwed(s, [{ ceiling: 99, stopped: false, exited: false, limited: false }], () => false)).toEqual([]);
    expect(closeStepsByCard(s, 'q-other')).toBe(0);
    expect(closeStepsByCard(s, 'q-card')).toBe(1);
  });

  it('his drop closes it; the record keeps its fields through the sanitizer; the window mirror reads kind step', () => {
    const s = bare();
    const d = openStepDebt(s, { item: 'q-1', child: 'g1', gist: 'Gift paywall', target: 'device', where: { at: 'live', unchecked: 'KZ iOS' } });
    linkStepCard(s, d.id, 'q-card');
    const back = sanitizeSuperState(JSON.parse(JSON.stringify(s)));
    expect(back.owed![0]).toMatchObject({ kind: 'step', target: 'device', where: 'live', unchecked: 'KZ iOS', card: 'q-card' });
    expect(client.owedVisible({ ...back.owed![0], nudges: 2 } as client.SuperOwed)).toBe(true);
    // The window's reader (desktop push and phone digest) keeps it: the agenda's "Last step" row.
    const read = client.readOwed(JSON.parse(JSON.stringify([{ ...back.owed![0], nudges: 2 }])));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ kind: 'step', target: 'device', where: 'live', unchecked: 'KZ iOS', card: 'q-card' });
    expect(superUnanswered({ owed: read }).map((r) => [r.owed, r.owedKind])).toEqual([[d.id, 'step']]);
    expect(dropDebt(s, d.id)).toBe(true);
    expect(openDebts(s)).toEqual([]);
  });

  describe('a step a job is already carrying out asks nothing of the Super (24 Dec: "told above", twice)', () => {
    const END = [{ ceiling: 99, stopped: false, exited: false, limited: false }];
    const NOW = 10_000_000;
    const step = (children: Record<string, SuperChild>, over: Partial<SuperState> = {}) => {
      const s = bare({ children, ...over });
      return { s, d: openStepDebt(s, { item: 'q-1', child: 'g1', gist: 'Folder removal', target: 'test', where: { at: 'draft' } }, 5) };
    };
    const asked = (s: SuperState) => decideOwed(s, END, () => false, NOW);

    it('its own job back at work, a child started for it, and the job it was handed to all hold the nudge', () => {
      expect(asked(step({ g1: child('g1', { row: 'working' }) }).s)).toEqual([]);
      const f = step({ g1: child('g1', { row: 'done' }) });
      f.s.children.g2 = child('g2', { row: 'working', step: f.d.id });
      expect(asked(f.s)).toEqual([]);
      expect(asked(step({ g1: child('g1', { row: 'done', endedAt: 6, succeededBy: 'g3' }), g3: child('g3', { row: 'asking' }) }).s)).toEqual([]);
    });

    it('a follow-up just sent holds it until the row moves, never past the grace', () => {
      const sent = (sentAt: number) => step({ g1: child('g1', { row: 'done', rowAt: 10, sentAt }) });
      expect(asked(sent(NOW - 14_000).s)).toEqual([]);
      const late = sent(NOW - STEP_SENT_GRACE_MS);
      expect(asked(late.s)).toEqual([late.d.id]);
    });

    it('nothing is lost: the job done short again, stuck, gone, ended or waiting on him is asked about', () => {
      for (const over of [{ row: 'done' }, { row: 'stuck' }, { row: 'gone' }, { row: 'waiting' }, { row: 'working', endedAt: 7 }] as Array<Partial<SuperChild>>) {
        const { s, d } = step({ g1: child('g1', over) });
        expect(asked(s), JSON.stringify(over)).toEqual([d.id]);
      }
      // Held while it worked, asked with both nudges left once it ended short.
      const { s, d } = step({ g1: child('g1', { row: 'working' }) });
      expect(asked(s)).toEqual([]);
      s.children.g1.row = 'done';
      expect(asked(s)).toEqual([d.id]);
      expect(openDebts(s)[0].nudges).toBe(0);
    });

    it('an ending the Super has not read yet comes first', () => {
      const { s } = step({ g1: child('g1', { row: 'done' }) });
      s.queue.push({ id: 'q-2', sessionId: 'g1', kind: 'done', state: 'pending', createdAt: 6 });
      expect(asked(s)).toEqual([]);
    });

    it('a queued owed turn and his next message drop it once a job took it up; "write about this" still carries it', () => {
      const { s, d } = step({ g1: child('g1', { row: 'done' }) });
      expect(owedStillOpen(s, [d.id]).map((x) => x.id)).toEqual([d.id]);
      expect(owedForMessage(s, null).map((x) => x.id)).toEqual([d.id]);
      s.children.g1.row = 'working';
      expect(owedStillOpen(s, [d.id])).toEqual([]);
      expect(owedForMessage(s, null)).toEqual([]);
      expect(owedForMessage(s, null, [d.id]).map((x) => x.id)).toEqual([d.id]);
    });

    it('asked once and answered under its ref: not asked again, open and on his agenda (o1517)', () => {
      const { s, d } = step({ g1: child('g1', { row: 'done' }) });
      closeByMarks(s, [d.ref], 99);
      expect(asked(s)).toEqual([d.id]);
      d.nudges = 1;
      expect(asked(s)).toEqual([d.id]);
      expect(closeByMarks(s, [d.ref], 99)).toBe(0);
      expect(asked(s)).toEqual([]);
      expect(openDebts(s).map((x) => x.id)).toEqual([d.id]);
      expect(owedVisible(openDebts(s)[0], NOW)).toBe(true);
    });

    it('a result never told is still asked about while its job works', () => {
      const s = bare({ children: { g1: child('g1', { row: 'working' }) } });
      const r = openResultDebt(s, { ref: 'abc123', item: 'q-9', child: 'g1', gist: 'The result' }, 5);
      expect(asked(s)).toEqual([r.id]);
    });
  });

  it('the owed turn names target, place and card, and says what closes it', () => {
    const s = bare();
    openStepDebt(s, { item: 'q-1', child: 'g1', gist: 'Gift paywall', target: 'live', where: { at: 'test', unchecked: 'KZ iOS' } });
    const text = owedTurnText('/v/lumen/_dream_context', openDebts(s));
    expect(text).toMatch(/kind=step ref=\w+ at=\d\d:\d\d target=live where=test unchecked="KZ iOS" card=none/);
    expect(text).toContain(STEP_LINE);
    expect(STEP_LINE).toContain('super ask --step <owed id>');
    expect(STEP_LINE).toContain('no text of yours closes it');
  });
});

describe('replays through the real inbox', () => {
  it('replay: the gift draft "stopped, not published" keeps its step open; the Super\'s sentence does not close it; his card answer does', async () => {
    const { delivered } = await boot({ children: { g1: child('g1', { row: 'working', awaited: true, origin: 'abc123', target: 'live', brief: 'Gift paywall draft' }) } });
    const g1 = reg('g1');
    say(g1, 'The gift paywall draft is ready on staging; I stopped before publishing as the brief said.\n\nWhere: test\nUnchecked: the real phone, KZ store');
    await writeSuper(root, (s) => {
      s.children.g1.row = 'done';
      s.queue.push({ id: 'q-gift', sessionId: 'g1', kind: 'done', state: 'pending', createdAt: Date.now() });
    });
    await pumpSuper(root);
    await vi.waitFor(() => expect(delivered.length).toBe(1), W);
    const ev = delivered[0].text;
    expect(ev).toMatch(/item=q-gift child=g1 event=done awaited=owner origin=abc123 status=\S+ ref=abc123 target=live at=test unchecked="the real phone, KZ store" step=o\d+/);
    expect(ev).toContain(STEP_LINE);
    let s = await readSuperState(root);
    const step = openDebts(s).find((d) => d.kind === 'step')!;
    expect(step).toMatchObject({ target: 'live', where: 'test', child: 'g1' });
    // The Super says it in one sentence under every ref it has: the result closes, the step stays.
    await superSaid(SUPER, `<!-- re:abc123 -->\nThe gift draft is ready, not published.\n<!-- re:${step.ref} -->\nIt waits for publishing.`);
    s = await readSuperState(root);
    expect(openDebts(s).map((d) => d.kind)).toEqual(['step']);
    // It opens the one card; his tap on it is his decision.
    await writeSuper(root, (x) => {
      x.queue.push({ id: 'q-pub', sessionId: SUPER, kind: 'ask', state: 'escalated', createdAt: Date.now() });
      linkStepCard(x, step.id, 'q-pub');
    });
    await superOwnerOwes(SUPER, '[super answer] item=q-pub\n"Publish the gift paywall?"="Publish"');
    s = await readSuperState(root);
    expect(s.owed!.find((d) => d.id === step.id)!.closed!.by).toBe('owner');
  });

  it('replay: "I checked the prices" with no place opens a step at=unknown; the follow-up that reaches live closes it', async () => {
    const { delivered } = await boot({ children: { p1: child('p1', { row: 'working', awaited: true, target: 'live', brief: 'Price check' }) } });
    const p1 = reg('p1');
    say(p1, 'I checked the prices, all correct.');
    await writeSuper(root, (s) => {
      s.children.p1.row = 'done';
      s.queue.push({ id: 'q-p1', sessionId: 'p1', kind: 'done', state: 'pending', createdAt: Date.now() });
    });
    await pumpSuper(root);
    await vi.waitFor(() => expect(delivered.length).toBe(1), W);
    expect(delivered[0].text).toMatch(/event=done .*target=live at=unknown step=o\d+/);
    let s = await readSuperState(root);
    const step = openDebts(s).find((d) => d.kind === 'step')!;
    expect(step.where).toBe('unknown');
    // A follow-up child carries the step and reaches live.
    const p2 = reg('p2');
    await writeSuper(root, (x) => { x.children.p2 = child('p2', { row: 'working', step: step.id, target: 'live' }); });
    say(p2, 'Published and seen live in every store.\nWhere: live\nUnchecked: none');
    await writeSuper(root, (x) => {
      x.children.p2.row = 'done';
      x.queue.push({ id: 'q-p2', sessionId: 'p2', kind: 'done', state: 'pending', createdAt: Date.now() });
    });
    await superSaid(SUPER, 'noted');
    await pumpSuper(root);
    await vi.waitFor(() => expect(delivered.length).toBeGreaterThanOrEqual(2), W);
    s = await readSuperState(root);
    expect(s.owed!.find((d) => d.id === step.id)!.closed!.by).toBe('done');
  });

  it('a job with no target opens no step: the line still says where it is', async () => {
    const { delivered } = await boot({ children: { n1: child('n1', { row: 'working', awaited: true }) } });
    const n1 = reg('n1');
    say(n1, 'Done.\nWhere: draft\nUnchecked: none');
    await writeSuper(root, (s) => {
      s.children.n1.row = 'done';
      s.queue.push({ id: 'q-n1', sessionId: 'n1', kind: 'done', state: 'pending', createdAt: Date.now() });
    });
    await pumpSuper(root);
    await vi.waitFor(() => expect(delivered.length).toBe(1), W);
    expect(delivered[0].text).toMatch(/event=done .* at=draft/);
    expect(delivered[0].text).not.toContain('step=');
    const s = await readSuperState(root);
    expect(openDebts(s).some((d) => d.kind === 'step')).toBe(false);
  });
});
