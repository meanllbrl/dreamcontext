/**
 * The Super Agent's state shapes exist on both sides of the wire (plan-r7 W1): the server owns
 * the record and its validation (`src/lib/super/types.ts`), the window renders what is pushed
 * (`dashboard/src/lib/superTypes.ts`). A list that drifts silently is a container kind the
 * server stores and the window drops, or a queue state the window never draws. Pinned here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as server from '../../src/lib/super/types.js';
import * as client from '../../dashboard/src/lib/superTypes.js';
import { applyLayoutPatch } from '../../dashboard/src/components/sleepy/super/superLayout.js';
import * as ownerWait from '../../src/lib/super/owner-wait.js';
import * as phoneMirror from '../../src/lib/super/phone-mirror.js';
import * as store from '../../src/lib/super/store.js';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

describe('super types — server record <-> window mirror', () => {
  it('every list and limit matches, in order', () => {
    expect([...client.CONTAINER_KINDS]).toEqual([...server.CONTAINER_KINDS]);
    expect([...client.MEMBER_CARD_REFS]).toEqual([...server.MEMBER_CARD_REFS]);
    expect([...client.PAD_SECTIONS]).toEqual([...server.PAD_SECTIONS]);
    expect([...client.PAD_STAGES]).toEqual([...server.PAD_STAGES]);
    expect([...client.PAD_STATUSES]).toEqual([...server.PAD_STATUSES]);
    expect([client.MAX_PAD, client.MAX_PAD_TEXT]).toEqual([server.MAX_PAD, server.MAX_PAD_TEXT]);
    expect([client.AGENDA_REF, client.AGENDA_SIZE]).toEqual([server.AGENDA_REF, server.AGENDA_SIZE]);
    expect([...client.CONTAINER_SHAPES]).toEqual([...server.CONTAINER_SHAPES]);
    expect([...client.CONTAINER_SIZES]).toEqual([...server.CONTAINER_SIZES]);
    expect(client.SIZE_UNITS).toEqual(server.SIZE_UNITS);
    expect([...client.CONTAINER_PLACES]).toEqual([...server.CONTAINER_PLACES]);
    expect([...client.VIEW_MODES]).toEqual([...server.VIEW_MODES]);
    expect(client.MAX_PRESENT).toBe(server.MAX_PRESENT);
    for (const k of server.CONTAINER_KINDS) expect(client.defaultShape(k)).toBe(server.defaultShape(k));
    expect([...client.QUEUE_KINDS]).toEqual([...server.QUEUE_KINDS]);
    expect([...client.MEMBER_OFS]).toEqual([...server.MEMBER_ITEM_OF]);
    expect([...client.QUEUE_STATES]).toEqual([...server.QUEUE_STATES]);
    expect([...client.CHILD_ROWS]).toEqual([...server.CHILD_ROWS]);
    expect([...client.STUCK_REASONS]).toEqual([...server.STUCK_REASONS]);
    expect([...client.OWNER_WAIT_KINDS]).toEqual([...ownerWait.OWNER_WAIT_KINDS]);
    // uye-bildirim W4: the refusal fact, the grant sizes and where an answer came from.
    expect([...client.REFUSAL_SOURCES]).toEqual([...server.REFUSAL_SOURCES]);
    expect([...client.GRANT_SIZES]).toEqual([...server.GRANT_SIZES]);
    expect([...client.OWNER_ANSWER_VIAS]).toEqual([...server.OWNER_ANSWER_VIAS]);
    expect([...client.TEAM_JOB_STATUSES]).toEqual([...server.TEAM_JOB_STATUSES]);
    expect(client.MAX_TEAM_JOBS).toBe(server.MAX_TEAM_JOBS);
    expect([...client.SUPER_NOTES]).toEqual([...server.SUPER_NOTES]);
    expect([...client.SUPER_WINDOW_VERBS]).toEqual([...server.SUPER_WINDOW_VERBS]);
    expect([...client.SUPER_EVENT_PREFIXES]).toEqual([...server.SUPER_EVENT_PREFIXES]);
    expect([...client.SUPER_EVENT_KINDS]).toEqual([...server.SUPER_EVENT_KINDS]);
    expect(client.MAX_CONTAINERS).toBe(server.MAX_CONTAINERS);
    expect(client.MAX_FLOAT).toBe(server.MAX_FLOAT);
    expect(client.MAX_DISMISSED).toBe(server.MAX_DISMISSED);
    expect(client.MAX_LIVE_CHILDREN).toBe(server.MAX_LIVE_CHILDREN);
    expect(client.SUPER_STATE_VERSION).toBe(server.SUPER_STATE_VERSION);
    expect(String(client.GROUP_ID_RE)).toBe(String(server.GROUP_ID_RE));
    expect(client.MAX_GROUP_NAME).toBe(server.MAX_GROUP_NAME);
    expect(client.MIN_GROUP_CARDS).toBe(server.MIN_GROUP_CARDS);
    expect(String(client.ABOUT_AGENDA_RE)).toBe(String(server.ABOUT_AGENDA_RE));
    expect(client.MAX_ABOUT_LINE).toBe(server.MAX_ABOUT_LINE);
    expect(String(client.REPLY_TO_RE)).toBe(String(server.REPLY_TO_RE));
    expect(client.MAX_REPLY_QUOTE).toBe(server.MAX_REPLY_QUOTE);
    expect(String(client.REPLY_MARK_RE)).toBe(String(server.REPLY_MARK_RE));
    expect(client.REPLY_MARK_HEAD_MAX).toBe(server.REPLY_MARK_HEAD_MAX);
    expect(String(client.REPLY_MARK_LINE_RE)).toBe(String(server.REPLY_MARK_LINE_RE));
    for (const t of ['', 'hi', ' Ödev 😀 \n', 'x'.repeat(3000)]) expect(client.msgRef(t)).toBe(server.msgRef(t));
    expect(client.MAX_MESSAGE_REFS).toBe(server.MAX_MESSAGE_REFS);
    const slice = (file: string) => {
      const src = readFileSync(join(ROOT, file), 'utf-8');
      return src.slice(src.indexOf('export const MAX_MESSAGE_REFS'), src.indexOf('return Array.from({ length: n }'));
    };
    // The header rule is one code on both sides: the server's inbox and the window's bubble
    // must split a message into the same parts, or a section's part ref names nothing.
    expect(slice('dashboard/src/lib/superTypes.ts')).toBe(slice('src/lib/super/types.ts'));
    const note = '[About agenda line note=n1 section=now]\nline: "a"';
    const reply = '[Reply to message ref=k3f9q0 from=super]\nquote: "q"';
    for (const t of [note, `${note}\n\nhi\n\n${reply}\n\nok`, `x\n\n${note}\n\n${reply}\n\n[About agenda line item=q-1 section=waiting]`]) {
      expect(client.aboutHeads(t)).toEqual(server.aboutHeads(t));
      expect(client.partRefs(t)).toEqual(server.partRefs(t));
    }
    expect(String(client.PAGE_CONTEXT_RE)).toBe(String(server.PAGE_CONTEXT_RE));
    expect(client.MAX_PAGE_VIEW).toBe(server.MAX_PAGE_VIEW);
    for (const r of [{ page: 'tasks', view: 'Sprint "2"', filters: 2 }, { page: 'whiteboards', board: 'q3-plan' }, { page: 'lab', insight: 'mrr' }, { page: 'whiteboards', board: 'q3-plan', area: [10, 20, 300, 200] as [number, number, number, number] }, { page: 'whiteboards', board: 'q3-plan', sel: { n: 2, box: [0, 0, 5, 5] as [number, number, number, number], ids: ['a', 'b'] }, area: [-10, 20, 300, 200] as [number, number, number, number] }]) {
      expect(client.pageContextBlock(r)).toBe(server.pageContextBlock(r));
      expect(client.splitPageContext(`hi\n\n${client.pageContextBlock(r)}`)).toEqual(server.splitPageContext(`hi\n\n${server.pageContextBlock(r)}`));
    }
  });

  it('the group rules are one code on both sides (the window applies the owner\'s drop before the server echoes it)', () => {
    const block = (file: string) => {
      const src = readFileSync(join(ROOT, file), 'utf-8');
      return src.slice(src.indexOf('const isObj = '), src.indexOf('state.groups = state.groups.filter((g) => !ids.includes(g.id));'));
    };
    expect(block('dashboard/src/lib/superTypes.ts')).toBe(block('src/lib/super/types.ts'));
    const cards = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, kind: 'chat' as const, ref: id, shape: 'square' as const, place: 'float' as const, ...(i === 3 ? { pos: { x: 0.2, y: 0.3 } } : {}) }));
    const fixtures: unknown[] = [
      [{ id: 'grp-1', name: 'Forms', cards: ['a', 'b'], place: 'float' }],
      [{ id: 'grp-1', name: '', cards: ['a', 'zzz'], place: 'others', pos: { x: 2, y: -1 } }],
      [{ id: 'grp-1', cards: ['a', 'b'] }, { id: 'grp-2', cards: ['b', 'c', 'd'] }, { id: 'grp-1', cards: ['c', 'd'] }, { id: 'bad', cards: ['c', 'd'] }],
      'nonsense',
    ];
    for (const f of fixtures) expect(client.normalizeGroups(cards, f)).toEqual(server.normalizeGroups(cards, f));
    const run = (lib: typeof server | typeof client) => {
      const st = lib.normalizeGroups(cards, []);
      lib.applyGroupOp(st, { id: 'grp-x', cards: ['d', 'a'] });
      lib.applyGroupOp(st, { id: 'grp-x', cards: ['b'], name: '  Ödev\nformları ' });
      lib.applyGroupOp(st, { id: 'grp-y', cards: ['b', 'c'] });
      lib.leaveGroups(st, ['a']);
      const mid = JSON.parse(JSON.stringify(st));
      lib.dissolveGroups(st, ['grp-y']);
      return { mid, end: lib.normalizeGroups(st.containers, st.groups) };
    };
    expect(run(client)).toEqual(run(server));
  });

  it('the limits are the owner\'s numbers: 12 floating items on the stage, 48 cards in the record, 15 live children', () => {
    expect(server.MAX_FLOAT).toBe(12);
    expect(server.MAX_CONTAINERS).toBe(48);
    expect(server.MAX_LIVE_CHILDREN).toBe(15);
  });

  it('the window reads back exactly what the server would push', () => {
    const view: server.SuperStateView = {
      ...server.emptySuperState(),
      vault: 'acme-app',
      session: 'sess-super',
      enabled: true,
      containers: [
        { id: 'c1', kind: 'chat', ref: 'child-1', shape: 'tall', place: 'float', pos: { x: 0.25, y: 0.5 }, title: 'Login fix' },
        { id: 'c2', kind: 'task', ref: 'login', shape: 'square', place: 'others' },
        { id: 'c3', kind: 'browser', ref: 'child-1', shape: 'square', place: 'float', by: 'auto' },
      ],
      view: { mode: 'half', card: 'c1' },
      children: { 'child-1': { sessionId: 'child-1', brief: 'Fix the login form', adopted: true, startedAt: 1 } },
      queue: [{ id: 'q1', sessionId: 'child-1', kind: 'question', requestId: 'r1', state: 'pending', createdAt: 2 }],
      groups: [{ id: 'grp-1', name: 'Pair', cards: ['c1', 'c2'], place: 'float', pos: { x: 0.5, y: 0 } }],
      notes: { 'child-1': 'handover' },
      away: { since: 5, events: 2 },
      dismissed: [{ kind: 'web', ref: 'http://localhost:5173/', until: 99 }],
    };
    expect(client.readSuperStateView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  });

  it("a side-by-side view the owner set keeps its ownerAt: a narrow window's fold is keyed by it (a read link pressed again reopens a folded sheet)", () => {
    const base = { ...server.emptySuperState(), vault: 'acme-app', session: 's', enabled: true, containers: [{ id: 'c1', kind: 'web', ref: 'x', shape: 'tall', place: 'float' }] };
    const owned = { mode: 'half', card: 'c1', by: 'owner', ownerAt: 1700 };
    expect(client.readSuperStateView({ ...base, view: owned })?.view).toEqual(owned);
    // a patch that does not touch the view keeps the stamp (the fold key must not flicker), a view patch drops it for the server's new one
    const st = { containers: base.containers.map((c) => ({ ...c })), groups: [], view: owned } as never;
    expect(applyLayoutPatch(st, { cards: [{ id: 'c1', place: 'float' }] }).view).toEqual(owned);
    expect(applyLayoutPatch(st, { view: { mode: 'half', card: 'c1' } }).view).toEqual({ mode: 'half', card: 'c1', by: 'owner' });
    // not his own view: no mark and no stamp, as before
    expect(client.readSuperStateView({ ...base, view: { mode: 'half', card: 'c1', ownerAt: 1700 } })?.view).toEqual({ mode: 'half', card: 'c1' });
    // a stamp that is no number is dropped
    expect(client.readSuperStateView({ ...base, view: { ...owned, ownerAt: 'x' } })?.view).toEqual({ mode: 'half', card: 'c1', by: 'owner' });
  });

  it('a malformed push is no state at all, and a bad row is dropped, not half-rendered', () => {
    expect(client.readSuperStateView(null)).toBeNull();
    expect(client.readSuperStateView({ v: 2 })).toBeNull();
    const v = client.readSuperStateView({
      ...server.emptySuperState(), vault: 'acme-app', session: null,
      containers: [{ id: 'c1', kind: 'movie', ref: 'x', shape: 'tall', place: 'float' }, { id: 'c2', kind: 'task', ref: 'x', shape: 'tall', place: 'float', pos: { x: 3, y: 0 } }],
      view: { mode: 'half', card: 'c1' },
      queue: [{ id: 'q', sessionId: 's', kind: 'permission', state: 'weird', createdAt: 1 }],
      notes: { s: 'hello' },
    });
    expect(v?.containers).toEqual([]);
    expect(v?.queue).toEqual([]);
    expect(v?.notes).toEqual({});
  });

  it('the presentation layouts are one list, one limit and one resolver on both sides', () => {
    expect([...client.PRESENT_LAYOUTS]).toEqual([...server.PRESENT_LAYOUTS]);
    expect([...server.PRESENT_LAYOUTS]).toEqual(['spotlight', 'compare', 'grid', 'filmstrip', 'review']);
    expect([client.MAX_FILMSTRIP, server.MAX_FILMSTRIP]).toEqual([server.MAX_CONTAINERS, server.MAX_CONTAINERS]);
    expect(client.LANDSCAPE_ASPECT).toBe(server.LANDSCAPE_ASPECT);
    for (const l of server.PRESENT_LAYOUTS) {
      expect(client.presentRange(l)).toEqual(server.presentRange(l));
      expect(client.layoutRule(l)).toBe(server.layoutRule(l));
    }
    type C = Pick<server.SuperContainer, 'kind' | 'ref' | 'of'>;
    const chat: C = { kind: 'chat', ref: 'kid' };
    const site: C = { kind: 'web', ref: 'http://127.0.0.1:5173/', of: 'kid' };
    const browser: C = { kind: 'browser', ref: 'kid' };
    const task = (r: string): C => ({ kind: 'task', ref: r });
    const agenda: C = { kind: 'agenda', ref: 'agenda' };
    // [asked layout, cards, the layout both sides resolve to]
    const fixtures: [unknown, C[], string][] = [
      [undefined, [task('a')], 'spotlight'],
      [undefined, [site, chat], 'review'],
      [undefined, [site, chat, browser], 'review'],
      [undefined, [chat, agenda], 'compare'],
      [undefined, [site, chat, agenda], 'filmstrip'],
      ['review', [task('a'), task('b')], 'compare'],
      ['grid', [task('a'), task('b')], 'grid'],
      // An old record: no layout, five cards.
      [undefined, ['a', 'b', 'c', 'd', 'e'].map(task), 'filmstrip'],
    ];
    for (const [asked, cards, want] of fixtures) {
      expect(server.resolveLayout(asked, cards), JSON.stringify([asked, cards])).toBe(want);
      expect(client.resolveLayout(asked, cards), JSON.stringify([asked, cards])).toBe(want);
    }
    const containers = [{ id: 'w', ...site }, { id: 'c', ...chat }, { id: 'b', ...browser }] as server.SuperContainer[];
    const raw = { cards: ['w', 'c', 'b'], layout: 'review', layoutBy: 'owner', chat: 'bar' };
    expect(client.resolvePresent(raw, containers)).toEqual(server.resolvePresent(raw, containers));
    const body = { presentLayout: { layout: 'grid', cards: ['w', 'c'] }, chat: { value: 'bar', cards: ['w'] }, exit: { cards: ['w'], closing: ['c'] } };
    expect(client.readOwnerViewFields(body)).toEqual(server.readOwnerViewFields(body));
    const view = { mode: 'present' as const, cards: ['w', 'c'], layout: 'compare' as const };
    expect(client.applyOwnerViewFields(view, client.readOwnerViewFields(body))).toEqual(server.applyOwnerViewFields(view, server.readOwnerViewFields(body)));
  });

  it('the phone\'s agenda digest has the same fields on both sides', () => {
    expect(client.SUPER_DIGEST_FIELDS).toEqual(phoneMirror.SUPER_DIGEST_FIELDS);
  });

  it('plan-r10 Wave 2: superId, the request/reply kinds, [About task] and the caps are one contract on both sides', () => {
    expect(String(client.ABOUT_TASK_RE)).toBe(String(server.ABOUT_TASK_RE));
    expect(client.MEMBER_SUPER_PREFIX).toBe(server.MEMBER_SUPER_PREFIX);
    expect(client.MAX_MEMBER_LIVE_CHILDREN).toBe(server.MAX_MEMBER_LIVE_CHILDREN);
    expect(client.MAX_VAULT_LIVE_CHILDREN).toBe(server.MAX_VAULT_LIVE_CHILDREN);
    expect(server.MAX_MEMBER_LIVE_CHILDREN).toBe(2);
    expect(server.MAX_VAULT_LIVE_CHILDREN).toBe(15);
    expect(server.QUEUE_KINDS).toContain('request');
    expect(server.QUEUE_KINDS).toContain('reply');
    for (const raw of [undefined, '', 'main', 'm:rota', 'm:ua-manager', 'm:..', 'm:a/b', 'm:', 'm:Rota', 'm:a--b', 'm:a-', 'x:rota', 42, null]) {
      expect(client.parseSuperId(raw), String(raw)).toBe(store.parseSuperId(raw));
    }
    // A task header parses the same on both sides, never needs a second line, and a long slug passes.
    const long = `a${'-b'.repeat(50)}`;
    for (const t of [`[About task fix-login]\nwhy`, `[About task ${long}]`, `hi\n\n[About task x]\n\n[Reply to message ref=k3f9q0 from=super]\nquote: "q"\n\nok`, '[About task Bad]']) {
      expect(client.aboutHeads(t)).toEqual(server.aboutHeads(t));
      expect(client.partRefs(t)).toEqual(server.partRefs(t));
    }
    expect(server.aboutHeads(`[About task ${long}]`)).toEqual([{ kind: 'task', id: long, at: 0, end: long.length + 13 }]);
    // A member record's own fields reach the window.
    const view: server.SuperStateView = { ...server.emptySuperState(), vault: 'acme-app', session: 's-m', enabled: true, member: 'rota', mainBatches: ['b-1'] };
    expect(client.readSuperStateView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  });

  it('plan-r10 Wave 3: the summary=1 member entry has the same fields on both sides, `pending` included', () => {
    // The field names of `interface SuperMemberSummary { … }` in a file, sorted.
    const fields = (file: string): string[] => {
      const src = readFileSync(join(ROOT, file), 'utf-8');
      const at = src.indexOf('export interface SuperMemberSummary {');
      expect(at, file).toBeGreaterThan(-1);
      const body = src.slice(at, src.indexOf('\n}', at));
      return [...body.matchAll(/^\s+([a-zA-Z]+)\??:/gm)].map((m) => m[1]).sort();
    };
    const onServer = fields('src/lib/super/types.ts');
    expect(fields('dashboard/src/lib/superTypes.ts')).toEqual(onServer);
    expect(onServer).toEqual(['approval', 'asking', 'enabled', 'global', 'lastAt', 'lastLine', 'lastRun', 'ownerWorking', 'pending', 'session', 'slug', 'superOnly', 'unread']);
    // Type-level: an entry of one side is an entry of the other.
    const entry: server.SuperMemberSummary = { slug: 'rota', global: false, enabled: true, ownerWorking: 0, asking: false, approval: false, unread: 0, superOnly: true, lastAt: 1, pending: 2 };
    const mirrored: client.SuperMemberSummary = entry;
    expect(mirrored.pending).toBe(2);
  });

  it('uye-bildirim W5: a queue item\'s grant offer reaches the window as the server wrote it', () => {
    const offer: server.GrantOffer = { sizes: ['once', 'job'], onceOnlyReason: 'outward', notChecked: 'its imports', rule: 'node scripts/x.mjs' };
    const mirrored: client.GrantOffer = offer;
    const view: server.SuperStateView = {
      ...server.emptySuperState(), vault: 'acme-app', session: 'sess-super', enabled: true,
      queue: [{ id: 'q1', sessionId: 'child-1', kind: 'permission', requestId: 'r1', state: 'escalated', createdAt: 2, offer }],
    };
    expect(client.readSuperStateView(JSON.parse(JSON.stringify(view)))?.queue[0].offer).toEqual(mirrored);
  });

  it('uye-bildirim w5-D: a permission\'s call and a mirrored refusal\'s wait reach the window as the server wrote them', () => {
    const call: NonNullable<server.SuperQueueItem['call']> = { tool: 'Bash', input: 'node scripts/x.mjs', whole: true };
    const mirroredCall: NonNullable<client.SuperQueueItem['call']> = call;
    const wait: NonNullable<server.SuperQueueItem['wait']> = {
      kind: 'refusal', id: 'rf-0123456789abcdef', key: 'Bash',
      refusal: { tool: 'Bash', input: 'node scripts/x.mjs', whole: true, source: 'classifier', reason: 'blocked' },
    };
    const view: server.SuperStateView = {
      ...server.emptySuperState(), vault: 'acme-app', session: 'sess-super', enabled: true,
      queue: [
        { id: 'q1', sessionId: 'sess-super', kind: 'member', member: 'rota', answers: 'q-9', of: 'permission', state: 'escalated', createdAt: 2, call },
        { id: 'q2', sessionId: 'sess-super', kind: 'member', member: 'rota', answers: 'q-8', of: 'owner', state: 'escalated', createdAt: 3, wait, offer: { sizes: ['once'] }, allowed: 'once' },
      ],
    };
    const allowedSize: client.SuperQueueItem['allowed'] = view.queue[1].allowed;
    expect(store.sanitizeSuperState(JSON.parse(JSON.stringify(view))).queue[1].allowed).toBe('once');
    expect(client.readSuperStateView(JSON.parse(JSON.stringify(view)))?.queue[1].allowed).toBe(allowedSize);
    // What the server's sanitizer keeps is exactly what the window reads back.
    const stored = store.sanitizeSuperState(JSON.parse(JSON.stringify(view)));
    expect(stored.queue[0].call).toEqual(call);
    expect(stored.queue[1].wait).toEqual(wait);
    const read = client.readSuperStateView(JSON.parse(JSON.stringify(view)));
    expect(read?.queue[0].call).toEqual(mirroredCall);
    expect(read?.queue[1].wait).toEqual(wait);
    expect(read?.queue[1].offer).toEqual({ sizes: ['once'] });
  });

  it('uye-bildirim w5-D: the phone digest reader keeps wait, routine, own and title only where they belong, checked and capped', () => {
    const row = (over: Record<string, unknown>) => ({ id: 'q1', kind: 'owner', state: 'escalated', createdAt: 1, sessionId: 's', text: '', ...over });
    const d = client.readSuperDigest({
      key: 'k', pad: [], ownerBatches: [], names: {},
      waiting: [
        row({ id: 'w1', kind: 'owner', wait: 'refusal', own: true }),
        row({ id: 'w2', kind: 'member', member: 'rota', of: 'owner', wait: 'stalled', title: '  Rota\n\u0007Planner  ' }),
        row({ id: 'w3', kind: 'member', member: 'rota', of: 'permission', wait: 'refusal', title: 'R'.repeat(120) }),
        row({ id: 'w4', kind: 'owner', wait: 'teleport' }),
        row({ id: 'w5', kind: 'routine', routine: 'daily-report', title: 'Daily report' }),
        row({ id: 'w6', kind: 'routine', routine: '../x', title: 42 }),
        row({ id: 'w7', kind: 'question', routine: 'daily-report', title: 'Not a title here', own: true, wait: 'run' }),
        row({ id: 'w8', kind: 'done', own: true }),
        row({ id: 'w9', kind: 'permission', own: 'yes' }),
      ],
    });
    const by = (id: string) => d?.waiting.find((q) => q.id === id);
    expect(by('w1')).toMatchObject({ wait: 'refusal', own: true });
    expect(by('w2')).toMatchObject({ wait: 'stalled', title: 'Rota Planner' });
    // A mirror of a permission carries no wait; a title is cut to its cap.
    expect(by('w3')?.wait).toBeUndefined();
    expect(by('w3')?.title).toBe('R'.repeat(client.DIGEST_MAX_TITLE));
    expect(client.DIGEST_MAX_TITLE).toBe(80);
    expect(by('w4')?.wait).toBeUndefined();
    expect(by('w5')).toMatchObject({ routine: 'daily-report', title: 'Daily report' });
    expect(by('w6')?.routine).toBeUndefined();
    expect(by('w6')?.title).toBeUndefined();
    // A question cannot be dressed as a routine, a titled row or a refusal; it may be an own item.
    expect(by('w7')).toEqual({ id: 'w7', kind: 'question', state: 'escalated', createdAt: 1, sessionId: 's', text: '', own: true });
    expect(by('w8')?.own).toBeUndefined();
    expect(by('w9')?.own).toBeUndefined();
  });

  it('both files carry the MIRRORED comment that sends the next reader to the other one', () => {
    expect(readFileSync(join(ROOT, 'src/lib/super/types.ts'), 'utf-8')).toContain('dashboard/src/lib/superTypes.ts');
    expect(readFileSync(join(ROOT, 'dashboard/src/lib/superTypes.ts'), 'utf-8')).toContain('src/lib/super/types.ts');
  });
});
