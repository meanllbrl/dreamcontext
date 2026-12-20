/**
 * A Codex chat's MCP rows (2026-12-15): a fresh chat showed every server, the brain's included, as
 * `failed` for its first ~10 s, because "Codex has not answered yet" was written as `failed`. The
 * server then stopped its settle polling (nothing `pending`), so the card and the health hook kept
 * the false `failed` until a turn ended. No answer is `pending`; only an answer with no tools fails.
 */
import { describe, expect, it } from 'vitest';
import { codexMcpRow } from '../../../src/lib/t3-bridge/stdio.js';

describe('codexMcpRow', () => {
  it('no answer yet (thread not open, or the ask timed out while the server starts) is pending', () => {
    expect(codexMcpRow('dreamcontext', undefined)).toEqual({ name: 'dreamcontext', scope: 'dynamic', status: 'pending' });
    expect(codexMcpRow('whatsapp', null)).toEqual({ name: 'whatsapp', scope: 'dynamic', status: 'pending' });
  });

  it('a server that shows tools is connected, with its count', () => {
    const row = codexMcpRow('dreamcontext', 3);
    expect(row.status).toBe('connected');
    expect(row.tools).toHaveLength(3);
  });

  it('an answer with no tools is failed', () => {
    expect(codexMcpRow('posthog', 0)).toMatchObject({ name: 'posthog', status: 'failed', tools: [] });
  });

  it('an answer with no tools from a server that holds no sign-in is needs-auth, not failed', () => {
    expect(codexMcpRow('posthog', 0, true)).toEqual({ name: 'posthog', scope: 'dynamic', status: 'needs-auth' });
    expect(codexMcpRow('posthog', 2, true).status).toBe('connected');
    expect(codexMcpRow('posthog', null, true).status).toBe('pending');
  });
});
