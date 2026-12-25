/**
 * What izin-varsayilan.mjs shows, made by the product's own code (the one writer of the people file,
 * `peopleRows`, `cardView`, the job's rules, the phone card's text): JSON on stdout. Fictional people.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jobLineHtml, requestCardButtons, CHOICE_LABELS } from '../../src/lib/access/card-text.js';
import { lastingGrant, type Check, type GrantId, type MessageDomain } from '../../src/lib/access/domains.js';
import { jobAdds, jobAsks, type JobRoot } from '../../src/lib/access/job.js';
import { personOf, readAccess, startIdOf, writeAccess, type AccessChange } from '../../src/lib/access/profiles.js';
import { roomCard } from '../../src/lib/telegram/rooms.js';
import type { AccessCard } from '../../src/server/access/cards.js';
import { cardView, peopleRows, teamRow } from '../../src/server/routes/access.js';

const home = mkdtempSync(join(tmpdir(), 'izin-varsayilan-'));
process.env.HOME = home;
const scope = 'a'.repeat(16);
const TEAM = startIdOf('T0ACME');
const id = (user: string): string => `slack:T0ACME:${user}`;
const now = Date.now();
const page = (c: AccessChange): void => { if (!writeAccess(scope, c, { owner: true, via: 'page' }, home, now).ok) throw new Error(`refused: ${JSON.stringify(c)}`); };
const row = (person: string, domain: GrantId, state: 'grant' | 'refusal' | 'ask'): void => page({ op: 'domain', person, domain, state });
const seen = (user: string, label: string, agent: string): void => { writeAccess(scope, { op: 'seen', person: id(user), label, carrier: 'slack', where: '#icerik', agent, member: now }, { owner: false, via: 'observed' }, home, now); };
const list = (team: string | null) => { const { store } = readAccess(scope, home); return { people: peopleRows(store, home, home, now), team: teamRow(store, team), tools: [], tamper: false }; };
const who = (user: string) => { const p = personOf(scope, id(user), home, now).person!; return { ...p, since: p.since }; };

seen('U0ECE', 'Ece Can', 'super');
const none = list(null);
const off = list(TEAM);

const check = (...named: MessageDomain[]): Check => ({ named, refused: false, failed: false, of: 'a'.repeat(64) });
const card = (cid: string, user: string, label: string, kind: AccessCard['card'], words: string, c: Check, more: Partial<AccessCard> = {}): AccessCard => ({
  id: cid, card: kind, bot: 'x', target: 'super', room: 'slack-C0', roomTitle: '#icerik', carrier: 'slack', person: id(user), personLabel: label, isNew: false, firstInRoom: false,
  words: [words], topic: '', kind: 'change', check: c, ...lastingGrant(c, who(user), { wide: false }), at: now, tg: { messageId: 1 }, job: true, ...more,
});
const LISTE = 'Yardım yazılarının listesini temizleyelim, eski olanları ayıralım.';
seen('U0KEREM', 'Kerem Demir', 'super');
page({ op: 'status', person: id('U0KEREM'), status: 'allowed' });
const kerem = { ...who('U0KEREM'), since: 0 };
const request = card('cRequest', 'U0KEREM', 'Kerem Demir', 'request', LISTE, check('work'), { summary: 'Yardım yazılarının listesini temizle', refuses: [] });
const first = card('cFirst', 'U0KEREM', 'Kerem Demir', 'access', LISTE, check('work'), { isNew: true });
const running: JobRoot = { job: { asked: LISTE, touched: now, yes: { at: 1, open: { work: 1 } } } };
const spend = card('cSpend', 'U0KEREM', 'Kerem Demir', 'draft', 'Uzunluk şartı kontrolde zaten var. Güncel sıranı bekliyorum.', check('data.spend'), { draft: 'Güncel sıra: 59 yazı. İlk on yazının çevirisi 240 $ tuttu.', why: '' });
const views = [
  cardView(request, kerem, { kind: 'yes', names: jobAsks(undefined, request.check, kerem, now) }),
  cardView(first, kerem, { kind: 'yes', names: jobAsks(undefined, first.check, kerem, now) }),
  cardView(spend, kerem, { kind: 'adds', names: jobAdds(running, spend.check, kerem, now) }),
];
const say = { kind: 'yes' as const, names: jobAsks(undefined, request.check, kerem, now) };
const phone = (['tr', 'en'] as const).map((lang) => {
  const { messages } = roomCard({ authorLabel: 'Kerem Demir', words: LISTE, summary: 'Yardım yazılarının listesini temizle' }, '#icerik', lang);
  return { html: `${messages[messages.length - 1]}\n${jobLineHtml(CHOICE_LABELS[lang].approve, say, 'Kerem Demir', lang)}`, rows: requestCardButtons({ grants: ['work'], lang }).rows };
});

// The start on: Data and Work. Kerem and Ece follow it; Selin has Revenue of her own, Fatih Work on Ask me.
page({ op: 'delete', person: id('U0KEREM') });
seen('U0KEREM', 'Kerem Demir', 'super');
row(TEAM, 'data', 'grant'); row(TEAM, 'work', 'grant');
seen('U0SELIN', 'Selin Aydın', 'super'); row(id('U0SELIN'), 'data.revenue', 'grant');
seen('U0FATIH', 'Fatih Tan', 'super'); row(id('U0FATIH'), 'work', 'ask');
const selin = { ...who('U0SELIN'), since: 0 };
const fatih = { ...who('U0FATIH'), since: 0 };
seen('U0DENIZ', 'Deniz Ak', 'super');
const deniz = { ...who('U0DENIZ'), since: 0 };
const rest = card('cRest', 'U0DENIZ', 'Deniz Ak', 'draft', 'Deneme süresi testinin sonucunu yardım yazısına ekler misin?', check('data', 'product'), { draft: 'Ekledim. Yazıda yedi günlük deneme ve yeni karşılama ekranı anlatılıyor.', why: '' });
const ask = card('cFatih', 'U0FATIH', 'Fatih Tan', 'request', 'Karşılama ekranının yazısını kısaltır mısın?', check('product'), { summary: 'Karşılama ekranı yazısını kısalt', refuses: [] });
views.push(
  cardView(rest, deniz, { kind: 'rest', names: jobAsks({ job: { asked: 'x', touched: now } }, rest.check, deniz, now) }),
  cardView(ask, fatih, { kind: 'yes', names: jobAsks(undefined, ask.check, fatih, now) }),
);
void selin;
page({ op: 'delete', person: id('U0DENIZ') });
const on = list(TEAM);
// Only a Never left on the start: it still holds, so the row never says Off.
row(TEAM, 'data', 'ask'); row(TEAM, 'work', 'refusal');
const never = list(TEAM);
rmSync(home, { recursive: true, force: true });
process.stdout.write(JSON.stringify({ none, off, on, never, cards: views.map((v) => ({ ...v, scope: 'project' })), phone }));
