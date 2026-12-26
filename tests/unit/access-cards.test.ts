/**
 * The owner's cards on disk and their Mac routes (izin-genis C1, C3): a card's check counts only from
 * a file this app wrote, an old card still does what its buttons show, a lasting choice names what
 * the card showed, and no grant is made without the owner key. Fictional people.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { _resetCardMemory, cardOffers, cardsFile, claimCard, getCard, newCardId, openCards, putCard, readCards, updateCard, type AccessCard } from '../../src/server/access/cards.js';
import { checkOf } from '../../src/lib/access/domains.js';
import { _resetAccessMemory, personOf, writeAccess } from '../../src/lib/access/profiles.js';
import { cardView, registerAccessRoutes } from '../../src/server/routes/access.js';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { scopeOfContextRoot } from '../../src/lib/telegram/config.js';
import type { Router } from '../../src/server/router.js';

const hubRooms = vi.hoisted(() => ({ rooms: null as null | Record<string, unknown> }));
vi.mock('../../src/server/telegram/hub.js', async (load) => ({ ...(await load<Record<string, unknown>>()), telegramHub: () => (hubRooms.rooms ? { rooms: hubRooms.rooms } : null) }));

const SCOPE = '0123456789abcdef';
const CAN = 'tg:4242';
let home: string;

const check = () => ({ named: ['data' as const, 'data.spend' as const], refused: false, failed: false, of: checkOf('soru', []) });
const card = (over: Partial<AccessCard> = {}): AccessCard => ({
  id: newCardId(), card: 'draft', bot: `${SCOPE}:super`, target: 'super', room: -100, roomTitle: 'Ürün ekibi', carrier: 'telegram', person: CAN, personLabel: 'Can', isNew: false, firstInRoom: false,
  words: ['soru'], topic: '', check: check(), grants: ['data.spend'], refuses: ['data.spend'], kind: 'info', draft: 'cevap', why: '', at: Date.now(), ...over,
});
const raw = (): { cards: Record<string, unknown>[]; hash?: string } => JSON.parse(readFileSync(cardsFile(SCOPE, home), 'utf8')) as never;
const put = (v: unknown) => writeFileSync(cardsFile(SCOPE, home), JSON.stringify(v));

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-cards-')); _resetCardMemory(); _resetAccessMemory(); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('whose word a card\'s check is', () => {
  it('a restart keeps the check of a file nobody touched', () => {
    const c = card({ onceDomains: ['data'] });
    putCard(SCOPE, c, home);
    _resetCardMemory();
    expect(getCard(SCOPE, c.id, home)).toMatchObject({ check: { named: ['data', 'data.spend'], failed: false }, onceDomains: ['data'] });
  });
  it('a file changed from outside keeps its card open for his press, its check and one-time domains void, and a later write does not launder them', () => {
    const c = card({ onceDomains: ['data'] });
    putCard(SCOPE, c, home);
    const v = raw();
    (v.cards[0].check as { named: string[] }).named = ['data'];
    put(v);
    for (const restart of [false, true]) {
      if (restart) _resetCardMemory();
      const got = openCards(SCOPE, home)[0];
      expect(got.check.failed, String(restart)).toBe(true);
      expect(got.onceDomains).toBeUndefined();
      expect(got.grants).toEqual(['data.spend']);
    }
    updateCard(SCOPE, c.id, (x) => { x.why = 'yeni'; }, home);
    _resetCardMemory();
    expect(getCard(SCOPE, c.id, home)?.check.failed).toBe(true);
  });
  it('the old file put back by hand is not what this process last wrote', () => {
    const c = card();
    putCard(SCOPE, c, home);
    const old = raw();
    updateCard(SCOPE, c.id, (x) => { x.check = { ...x.check, refused: true }; }, home);
    put(old);
    expect(getCard(SCOPE, c.id, home)?.check.failed).toBe(true);
  });
  it('a card from before (one `domains` list, no check, no hash) keeps both its buttons; no grant can release it', () => {
    const { check: _c, grants: _g, refuses: _r, ...before } = card({ card: 'access' });
    putCard(SCOPE, card(), home);
    put({ v: 1, cards: [{ ...before, domains: ['data', 'data.revenue'] }] });
    expect(readCards(SCOPE, home)[0]).toMatchObject({ grants: ['data', 'data.revenue'], refuses: ['data', 'data.revenue'], check: { failed: true } });
  });
});

describe('what a card offers', () => {
  it('a lasting choice only with something to save; every other choice is its own kind\'s', () => {
    expect(cardOffers(card(), 'always')).toBe(true);
    expect(cardOffers(card({ grants: [] }), 'always')).toBe(false);
    expect(cardOffers(card({ refuses: [] }), 'deny')).toBe(false);
    expect(cardOffers(card({ card: 'access', refuses: [] }), 'deny')).toBe(true);
    expect(cardOffers(card({ card: 'request' }), 'send')).toBe(false);
  });
  it('the first answer wins; a grant answers a card with no press', () => {
    const c = card({ grants: [], refuses: [] });
    putCard(SCOPE, c, home);
    expect(claimCard(SCOPE, c.id, 'always', 'mac', home)).toBeNull();
    expect(claimCard(SCOPE, c.id, 'send', 'grant', home)?.answered).toMatchObject({ via: 'grant' });
    expect(claimCard(SCOPE, c.id, 'drop', 'telegram', home)).toBeNull();
  });
});

describe('the Mac\'s view of a card', () => {
  const has = (domains: Record<string, 'grant' | 'refusal'>) => ({ status: 'allowed' as const, lines: [], domains: Object.fromEntries(Object.entries(domains).map(([d, state]) => [d, { state, source: 'page' as const, at: 1 }])) });
  const found = (...named: Card['check']['named']) => ({ ...check(), named });
  type Card = AccessCard;
  const choices = (c: Card) => (cardView(c, null).choices as { choice: string }[]).map((x) => x.choice);

  it('a draft\'s choices stand in the drawing\'s order; the other cards keep theirs', () => {
    expect(choices(card())).toEqual(['send', 'always', 'drop', 'deny']);
    expect(choices(card({ grants: [], refuses: [] }))).toEqual(['send', 'drop']);
    expect(choices(card({ card: 'access' }))).toEqual(['always', 'once', 'typed', 'deny']);
    expect(choices(card({ card: 'request' }))).toEqual(['approve', 'reject', 'always']);
  });
  it('a draft says what stopped it though no button can save it: a domain he said never to, a file nobody saw', () => {
    const none = { grants: [], refuses: [] };
    expect(cardView(card({ ...none, check: found('data', 'data.revenue') }), has({ all: 'grant', 'data.revenue': 'refusal' })).about).toEqual(['data.revenue']);
    expect(cardView(card({ ...none, check: found('private', 'files') }), has({ all: 'grant' })).about).toEqual(['files']);
    // What he has given since is no longer what the card is about.
    expect(cardView(card(), has({ data: 'grant' })).about).toEqual(['data.spend']);
  });
  it('a question or a request is about the domains on its buttons, never "everything"', () => {
    for (const kind of ['access', 'request'] as const) expect(cardView(card({ card: kind, grants: ['all', 'files'], refuses: ['data.spend'] }), null).about).toEqual(['files', 'data.spend']);
  });
});

describe('the Mac routes (C3, SG1)', () => {
  const KEY = 'd6'.repeat(32);
  const PAGE = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
  const env = { HOME: process.env.HOME, DREAMCONTEXT_DESKTOP: process.env.DREAMCONTEXT_DESKTOP };
  const routes = new Map<string, (...a: unknown[]) => Promise<void>>();
  registerAccessRoutes({ get: (p: string, h: never) => routes.set(`GET ${p}`, h), post: (p: string, h: never) => routes.set(`POST ${p}`, h) } as unknown as Router);
  let context: string; let scope: string;
  let answered: unknown[][]; let rechecked: unknown[][];

  async function call(route: string, body: unknown, owner = true, params: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    let status = 0; let out = '{}';
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', url: '/', headers: { ...PAGE, ...(owner ? { [OWNER_KEY_HEADER]: KEY } : {}) }, socket: { remoteAddress: '127.0.0.1', setTimeout() {} }, setTimeout() {} }) as unknown as IncomingMessage;
    const res = { writeHead(c: number) { status = c; }, end(d: string) { out = d; }, setHeader() {} } as unknown as ServerResponse;
    await routes.get(route)!(req, res, params, context);
    return { status, body: JSON.parse(out) as Record<string, unknown> };
  }
  const change = (domain: string, state: string, owner = true) => call('POST /api/access/change', { op: 'domain', person: CAN, domain, state }, owner);
  const press = (body: unknown, owner = true) => call('POST /api/access/cards/:id', body, owner, { id: 'a'.repeat(16) });

  beforeEach(() => {
    process.env.HOME = home; process.env.DREAMCONTEXT_DESKTOP = '1';
    setOwnerKey(KEY);
    context = join(home, 'acme', '_dream_context');
    scope = scopeOfContextRoot(context);
    answered = []; rechecked = [];
    hubRooms.rooms = { answerCard: async (...a: unknown[]) => { answered.push(a); return { ok: true, label: 'x' }; }, recheckPerson: (...a: unknown[]) => { rechecked.push(a); } };
    writeAccess(scope, { op: 'seen', person: CAN, label: 'Can', carrier: 'telegram', where: 'x' }, { owner: false, via: 'observed' });
  });
  afterEach(() => {
    setOwnerKey(null); hubRooms.rooms = null;
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });

  it('`all` and `files` are granted only with the owner key; a grant looks again at what waits; a Never on `all` is no change', async () => {
    for (const d of ['all', 'files']) {
      expect((await change(d, 'grant', false)).status, d).toBe(403);
      expect(personOf(scope, CAN).person?.domains?.[d as 'all']).toBeUndefined();
      expect((await change(d, 'grant')).status, d).toBe(200);
      expect(personOf(scope, CAN).person?.domains?.[d as 'all']?.state).toBe('grant');
    }
    expect(rechecked).toEqual([[scope, CAN], [scope, CAN]]);
    expect((await change('all', 'refusal')).status).toBe(400);
    expect((await change('files', 'refusal', false)).status).toBe(200);
    expect((await change('files', 'ask', false)).status).toBe(403);
    expect(rechecked).toHaveLength(2);
  });
  it('a lasting choice without the lists the card showed is refused; with them they reach the runner; no key, no answer', async () => {
    for (const choice of ['always', 'deny']) expect((await press({ choice })).status, choice).toBe(400);
    expect((await press({ choice: 'always', grants: ['finance'], refuses: [] })).status).toBe(400);
    expect((await press({ choice: 'send' }, false)).status).toBe(403);
    expect(answered).toEqual([]);
    expect((await press({ choice: 'send' })).status).toBe(200);
    expect((await press({ choice: 'always', grants: ['data.spend', 'files'], refuses: ['data.spend'] })).status).toBe(200);
    expect(answered[1]).toEqual([scope, 'a'.repeat(16), 'always', 'mac', undefined, { grants: ['data.spend', 'files'], refuses: ['data.spend'], job: false }]);
  });
  it('a card whose lists moved is 409, a save that failed is an error and the card stays', async () => {
    for (const [error, status] of [['stale', 409], ['not_saved', 500]] as const) {
      hubRooms.rooms = { answerCard: async () => ({ ok: false, error }) };
      expect(await press({ choice: 'always', grants: ['data'], refuses: [] })).toMatchObject({ status, body: { error } });
    }
  });
});
