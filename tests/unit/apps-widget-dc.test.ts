/**
 * dreamcontext's own phone widgets (widget-ekleme-2 C5, D2, D7): the server's mirror of the
 * phone's Agenda (`src/lib/super/agenda-rows.ts`) gives the same rows and the same number as the
 * dashboard's own derivation (`digestToNotepadInput` + `superNotepad` + `agendaWaitingCount`,
 * the Agenda button's `agendaWaiting`) on the same digests, as they cross the wire. The widget
 * doc is cut like an App's and carries no session id or path.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { digestToNotepadInput } = await import('../../dashboard/src/components/sleepy/super/phoneDigest.js');
const { superNotepad, superUnanswered } = await import('../../dashboard/src/components/sleepy/super/superHandover.js');
const { todayGroups } = await import('../../dashboard/src/components/sleepy/super/agendaGroups.js');
const { agendaWaiting } = await import('../../dashboard/src/components/phone/PhoneSuperDoors.js');
const { readSuperDigest } = await import('../../dashboard/src/lib/superTypes.js');
const { superDigest, superDigestFor, superDigestFrame } = await import('../../src/lib/super/phone-mirror.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');
const { agendaRowsFromDigest, agendaRowLabel, dcWidgetDoc } = await import('../../src/lib/super/agenda-rows.js');
type SuperState = import('../../src/lib/super/types.js').SuperState;

const TITLE = 'Super Agent';
const NOW = new Date('2026-12-12T15:00:00').getTime();
const TODAY = new Date('2026-12-12T09:00:00').getTime();
const YESTERDAY = new Date('2026-12-11T09:00:00').getTime();
// agendaWaiting reads the clock itself: pin it to the same day as the rows, or the test turns red after midnight.
vi.spyOn(Date, 'now').mockReturnValue(NOW);

function record(over: Partial<SuperState> = {}): SuperState {
  return {
    ...emptySuperState(), session: 'S', enabled: true,
    children: {
      c1: { sessionId: 'c1', brief: '', adopted: false, startedAt: 1 },
      c2: { sessionId: 'c2', brief: 'Fix the login copy', adopted: false, startedAt: 2 },
    },
    containers: [{ id: 'chat-c1', kind: 'chat', ref: 'c1', shape: 'tall', place: 'float', title: 'Pricing card · develop' }],
    queue: [],
    pad: [],
    ...over,
  } as SuperState;
}

/** The digest as the phone holds it: through the frame and its reader. */
const wire = (s: SuperState) => readSuperDigest(JSON.parse(superDigestFrame(superDigest(s))))!;

/** The dashboard's own rows: what the Agenda counts, in its order (unanswered, then Waiting on you without Later). */
function dashboardRows(s: SuperState): { labels: string[]; count: number; now: string[] } {
  const d = wire(s);
  const { state, look } = digestToNotepadInput(d, TITLE);
  const pad = superNotepad(state, look, NOW);
  const rows = [
    ...todayGroups({ notepad: pad, unanswered: superUnanswered(state, NOW), pad: [], now: NOW }).waiting.filter((e) => e.kind === 'owed').map((e) => e.row!).sort((a, b) => a.at - b.at).map((r) => ({ text: r.text, line: '' })),
    ...pad.waiting.filter((r) => r.laterUntil === undefined).map((r) => ({ text: r.text, line: r.line ?? '' })),
  ];
  const label = (r: { text: string; line: string }) => agendaRowLabel({ key: '', ...r }, TITLE);
  return { labels: rows.map(label), count: agendaWaiting(d, TITLE), now: pad.now.map((r) => r.text) };
}

function mirrorRows(s: SuperState): { labels: string[]; count: number; now: string[] } {
  const r = agendaRowsFromDigest(superDigest(s), TITLE, NOW);
  return { labels: r.waiting.map((x) => agendaRowLabel(x, TITLE)), count: r.waitingCount, now: r.now.map((x) => x.text) };
}

