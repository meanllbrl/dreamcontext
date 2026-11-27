/**
 * The Super Agent's agenda on the hands-free phone (task hands-free-telefonda-super-agent-
 * sohbeti-ajandayi…, AC3, AC5-AC7):
 *  - the sheet is the desktop's notepad: from one record, the digest the Mac sends gives the same
 *    rows in the same order as the stage's agenda, named by the Mac's job card title;
 *  - the strip counts what the sheet holds; an empty agenda says so;
 *  - the phone's chat folds event turns from the digest, and a later digest with a new batch or a
 *    new child name re-folds it (never frozen on the first);
 *  - a ↩ writes into the PHONE's composer; a child's name on an event line opens nothing and
 *    throws nothing; the answer receipt draws on the mirror.
 */
import { describe, it, expect, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { PhoneAgenda, digestToNotepadInput, phoneEventContext } = await import('../../dashboard/src/components/sleepy/super/PhoneAgenda.js');
// The transcript pulls in the whole chat pane; the chip and its counts need none of it.
vi.mock('../../dashboard/src/components/sleepy/super/ChildTranscript.js', () => ({ ChildTranscript: () => null, useChildHistory: () => ({}) }));
const { PhoneSuperJobs, jobCounts, lastOutput } = await import('../../dashboard/src/components/sleepy/super/PhoneSuperJobs.js');
const { groupSuperEventTurns, superEventText, superNotepad } = await import('../../dashboard/src/components/sleepy/super/superHandover.js');
const { openJobRow } = await import('../../dashboard/src/components/sleepy/super/superJobsStore.js');
const { readSuperDigest } = await import('../../dashboard/src/lib/superTypes.js');
const { superDigest, superDigestFrame } = await import('../../src/lib/super/phone-mirror.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');
type SuperState = import('../../src/lib/super/types.js').SuperState;

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p: string) => readFileSync(join(ROOT, p), 'utf-8');

function record(over: Partial<SuperState> = {}): SuperState {
  return {
    ...emptySuperState(), session: 'S', enabled: true,
    children: {
      c1: { sessionId: 'c1', brief: '', adopted: false, startedAt: 1 },
      c2: { sessionId: 'c2', brief: 'Fix the login copy', adopted: false, startedAt: 2 },
    },
    containers: [{ id: 'chat-c1', kind: 'chat', ref: 'c1', shape: 'tall', place: 'float', title: 'Pricing card · develop' }],
    queue: [
      { id: 'q-p', sessionId: 'c2', kind: 'permission', state: 'pending', createdAt: 5, ownerText: 'never' },
      { id: 'q-a', sessionId: 'S', kind: 'ask', state: 'escalated', createdAt: 3, ownerText: 'Which design?' },
      { id: 'q-e', sessionId: 'c1', kind: 'question', state: 'escalated', createdAt: 2, ownerText: 'Annual or monthly?' },
      { id: 'q-w', sessionId: 'c2', kind: 'question', state: 'pending', createdAt: 6 },
      { id: 'q-o', sessionId: 'c1', kind: 'owner', state: 'escalated', createdAt: 7, ownerText: 'Run the deploy command' },
      { id: 'q-d', sessionId: 'c1', kind: 'done', state: 'pending', createdAt: 8 },
    ],
    pad: [
      { id: 'n1', section: 'now', text: 'Fixing the paywall', at: 1 },
      { id: 'n2', section: 'done', text: 'Shipped login', at: 2 },
      { id: 'n3', section: 'waiting', text: 'Your pick between the two designs', at: 3 },
      { id: 'n4', section: 'done', text: 'Release installed', at: 9 },
      { id: 'n5', section: 'now', text: 'Moving the agenda', at: 4 },
    ],
    ownerBatches: ['b-1'],
    ...over,
  } as SuperState;
}
/** What the phone holds: the frame as it crossed the wire. */
const wire = (s: SuperState) => readSuperDigest(JSON.parse(superDigestFrame(superDigest(s))))!;
const strip = (s: SuperState | null) => renderToStaticMarkup(createElement(PhoneAgenda as never, { digest: s ? wire(s) : null, onWriteAbout: () => {}, onScreen: true } as never));

