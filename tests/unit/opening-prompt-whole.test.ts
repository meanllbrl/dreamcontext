import { describe, it, expect } from 'vitest';
import {
  MAX_PROMPT_CHARS, mintPrompt, redeemPromptToken, sanitizePrompt,
} from '../../src/server/routes/agent-spawn-shared.js';
import { MAX_BODY_CHARS, bodyOverCap, composeMessage, sanitizeBody } from '../../src/lib/peer-mail.js';
import { sanitizeAutomationPrompt } from '../../src/lib/automations/runner.js';
import { MAX_PROMPT_BYTES } from '../../src/lib/automations/types.js';

/** A long opening message whose END is recognisable, so a head-only copy fails loudly. */
function longPrompt(chars: number): string {
  const tail = ' SON-CUMLE-BURADA';
  const unit = 'Görev özeti ve kabul kriterleri: ışık, şeker, çağrı. ';
  let s = '';
  while (s.length < chars - tail.length) s += unit;
  return s.slice(0, chars - tail.length) + tail;
}

describe('an opening prompt reaches the child whole (window path)', () => {
  for (const n of [9_000, 30_000]) {
    it(`${n} characters: mint then redeem returns every character, end included`, () => {
      const p = longPrompt(n);
      expect(p.length).toBe(n);
      const minted = mintPrompt('v1', p);
      expect('token' in minted).toBe(true);
      const got = redeemPromptToken((minted as { token: string }).token, 'v1');
      expect(got).toBe(sanitizePrompt(p));
      expect(got!.length).toBe(n);
      expect(got!.endsWith('SON-CUMLE-BURADA')).toBe(true);
    });
  }

  it('sanitizePrompt never shortens the text', () => {
    const p = longPrompt(MAX_PROMPT_CHARS + 50);
    expect(sanitizePrompt(p).length).toBe(p.length);
  });

  it('over the ceiling is refused out loud, never sliced', () => {
    const p = longPrompt(MAX_PROMPT_CHARS + 1);
    const minted = mintPrompt('v1', p);
    expect(minted).toEqual({ error: 'prompt_too_large', chars: MAX_PROMPT_CHARS + 1 });
  });

  it('a token still only redeems in its own vault', () => {
    const minted = mintPrompt('v1', longPrompt(9_000)) as { token: string };
    expect(redeemPromptToken(minted.token, 'v2')).toBeNull();
  });
});

describe('a peer message is never cut silently', () => {
  it('a 30000-character body is stored whole', () => {
    const p = longPrompt(30_000);
    expect(bodyOverCap(p)).toBe(0);
    const msg = composeMessage({ from: 'a', to: 'b', kind: 'ask', body: p });
    expect(msg.body).toBe(sanitizeBody(p));
    expect(msg.body.endsWith('SON-CUMLE-BURADA')).toBe(true);
  });

  it('over the ceiling is reported, not sliced', () => {
    const p = longPrompt(MAX_BODY_CHARS + 10);
    expect(bodyOverCap(p)).toBe(MAX_BODY_CHARS + 10);
    expect(sanitizeBody(p).length).toBe(p.length);
  });
});

describe('a headless prompt over its ceiling says so', () => {
  it('keeps a 30000-character prompt whole', () => {
    const p = longPrompt(30_000);
    expect(sanitizeAutomationPrompt(p)).toBe(p);
  });

  it('a cut prompt ends with an open note and stays within the ceiling', () => {
    const out = sanitizeAutomationPrompt('ş'.repeat(MAX_PROMPT_BYTES));
    expect(Buffer.byteLength(out, 'utf-8')).toBeLessThanOrEqual(MAX_PROMPT_BYTES);
    expect(out).toMatch(/\[dreamcontext: this prompt was \d+ bytes and is cut here/);
    expect(out).not.toContain('�');
  });
});
