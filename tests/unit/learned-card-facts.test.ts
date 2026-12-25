import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { learn, type LearnContext } from '../../src/cli/commands/learn.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import { handleLearnedGet, handleLearnedUndo, type LearnedCardFacts } from '../../src/server/routes/learned.js';
import { learnedMessage } from '../../src/server/telegram/blocks.js';
import { OWNER_PAGE_HEADERS } from '../helpers/owner-page.js';
import { setLiveOwnerLanguage } from '../../src/lib/super/owner-lang.js';

setLiveOwnerLanguage(() => 'Turkish'); // the owner these lines speak to

/**
 * The learned card says the right thing in his language (owner 2026-11-25, screenshot: an undone
 * funnel rule showed "The old one is kept" and "The old one is back" together, in English to a
 * Turkish owner). Synthetic: the project is Orchard.
 */

let tmp: string;
let home: string;
let project: string;
let root: string;
let realHome: string | undefined;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-learned-facts-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(home, { recursive: true });
  realHome = process.env.HOME;
  process.env.HOME = home;
});
afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(tmp, { recursive: true, force: true });
});

const ENV = { CLAUDE_CODE_SESSION_ID: 'sess-1', DREAMCONTEXT_TAB_SESSION: 'tab-1' };
let seq = 0;
function turn(own: string): OwnerTurnLine {
  seq += 1;
  return { at: `2026-11-0${1 + (seq % 8)}T09:00:00.000Z`, turn: `t-${seq}`, vault: project, surface: 'super', via: 'composer', keys: ['tab-1', 'sess-1'], session: `s-${seq}`, own };
}
const ctx = (turns: OwnerTurnLine[]): LearnContext => ({ contextRoot: root, home, env: ENV, now: new Date('2026-11-10T12:00:00.000Z'), turns, gitEmail: 'robin@orchard.test' });

function req(headers: Record<string, string> = {}): IncomingMessage {
  const r = new PassThrough() as unknown as IncomingMessage & PassThrough;
  Object.assign(r, { headers: { host: '127.0.0.1:4173', ...headers }, socket: { remoteAddress: '127.0.0.1' }, method: 'POST', url: '/' });
  setImmediate(() => { (r as unknown as PassThrough).end('{}'); });
  return r;
}
function res(): ServerResponse & { status: number; json: { card?: LearnedCardFacts } } {
  const out = { status: 0, json: {} } as ServerResponse & { status: number; json: { card?: LearnedCardFacts } };
  (out as unknown as { writeHead: (s: number) => void }).writeHead = (s: number) => { out.status = s; };
  (out as unknown as { setHeader: () => void }).setHeader = () => {};
  (out as unknown as { end: (b?: string) => void }).end = (b?: string) => { out.json = b ? JSON.parse(b) : {}; };
  return out;
}
async function get(id: string): Promise<LearnedCardFacts> {
  const out = res();
  await handleLearnedGet(req(), out, { id }, root);
  expect(out.status).toBe(200);
  return out.json.card!;
}

const OLD_OWN = 'yapılıp yayına gitmemiş iş bırakılmaz, biten her iş canlıya çıkana kadar takip edilir';
const NEW_OWN = 'bundan sonra biten iş yalnız staging\'e kadar takip edilsin';

function replacePair(): { oldId: string; newId: string; turns: OwnerTurnLine[] } {
  const t1 = turn(OLD_OWN);
  const a = learn('Yapılıp yayına gitmemiş iş bırakılmaz', { scope: 'project', quote: [OLD_OWN] }, ctx([t1]));
  const t2 = turn(NEW_OWN);
  const b = learn('Biten iş staging\'e kadar takip edilir', { scope: 'project', replaces: a.id, quote: [NEW_OWN] }, ctx([t1, t2]));
  expect(b.code, b.lines.join('\n')).toBe(0);
  return { oldId: a.id!, newId: b.id!, turns: [t1, t2] };
}

describe('the learned card facts (c)', () => {
  it('a replacement names the rule it replaced; after Undo only "the old one is back", on the tap and on every later read', async () => {
    const { oldId, newId } = replacePair();
    const before = await get(newId);
    expect(before.replaced).toBe('Yapılıp yayına gitmemiş iş bırakılmaz');
    expect(before.restored).toBeNull();
    const tap = res();
    await handleLearnedUndo(req(OWNER_PAGE_HEADERS), tap, { id: newId }, root);
    expect(tap.status).toBe(200);
    expect(tap.json.card).toMatchObject({ status: 'undone', replaced: null, restored: 'Yapılıp yayına gitmemiş iş bırakılmaz' });
    const later = await get(newId);
    expect(later).toMatchObject({ status: 'undone', replaced: null, restored: 'Yapılıp yayına gitmemiş iş bırakılmaz' });
    expect((await get(oldId)).status).toBe('active');
  });

  it('his Turkish words make a Turkish card; English words an English one', async () => {
    const { newId } = replacePair();
    expect((await get(newId)).lang).toBe('tr');
    const own = 'from now on, always put the number first in every report you send me';
    const t = turn(own);
    const e = learn('Reports open with the number', { scope: 'project', quote: [own] }, ctx([t]));
    expect((await get(e.id!)).lang).toBe('en');
  });

  it('a rule he said again (--same) is "already there, your words were added", on the card and on Telegram', async () => {
    const t1 = turn(OLD_OWN);
    const a = learn('Yapılıp yayına gitmemiş iş bırakılmaz', { scope: 'project', quote: [OLD_OWN] }, ctx([t1]));
    expect((await get(a.id!)).again).toBe(false);
    const remind = 'abi yaptığımız ve yayına gitmemiş tek iş kalmayacak, bu yeni sayfalarla ilgili';
    const t2 = turn(remind);
    const s = learn('Yapılıp yayına gitmemiş iş bırakılmaz', { scope: 'project', same: a.id, quote: [remind] }, ctx([t1, t2]));
    expect(s.lines[1]).toBe('Bu kural zaten vardı, sözün eklendi: "Yapılıp yayına gitmemiş iş bırakılmaz" · bu projenin kuralları');
    const card = await get(a.id!);
    expect(card).toMatchObject({ again: true, status: 'active', quote: { text: remind } });
    const tg = learnedMessage(root, JSON.stringify({ type: 'learned', id: a.id }), 'tr', home)!;
    expect(tg.line).toBe('Bu kural zaten vardı, sözün eklendi: "Yapılıp yayına gitmemiş iş bırakılmaz" · bu projenin kuralları');
    // Undo here would take the whole older rule out of force (review r1): the card offers none.
    expect(tg.undo).toBe(false);
  });

  it('the dashboard copy: Turkish says "yerine geçti", never "saklandı"; both locales carry the again line', () => {
    const src = readFileSync(join(__dirname, '../../dashboard/src/context/I18nContext.tsx'), 'utf-8');
    expect(src).toContain('\'chat.learned.replaced\': \'Eskisinin yerine geçti: "{old}"\'');
    expect(src).toContain('\'chat.learned.again\': \'Bu kural zaten vardı, sözün eklendi.\'');
    expect(src).toContain('\'chat.learned.again\': \'This rule was already there; your words were added.\'');
    expect(src).not.toContain('Eskisi saklandı');
    expect(src).not.toContain('The old one is kept');
  });
});
