/**
 * failureText: a route's refusal reads in the owner's language by its `error` code, and an
 * owner-key refusal inside the Mac app reads the reopen line, never "only the Mac app can"
 * (slack-izin-profili end review r2; client.ts ownerPost, 2026-11-09).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../dashboard/src/lib/desktop', () => ({ isDesktop: () => false }));

import { RequestError } from '../../dashboard/src/api/client.js';
import { failureText } from '../../dashboard/src/lib/failureText.js';

const table: Record<string, string> = {
  'err.owner_key_required': 'only-mac-click',
  'err.owner_page_only': 'only-mac',
  'err.owner_reopen': 'reopen',
  'err.channel_taken': 'taken',
};
const t = (key: string) => table[key] ?? key;
const refusal = (code: string) => new RequestError('english words', 403, code);

describe('failureText', () => {
  it('in the Mac app an owner-key refusal reads the reopen line', () => {
    expect(failureText(refusal('owner_key_required'), t, 'fb', true)).toBe('reopen');
    expect(failureText(refusal('owner_page_only'), t, 'fb', true)).toBe('reopen');
  });

  it('in a browser tab the same refusals read "only in the Mac app"', () => {
    expect(failureText(refusal('owner_key_required'), t, 'fb', false)).toBe('only-mac-click');
    expect(failureText(refusal('owner_page_only'), t, 'fb', false)).toBe('only-mac');
    expect(failureText(refusal('owner_page_only'), t, 'fb')).toBe('only-mac');
  });

  it('another code picks its own words in both places, never the route\'s english', () => {
    expect(failureText(refusal('channel_taken'), t, 'fb', true)).toBe('taken');
    expect(failureText(refusal('channel_taken'), t, 'fb', false)).toBe('taken');
  });

  it('an unknown code, no code or a non-route failure gets the fallback', () => {
    expect(failureText(refusal('no_such_code'), t, 'fb', true)).toBe('fb');
    expect(failureText(new RequestError('x', 500, ''), t, 'fb', true)).toBe('fb');
    expect(failureText(new Error('boom'), t, 'fb', true)).toBe('fb');
  });
});
