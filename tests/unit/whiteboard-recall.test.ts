import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bm25Search, buildCorpus, CORPUS_TYPES, docKey } from '../../src/lib/recall.js';
import {
  createWhiteboard, identityKey, mutateWhiteboard, nextIndices, patchWhiteboardMeta, readWhiteboard, renameWhiteboard,
  setWhiteboardGroup, trashWhiteboard,
} from '../../src/lib/whiteboards/store.js';
import { mergeElements } from '../../src/lib/whiteboards/merge.js';
import { guestFilter } from '../../src/lib/whiteboards/guest-edit.js';
import {
  listGuestRecords, openGuestRound, recordGuestWrite, undoGuestRound, writeGuestRecord, type GuestRecord,
} from '../../src/lib/whiteboards/guest-journal.js';
import { undoQuickEdit } from '../../src/lib/whiteboards/quick-edit.js';
import { guestMarksFor } from '../../src/server/shares/guest-writes.js';
import { excalidraw, loadExcalidraw, unloadExcalidraw } from '../helpers/excalidraw-real.js';
import { makeWidgetElement, type WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';
import {
  htmlVisibleText, whiteboardRecallText, MAX_HTML_TEXT, GUEST_TEXT_KEY, GUEST_MARK_RE, readGuestMarks,
} from '../../src/lib/whiteboards/recall-text.js';

beforeAll(loadExcalidraw, 180_000);
afterAll(unloadExcalidraw);

/** Scratch context root per test (injectable-root isolation): the real brain is never read. */
let root: string;

beforeEach(() => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-recall-')));
  root = join(project, '_dream_context');
  mkdirSync(root);
});
afterEach(() => {
  rmSync(join(root, '..'), { recursive: true, force: true });
});

function text(id: string, originalText: string, extra: Record<string, unknown> = {}): WhiteboardElement {
  return { id, type: 'text', version: 1, originalText, text: originalText, x: 1234, y: 5678, ...extra };
}

async function addAll(slug: string, make: (idx: string[]) => WhiteboardElement[]): Promise<void> {
  await mutateWhiteboard(root, slug, (b) => {
    b.elements.push(...make(nextIndices(b.elements, 12)));
  });
}

describe('whiteboardRecallText', () => {
  it('reads text elements and every widget payload, never the scene', () => {
    const els: WhiteboardElement[] = [
      text('t1', 'Quarterly kraken roadmap'),
      makeWidgetElement('note', { title: 'Note title', markdown: 'pelican **migration** plan' }, { x: 0, y: 0 }, 'a1'),
      makeWidgetElement('todo', { title: 'Todos', items: [{ id: 'i1', text: 'ship walrus export', done: false }] }, { x: 0, y: 0 }, 'a2'),
      makeWidgetElement('wiki', {
        title: 'Handbook',
        sections: [{ id: 's1', title: 'Onboarding narwhal', pages: [{ ref: 'docs/guide.md', label: 'Setup guide' }, { ref: 'recall-engine-v2' }] }],
      }, { x: 0, y: 0 }, 'a3'),
      makeWidgetElement('html', { title: 'Report', html: '<style>.x{color:red}</style><h1>Otter &amp; badger</h1><script>evilToken()</script>' }, { x: 0, y: 0 }, 'a4'),
      makeWidgetElement('task', { ref: 'fix-login-bug', title: 'Login bug' }, { x: 0, y: 0 }, 'a5'),
      makeWidgetElement('knowledge', { ref: 'docs/spec.pdf' }, { x: 0, y: 0 }, 'a6'),
      { id: 'f1', type: 'frame', version: 1, name: 'Sprint lane' },
    ];
    const { body, refs } = whiteboardRecallText(els);
    for (const w of ['kraken', 'pelican', 'walrus', 'narwhal', 'Setup guide', 'recall-engine-v2', 'Otter & badger', 'Login bug', 'fix-login-bug', 'Sprint lane']) {
      expect(body).toContain(w);
    }
    expect(body).not.toMatch(/evilToken|color:red|1234|5678|customData|<h1>/);
    // Slug refs become links; a page card's file path does not.
    expect(refs.sort()).toEqual(['fix-login-bug', 'recall-engine-v2']);
  });

  it('skips deleted elements (tombstones are kept forever)', () => {
    const gone = makeWidgetElement('note', { markdown: 'erased secret plan' }, { x: 0, y: 0 }, 'a1');
    gone.isDeleted = true;
    const { body } = whiteboardRecallText([gone, text('t1', 'kept', { isDeleted: true }), text('t2', 'visible')]);
    expect(body).toBe('visible');
  });

  it('caps an HTML block so an embedded report cannot drown the board', () => {
    const big = makeWidgetElement('html', { html: `<p>${'word '.repeat(2000)}</p>` }, { x: 0, y: 0 }, 'a1');
    expect(whiteboardRecallText([big]).body.length).toBeLessThanOrEqual(MAX_HTML_TEXT);
  });

  it('decodes entities and folds whitespace', () => {
    expect(htmlVisibleText('<p>a&nbsp;&lt;b&gt;\n\n  &#231;&#x131;</p>')).toBe('a <b> çı');
  });
});

