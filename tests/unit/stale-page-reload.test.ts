import { describe, expect, it } from 'vitest';
import { compareVersions, staleReloadStep } from '../../dashboard/src/lib/stalePageReload.js';
import { hasUnsentText } from '../../dashboard/src/lib/unsentText.js';
import { publishPendingVoice, subscribePendingVoice } from '../../dashboard/src/lib/voice/pendingVoice.js';
import { FREE_NOTE, memberDrafts } from '../../dashboard/src/components/sleepy/super/memberDrafts.js';

const base = { server: '0.50.6', page: '0.50.5', triedFor: null, unsent: false, busy: false };

describe('staleReloadStep (telefon-eski-sayfa)', () => {
  it('an older page reloads itself when nothing is in hand', () => {
    expect(staleReloadStep(base)).toBe('reload');
  });
  it('waits while words are unsent or a voice take is in hand', () => {
    expect(staleReloadStep({ ...base, unsent: true })).toBe('wait');
    expect(staleReloadStep({ ...base, busy: true })).toBe('wait');
  });
  it('a reload already tried for this server version shows the banner, never a loop', () => {
    expect(staleReloadStep({ ...base, triedFor: '0.50.6' })).toBe('banner');
    expect(staleReloadStep({ ...base, triedFor: '0.50.5' })).toBe('reload');
  });
  it('a current, newer or unknown page does nothing', () => {
    expect(staleReloadStep({ ...base, server: '0.50.5' })).toBe('none');
    expect(staleReloadStep({ ...base, server: '0.50.4' })).toBe('none');
    expect(staleReloadStep({ ...base, server: undefined })).toBe('none');
  });
  it('a pending voice bubble (being written out, failed, queued or held) holds the reload', () => {
    const chat = {};
    const off = subscribePendingVoice(chat, () => {});
    expect(hasUnsentText()).toBe(false);
    publishPendingVoice(chat, [{ id: 'v1', audio: { ms: 1200 }, status: 'failed', at: 1, retryable: true }], null);
    expect(hasUnsentText()).toBe(true);
    publishPendingVoice(chat, [], null);
    expect(hasUnsentText()).toBe(false);
    publishPendingVoice(chat, [{ id: 'v2', audio: { ms: 900 }, status: 'transcribing', at: 2, retryable: true }], null);
    expect(hasUnsentText()).toBe(true);
    off();
  });
  it('a chat nothing draws any more (a respawned or closed session) never holds the page', () => {
    const gone = {};
    publishPendingVoice(gone, [{ id: 'v3', audio: { ms: 900 }, status: 'failed', at: 3, retryable: true }], null);
    expect(hasUnsentText()).toBe(false);
  });
  it('a note left for a member with words in it holds the reload', () => {
    expect(hasUnsentText()).toBe(false);
    memberDrafts.setNote('proj:doc', FREE_NOTE, { text: 'daha kısa yaz' });
    expect(hasUnsentText()).toBe(true);
    memberDrafts.clearNote('proj:doc', FREE_NOTE);
    expect(hasUnsentText()).toBe(false);
  });
  it('compareVersions orders dotted versions', () => {
    expect(compareVersions('0.50.10', '0.50.9')).toBe(1);
    expect(compareVersions('x', '1')).toBeNull();
  });
});
