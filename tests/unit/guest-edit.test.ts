// wb-paylasim-yetki G3: what an Edit-level live-link guest may write. Malformed input refuses the
// whole save; a lost race or a disallowed element is dropped while the rest lands; what is kept is
// normalised (links, references to cards, a plain element's own customData, locked).
import { describe, it, expect } from 'vitest';
import { guestFilter, GuestEditRefusal, guestLink, GUEST_VERSION_WINDOW } from '../../src/lib/whiteboards/guest-edit.js';
import { guestScene } from '../../src/lib/whiteboards/guest-view.js';
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';

const el = (id: string, patch: Record<string, unknown> = {}): WhiteboardElement => ({ id, type: 'rectangle', version: 2, versionNonce: 5, index: 'a0', ...patch });

const disk: WhiteboardElement[] = [
  el('r1'),
  el('card', { type: 'embeddable', customData: { dc: { v: 1, kind: 'task', ref: 'gizli', title: 'Kart' } }, groupIds: ['g-card'] }),
  el('frame-html', { type: 'iframe', link: 'https://x.example' }),
  el('emb', { type: 'embeddable', link: 'https://youtube.example/v' }),
  el('locked', { locked: true }),
  el('dead', { isDeleted: true }),
  el('pic', { type: 'image', fileId: 'abcdefgh12' }),
  el('pic-dead', { type: 'image', fileId: 'deadbeef99', isDeleted: true }),
  el('obs', { link: 'obsidian://open?vault=x' }),
  el('tagged', { customData: { dcTag: 'grup' } }),
  el('label', { type: 'text', text: 'Kart notu', originalText: 'Kart notu', containerId: 'card' }),
];

const refused = (incoming: unknown[]): void => {
  expect(() => guestFilter(disk, incoming)).toThrow(GuestEditRefusal);
};

describe('guestFilter refuses input no real editor sends', () => {
  it('a 65-character id, version 1.5 or above disk + window, nonce -1, a bad index, a duplicate', () => {
    refused([el('x'.repeat(65), { version: 1 })]);
    refused([el('r1', { version: 1.5 })]);
    refused([el('r1', { version: 2 + GUEST_VERSION_WINDOW + 1 })]);
    refused([el('new', { version: GUEST_VERSION_WINDOW + 1 })]);
    refused([el('r1', { version: 3, versionNonce: -1 })]);
    refused([el('r1', { version: 3, index: 'a b' })]);
    refused([el('r1', { version: 3 }), el('r1', { version: 4 })]);
    refused([null]);
  });
  it('a version at the window edge is fine', () => {
    expect(guestFilter(disk, [el('r1', { version: 2 + GUEST_VERSION_WINDOW })]).accepted).toHaveLength(1);
  });
});

describe('guestFilter drops what guests may not write, the rest lands', () => {
  it('an older version beside a good element', () => {
    const out = guestFilter(disk, [el('r1', { version: 2 }), el('n1', { version: 1 })]);
    expect(out.dropped).toEqual(['r1']);
    expect(out.accepted.map((e) => e.id)).toEqual(['n1']);
  });
  it('a widget at a higher version, a new element reusing a hidden iframe id, an embeddable, a locked element', () => {
    const out = guestFilter(disk, [
      el('card', { type: 'embeddable', version: 9 }),
      el('frame-html', { type: 'rectangle', version: 9 }),
      el('emb', { type: 'embeddable', version: 9 }),
      el('newemb', { type: 'embeddable', version: 1 }),
      el('locked', { version: 9, locked: false }),
      el('ok', { version: 1 }),
    ]);
    expect(out.dropped.sort()).toEqual(['card', 'emb', 'frame-html', 'locked', 'newemb']);
    expect(out.accepted.map((e) => e.id)).toEqual(['ok']);
  });
  it('a live copy over a tombstone, customData, a new image of a picture neither on the board nor sent through this link', () => {
    const out = guestFilter(disk, [
      el('dead', { version: 9 }),
      el('cd', { version: 1, customData: { dc: { v: 1, kind: 'html', html: '<b>x</b>' } } }),
      el('img-new', { type: 'image', version: 1, fileId: 'nothere123' }),
      el('img-dead', { type: 'image', version: 1, fileId: 'deadbeef99' }),
    ]);
    expect(out.dropped.sort()).toEqual(['cd', 'dead', 'img-dead', 'img-new']);
    expect(out.accepted).toEqual([]);
  });
  it('an Edit guest adds a picture: one sent through this link, or a copy of a live picture on the board (owner 2 Dec)', () => {
    const out = guestFilter(disk, [
      el('img-up', { type: 'image', version: 1, fileId: 'uploaded77' }),
      el('img-dup', { type: 'image', version: 1, fileId: 'abcdefgh12' }),
      el('img-other', { type: 'image', version: 1, fileId: 'someoneelse' }),
    ], { guestFiles: new Set(['uploaded77']) });
    expect(out.accepted.map((e) => e.id).sort()).toEqual(['img-dup', 'img-up']);
    expect(out.dropped).toEqual(['img-other']);
    // A picture under a tombstone stays hidden: sending its id through no upload does not bring it back.
    expect(guestFilter(disk, [el('img-dead2', { type: 'image', version: 1, fileId: 'deadbeef99' })], { guestFiles: new Set(['uploaded77']) }).dropped).toEqual(['img-dead2']);
  });
  it('an image the board holds may be moved or deleted, never pointed at another picture; a shape never turns into an image', () => {
    const board = [...disk, el('pic', { type: 'image', version: 2, fileId: 'abcdefgh12' })];
    const moved = guestFilter(board, [el('pic', { type: 'image', version: 3, fileId: 'abcdefgh12', x: 40 })]);
    expect(moved.accepted.map((e) => e.id)).toEqual(['pic']);
    const gone = guestFilter(board, [el('pic', { type: 'image', version: 3, fileId: 'abcdefgh12', isDeleted: true })]);
    expect(gone.accepted.map((e) => e.id)).toEqual(['pic']);
    expect(guestFilter(board, [el('pic', { type: 'image', version: 3, fileId: 'zzzzzzzz99' })]).dropped).toEqual(['pic']);
    expect(guestFilter(board, [el('r1', { type: 'image', version: 9, fileId: 'abcdefgh12' })]).dropped).toEqual(['r1']);
  });
  it('a guest deleting a plain element is a tombstone that lands', () => {
    const out = guestFilter(disk, [el('r1', { version: 3, isDeleted: true })]);
    expect(out.accepted[0].isDeleted).toBe(true);
  });
});