const { SuperAgenda } = await import('../../dashboard/src/components/sleepy/super/SuperAgenda.js');
const { superUnanswered, agendaAboutBlock } = await import('../../dashboard/src/components/sleepy/super/superHandover.js');

describe('Cevaplanmadı: what the Super left unanswered (task super-hicbir-konuyu-kacirmaz)', () => {
  const owed = [
    { id: 'o1', kind: 'msg' as const, ref: 'abc123', seq: 1, at: 1, gist: 'Is the pricing page live?', nudges: 2 },
    { id: 'o2', kind: 'result' as const, ref: 'def456', seq: 2, at: 2, gist: 'Pricing card: deploy', nudges: 1 },
    { id: 'o3', kind: 'msg' as const, ref: 'ghi789', seq: 3, at: 3, gist: 'Stopped one', nudges: 0, parked: 'stop' as const, parkedAt: 1000 },
    { id: 'o4', kind: 'msg' as const, ref: 'jkl012', seq: 4, at: 4, gist: 'closed', nudges: 2, closed: { at: 5, by: 'mark' as const } },
  ];
  it('the digest carries the open debts end to end, and a frame survives the wire intact', () => {
    const d = superDigest(record({ owed } as never));
    expect(d.owed.map((x) => x.id)).toEqual(['o1', 'o2', 'o3']);
    const back = readSuperDigest(JSON.parse(superDigestFrame(d)))!;
    expect(back.owed).toEqual(d.owed);
    const { state } = digestToNotepadInput(back, 'Claude');
    expect(state.owed!.map((x) => x.id)).toEqual(['o1', 'o2', 'o3']);
  });
  it('rows: nudged twice, or parked past ten minutes; one row each with a write-about header', () => {
    expect(superUnanswered({ owed }, 2000).map((r) => r.owed)).toEqual(['o1']);
    expect(superUnanswered({ owed }, 1000 + 10 * 60_000).map((r) => r.owed)).toEqual(['o1', 'o3']);
    expect(agendaAboutBlock(superUnanswered({ owed }, 2000)[0])).toBe('[About agenda line owed=o1 section=unanswered]');
  });
  const look = { live: () => null, titleFor: (c: string) => c, superTitle: 'Claude' };
  const draw = (extra: Record<string, unknown>) => renderToStaticMarkup(createElement(SuperAgenda as never, {
    state: { queue: [], pad: [], owed }, look, variant: 'full', canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {}, ...extra,
  } as never));
  it('the desktop lists them in Waiting on you with "Not needed"; the phone draws them read only', () => {
    // Task ajanda-gunluk: Unanswered rows sit in Waiting on you (grouped by who acts next), keeping "Not needed".
    const desk = draw({ onDropOwed: () => {} });
    const waiting = desk.slice(desk.indexOf('data-testid="super-agenda-section-waiting"'));
    expect(waiting).toContain('data-kind="owed"');
    expect(desk).toContain('data-testid="super-agenda-owed-drop"');
    expect(desk).toContain('Is the pricing page live?');
    const phone = draw({ readOnly: true });
    expect(phone).toContain('data-kind="owed"');
    expect(phone).not.toContain('super-agenda-owed-drop');
    // The phone's own agenda passes no drop door.
    expect(read('dashboard/src/components/sleepy/super/PhoneAgenda.tsx')).not.toContain('onDropOwed');
    // The small card never reads "0 waiting" while one is unanswered.
    const tile = renderToStaticMarkup(createElement(SuperAgenda as never, { state: { queue: [], pad: [], owed }, look, size: 'small', canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {} } as never));
    expect(tile).toContain('2 waiting on you'); // o1 nudged twice, o3 parked long ago
    // The phone chip counts it too: one unanswered line alone is never "nothing noted".
    const only = { ...record({ queue: [], pad: [] }), owed: [owed[0]] } as never;
    expect(strip(only)).toMatch(/data-testid="phone-agenda-chip"[^>]*data-waiting="true"/);
    expect(strip(only)).toMatch(/data-testid="phone-agenda-waiting"[^>]*>(<[^>]*>)*1</);
    // Nothing unanswered: no such row at all.
    expect(renderToStaticMarkup(createElement(SuperAgenda as never, { state: { queue: [], pad: [] }, look, variant: 'full', canShowChild: () => false, onShowChild: () => {}, onShowQuestion: () => {} } as never))).not.toContain('data-kind="owed"');
  });
});

