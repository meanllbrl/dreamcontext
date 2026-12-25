/**
 * The change card (plan kural-oneri-kok W2, C-card): an edit receipt's eid draws old -> new with the
 * changed words marked, why and his words; Geri al puts back that one edit; Telegram gets the change
 * as `−` / `+` / `Neden:` with no button.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  editRule, ensureMeFile, newEventId, newRuleId, projectStoreRef, readStore, deriveAll, writeStore, type RuleRecord,
} from '../../src/lib/rules-store.js';
import { handleLearnedGet, handleLearnedRevert, wordDiff } from '../../src/server/routes/learned.js';
import { changeMessage, learnedMessage } from '../../src/server/telegram/blocks.js';
import { learnEdit } from '../../src/cli/commands/learn.js';
import { parseViewBlock } from '../../dashboard/src/lib/chatViewSpec.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';
import { isGlobalTeamWrite } from '../../src/server/routes/global-team.js';
import { OWNER_PAGE_HEADERS } from '../helpers/owner-page.js';

let tmp: string;
let home: string;
let ctx: string;
let realHome: string | undefined;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-learned-change-'));
  home = join(tmp, 'home');
  ctx = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(ctx, 'core'), { recursive: true });
  mkdirSync(home, { recursive: true });
  realHome = process.env.HOME;
  process.env.HOME = home;
  ensureMeFile(home, 'gardener@example.com');
});
afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(tmp, { recursive: true, force: true });
});

function req(url = '/', headers: Record<string, string> = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url });
  setImmediate(() => { (r as unknown as PassThrough).end('{}'); });
  return r;
}
function res(): ServerResponse & { status: number; json: Record<string, unknown> } {
  const out = { status: 0, json: {} as Record<string, unknown> } as ServerResponse & { status: number; json: Record<string, unknown> };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { setHeader: () => void }).setHeader = () => {};
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}

const OLD = 'Fewer question cards: the agent decides where it can and says so.';
const NEW = 'Fewer question cards: the agent decides where it can and says so; a card only for a decision that blocks.';

/** A project rule and one agent edit of its text; returns the rule id and the edit's eid. */
function seedEdit(): { id: string; eid: string } {
  const r: RuleRecord = {
    id: newRuleId(), scope: 'project', created: { at: '2026-11-02T09:00:00.000Z', by: 'owner', person: '' },
    events: [{ eid: newEventId(), at: '2026-11-02T09:00:00.000Z', op: 'create', by: 'owner', conversation: 'c1', status: 'active', headline: 'Fewer question cards', text: OLD, quotes: [{ text: 'ask less', turn: 't1', via: 'composer', occasion: 'o1' }] }],
  };
  const ref = projectStoreRef(ctx, home);
  writeStore(ref, { version: 1, rules: [r] });
  const e = editRule(ref, r.id, { text: NEW, headline: 'Fewer question cards, only when blocked', why: 'his words added a limit', quotes: [{ text: 'a card only when it truly blocks', turn: 't2', via: 'composer', occasion: 'o2' }] }, { by: 'agent', conversation: 'c2' });
  expect(e.ok).toBe(true);
  return { id: r.id, eid: e.eid! };
}

describe('wordDiff', () => {
  it('marks only the words that changed, on each side', () => {
    const d = wordDiff('a b c d', 'a b x d e');
    expect(d.from).toEqual([{ t: 'a b', m: false }, { t: 'c', m: true }, { t: 'd', m: false }]);
    expect(d.to).toEqual([{ t: 'a b', m: false }, { t: 'x', m: true }, { t: 'd', m: false }, { t: 'e', m: true }]);
  });
  it('an empty side is empty; a side over the cap is marked whole', () => {
    expect(wordDiff('', 'a').to).toEqual([{ t: 'a', m: true }]);
    const big = Array.from({ length: 500 }, (_, i) => `w${i}`).join(' ');
    expect(wordDiff(big, `${big} z`).to).toEqual([{ t: `${big} z`, m: true }]);
  });
});

describe('the learned view keeps a change id', () => {
  it('a well-formed eid stays; a bad one is dropped and the rule card still draws', () => {
    expect(parseViewBlock('{"type":"learned","id":"k7m2q6xw4b","eid":"abcdefghijk2"}').view).toEqual({ type: 'learned', id: 'k7m2q6xw4b', eid: 'abcdefghijk2' });
    expect(parseViewBlock('{"type":"learned","id":"k7m2q6xw4b","eid":"nope"}').view).toEqual({ type: 'learned', id: 'k7m2q6xw4b' });
  });
});

