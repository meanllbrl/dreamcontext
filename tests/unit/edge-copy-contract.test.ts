/**
 * The edge copy's contract (plan tahta-uyku-kopya C1): one source for the live door and the
 * Worker (the closed page, the limiter key, the CSPs, the probe), the record's shape check, and a
 * contract file that imports nothing (the Worker bundle takes it whole).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CF_TOKEN_RE, closedPage, CID_RE, DOOR_CSP, EDGE_ERRORS, isEdgeError, limiterKey, parseRecord, QUICK_ORIGIN_RE, SHARE_PROBE_HEADER, SHARE_PROBE_PATH, VIEWER_CSP,
} from '../../src/lib/shares/edge/contract.js';
import * as door from '../../src/server/shares/door.js';
import * as boardKind from '../../src/server/shares/board-kind.js';
import * as registry from '../../src/server/shares/registry.js';

describe('one source for both doors', () => {
  it('the live share re-exports the contract\'s constants', () => {
    expect(door.DOOR_CSP).toBe(DOOR_CSP);
    expect(door.limiterKey).toBe(limiterKey);
    expect(boardKind.VIEWER_CSP).toBe(VIEWER_CSP);
    expect(registry.SHARE_PROBE_HEADER).toBe(SHARE_PROBE_HEADER);
    expect(registry.SHARE_PROBE_PATH).toBe(SHARE_PROBE_PATH);
  });

  it('the closed page is today\'s, word for word', () => {
    const html = closedPage('tr');
    expect(html).toContain('<h1>Bu paylaşım kapandı</h1>');
    expect(closedPage('en')).toContain('the link was never valid');
    expect(html).not.toContain('This share is closed');
    expect(html).not.toMatch(/<script/i);
  });

  it('the contract imports nothing', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/shares/edge/contract.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
  });
});

describe('shapes', () => {
  const ok = { v: 1, inst: 'i', cid: 'a'.repeat(32), origin: 'https://x.trycloudflare.com', probeNonce: 'n'.repeat(32), name: 'B', savedAt: 1 };

  it('parseRecord takes a whole record and refuses any part off its shape', () => {
    expect(parseRecord(ok)).toEqual(ok);
    expect(parseRecord({ ...ok, extra: 1 })).toEqual(ok);
    expect(parseRecord({ ...ok, v: 2 })).toBeNull();
    expect(parseRecord({ ...ok, cid: 'zz' })).toBeNull();
    expect(parseRecord({ ...ok, probeNonce: 'short' })).toBeNull();
    expect(parseRecord({ ...ok, pw: { salt: 'aa', iter: 5, hash: 'bb' } })).toBeNull();
    expect(parseRecord({ ...ok, pw: { salt: 'aa', iter: 20_000, hash: 'bb' } })?.pw?.iter).toBe(20_000);
    expect(parseRecord(null)).toBeNull();
    expect(parseRecord([])).toBeNull();
  });

  it('the patterns', () => {
    expect(QUICK_ORIGIN_RE.test('https://a-b-c.trycloudflare.com')).toBe(true);
    for (const bad of ['http://a.trycloudflare.com', 'https://a.trycloudflare.com.evil.io', 'https://a.trycloudflare.com/', 'https://evil.io']) expect(QUICK_ORIGIN_RE.test(bad), bad).toBe(false);
    expect(CID_RE.test('0123456789abcdef0123456789abcdef')).toBe(true);
    expect(CF_TOKEN_RE.test('short')).toBe(false);
    expect(CF_TOKEN_RE.test('A'.repeat(40))).toBe(true);
    expect(EDGE_ERRORS.every(isEdgeError)).toBe(true);
    expect(isEdgeError('nope')).toBe(false);
  });

  it('limiterKey: IPv4 as is, IPv6 by its /64, mapped IPv4 as IPv4', () => {
    expect(limiterKey('203.0.113.7')).toBe('203.0.113.7');
    expect(limiterKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(limiterKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(limiterKey('::ffff:198.51.100.2')).toBe('198.51.100.2');
  });
});
