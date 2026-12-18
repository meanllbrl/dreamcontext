/**
 * A failed outside call says WHY (owner 2026-12-18): the step, the provider's status and a short
 * redacted piece of its message, and the next step; never a secret.
 */
import { describe, expect, it } from 'vitest';
import { causeFromError, causeFromHttp, causeLine, causeNext, decidingCause, voiceFailureWhy } from '../../src/lib/failure-cause.js';

describe('voiceFailureWhy', () => {
  it('names the reason, each cause and the next step', () => {
    expect(voiceFailureWhy({ reason: 'no_key' })).toMatch(/Settings › Voice/);
    const w = voiceFailureWhy({ reason: 'failed', why: [{ step: 'rate_limit', status: 429, detail: 'Too many requests', what: 'fish-audio/s3-pro:free' }] });
    expect(w).toBe('the voice could not be made: fish-audio/s3-pro:free: rate limited (HTTP 429: Too many requests). Wait a minute, then try once more; if it fails again, tell the owner it is rate limited.');
  });
});

describe('failure-cause', () => {
  it('reads the step from the HTTP status and keeps the provider message', () => {
    const c = causeFromHttp(429, JSON.stringify({ error: { message: 'Rate limit exceeded: free-models-per-day' } }), { what: 'fish-audio/s3-pro:free' });
    expect(c).toEqual({ step: 'rate_limit', status: 429, detail: 'Rate limit exceeded: free-models-per-day', what: 'fish-audio/s3-pro:free' });
    expect(causeLine(c)).toBe('fish-audio/s3-pro:free: rate limited (HTTP 429: Rate limit exceeded: free-models-per-day)');
    expect(causeFromHttp(401, '').step).toBe('key');
    expect(causeFromHttp(402, '').step).toBe('credits');
    expect(causeFromHttp(404, '').step).toBe('model');
    expect(causeFromHttp(503, '<html><title>Service Unavailable</title></html>')).toMatchObject({ step: 'provider', detail: 'Service Unavailable' });
  });

  it('never keeps the key or anything shaped like one', () => {
    const key = 'sk-or-v1-abcdef0123456789';
    const c = causeFromHttp(401, JSON.stringify({ error: { message: `Invalid key ${key} (Bearer sk-or-v1-zzzzzzzzzzzz)` } }), { secret: key });
    expect(c.detail).not.toContain('abcdef0123456789');
    expect(c.detail).not.toContain('zzzzzzzzzzzz');
    expect(causeFromError(new Error(`fetch failed for ${key}`), { secret: key }).detail).not.toContain(key);
  });

  it('tells a timeout from no network', () => {
    expect(causeFromError(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })).step).toBe('timeout');
    expect(causeFromError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND openrouter.ai' } }))).toMatchObject({ step: 'network' });
  });

  it('the cause a retry cannot fix decides the next step', () => {
    const c = decidingCause([{ step: 'timeout' }, { step: 'credits', status: 402 }]);
    expect(c?.step).toBe('credits');
    expect(causeNext(c)).toMatch(/Retrying will not help/);
    expect(causeNext({ step: 'rate_limit' })).toMatch(/Wait a minute/);
    expect(causeNext(null)).toMatch(/Try once more/);
  });
});

describe('decidingCause: a gone model does not block a retry another model could answer', () => {
  it('model gone + timeout -> retry; model gone alone -> do not retry', () => {
    expect(decidingCause([{ step: 'model', status: 404 }, { step: 'timeout' }])?.step).toBe('timeout');
    expect(decidingCause([{ step: 'model', status: 404 }])?.step).toBe('model');
    expect(decidingCause([{ step: 'key', status: 401 }, { step: 'timeout' }])?.step).toBe('key');
  });
});