describe('buildCorpus — whiteboard channel', () => {
  it('is a corpus type and indexes a board by its card contents', async () => {
    expect(CORPUS_TYPES).toContain('whiteboard');
    const { slug } = createWhiteboard(root, 'Growth wall', 'where the funnel lives');
    await addAll(slug, (idx) => [
      makeWidgetElement('note', { markdown: 'zebrafish onboarding experiment' }, { x: 0, y: 0 }, idx[0]),
      makeWidgetElement('todo', { items: [{ id: 'i1', text: 'audit platypus paywall', done: false }] }, { x: 0, y: 0 }, idx[1]),
    ]);

    const corpus = buildCorpus(root, { types: ['whiteboard'] });
    expect(corpus.map(docKey)).toEqual([`whiteboard/${slug}`]);
    const [doc] = corpus;
    expect(doc.title).toBe('Growth wall');
    expect(doc.description).toBe('where the funnel lives');
    expect(doc.tags).not.toContain('excalidraw');
    expect(doc.capture).toBeFalsy();
    expect(doc.relPath).toBe(`whiteboards/${slug}/${slug}.excalidraw.md`);

    const hits = bm25Search('platypus paywall', buildCorpus(root));
    expect(hits[0]?.doc.type).toBe('whiteboard');
  });

  it('is not loaded when the type filter leaves it out', () => {
    createWhiteboard(root, 'Board');
    expect(buildCorpus(root, { types: ['knowledge'] })).toEqual([]);
  });

  it('never indexes the trash or a symlinked board folder', async () => {
    const { slug } = createWhiteboard(root, 'Doomed');
    await trashWhiteboard(root, slug);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'dc-wb-recall-out-')));
    try {
      mkdirSync(join(outside, 'evil'));
      writeFileSync(join(outside, 'evil', 'evil.excalidraw.md'), '---\nname: evil\n---\n## Text Elements\nleaked ^abcd1234\n');
      symlinkSync(join(outside, 'evil'), join(root, 'whiteboards', 'evil'));
      expect(buildCorpus(root, { types: ['whiteboard'] })).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('falls back to the Text Elements of a board it cannot parse (Obsidian compressed-json)', () => {
    mkdirSync(join(root, 'whiteboards', 'obs'), { recursive: true });
    writeFileSync(
      join(root, 'whiteboards', 'obs', 'obs.excalidraw.md'),
      '---\nname: Obsidian board\ntags: [excalidraw]\n---\n## Text Elements\nmanatee label ^abcd1234\n\n%%\n## Drawing\n```compressed-json\nN4Ig\n```\n%%\n',
    );
    const [doc] = buildCorpus(root, { types: ['whiteboard'] });
    expect(doc.slug).toBe('obs');
    expect(doc.body).toContain('manatee label');
    expect(doc.body).not.toContain('N4Ig');
  });
});

// ─── G10: guest text carries its mark inside the board file ─────────────────────────────

const SHARE_A = 'AAAAAAAAAAAA';
const SHARE_B = 'BBBBBBBBBBBB';

