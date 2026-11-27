/**
 * A presentation tab in its own window (owner 25 Nov: "O tablar window halinde de olabilmeli"):
 * the window reads its pictures from its URL, so a malformed or hostile payload draws nothing and
 * a path outside the project never reaches the reader; its label stays under `viewer-*`.
 */
import { describe, expect, it } from 'vitest';
import { readPresentPayload } from '../../dashboard/src/components/appLink/presentPayload.js';
import { presentWindowLabel } from '../../dashboard/src/lib/desktop.js';

describe('presentation window payload', () => {
  it('reads a good payload and keeps its place and view', () => {
    const p = readPresentPayload(JSON.stringify({
      name: 'Ödeme', pair: true, at: 1,
      slides: [{ id: 'a', title: 'Ödeme: önce', label: 'Önce', path: 'docs/a.png' }, { id: 'b', title: 'Ödeme: sonra', label: 'Sonra', path: 'docs/b.png' }],
    }));
    expect(p).toEqual({ name: 'Ödeme', pair: true, at: 1, slides: [
      { id: 'a', title: 'Ödeme: önce', label: 'Önce', path: 'docs/a.png' },
      { id: 'b', title: 'Ödeme: sonra', label: 'Sonra', path: 'docs/b.png' },
    ] });
  });
  it('drops a path outside the project and a non-web address, and clamps the place', () => {
    const p = readPresentPayload(JSON.stringify({
      name: 'x', at: 9,
      slides: [{ id: 'a', title: 'A', path: '/etc/passwd' }, { id: 'b', title: 'B', path: '../secret.png', href: 'javascript:alert(1)' }],
    }));
    expect(p?.slides.every((s) => !s.path && !s.href)).toBe(true);
    expect(p?.at).toBe(1);
  });
  it('draws nothing for malformed input', () => {
    expect(readPresentPayload('not json')).toBeNull();
    expect(readPresentPayload(JSON.stringify({ name: 'x', slides: [] }))).toBeNull();
    expect(readPresentPayload(JSON.stringify({ slides: [{ id: 'a', title: 'A' }] }))).toBeNull();
  });
  it('lives under the narrow viewer capability', () => {
    expect(presentWindowLabel('v', 'p:a|b')).toMatch(/^viewer-present-[0-9a-f]{8}$/);
    expect(presentWindowLabel('v', 'p:a|b')).not.toBe(presentWindowLabel('v', 'p:a|c'));
  });
});
