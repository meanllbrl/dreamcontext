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
      if (head.startsWith('@')) { atDepth.push(depth); } else if (head) out.push(...topLevel(head));
      depth += 1;
      continue;
    }
    if (ch === '}') { depth -= 1; buf = ''; if (atDepth.length && atDepth[atDepth.length - 1] === depth) atDepth.pop(); continue; }
    if (ch === ';' ) { buf = ''; continue; }
    buf += ch;
  }
  return out.filter((s) => !/^(from|to|\d+%)$/.test(s));
}

/** A selector list split at its OWN commas: one inside `:is(img, video)` is part of a selector. */
function topLevel(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

const SCOPE = /^(:root\[data-light='true'\]\s+)?body\[data-phone-glass(?:='(?:phone|tablet)')?\]/;

/** Scoped: it starts with the scope, or it is a whole `:where(…)` / `:is(…)` (zero or chosen
 *  specificity) whose every member starts with it. */
function scoped(s: string): boolean {
  if (SCOPE.test(s)) return true;
  const m = /^:(?:where|is)\((.*)\)$/s.exec(s);
  if (!m) return false;
  // The group must span the selector: its `(` closes only at the end (not `:is(a) .b:is(c)`).
  let depth = 0;
  for (const ch of m[1]) {
    if (ch === '(') depth += 1;
    else if (ch === ')') { depth -= 1; if (depth < 0) return false; }
  }
  const members = topLevel(m[1]);
  return members.length > 0 && members.every((x) => SCOPE.test(x));
}

describe('phone glass CSS scope', () => {
  it('has files to check', () => {
    expect(FILES.length).toBeGreaterThan(0);
  });
  for (const f of FILES) {
    it(`${f}: every selector under body[data-phone-glass]`, () => {
      const bad = selectors(readFileSync(f, 'utf8')).filter((s) => !scoped(s));
      expect(bad).toEqual([]);
    });
    it(`${f}: no literal colour (tokens only)`, () => {
      const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi) ?? []).toEqual([]);
    });
  }
});

/**
 * No live blur on the phone (owner, 2026-12-07: "frame rate çok düşük"): every glass surface floats
 * over moving content, and a backdrop-filter re-blurs it on every frame. The surfaces read the
 * filter through `--pg-glass-filter`, which the phone sets to `none`, and draw the fade fill; no
 * phone rule writes a literal filter that would bypass the token.
 */
describe('phone glass draws no live blur', () => {
  const glass = readFileSync('dashboard/src/styles/phoneGlass.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('the phone scope turns the filter token off and fills with the fade', () => {
    const root = glass.match(/body\[data-phone-glass\]\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(root).toMatch(/--pg-glass-filter:\s*none;/);
    expect(root).toMatch(/--pg-surface:\s*var\(--pg-glass-fade\);/);
    expect(root).toMatch(/--pg-surface-thin:\s*var\(--pg-glass-fade\);/);
  });
  for (const f of FILES) {
    it(`${f}: every backdrop-filter goes through the token`, () => {
      const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const literal = (css.match(/backdrop-filter:\s*[^;]+;/g) ?? []).filter((d) => !/var\(--pg-glass-filter\)|none/.test(d));
      expect(literal).toEqual([]);
    });
  }
});