function plain(id: string, t: string, index: string, extra: Record<string, unknown> = {}): WhiteboardElement {
  return { id, type: 'text', version: 1, versionNonce: 10, index, isDeleted: false, x: 0, y: 0, width: 50, height: 20, text: t, originalText: t, ...extra };
}

function boardDoc(slug: string) {
  return buildCorpus(root, { types: ['whiteboard'] }).find((d) => d.slug === slug)!;
}

function marksOf(slug: string): string[] {
  return (readWhiteboard(root, slug).board.frontmatter[GUEST_TEXT_KEY] as string[] | undefined) ?? [];
}

function diskEl(slug: string, id: string): WhiteboardElement {
  return readWhiteboard(root, slug).board.elements.find((e) => e.id === id)!;
}

/** One guest write, exactly as `handleGuestBoardPut` runs it under the lock. */
async function guestWrite(slug: string, share: string, copies: WhiteboardElement[], now = Date.now()): Promise<void> {
  let record: GuestRecord | null = null;
  await mutateWhiteboard(root, slug, (board) => {
    const disk = board.elements;
    const outcome = guestFilter(disk, copies, {});
    if (outcome.accepted.length === 0) return;
    const diskBefore = new Map(disk.map((e) => [e.id, e]));
    board.elements = mergeElements(disk, outcome.accepted).elements;
    const round = openGuestRound(root, slug, share, now);
    const marks = readGuestMarks(board.frontmatter[GUEST_TEXT_KEY]);
    const add = guestMarksFor(outcome.accepted, diskBefore, round, marks);
    if (add.length) board.frontmatter = { ...board.frontmatter, [GUEST_TEXT_KEY]: [...new Set([...marks, ...add])].sort() };
    record = recordGuestWrite(round, diskBefore, outcome.accepted, 'Ayşe', now);
  }, { beforeRename: () => { if (record) writeGuestRecord(root, slug, record, now); } });
}

/** "Undo all" of a round, exactly as the guest-undo route runs it. */
async function undoRound(slug: string, share: string, round: number, now = Date.now()): Promise<string[]> {
  let skipped: string[] = [];
  let rec: GuestRecord | null = null;
  await mutateWhiteboard(root, slug, (board) => {
    rec = listGuestRecords(root, slug).find((r) => r.share === share && r.round === round) ?? null;
    if (!rec) throw new Error('no round');
    skipped = undoGuestRound(board, rec, now).skipped;
  }, { beforeRename: () => { writeGuestRecord(root, slug, { ...rec!, undoneAt: new Date(now).toISOString() }, now); } });
  return skipped;
}

/** A non-guest save of one element (the owner's canvas PUT: merge of a higher version). */
async function ownerSave(slug: string, el: WhiteboardElement): Promise<void> {
  await mutateWhiteboard(root, slug, (b) => { b.elements = mergeElements(b.elements, [el]).elements; });
}

function bump(el: WhiteboardElement, patch: Record<string, unknown> = {}): WhiteboardElement {
  return { ...structuredClone(el), ...patch, version: Number(el.version) + 1, versionNonce: (Number(el.versionNonce) + 7) % 1000 };
}

async function seed(): Promise<string> {
  const { slug } = createWhiteboard(root, 'Shared wall');
  await mutateWhiteboard(root, slug, (b) => {
    const idx = nextIndices(b.elements, 3);
    b.elements.push(plain('own1', 'owner aardvark plan', idx[0]));
    b.elements.push({ id: 'fr1', type: 'frame', version: 1, versionNonce: 3, index: idx[1], isDeleted: false, x: 0, y: 0, width: 300, height: 300, name: 'owner frame lane' });
  });
  return slug;
}

