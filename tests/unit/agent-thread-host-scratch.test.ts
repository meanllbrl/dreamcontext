/**
 * A thread host with ITS OWN scratch bucket — what a whiteboard's agent card gets.
 *
 * The card lives on a board, not on the AI Team page, so its staged chips and its unsent draft
 * cannot ride the page's per-slug bucket: leaving the Agents page would empty a field on a
 * board, and two cards for the same agent would share one draft. `useAgentThreadHost(…, {
 * scratchId })` gives the card a bucket keyed by an id it owns, kept off the page's revoke list
 * and released only through `dropThreadBucket(id)`.
 *
 * The hook is driven through `renderToStaticMarkup`, the same way the lab tests mount
 * dashboard components under root vitest's plain Node: every hook it calls runs on the server
 * renderer, and the host it returns is a stable object the test can then call directly.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import {
  __resetScratchForTests, addAttachments, composeOutgoing, dropSentAttachments, foldAttachments, readScratch, nextAttachmentId,
  type Attachment,
} from '../../dashboard/src/components/sleepy/chat/composerScratch.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { useAgentThreadHost, dropThreadScratch, dropThreadBucket } = await import(
  '../../dashboard/src/components/agents/agentsChannelHost.js'
);
type Composer = ReturnType<typeof useAgentThreadHost>;

const TARGET = { slug: 'board-helper', title: 'Board helper', runId: 'run-1' };
const CARD = 'wb-agent:q3-plan:card-1';
const OTHER_CARD = 'wb-agent:q3-plan:card-2';

/** Mount the hook once and hand back what it returned. */
function mount(opts?: { scratchId?: string }, send: (text: string) => void = () => {}): Composer {
  let out: Composer | null = null;
  function Probe() {
    out = useAgentThreadHost(TARGET, send, [], opts);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (!out) throw new Error('the hook did not run');
  return out;
}

function chip(path: string): Attachment {
  return { id: nextAttachmentId(), kind: 'ref', name: 'Note · Q3 plan', path };
}

beforeEach(() => {
  dropThreadScratch();
  dropThreadBucket(CARD);
  dropThreadBucket(OTHER_CARD);
  __resetScratchForTests();
});

describe('a host given its own scratchId', () => {
  it('uses that id as the scratch bucket', () => {
    expect(mount({ scratchId: CARD }).host.scratchId).toBe(CARD);
  });

  it('without one, the page bucket is per run: a reply goes to its own run\'s session', () => {
    expect(mount().host.scratchId).toBe(`agents-thread-${TARGET.slug}::${TARGET.runId}`);
  });

  it('keys the draft by that id: a remount on the same card gets it back, another card does not', () => {
    mount({ scratchId: CARD }).host.syncDraft('what moved this week?');
    expect(mount({ scratchId: CARD }).host.getModel().draft).toBe('what moved this week?');
    expect(mount({ scratchId: OTHER_CARD }).host.getModel().draft).toBe('');
    // …and the same agent on the AI Team page has its own field, untouched by the card's.
    expect(mount().host.getModel().draft).toBe('');
  });

  it('a page draft for the same agent does not leak onto the card', () => {
    mount().host.syncDraft('from the AI Team');
    expect(mount({ scratchId: CARD }).host.getModel().draft).toBe('');
  });

  it('is not on the AI Team page\'s revoke list: leaving that page keeps the card\'s chips and draft', () => {
    const card = mount({ scratchId: CARD });
    card.host.syncDraft('half a question');
    addAttachments(CARD, [chip('dcref:wb/q3-plan/note-1')]);
    const page = mount();
    addAttachments(page.host.scratchId, [chip('dcref:wb/q3-plan/note-2')]);

    dropThreadScratch();

    expect(readScratch(page.host.scratchId).attachments).toHaveLength(0);
    expect(readScratch(CARD).attachments).toHaveLength(1);
    expect(mount({ scratchId: CARD }).host.getModel().draft).toBe('half a question');
  });

  it('dropThreadBucket(id) releases that bucket\'s chips and draft, and only that bucket', () => {
    mount({ scratchId: CARD }).host.syncDraft('one');
    mount({ scratchId: OTHER_CARD }).host.syncDraft('two');
    addAttachments(CARD, [chip('dcref:wb/q3-plan/a')]);
    addAttachments(OTHER_CARD, [chip('dcref:wb/q3-plan/b')]);

    dropThreadBucket(CARD);

    expect(readScratch(CARD).attachments).toHaveLength(0);
    expect(mount({ scratchId: CARD }).host.getModel().draft).toBe('');
    expect(readScratch(OTHER_CARD).attachments).toHaveLength(1);
    expect(mount({ scratchId: OTHER_CARD }).host.getModel().draft).toBe('two');
    // Idempotent.
    expect(() => dropThreadBucket(CARD)).not.toThrow();
  });

  it('a delivered send clears that bucket\'s draft; a refused one keeps it', () => {
    const sent: string[] = [];
    const card = mount({ scratchId: CARD }, (t) => sent.push(t));
    card.host.syncDraft('   ');
    expect(card.host.send('   ')).toBe(false);
    expect(sent).toEqual([]);

    card.host.syncDraft('summarise the board');
    expect(card.host.send('summarise the board')).toBeUndefined();
    expect(sent).toEqual(['summarise the board']);
    // The field empties itself after its own send (Composer's `sent`); a send never does it for it,
    // or a voice note's send would empty the draft he is writing.
    expect(card.host.getModel().draft).toBe('summarise the board');
    card.host.syncDraft('');
    expect(mount({ scratchId: CARD }).host.getModel().draft).toBe('');
  });
});

describe('a ref chip', () => {
  it('is sendable as staged and leaves with the send it went out in', () => {
    addAttachments(CARD, [chip('dcref:wb/q3-plan/note-1')]);
    expect(readScratch(CARD).attachments[0]).toMatchObject({ kind: 'ref', path: 'dcref:wb/q3-plan/note-1' });
    dropSentAttachments(CARD);
    expect(readScratch(CARD).attachments).toHaveLength(0);
  });

  it('goes out as its raw token, never shell-quoted, and draws its own glyph', () => {
    // A source scan: the Composer is a React module with CSS imports behind it. The token is
    // what the server's `expandBoardRefs` matches, so quoting it would hide it from the server.
    const src = readFileSync(
      join(import.meta.dirname, '../../dashboard/src/components/sleepy/chat/Composer.tsx'), 'utf8',
    );
    // The fold lives in composerScratch (`foldAttachments`, 2026-10-22, called by
    // `composeOutgoing` since 2026-10-23); the Composer hands it its own quoting. A ref goes out
    // as written, a file path quoted.
    expect(src).toMatch(/composeOutgoing\(text, scratch, liveQuote, quotePath, \{ superView \}\)/);
    expect(composeOutgoing('see', [chip('dcref:wb/q3-plan/note-1')], null, (p) => `'${p}'`).message).toBe('see dcref:wb/q3-plan/note-1');
    expect(foldAttachments('see', [chip('dcref:wb/q3-plan/note-1'), { id: 'f', kind: 'file', name: 'f', path: '/a b' }], (p) => `'${p}'`))
      .toBe("see dcref:wb/q3-plan/note-1 '/a b'");
    // Its chip is IN the text (owner 2026-10-30), its icon drawn by the mirror (ComposerRefLayer).
    const layer = readFileSync(
      join(import.meta.dirname, '../../dashboard/src/components/sleepy/chat/ComposerRefLayer.tsx'), 'utf8',
    );
    expect(layer).toMatch(/att\.kind === 'ref' \? '📌'/);
  });
});