describe('the phone agenda is the desktop notepad', () => {
  it('digestToNotepadInput: text is ownerText, names are the Mac card titles, the Super is "Claude"', () => {
    const { state, look } = digestToNotepadInput(wire(record()), 'Claude');
    expect(state.queue.find((q) => q.id === 'q-a')).toMatchObject({ kind: 'ask', state: 'escalated', ownerText: 'Which design?', sessionId: 'S' });
    expect(state.queue.find((q) => q.id === 'q-p')!.ownerText).toBeUndefined();
    expect(look.titleFor('c1')).toBe('Pricing card · develop');
    expect(look.nameFor!('c2')).toBe('Fix the login copy');
    expect(look.nameFor!('zz')).toBe('');
    expect(look.titleFor('0123456789abcdef')).toBe('01234567');
    expect(look.superTitle).toBe('Claude');
  });

  it('from one record: the same three sections, the same rows, in the same order as the stage', () => {
    const rec = record();
    const { state, look } = digestToNotepadInput(wire(rec), 'Claude');
    const phone = superNotepad(state, look, 100);
    // The stage's look names a job by its card title too (SuperSurface titleFor).
    const desk = superNotepad(rec as never, { live: () => null, titleFor: (c) => rec.containers.find((k) => k.ref === c)?.title ?? rec.children[c]?.brief ?? c, superTitle: 'Claude' }, 100);
    expect(phone).toEqual(desk);
    expect(phone.waiting.map((r) => r.key)).toEqual(['q:q-p', 'q:q-e', 'q:q-a', 'q:q-o', 'q:q-w', 'n:n3']);
    expect(phone.waiting.find((r) => r.item === 'q-e')!.text).toBe('Pricing card');
    expect(phone.now.map((r) => r.note)).toEqual(['n1', 'n5']);
    expect(phone.done.map((r) => r.note)).toEqual(['n4', 'n2']);
  });

  it('a new day reads the same on the phone: yesterday\'s Done lines, his too, roll off into their day; a Super Waiting line from yesterday, linked or not, is unconfirmed (owner 26 Nov)', () => {
    const TODAY = new Date(2026, 9, 28, 10, 0).getTime();
    const YESTERDAY = new Date(2026, 9, 27, 15, 0).getTime();
    const rec = record({ pad: [
      { id: 'n1', section: 'done', text: 'Moved by him', at: YESTERDAY, by: 'owner' },
      { id: 'n2', section: 'done', text: 'Closed by itself', at: YESTERDAY, for: 'c1', by: 'auto', why: 'done' },
      { id: 'n3', section: 'waiting', text: 'Linked wait', at: YESTERDAY, for: 'c1' },
      { id: 'n4', section: 'waiting', text: 'Plain wait', at: YESTERDAY },
    ] } as Partial<SuperState>);
    const { state, look } = digestToNotepadInput(wire(rec), 'Claude');
    const phone = superNotepad(state, look, TODAY);
    const desk = superNotepad(rec as never, { live: () => null, titleFor: (c) => rec.containers.find((k) => k.ref === c)?.title ?? rec.children[c]?.brief ?? c, superTitle: 'Claude' }, TODAY);
    expect(phone).toEqual(desk);
    expect(phone.done.map((r) => r.note)).toEqual([]);
    expect(phone.waiting.filter((r) => r.note)).toEqual([]);
    expect(phone.unconfirmed.map((r) => [r.note, !!r.stale])).toEqual([['n3', true], ['n4', true]]);
  });

  it('the chip counts what waits on the owner with the pink mark, else what is going on; no digest, no chip', () => {
    const html = strip(record());
    expect(html).toContain('data-testid="phone-agenda-chip"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-waiting="true"');
    expect(html).toContain('phone-chip-dot');
    // The label names every count, so a count on the chip is never a bare number to a reader.
    expect(html).toMatch(/aria-label="super\.phoneAgenda\.strip: super\.phoneAgenda\.waiting · super\.phoneAgenda\.now · super\.phoneAgenda\.done"/);
    expect(html).not.toContain('phone-agenda-sheet');
    const nowOnly = record().pad.filter((n) => n.section === 'now');
    const quiet = strip(record({ queue: [], pad: nowOnly }));
    expect(quiet).toContain(`data-testid="phone-agenda-now">${nowOnly.length}<`);
    expect(quiet).not.toContain('data-waiting');
    const empty = strip(record({ queue: [], pad: [] }));
    expect(empty).toContain('aria-label="super.phoneAgenda.strip: super.phoneAgenda.empty"');
    expect(strip(null)).toBe('');
  });
});

