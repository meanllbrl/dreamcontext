import { describe, expect, it } from 'vitest';
import { compareVersions, staleReloadStep } from '../../dashboard/src/lib/stalePageReload.js';

const base = { server: '0.50.6', page: '0.50.5', triedFor: null, unsent: false, typing: false };

describe('staleReloadStep (telefon-eski-sayfa)', () => {
  it('an older page reloads itself when nothing is in hand', () => {
    expect(staleReloadStep(base)).toBe('reload');
  });
  it('waits while words are unsent, a take is recording, or a field has the keyboard', () => {
    expect(staleReloadStep({ ...base, unsent: true })).toBe('wait');
    expect(staleReloadStep({ ...base, typing: true })).toBe('wait');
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
  it('compareVersions orders dotted versions', () => {
    expect(compareVersions('0.50.10', '0.50.9')).toBe(1);
    expect(compareVersions('x', '1')).toBeNull();
  });
});
