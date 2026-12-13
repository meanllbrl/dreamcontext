// The Mac's copy of the edge contract equals services/edge/src/contract.ts (C1).
import { describe, expect, it } from 'vitest';
import * as edge from '../../services/edge/src/contract.js';
import * as mac from '../../src/lib/handsfree/mac/edge-contract.js';

describe('edge contract drift', () => {
  it('codes, results, headers, limits and patterns agree', () => {
    expect(mac.EDGE_API_VERSION).toBe(edge.EDGE_API_VERSION);
    expect(mac.EDGE_ERROR_CODES).toEqual(edge.EDGE_ERROR_CODES);
    expect(mac.WAKE_RESULTS).toEqual(edge.WAKE_RESULTS);
    expect(mac.SIG_HEADERS).toEqual(edge.SIG_HEADERS);
    expect(mac.LIMITS).toEqual(edge.LIMITS);
    expect(mac.WAKE_FIELDS).toEqual(edge.WAKE_FIELDS);
    expect(mac.SIG_SKEW_S).toBe(edge.SIG_SKEW_S);
    expect(mac.NONCE_TTL_S).toBe(edge.NONCE_TTL_S);
    expect(mac.SLUG_LENGTH).toBe(edge.SLUG_LENGTH);
    expect(mac.APP_KEYS_MAX).toBe(edge.APP_KEYS_MAX);
    for (const k of ['SLUG_RE', 'NONCE_RE', 'KID_RE', 'LEASE_ID_RE', 'APP_KEY_RE'] as const) expect(mac[k].source, k).toBe(edge[k].source);
  });

  it('the App host pools and limits of C1 (D11)', () => {
    expect(mac.LIMITS).toMatchObject({ liveLeasesFull: 150, appHostsFull: 40, appHostsPerSlug: 10, appHostsPerNet: 10, hostUpdatesPerSlugDay: 200 });
    expect(mac.HOST_POOLS).toEqual(edge.HOST_POOLS);
    expect(mac.LEASE_RECORD_COMMENT_PREFIX).toBe(edge.LEASE_RECORD_COMMENT_PREFIX);
    expect(mac.appHostLabel('abcdefghij', 'abcd2345')).toBe(edge.appHostLabel('abcdefghij', 'abcd2345'));
    expect(mac.APP_KEY_RE.test('abcd2345')).toBe(true);
    for (const bad of ['ABCD2345', 'abcd234', 'abcd23456', 'abcd1890']) expect(mac.APP_KEY_RE.test(bad), bad).toBe(false);
  });

  it('the three signed strings are byte-identical', () => {
    expect(mac.macSigString('post', '/v1/lease', 'abcdefghij', 1, 'n'.repeat(16), 'ff')).toBe(edge.macSigString('post', '/v1/lease', 'abcdefghij', 1, 'n'.repeat(16), 'ff'));
    expect(mac.boxHelloString('abcdefghij', 'chal', 5)).toBe(edge.boxHelloString('abcdefghij', 'chal', 5));
    expect(mac.wakeString('abcdefghij', 'kid12345', 9, 'n'.repeat(16))).toBe(edge.wakeString('abcdefghij', 'kid12345', 9, 'n'.repeat(16)));
  });
});