describe('the agents chip', () => {
  const job = (state: string, id = state) => ({ conversationId: id, title: id, state, startedAt: 1 });
  const chip = (jobs: unknown[]) => renderToStaticMarkup(createElement(PhoneSuperJobs as never, { jobs, onScreen: true } as never));

  it('counts what has a process behind it, marks what waits, and leaves when there is nothing', () => {
    expect(jobCounts([job('working'), job('idle'), job('asking'), job('stopped'), job('done')] as never)).toEqual({ running: 3, asking: 1 });
    const html = chip([job('asking'), job('done')]);
    expect(html).toContain('data-testid="phone-agents-chip"');
    expect(html).toContain('data-waiting="true"');
    expect(html).toContain('phone-chip-dot');
    expect(chip([job('done')])).toMatch(/data-testid="phone-agents-count">0</);
    expect(chip([job('done')])).not.toContain('phone-chip-dot');
    expect(chip([])).toBe('');
  });

  it('the last output is its last words, never a tool call or the owner, and a long one keeps its end', () => {
    expect(lastOutput([])).toBeNull();
    expect(lastOutput([{ kind: 'user', text: 'do it' }, { kind: 'tool', name: 'Bash' }] as never)).toBeNull();
    expect(lastOutput([{ kind: 'text', text: ' first ' }, { kind: 'text', text: 'çıktı ' }, { kind: 'tool', name: 'Bash' }, { kind: 'text', text: '  ' }] as never)).toBe('çıktı');
    const long = lastOutput([{ kind: 'text', text: `${'a'.repeat(700)} son söz` }] as never)!;
    expect(long.startsWith('…')).toBe(true);
    expect(long.endsWith('son söz')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(601);
  });
});

describe('the wiring', () => {
  const surface = read('dashboard/src/components/sleepy/AgentSurface.tsx');
  const pane = read('dashboard/src/components/sleepy/ChatPane.tsx');

  it('the chips mount only on the phone\'s Super mirror chat, in the header, and nothing stands under it', () => {
    // On the Chat page, kept while the drawer covers it (the digest is not dropped on every peek).
    expect(surface).toMatch(/if \(!macPhone \|\| !expanded \|\| !mobileActive\) return undefined;/);
    expect(surface).toMatch(/\(s as ChatSession\)\.superMirror \? s as ChatSession : undefined/);
    // (Wave 3: a member's mirror shows its face and name before the chips; the chips' gate is the same.)
    expect(surface).toMatch(/data-testid="chat-head-title"[\s\S]{0,1200}\{phoneSuperChat && <PhoneAgenda digest=\{phoneDigest\} onWriteAbout=\{writePhoneAboutRow\} onThread=\{threadPhoneRow\} threadRowKey=\{phoneThreadKey\} onScreen=\{phoneSheetsOn\} \/>\}\n\s*\{phoneSuperChat && <PhoneSuperJobs jobs=\{phoneJobs\} onScreen=\{phoneSheetsOn\} \/>\}\n\s*<button\n\s*className="mchat-head-btn"/);
    expect(surface).toMatch(/<\/div>\n\s*(?:\{macPhone && [^\n]*\n\s*)?\{body\}/);
  });

  it('a ↩ on the phone writes the About chip into the phone\'s own composer, the desktop\'s into its Super chat', () => {
    expect(surface).toMatch(/const writePhoneAboutRow = useCallback\(\(row: AgendaRow\) => writeAboutInto\(phoneSuperChat, row\)/);
    expect(surface).toMatch(/const writeAboutRow = useCallback\(\(row: AgendaRow\) => writeAboutInto\(superChatRef\.current, row\)/);
    expect(surface).toMatch(/const convId = cs\.scratchId \|\| cs\.claudeId;[\s\S]{0,400}insertRef\(convId, \{ id: nextAttachmentId\(\), kind: 'about'/);
  });

  it('every mirror session publishes its event context keyed by the digest', () => {
    expect(surface).toMatch(/if \(mirror\) \{\n\s*cs\.onSuperDigest\(\(d\) => \{\n\s*if \(!d\) return;\n\s*const \{ ctx, key \} = phoneEventContext\(d\);\n\s*publishSuperEventContext\(cid, ctx, key\);/);
  });

  it('the pane folds and draws the receipt in any Super view, the phone\'s mirror included', () => {
    expect(pane).toMatch(/const superCtx = useSuperEventContext\(superView \? session\.claudeId : null\);/);
    expect(pane).toMatch(/item\.kind === 'user' && superView && parseSuperAnswer\(item\.text\)/);
  });
});

describe('a member waiting on the owner reaches the phone (end review r2)', () => {
  it('born pending, it crosses the wire with its member and kind, and the phone names the row by it, read only', () => {
    const s = { ...emptySuperState(), session: 'super-1', enabled: true, children: {}, pad: [], ownerBatches: [],
      queue: [
        { id: 'q-mp', sessionId: 'member-child', kind: 'member', state: 'pending', createdAt: 1, member: 'otobot', answers: 'x1', of: 'permission' },
        { id: 'q-ma', sessionId: 'member-sid', kind: 'member', state: 'escalated', createdAt: 2, member: 'otobot', answers: 'x2', of: 'ask', ownerText: 'Send it?' },
      ],
    } as unknown as SuperState;
    const d = wire(s);
    expect(d.waiting.map((w) => [w.id, w.member, w.of, w.text])).toEqual([['q-mp', 'otobot', 'permission', ''], ['q-ma', 'otobot', 'ask', 'Send it?']]);
    const input = digestToNotepadInput(d, 'Super');
    const rows = superNotepad(input.state, input.look).waiting;
    expect(rows.map((r) => [r.text, r.member, r.chip])).toEqual([['otobot', 'otobot', 'permission'], ['otobot', 'otobot', 'question']]);
    const html = renderToStaticMarkup(createElement(SuperAgenda as never, { state: input.state, look: input.look, variant: 'full', canShowChild: () => false, canOpenMember: false, onShowChild: () => {}, onShowQuestion: () => {}, onWriteAbout: () => {} } as never));
    expect(html).toContain('otobot');
  });
});

describe('a stuck brain sync line (2026-11-25)', () => {
  it('reads the days and the place from the row; a first stop is not stuck', async () => {
    const { syncStuck } = await import('../../dashboard/src/components/sleepy/super/SuperAgenda.js');
    const now = Date.parse('2026-11-25T12:00:00Z');
    expect(syncStuck({ detail: JSON.stringify({ reason: 'scrub', note: null }) }, now)).toBeNull();
    expect(syncStuck({ detail: 'not json' }, now)).toBeNull();
    expect(syncStuck({ detail: JSON.stringify({ reason: 'scrub', stuck: true, since: '2026-11-22T11:00:00Z', note: 'Stopped at a.js:3 (jwt).' }) }, now))
      .toEqual({ days: 4, place: 'Stopped at a.js:3 (jwt).' });
  });
});
