/**
 * Which address a hands-free start uses (D9, `chooseAddress`), and the one-line reason of a
 * fallback: own domain > the dreamcontext.app address > quick.
 */
import { describe, it, expect } from 'vitest';
import { chooseAddress, FALLBACK_LINES, FALLBACK_REASONS, isFallbackReason, reasonOfEdgeCode } from '../../src/lib/handsfree/mac/address.js';
import type { EdgeRecord } from '../../src/lib/handsfree/mac/identity.js';
import type { FixedTunnelRecord } from '../../src/lib/handsfree/mac/tunnel.js';

const edge: EdgeRecord = { v: 1, slug: 'abcdefghij', hostname: 'abcdefghij.dreamcontext.app', registeredAt: '2026-11-29T00:00:00Z' };
const fixed = { hostname: 'mac.example.com' } as unknown as FixedTunnelRecord;

describe('chooseAddress', () => {
  it('own domain wins over everything', () => {
    expect(chooseAddress({ fixed, edge })).toEqual({ kind: 'own', fixed });
    expect(chooseAddress({ fixed, edge: null, failed: 'edge_full' })).toEqual({ kind: 'own', fixed });
  });
  it('a registered Mac leases its address', () => {
    expect(chooseAddress({ fixed: null, edge })).toEqual({ kind: 'lease', edge });
  });
  it('a failed lease falls back to quick with its reason; an unregistered Mac is quick with no reason', () => {
    expect(chooseAddress({ fixed: null, edge, failed: 'lease_unreachable' })).toEqual({ kind: 'quick', reason: 'lease_unreachable' });
    expect(chooseAddress({ fixed: null, edge: null })).toEqual({ kind: 'quick', reason: null });
    expect(chooseAddress({ fixed: null, edge: null, failed: 'edge_full' })).toEqual({ kind: 'quick', reason: null });
  });
});

describe('reasons', () => {
  it('maps edge codes; anything unknown is edge_error, a status 0 is unreachable', () => {
    expect(reasonOfEdgeCode('edge_full')).toBe('edge_full');
    expect(reasonOfEdgeCode('banned')).toBe('banned');
    expect(reasonOfEdgeCode('client_too_old')).toBe('client_too_old');
    expect(reasonOfEdgeCode('clock_skew')).toBe('clock_skew');
    expect(reasonOfEdgeCode('rate_limited')).toBe('lease_budget');
    expect(reasonOfEdgeCode('edge_unreachable')).toBe('edge_unreachable');
    expect(reasonOfEdgeCode('cf_error')).toBe('edge_error');
    expect(reasonOfEdgeCode(null, 0)).toBe('edge_unreachable');
  });
  it('every reason has one Turkish line and no raw code', () => {
    for (const r of FALLBACK_REASONS) {
      expect(isFallbackReason(r)).toBe(true);
      expect(FALLBACK_LINES[r]).toMatch(/geçici adresle açıldı\.$/);
      expect(FALLBACK_LINES[r]).not.toContain('_');
    }
    expect(isFallbackReason('nope')).toBe(false);
  });
});
