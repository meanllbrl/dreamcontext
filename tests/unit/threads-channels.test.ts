/**
 * Threads channels (plan threads C9): the owner's channels on this Mac.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  activeChannels, channelById, channelSlug, channelsPath, listChannels, resolvePostChannel, writeChannel,
} from '../../src/lib/threads/channels.js';

let home: string;

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-threads-ch-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function codeOf(fn: () => unknown): string | undefined {
  try { fn(); } catch (err) { return (err as { code?: string }).code; }
  return undefined;
}

describe('writeChannel', () => {
  it('nothing is seeded', () => {
    expect(listChannels(home)).toEqual([]);
    expect(activeChannels(home)).toEqual([]);
  });

  it('creates with an id slugged from the first name; a rename keeps the id', () => {
    const c = writeChannel('create', { name: 'Engineering', purpose: 'Releases and builds' }, home);
    expect(c).toMatchObject({ id: 'engineering', name: 'Engineering', purpose: 'Releases and builds', archived: false });
    const r = writeChannel('rename', { id: 'engineering', name: 'Eng & Ops' }, home);
    expect(r.id).toBe('engineering');
    expect(channelById('engineering', home)?.name).toBe('Eng & Ops');
    const p = writeChannel('purpose', { id: 'engineering', purpose: 'Everything shipped' }, home);
    expect(p.purpose).toBe('Everything shipped');
  });

  it('a name is unique ignoring case (channel_exists), rename included', () => {
    writeChannel('create', { name: 'Design' }, home);
    writeChannel('create', { name: 'Growth' }, home);
    expect(codeOf(() => writeChannel('create', { name: 'design' }, home))).toBe('channel_exists');
    expect(codeOf(() => writeChannel('rename', { id: 'growth', name: 'DESIGN' }, home))).toBe('channel_exists');
  });

  it('refuses a bad name or purpose (invalid) and an unknown id (not_found)', () => {
    expect(codeOf(() => writeChannel('create', { name: '' }, home))).toBe('invalid');
    expect(codeOf(() => writeChannel('create', { name: 'x'.repeat(41) }, home))).toBe('invalid');
    expect(codeOf(() => writeChannel('create', { name: 'Two\nlines' }, home))).toBe('invalid');
    expect(codeOf(() => writeChannel('create', { name: 'Ok', purpose: 'p'.repeat(121) }, home))).toBe('invalid');
    expect(codeOf(() => writeChannel('create', { name: 'Ok', purpose: 'bell\u0007' }, home))).toBe('invalid');
    expect(codeOf(() => writeChannel('archive', { id: 'nope' }, home))).toBe('not_found');
    expect(codeOf(() => writeChannel('archive', {}, home))).toBe('invalid');
    expect(codeOf(() => writeChannel('delete' as never, { id: 'x' }, home))).toBe('invalid');
  });

  it('archive keeps the record but leaves the active list; unarchive brings it back', () => {
    writeChannel('create', { name: 'Design' }, home);
    writeChannel('archive', { id: 'design' }, home);
    expect(activeChannels(home)).toEqual([]);
    expect(channelById('design', home)?.archived).toBe(true);
    writeChannel('unarchive', { id: 'design' }, home);
    expect(activeChannels(home).map((c) => c.id)).toEqual(['design']);
  });

  it('a second channel whose name slugs the same gets a suffixed id', () => {
    writeChannel('create', { name: 'Q&A' }, home);
    const b = writeChannel('create', { name: 'Q-A' }, home);
    expect(b.id).toBe('q-a-2');
  });

  it('a corrupt file reads as no channels', () => {
    mkdirSync(join(home, '.dreamcontext', 'threads'), { recursive: true });
    writeFileSync(channelsPath(home), '{not json');
    expect(listChannels(home)).toEqual([]);
  });
});

describe('channelSlug', () => {
  it('folds to lower-case ASCII words', () => {
    expect(channelSlug('Tasarım Şubesi')).toBe('tasarim-subesi');
    expect(channelSlug('  Engineering  ')).toBe('engineering');
    expect(channelSlug('🎉')).toBe('channel');
  });
});

describe('resolvePostChannel (C9, Decision 4)', () => {
  it('an active channel lands; unknown or archived goes to All with the one-line notice', () => {
    writeChannel('create', { name: 'Engineering', purpose: 'Releases' }, home);
    writeChannel('create', { name: 'Design' }, home);
    writeChannel('archive', { id: 'design' }, home);
    expect(resolvePostChannel('engineering', home)).toEqual({ channel: 'engineering' });
    expect(resolvePostChannel('', home)).toEqual({ channel: null });
    const unknown = resolvePostChannel('marketing', home);
    expect(unknown.channel).toBeNull();
    expect(unknown.notice).toBe('No active channel "marketing"; posted to All. Channels: engineering (Engineering: Releases)');
    expect(resolvePostChannel('design', home).channel).toBeNull();
  });
});
