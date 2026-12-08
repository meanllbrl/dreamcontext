// A live link's token survives a chat app (2026-12-08: the phone opened the shared game, the tablet
// got "Bu paylaşım kapandı" from the same WhatsApp message). The old base64url token could hold
// `_` and `-`, which WhatsApp's italics (`_x_`) and URL linkifiers drop; the new one is base62.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LINK_TOKEN_RE, linkToken } from '../../src/server/shares/link-token.js';
import { AppHostStore } from '../../src/server/shares/app-hosts.js';

/** What a chat client may do to a URL: `_italic_` loses its underscores, a trailing `-`/`_` falls off the link. */
const chatRewrite = (s: string): string => s.replace(/_([^_]+)_/g, '$1').replace(/[-_]+$/, '');

describe('linkToken', () => {
  it('is 43 letters and digits, 256 bits, and survives every chat rewrite', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const t = linkToken();
      expect(t).toMatch(LINK_TOKEN_RE);
      expect(chatRewrite(`https://x.example/k/${t}`)).toBe(`https://x.example/k/${t}`);
      seen.add(t);
    }
    expect(seen.size).toBe(2000);
    expect(43 * Math.log2(62)).toBeGreaterThanOrEqual(256);
  });

  it('drops bytes >= 248 (no modulo bias) and keeps drawing until it has 43 characters', () => {
    let calls = 0;
    // First draw: all 255 (every byte dropped); then 0..61 repeated.
    const rand = (n: number): Buffer => Buffer.from(Array.from({ length: n }, (_, i) => (calls === 0 ? 255 : i % 62))).subarray(0, n);
    const wrapped = (n: number): Buffer => { const b = rand(n); calls++; return b; };
    const t = linkToken(wrapped);
    expect(calls).toBe(2);
    expect(t).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq');
  });

  it('the old base64url token is what broke: one with an underscore pair does not survive', () => {
    const old = 'abc_def_ghiABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
    expect(chatRewrite(old)).not.toBe(old);
  });

  it('a permanent App link mints and renews with the chat-safe alphabet', () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-linktoken-'));
    try {
      const store = new AppHostStore({ home: () => home, now: () => Date.UTC(2026, 11, 8) });
      const k = store.ensureKey('apphash');
      const first = store.openShare(k, { access: 'edit', ai: false }).share!.token;
      expect(first).toMatch(LINK_TOKEN_RE);
      // The link is fixed: opening again keeps it (rule 4xdphrpy7v).
      expect(store.openShare(k, { access: 'view', ai: false }).share!.token).toBe(first);
      const renewed = store.renew(k).share!.token;
      expect(renewed).toMatch(LINK_TOKEN_RE);
      expect(renewed).not.toBe(first);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