const FIXTURES: Array<[string, Partial<SuperState>]> = [
  ['empty', {}],
  ['owner question, a child card, a permission and a held question', {
    queue: [
      { id: 'q-p', sessionId: 'c2', kind: 'permission', state: 'pending', createdAt: 5, ownerText: 'never' },
      { id: 'q-a', sessionId: 'S', kind: 'ask', state: 'escalated', createdAt: 3, ownerText: 'Which design?' },
      { id: 'q-e', sessionId: 'c1', kind: 'question', state: 'escalated', createdAt: 2, ownerText: 'Annual or monthly?' },
      { id: 'q-w', sessionId: 'c2', kind: 'question', state: 'pending', createdAt: 6 },
      { id: 'q-o', sessionId: 'c1', kind: 'owner', state: 'escalated', createdAt: 7, ownerText: 'Run the deploy command' },
      { id: 'q-d', sessionId: 'c1', kind: 'done', state: 'pending', createdAt: 8 },
    ] as SuperState['queue'],
  }],
  ['a routine, a refusal, an own line and a nudge', {
    queue: [
      { id: 'r1', sessionId: 'S', kind: 'routine', state: 'escalated', createdAt: 4, routine: 'daily-digest', ownerText: 'Publish the digest?' },
      { id: 'o1', sessionId: 'c1', kind: 'owner', state: 'escalated', createdAt: 5, ownerText: 'rm -rf build', wait: { refusal: { tool: 'Bash', input: 'rm -rf build' } } },
      { id: 'own', sessionId: 'S', kind: 'owner', state: 'escalated', createdAt: 6, ownerText: 'Allow the push?', own: true },
      { id: 'nu', sessionId: 'c2', kind: 'nudge', state: 'escalated', createdAt: 7, ownerText: 'nudge' },
    ] as unknown as SuperState['queue'],
  }],
  ['pad lines: today, an earlier day, done, his own, a main-origin line', {
    pad: [
      { id: 'n1', section: 'now', text: 'Fixing the paywall', at: TODAY },
      { id: 'n2', section: 'done', text: 'Shipped login', at: TODAY },
      { id: 'n3', section: 'waiting', text: 'Your pick between the two designs', at: TODAY },
      { id: 'n4', section: 'waiting', text: 'Yesterday line', at: YESTERDAY },
      { id: 'n5', section: 'waiting', text: 'His own old line', at: YESTERDAY, author: 'owner' },
      { id: 'n6', section: 'now', text: 'Moving the agenda', at: TODAY, for: 'main:abc' },
    ] as SuperState['pad'],
  }],
  ['Later rows and unanswered debts', {
    queue: [{ id: 'q-a', sessionId: 'S', kind: 'ask', state: 'escalated', createdAt: 3, ownerText: 'Ship it?' }] as SuperState['queue'],
    pad: [{ id: 'n3', section: 'waiting', text: 'Later one', at: TODAY }] as SuperState['pad'],
    later: [{ key: 'n:n3', until: NOW + 3_600_000 }, { key: 'q:q-a', until: NOW + 3_600_000 }],
    owed: [
      { id: 'o1', kind: 'msg', ref: 'abc123', seq: 1, at: 1, gist: 'Is the pricing page live?', nudges: 2 },
      { id: 'o2', kind: 'result', ref: 'def456', seq: 2, at: 2, gist: 'Not yet nudged', nudges: 0 },
    ],
  } as Partial<SuperState>],
  ['last steps: one a job is on, an old one with no place, one with its result untold, a plain one', {
    children: {
      c1: { sessionId: 'c1', brief: '', adopted: false, startedAt: 1, row: 'done', finishedAt: 2 },
      c2: { sessionId: 'c2', brief: 'Publish it', adopted: false, startedAt: 2, row: 'working', step: 'o1' },
    },
    owed: [
      { id: 'o1', kind: 'step', ref: 'abc123', seq: 1, at: TODAY, gist: 'A job is on it', nudges: 2, child: 'c1', target: 'live', where: 'test' },
      { id: 'o2', kind: 'step', ref: 'abc124', seq: 2, at: YESTERDAY, gist: 'Nobody said where', nudges: 2, child: 'x2', target: 'live', where: 'unknown' },
      { id: 'o3', kind: 'step', ref: 'abc125', seq: 3, at: TODAY + 1, gist: 'Not told either', nudges: 2, child: 'x3', target: 'live', where: 'unknown' },
      { id: 'o4', kind: 'result', ref: 'abc126', seq: 4, at: TODAY + 2, gist: 'Not told either', nudges: 2, child: 'x3' },
      { id: 'o5', kind: 'step', ref: 'abc127', seq: 5, at: TODAY + 3, gist: 'On test', nudges: 2, child: 'x5', target: 'live', where: 'test' },
    ],
  } as unknown as Partial<SuperState>],
  ['more than 40 waiting', {
    queue: Array.from({ length: 45 }, (_, i) => ({ id: `q${i}`, sessionId: i % 2 ? 'c1' : 'c2', kind: 'question', state: 'escalated', createdAt: i + 1, ownerText: `Question ${i}`, direct: true })) as SuperState['queue'],
  }],
];

describe('dreamcontext widgets mirror the phone Agenda (widget-ekleme-2 C5)', () => {
  for (const [name, over] of FIXTURES) {
    it(`same rows and number as the Agenda: ${name}`, () => {
      const s = record(over);
      expect(mirrorRows(s)).toEqual(dashboardRows(s));
    });
  }

  it('a raw record through superDigestFor gives the widget doc, cut like an App doc, with no session id or path', () => {
    const s = record(FIXTURES[1][1]);
    const d = superDigestFor('/tmp/no-such-vault/_dream_context', s, { member: () => null, routine: () => null });
    const r = agendaRowsFromDigest(d, TITLE, NOW);
    const doc = dcWidgetDoc('waiting', r.waiting.map((x) => agendaRowLabel(x, TITLE)), r.waitingCount, { title: 'Waiting on you', unit: 'waiting', empty: 'Nothing waits on you' });
    expect(doc.big?.value).toBe(String(r.waitingCount));
    expect(doc.rows!.length).toBeLessThanOrEqual(6);
    for (const row of doc.rows!) expect(Array.from(row.label).length).toBeLessThanOrEqual(22);
    const text = JSON.stringify(doc);
    expect(text).not.toContain('c1');
    expect(text).not.toContain('/tmp/');
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096);
  });

  it('an empty Now says so instead of rows', () => {
    const doc = dcWidgetDoc('now', [], 0, { title: 'Now', unit: 'in progress', empty: 'Nothing in progress' });
    expect(doc.rows).toBeUndefined();
    expect(doc.status?.text).toBe('Nothing in progress');
  });
});