describe('GET ?eid= draws the change', () => {
  it('old -> new with marks, why and his words; an unknown eid gives the rule card', async () => {
    const { id, eid } = seedEdit();
    const out = res();
    await handleLearnedGet(req(`/api/learned/${id}?eid=${eid}`), out, { id }, ctx);
    expect(out.status).toBe(200);
    const change = (out.json.card as { change: Record<string, unknown> }).change;
    expect(change).toMatchObject({ eid, op: 'edit', field: 'text', from: OLD, to: NEW, why: 'his words added a limit', reverted: false, revertable: true });
    expect((change.quote as { text: string }).text).toBe('a card only when it truly blocks');
    const marked = (change.diff as { to: Array<{ t: string; m: boolean }> }).to.filter((s) => s.m).map((s) => s.t).join(' ');
    expect(marked).toContain('a card only for a decision that blocks.');
    const plain = res();
    await handleLearnedGet(req(`/api/learned/${id}?eid=zzzzzzzzzzzz`), plain, { id }, ctx);
    expect((plain.json.card as { change: unknown }).change).toBeNull();
  });
});

describe('POST revert/:eid', () => {
  it('his page only: an agent\'s call is refused and changes nothing', async () => {
    const { id, eid } = seedEdit();
    const out = res();
    await handleLearnedRevert(req(), out, { id, eid }, ctx);
    expect(out.status).toBe(403);
    expect(deriveAll(readStore(projectStoreRef(ctx, home)))[0]!.text).toBe(NEW);
  });

  it('puts back that edit only: the rule stays active, the card says reverted, a second tap is refused', async () => {
    const { id, eid } = seedEdit();
    const out = res();
    await handleLearnedRevert(req('/', OWNER_PAGE_HEADERS), out, { id, eid }, ctx);
    expect(out.status).toBe(200);
    const card = out.json.card as { status: string; text: string; change: { reverted: boolean; revertable: boolean } };
    expect(card.status).toBe('active');
    expect(card.text).toBe(OLD);
    expect(card.change).toMatchObject({ reverted: true, revertable: false });
    const again = res();
    await handleLearnedRevert(req('/', OWNER_PAGE_HEADERS), again, { id, eid }, ctx);
    expect(again.status).toBe(409);
    expect(String(again.json.message ?? again.json.error)).toMatch(/already reverted|refused/);
    const bad = res();
    await handleLearnedRevert(req('/', OWNER_PAGE_HEADERS), bad, { id, eid: 'x' }, ctx);
    expect(bad.status).toBe(400);
  });

  it('the phone may revert like Undo; the Global team window may tap it', () => {
    expect(Object.keys(ROUTE_POLICY)).toContain('POST /api/learned/:id/revert/:eid');
    expect(isGlobalTeamWrite('/api/learned/k7m2q6xw4b/revert/abcdefghijk2', home)).toBe(true);
    expect(isGlobalTeamWrite('/api/learned/k7m2q6xw4b/revert/../x', home)).toBe(false);
  });
});

describe('his shell keeps his words on an edit', () => {
  it('learn edit --quote from his shell: the change card folds his words', async () => {
    const { id } = seedEdit();
    const r = learnEdit(id, { text: OLD, quote: ['eski haline dönsün'], why: 'he asked' }, { contextRoot: ctx, home, env: {}, now: new Date(), turns: [], gitEmail: 'gardener@example.com' });
    expect(r.code).toBe(0);
    const eid = /edited \w+ (\w{12})/.exec(r.lines[0]!)![1]!;
    const out = res();
    await handleLearnedGet(req(`/api/learned/${id}?eid=${eid}`), out, { id }, ctx);
    expect((out.json.card as { change: { quote: { text: string } } }).change.quote.text).toBe('eski haline dönsün');
  });
});

describe('Telegram change line', () => {
  it('an edit receipt shows − old / + new / Neden: and offers no button', () => {
    const { id, eid } = seedEdit();
    const m = learnedMessage(ctx, JSON.stringify({ type: 'learned', id, eid }), 'tr', home)!;
    expect(m.undo).toBe(false);
    expect(m.line).toBe(`− ${OLD}\n+ ${NEW}\nNeden: his words added a limit`);
    // Without the eid, today's learned line and its Undo are unchanged.
    expect(learnedMessage(ctx, JSON.stringify({ type: 'learned', id }), 'tr', home)!.line).not.toContain('−');
  });
  it('a reverted change says so', () => {
    expect(changeMessage({ from: 'a', to: 'b', why: '', reverted: true }, 'tr')).toBe('− a\n+ b\n↩ Geri alındı');
  });
});

describe('the dashboard mirrors the change facts', () => {
  it('LearnedChangeFacts key set is the same on both sides', () => {
    const server = readFileSync(join(__dirname, '../../src/server/routes/learned.ts'), 'utf-8');
    const client = readFileSync(join(__dirname, '../../dashboard/src/components/sleepy/chat/LearnedCard.tsx'), 'utf-8');
    const keys = (src: string): string[] => {
      const body = /interface LearnedChangeFacts \{([\s\S]*?)\n\}/.exec(src)![1]!;
      return [...body.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]!).sort();
    };
    expect(keys(client)).toEqual(keys(server));
  });
});