describe('G10 guest text never reaches recall as trusted memory', () => {
  it('a guest text and a guest-renamed frame are out; the owner text beside them is in', async () => {
    const slug = await seed();
    await guestWrite(slug, SHARE_A, [
      plain('g1', 'guest wombat injection', 'a5'),
      bump(diskEl(slug, 'fr1'), { name: 'guest quokka frame' }),
    ]);
    const body = boardDoc(slug).body;
    expect(body).toContain('aardvark');
    expect(body).not.toMatch(/wombat|quokka/);
    expect(marksOf(slug)).toHaveLength(2);
    for (const m of marksOf(slug)) expect(m).toMatch(GUEST_MARK_RE);
  });

  it('a moved or version-bumped guest text stays out (by guest, owner or agent); an owner text edit lets it in', async () => {
    const slug = await seed();
    await guestWrite(slug, SHARE_A, [plain('g1', 'guest wombat injection', 'a5')]);
    await ownerSave(slug, bump(diskEl(slug, 'g1'), { x: 400 }));
    await guestWrite(slug, SHARE_A, [bump(diskEl(slug, 'g1'), { y: 90 })]);
    expect(boardDoc(slug).body).not.toContain('wombat');
    await ownerSave(slug, bump(diskEl(slug, 'g1'), { text: 'owner rewrote wombat', originalText: 'owner rewrote wombat' }));
    expect(boardDoc(slug).body).toContain('owner rewrote wombat');
  });

  it('a guest moving the owner text marks nothing and the owner text stays in', async () => {
    const slug = await seed();
    await guestWrite(slug, SHARE_A, [bump(diskEl(slug, 'own1'), { x: 999 })]);
    expect(marksOf(slug)).toEqual([]);
    expect(boardDoc(slug).body).toContain('aardvark');
  });

  it('a guest typing the owner text back (unmarked before copy of this round) does not push it out', async () => {
    const slug = await seed();
    await guestWrite(slug, SHARE_A, [bump(diskEl(slug, 'own1'), { text: 'temp', originalText: 'temp' })]);
    await guestWrite(slug, SHARE_A, [bump(diskEl(slug, 'own1'), { text: 'owner aardvark plan', originalText: 'owner aardvark plan' })]);
    expect(boardDoc(slug).body).toContain('aardvark');
  });

  it('A writes T1, B changes it to T2, B round undone: T1 is back and still out, also on a copy without .locks/', async () => {
    const slug = await seed();
    await guestWrite(slug, SHARE_A, [plain('g1', 'tapir first text', 'a5')]);
    await guestWrite(slug, SHARE_B, [bump(diskEl(slug, 'g1'), { text: 'tapir second text', originalText: 'tapir second text' })]);
    expect(await undoRound(slug, SHARE_B, 1)).toEqual([]);
    expect(diskEl(slug, 'g1').originalText).toBe('tapir first text');
    expect(boardDoc(slug).body).not.toContain('tapir');
    // A copy of the board file alone (no .locks/) behaves the same.
    rmSync(join(root, 'whiteboards', '.locks'), { recursive: true, force: true });
    expect(boardDoc(slug).body).not.toContain('tapir');
  });

  it('A writes T1, B deletes it, B undone: T1 back and out', async () => {
    const slug = await seed();
    await guestWrite(slug, SHARE_A, [plain('g1', 'tapir first text', 'a5')]);
    await guestWrite(slug, SHARE_B, [bump(diskEl(slug, 'g1'), { isDeleted: true })]);
    await undoRound(slug, SHARE_B, 1);
    expect(diskEl(slug, 'g1').isDeleted).toBe(false);
    expect(boardDoc(slug).body).not.toContain('tapir');
  });

  it('guest T1, quick edit to T_ai, a later guest write elsewhere, quick-edit undo: T1 back and still out', async () => {
    const slug = await seed();
    await guestWrite(slug, SHARE_A, [plain('g1', 'tapir guest text', 'a5')]);
    const t1 = diskEl(slug, 'g1');
    const tAi = bump(t1, { text: 'agent capybara text', originalText: 'agent capybara text' });
    await ownerSave(slug, tAi);
    expect(boardDoc(slug).body).toContain('capybara');
    await guestWrite(slug, SHARE_A, [plain('g2', 'other guest note', 'a6')]);
    await mutateWhiteboard(root, slug, (b) => {
      const out = undoQuickEdit(b, { added: [], changed: ['g1'], before: { g1: t1 }, after: { g1: identityKey(tAi) } });
      expect(out.skipped).toEqual([]);
    });
    expect(diskEl(slug, 'g1').originalText).toBe('tapir guest text');
    expect(boardDoc(slug).body).not.toMatch(/tapir|capybara/);
  });

  it('Undo of a guest change on the owner text puts that text back recallable', async () => {
    const slug = await seed();
    await guestWrite(slug, SHARE_A, [bump(diskEl(slug, 'own1'), { text: 'guest defaced', originalText: 'guest defaced' })]);
    expect(boardDoc(slug).body).not.toMatch(/aardvark|defaced/);
    await undoRound(slug, SHARE_A, 1);
    expect(boardDoc(slug).body).toContain('aardvark');
  });

  it('no guest write, Undo, owner save, rename, meta patch or group change ever shrinks guest-text', async () => {
    const slug = await seed();
    const seen: string[][] = [];
    const check = () => {
      const now = marksOf(slug);
      const prev = seen[seen.length - 1] ?? [];
      for (const m of prev) expect(now).toContain(m);
      seen.push(now);
    };
    await guestWrite(slug, SHARE_A, [plain('g1', 'one', 'a5')]); check();
    await guestWrite(slug, SHARE_A, [bump(diskEl(slug, 'g1'), { text: 'two', originalText: 'two' }), plain('g2', 'three', 'a6')]); check();
    await ownerSave(slug, bump(diskEl(slug, 'g2'), { text: 'owner four', originalText: 'owner four' })); check();
    await undoRound(slug, SHARE_A, 1); check();
    await guestWrite(slug, SHARE_A, [plain('g3', 'five', 'a7')]); check();
    await renameWhiteboard(root, slug, 'Renamed wall'); check();
    await patchWhiteboardMeta(root, slug, { name: 'Again renamed', group: 'Team', by: 'owner' }); check();
    await setWhiteboardGroup(root, slug, null, { by: 'owner' }); check();
    await ownerSave(slug, bump(diskEl(slug, 'g3'), { isDeleted: true })); check();
    expect(seen[seen.length - 1].length).toBeGreaterThanOrEqual(4);
  });

  it('a guest text kept through the owner\'s real canvas save (restoreElements, bound text re-wrapped) keeps its hash', async () => {
    const slug = await seed();
    await mutateWhiteboard(root, slug, (b) => {
      b.elements.push({ id: 'box1', type: 'rectangle', version: 1, versionNonce: 4, index: 'a8', isDeleted: false, x: 0, y: 0, width: 80, height: 40, boundElements: [] });
    });
    const guestText = plain('g1', 'a long guest sentence about the okapi that wraps', 'a9', { containerId: null });
    await guestWrite(slug, SHARE_A, [guestText]);
    const { restoreElements } = excalidraw();
    const disk = readWhiteboard(root, slug).board.elements;
    // The owner's canvas restores the scene, then saves the text bumped (as a drag would).
    const restored = restoreElements(disk, null) as unknown as WhiteboardElement[];
    const t = restored.find((e) => e.id === 'g1')!;
    await ownerSave(slug, bump(t, { x: 12 }));
    expect(boardDoc(slug).body).not.toContain('okapi');
  });

  it('an unparsable board that carries guest-text indexes no body', () => {
    mkdirSync(join(root, 'whiteboards', 'obs'), { recursive: true });
    writeFileSync(
      join(root, 'whiteboards', 'obs', 'obs.excalidraw.md'),
      '---\nname: Obsidian board\nguest-text:\n  - "g1:0123456789abcdef"\n---\n## Text Elements\nmanatee label ^abcd1234\n\n%%\n## Drawing\n```compressed-json\nN4Ig\n```\n%%\n',
    );
    const [doc] = buildCorpus(root, { types: ['whiteboard'] });
    expect(doc.title).toBe('Obsidian board');
    expect(doc.body).not.toContain('manatee');
  });

  it('whiteboardRecallText without marks is byte-identical to the plain call', () => {
    const els = [plain('a', 'x', 'a0'), makeWidgetElement('note', { title: 'T', markdown: 'm', tag: 'grp' }, { x: 0, y: 0 }, 'a1'), plain('b', 'y', 'a2')];
    expect(whiteboardRecallText(els, new Set())).toEqual(whiteboardRecallText(els));
    expect(whiteboardRecallText(els, new Set(['zz:0123456789abcdef']))).toEqual(whiteboardRecallText(els));
  });
});
