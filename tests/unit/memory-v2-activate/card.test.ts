/**
 * Plan hafiza-v2-ayar D14 and criterion 6/7: the Memory version card in every state of the
 * owner-approved drawing (V1 with Move to V2, the one-way confirmation, Moving…, V2 done with Open
 * chat, a running sleep, a failed backup with Try again, busy, failed), and the team bar shown only
 * when the mark needs a newer app. Rendered to static markup with the app's English strings; the
 * wiring (mount points, the claim before the app chat) pinned in source.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}), ownerPost: async () => ({}) }),
  useVaultId: () => ({ vault: 'v', instanceId: 'i', bus: new EventTarget() }),
  useVault: () => ({ vault: 'v', instanceId: 'i', isActive: true, bus: new EventTarget() }),
  emitInstance: () => undefined,
}));

const { I18nProvider } = await import('../../../dashboard/src/context/I18nContext.js');
const { MemoryVersionCardView, memoryCardFace, memoryCardShown, shortMoveDate } = await import('../../../dashboard/src/components/settings/MemoryVersionCard.js');
const { RequiresUpdateBar, requiresUpdateShown } = await import('../../../dashboard/src/components/layout/RequiresUpdateBanner.js');
type Payload = import('../../../dashboard/src/hooks/useMemoryVersion.js').MemoryVersionPayload;
type Face = import('../../../dashboard/src/components/settings/MemoryVersionCard.js').MemoryCardFace;

const noop = (): void => undefined;
const html = (face: Face, confirmOpen = false): string => renderToStaticMarkup(createElement(I18nProvider, null,
  createElement(MemoryVersionCardView, { face, confirmOpen, onMove: noop, onRetry: noop, onConfirm: noop, onCancel: noop, onOpenChat: noop })));
/** The buttons a face draws: test id and whether it can be pressed. */
const buttons = (h: string): Array<{ id: string; enabled: boolean }> =>
  [...h.matchAll(/<button([^>]*)>/g)].map((m) => ({ id: /data-testid="([^"]+)"/.exec(m[1]!)?.[1] ?? '', enabled: !/\sdisabled(=|\s|$)/.test(m[1]!) }));
const text = (h: string): string => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();

const base: Payload = { version: 1, phase: 'v1', ownVersion: '0.50.6', requiresNewer: false };
const v2: Payload = {
  ...base, version: 2, phase: 'done', since: '2026-12-17T10:00:00.000Z', by: 'mehmet', byName: 'Mehmet', requires: '0.50.6', session: 'app',
  report: { press: 'p1', at: '2026-12-17T10:00:00.000Z', by: 'mehmet', tagged: 3, leftForSleep: 0, backupDir: '/b', backupBytes: 1, recordsBefore: 0 },
};

describe('the card face (pure)', () => {
  it('follows the server and the press', () => {
    expect(memoryCardFace(undefined, null, false)).toEqual({ kind: 'loading' });
    expect(memoryCardFace(base, null, false)).toEqual({ kind: 'v1', notice: null });
    expect(memoryCardFace(base, null, true)).toEqual({ kind: 'moving' });
    expect(memoryCardFace({ ...base, phase: 'moving' }, null, false)).toEqual({ kind: 'moving' });
    expect(memoryCardFace(base, 'sleeping', false)).toEqual({ kind: 'v1', notice: 'sleeping' });
    expect(memoryCardFace({ ...base, phase: 'failed', error: { code: 'backup_failed', message: 'x' } }, null, false)).toEqual({ kind: 'v1', notice: 'backup_failed', message: 'x' });
    expect(memoryCardFace({ ...base, phase: 'failed', error: { code: 'weird', message: 'x' } }, null, false)).toEqual({ kind: 'v1', notice: 'failed', message: 'x' });
    expect(memoryCardFace(v2, null, false)).toMatchObject({ kind: 'v2', by: 'Mehmet', chat: true, canOpen: true });
    expect(memoryCardFace({ ...v2, session: undefined }, null, false)).toMatchObject({ kind: 'v2', chat: false, canOpen: false });
  });

  it('dates read as the drawing: "17 Dec"', () => {
    expect(shortMoveDate('2026-12-17T10:00:00.000Z')).toBe('17 Dec');
    expect(shortMoveDate(undefined)).toBe('');
  });
});

describe('the card states (drawing-settings.html)', () => {
  it('V1: title, V1 badge, the body, one way, Move to V2', () => {
    const t = text(html({ kind: 'v1', notice: null }));
    expect(t).toContain('Memory version');
    expect(t).toContain('V1');
    expect(t).toContain('V2 keeps notes as records, loads a smaller core that always fits, and sleeps on its own in the background.');
    expect(t).toContain('One way: once moved, this project stays on V2.');
    expect(t).toContain('Move to V2');
  });

  it('the confirmation: four lines, the warning, Cancel and Move to V2', () => {
    const h = html({ kind: 'v1', notice: null }, true);
    const t = text(h);
    expect(h).toContain('role="alertdialog"');
    expect(t).toContain("Move this project's memory to V2?");
    expect(t).toContain('A backup of the memory is saved on this Mac first.');
    expect(t).toContain('Notes and rules move over; nothing is deleted.');
    expect(t).toContain('A chat opens by itself to finish the move and tell you what changed.');
    expect(t).toContain('Teammates need dreamcontext 0.50.6 or newer. Until they update, they keep working and are told to update.');
    expect(t).toContain("This can't be turned off.");
    expect(t).toContain('Cancel');
    expect((h.match(/<li>/g) ?? []).length).toBe(4);
  });

  it('Moving…: no button', () => {
    const h = html({ kind: 'moving' });
    expect(text(h)).toContain('Moving… saving the backup, then moving notes and rules.');
    expect(h).not.toContain('<button');
  });

  it('V2 done, settle recorded: the read carries no session, so no chat line and no Open chat', () => {
    const t = text(html(memoryCardFace({ ...v2, session: undefined }, null, false)));
    expect(t).not.toContain('A chat is finishing the move.');
    expect(t).not.toContain('Open chat');
  });

  it('V2 done: the V2 badge, since and by, Open chat', () => {
    const face = memoryCardFace(v2, null, false);
    const t = text(html(face));
    expect(t).toContain('V2');
    expect(t).toContain('On since 17 Dec, by Mehmet. A chat is finishing the move.');
    expect(t).toContain('Open chat');
    const quiet = text(html(memoryCardFace({ ...v2, session: undefined }, null, false)));
    expect(quiet).toContain('On since 17 Dec, by Mehmet.');
    expect(quiet).not.toContain('Open chat');
  });

  it('a running sleep: the line and an enabled Try again (the server checks the sleep again)', () => {
    const h = html({ kind: 'v1', notice: 'sleeping' });
    expect(text(h)).toContain('A sleep is running; try again when it ends.');
    expect(buttons(h)).toEqual([{ id: 'memory-version-try-again', enabled: true }]);
  });

  it('a failed backup: the line and Try again', () => {
    const t = text(html({ kind: 'v1', notice: 'backup_failed' }));
    expect(t).toContain('The backup could not be saved, so nothing changed.');
    expect(t).toContain('Try again');
  });

  it('busy: a move is already running, with an enabled Try again', () => {
    const h = html({ kind: 'v1', notice: 'busy' });
    expect(text(h)).toContain('A move is already running for this project.');
    expect(text(h)).not.toContain('A chat is already finishing the move.');
    expect(buttons(h)).toEqual([{ id: 'memory-version-try-again', enabled: true }]);
  });

  it('failed: the server\'s words for what is true, with an enabled Try again', () => {
    const said = 'The move to V2 did not finish: memory is still V1 and nothing was deleted.';
    const h = html({ kind: 'v1', notice: 'failed', message: said });
    expect(text(h)).toContain(said);
    expect(buttons(h)).toEqual([{ id: 'memory-version-try-again', enabled: true }]);
    // No words from the server: the pinned key.
    expect(text(html({ kind: 'v1', notice: 'failed' }))).toContain('The move did not finish, so nothing changed.');
  });

  it('a failed backup: an enabled Try again', () => {
    expect(buttons(html({ kind: 'v1', notice: 'backup_failed' }))).toEqual([{ id: 'memory-version-try-again', enabled: true }]);
  });

  it('a blocked mark: what to fix, and no retry that always fails', () => {
    const fix = 'core/memory.json is not a regular file, so the move is refused. Run `dreamcontext doctor` to see what to fix.';
    const h = html({ kind: 'v1', notice: 'mark_blocked', message: fix });
    expect(text(h)).toContain('core/memory.json is not a regular file');
    expect(text(h)).toContain('dreamcontext doctor');
    expect(buttons(h)).toEqual([]);
    // From the read: a linked mark (problem) shows the same, even with no press.
    const face = memoryCardFace({ ...base, problem: 'symlink', error: { code: 'mark_blocked', message: fix } }, null, false);
    expect(face).toEqual({ kind: 'v1', notice: 'mark_blocked', message: fix });
    // A malformed mark (V2): the V2 face names the fix, no button but Open chat.
    const bad = memoryCardFace({ ...v2, problem: 'malformed', session: undefined, error: { code: 'mark_blocked', message: 'core/memory.json cannot be read. Run `dreamcontext doctor` to see what to fix.' } }, null, false);
    expect(bad).toMatchObject({ kind: 'v2', problem: expect.stringContaining('dreamcontext doctor') });
    expect(buttons(html(bad))).toEqual([]);
  });

  it('every refusal face but a blocked mark offers one enabled way forward', () => {
    for (const notice of ['sleeping', 'busy', 'backup_failed', 'failed'] as const) {
      const b = buttons(html({ kind: 'v1', notice }));
      expect(b.filter((x) => x.enabled)).toHaveLength(1);
    }
  });

  it('the press\'s own refusal wins over an older stored one, and a stored one shows until the server drops it', () => {
    const stale: Payload = { ...base, phase: 'failed', error: { code: 'sleeping', message: 'A sleep is running; try again when it ends.' } };
    expect(memoryCardFace(stale, { notice: 'busy', message: 'm' }, false)).toEqual({ kind: 'v1', notice: 'busy', message: 'm' });
    expect(memoryCardFace(stale, null, false)).toMatchObject({ kind: 'v1', notice: 'sleeping' });
    // The server dropped it (the sleep ended): V1 with Move again.
    expect(memoryCardFace(base, null, false)).toEqual({ kind: 'v1', notice: null });
  });

  it('Try again over an old failed read shows Moving… at once', () => {
    const old: Payload = { ...base, phase: 'failed', error: { code: 'failed', message: 'x' } };
    expect(memoryCardFace(old, null, true)).toEqual({ kind: 'moving' });
  });

  it('a warning after the move', () => {
    expect(text(html({ kind: 'v2', by: 'Mehmet', since: v2.since, chat: false, canOpen: false, warning: 'the skills were busy' })))
      .toContain('Moved, with a warning: the skills were busy');
  });

  it('the move\'s real outcome is on the card; nothing carried reads as an error, never as moved', () => {
    const line = 'Outcome: NOTHING CARRIED. The switch is on V2 but no memory note became a record and nothing was tagged: 0 notes became records (2 live records now), 18 notes still only in core/2.memory.md, 0 tagged, 49 left for sleep\'s tagging at the press. This is not a finished move.';
    const face = memoryCardFace({ ...v2, outcome: { verdict: 'nothing', line, recordsMoved: 0, notesLeft: 18, recordsNow: 2 } }, null, false);
    expect(face).toMatchObject({ kind: 'v2', outcome: { verdict: 'nothing' } });
    const out = html(face);
    expect(text(out)).toContain('NOTHING CARRIED');
    expect(out).toContain('mv-line--error');
    expect(out).toContain('role="alert"');
  });

  it('no off control anywhere, no em dash', () => {
    for (const face of [{ kind: 'v1', notice: null }, { kind: 'moving' }, memoryCardFace(v2, null, false)] as Face[]) {
      const t = text(html(face, face.kind === 'v1'));
      expect(t).not.toMatch(/Turn off|Move to V1|Back to V1/);
      expect(t).not.toContain('—');
    }
  });
});

describe('the team bar (drawing-teammate.html)', () => {
  it('shows only when the mark needs a newer app', () => {
    expect(requiresUpdateShown(undefined)).toBe(false);
    expect(requiresUpdateShown({ requiresNewer: false, requires: '0.50.6' })).toBe(false);
    expect(requiresUpdateShown({ requiresNewer: true })).toBe(false);
    expect(requiresUpdateShown({ requiresNewer: true, requires: '0.51.0' })).toBe(true);
  });

  it('says it in the drawing\'s words, the first sentence bold, with Update', () => {
    const h = renderToStaticMarkup(createElement(I18nProvider, null, createElement(RequiresUpdateBar, { requires: '0.51.0', onUpdate: noop })));
    expect(h).toContain('<b>This project needs dreamcontext 0.51.0 or newer.</b>');
    expect(text(h)).toContain('Its memory moved to V2. You can keep working until you update.');
    expect(text(h)).toContain('Update');
  });
});

describe('the wiring (source)', () => {
  const read = (rel: string): string => readFileSync(join(__dirname, '..', '..', '..', 'dashboard', 'src', rel), 'utf-8');
  it('the card sits at the top of Memory search, above the engine cards', () => {
    const page = read('components/settings/window/pages/TopicPages.tsx');
    const at = page.indexOf('<MemoryVersionCard />');
    expect(at).toBeGreaterThan(page.indexOf('<Head id="memory" />'));
    expect(at).toBeLessThan(page.indexOf('<RecallModeCards'));
  });

  it('the confirmation traps Tab and gives focus back to Move to V2', () => {
    const card = read('components/settings/MemoryVersionCard.tsx');
    expect(card).toMatch(/e\.key !== 'Tab'/);
    expect(card).toMatch(/returnFocus=\{moveRef\}/);
    expect(card).toMatch(/ref=\{moveRef\} onClick=\{onMove\}/);
  });

  it('the card CSS uses tokens: the scrim from --color-obsidian, no off-grid padding', () => {
    const css = read('components/settings/MemoryVersionCard.css');
    expect(css).toContain('color-mix(in srgb, var(--color-obsidian) 46%, transparent)');
    expect(css).not.toMatch(/hsl\(|\b2px\b|z-index: 1000/);
  });

  it('the app chat opens only after this window\'s claim wins', () => {
    const card = read('components/settings/MemoryVersionCard.tsx');
    const claim = card.indexOf("api.ownerPost<MemoryClaimAnswer>('/memory/v2/claim'");
    expect(claim).toBeGreaterThan(0);
    expect(card.indexOf('await openAppChat(won.prompt, won.title)')).toBeGreaterThan(claim);
  });

  it('the bar is in both banner stacks and Update opens Settings › General', () => {
    const chrome = read('components/layout/WindowChrome.tsx');
    expect(chrome.match(/<RequiresUpdateBanner vault=\{activeVault \|\| null\} onUpdate=\{openSoftwareUpdate\} \/>/g)?.length).toBe(2);
    expect(chrome).toMatch(/queueDrawerIntent\(activeVault, \{ kind: 'page', page: 'settings', id: 'general' \}\)/);
  });
});

describe('stable cut 2026-12-21: the card is Beta only for a V1 project', () => {
  it('hidden when the server offers no move to a V1 project; shown on V2, on Beta, and while loading', () => {
    const base = { phase: 'v1', ownVersion: '0.50.7', requiresNewer: false } as const;
    expect(memoryCardShown({ ...base, version: 1, pressOpen: false })).toBe(false);
    expect(memoryCardShown({ ...base, version: 1, pressOpen: true })).toBe(true);
    expect(memoryCardShown({ ...base, version: 2, phase: 'done', pressOpen: true })).toBe(true);
    expect(memoryCardShown(undefined)).toBe(true);
  });
});
