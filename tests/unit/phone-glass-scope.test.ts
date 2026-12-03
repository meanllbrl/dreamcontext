/**
 * The phone's glass CSS can never reach the Mac (plan pwa-liquid-glass C1 invariant, D3): every
 * selector in the phone's style files starts with `body[data-phone-glass]` (light mode may prefix
 * `:root[data-light='true']`), and no literal colour is written outside tokens.css.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

const FILES = [
  'dashboard/src/styles/phoneGlass.css',
  'dashboard/src/components/phone/phoneHome.css',
  'dashboard/src/components/phone/phoneChat.css',
].filter((f) => existsSync(f));

/** Every selector list of the file's style rules (at-rules opened, their bodies walked). */
function selectors(css: string): string[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  let depth = 0;
  let buf = '';
  const atDepth: number[] = [];
  for (const ch of clean) {
    if (ch === '{') {
      const head = buf.trim();
      buf = '';
      if (head.startsWith('@')) { atDepth.push(depth); } else if (head) out.push(...head.split(',').map((s) => s.trim()).filter(Boolean));
      depth += 1;
      continue;
    }
    if (ch === '}') { depth -= 1; buf = ''; if (atDepth.length && atDepth[atDepth.length - 1] === depth) atDepth.pop(); continue; }
    if (ch === ';' ) { buf = ''; continue; }
    buf += ch;
  }
  return out.filter((s) => !/^(from|to|\d+%)$/.test(s));
}

const SCOPE = /^(:root\[data-light='true'\]\s+)?body\[data-phone-glass(?:='(?:phone|tablet)')?\]/;

describe('phone glass CSS scope', () => {
  it('has files to check', () => {
    expect(FILES.length).toBeGreaterThan(0);
  });
  for (const f of FILES) {
    it(`${f}: every selector under body[data-phone-glass]`, () => {
      const bad = selectors(readFileSync(f, 'utf8')).filter((s) => !SCOPE.test(s));
      expect(bad).toEqual([]);
    });
    it(`${f}: no literal colour (tokens only)`, () => {
      const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi) ?? []).toEqual([]);
    });
  }
});