describe('guestFilter normalises what it keeps', () => {
  it('links: dreamcontext://, loopback, private and self hosts become null; https stays', () => {
    const self = ['calm-river-1.trycloudflare.com'];
    expect(guestLink('dreamcontext://task/x', self)).toBeNull();
    expect(guestLink('http://127.0.0.1:4500/api', self)).toBeNull();
    expect(guestLink('http://localhost/x', self)).toBeNull();
    expect(guestLink('http://192.168.1.4/', self)).toBeNull();
    expect(guestLink('http://10.0.0.1/', self)).toBeNull();
    expect(guestLink('http://[::1]/', self)).toBeNull();
    expect(guestLink('https://calm-river-1.trycloudflare.com/k/x', self)).toBeNull();
    expect(guestLink('javascript:alert(1)', self)).toBeNull();
    expect(guestLink('https://example.com/a', self)).toBe('https://example.com/a');
    const out = guestFilter(disk, [el('n', { version: 1, link: 'http://127.0.0.1:4500/' })], { selfHosts: self });
    expect(out.accepted[0].link).toBeNull();
  });
  it('the projected null over an Obsidian link keeps the disk link', () => {
    const seen = guestScene(disk, 'edit').find((e) => e.id === 'obs')!;
    expect(seen.link).toBeNull();
    const out = guestFilter(disk, [{ ...seen, version: 3, x: 50 }]);
    expect(out.accepted[0].link).toBe('obsidian://open?vault=x');
  });
  it('bound text on a widget: a new binding is cleared, an existing one kept', () => {
    const out = guestFilter(disk, [
      el('mine', { type: 'text', version: 1, text: 'yeni', containerId: 'card', groupIds: ['g-card'] }),
      el('label', { type: 'text', version: 3, text: 'Kart notu 2', originalText: 'Kart notu 2', containerId: 'card' }),
      el('arrow', { type: 'arrow', version: 1, startBinding: { elementId: 'card' }, boundElements: [{ id: 'card', type: 'text' }] }),
    ]);
    const by = Object.fromEntries(out.accepted.map((e) => [e.id, e]));
    expect(by.mine.containerId).toBeNull();
    expect(by.mine.groupIds).toEqual([]);
    expect(by.label.containerId).toBe('card');
    expect(by.arrow.startBinding).toBeNull();
    expect(by.arrow.boundElements).toEqual([]);
  });
  it('a plain element keeps its own customData (a group tag the projection hid); locked is never set', () => {
    const seen = guestScene(disk, 'edit').find((e) => e.id === 'tagged')!;
    expect(seen.customData).toBeUndefined();
    const out = guestFilter(disk, [{ ...seen, version: 3, locked: true }]);
    expect(out.accepted[0].customData).toEqual({ dcTag: 'grup' });
    expect(out.accepted[0].locked).toBe(false);
  });
  it('an empty text is filled from originalText', () => {
    const out = guestFilter(disk, [el('t', { type: 'text', version: 1, text: '', originalText: 'merhaba' })]);
    expect(out.accepted[0].text).toBe('merhaba');
  });
  it('accepts a new 1500-point freedraw', () => {
    const points = Array.from({ length: 1500 }, (_, i) => [i, Math.sin(i) * 20]);
    const out = guestFilter(disk, [el('pen', { type: 'freedraw', version: 1500, points })]);
    expect(out.accepted).toHaveLength(1);
    expect(out.dropped).toEqual([]);
  });
});

describe('guestScene (G4)', () => {
  it('View: live elements only; Edit: plus full-schema tombstones without text, customData or link', () => {
    const board = [...disk, el('gone-text', { type: 'text', isDeleted: true, text: 'eski', originalText: 'eski', link: 'https://a.example', customData: { dcTag: 'x' } })];
    expect(guestScene(board, 'view').some((e) => e.isDeleted)).toBe(false);
    const edit = guestScene(board, 'edit');
    const t = edit.find((e) => e.id === 'gone-text')!;
    expect(t).toMatchObject({ isDeleted: true, type: 'text', text: '', originalText: '', link: null });
    expect(t.customData).toBeUndefined();
    expect(edit.find((e) => e.id === 'frame-html')).toBeUndefined();
    expect(JSON.stringify(edit)).not.toContain('gizli');
  });
});
