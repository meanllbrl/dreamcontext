import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { renderRepeatedErrors } from '../../src/lib/sleep-learns.js';
import { renderSuperBlocks } from '../../src/lib/sleep-super.js';
import { formatReflection } from '../../src/lib/reflection.js';

/**
 * Plan core-ekrani-v2 C11 (brief hafiza-artik-kok 3): on V2 no agent or skill text and no packet
 * renderer sends a write to `2.memory.md`; a decision, fact, value or known issue is a record
 * (`memory write`). A line may still READ it, move a bullet out of it into a record, or name it
 * behind "on a V1 brain". The V1 copies under `assets/memory-v1/` are not scanned.
 */

const REPO = join(__dirname, '..', '..');
const WRITE = /\b(write|writes|add|adds|append|enters|promote|promotion|routing|→|target file)\b|\| `2\.memory\.md` \|/i;
const ALLOWED = /V1 brain|on V1\b|never a `2\.memory\.md`|never `2\.memory\.md`|bullet (?:to|into) a record|turn a `2\.memory\.md` bullet|instead of `2\.memory\.md`|demotes|renders|Read `|wc -c|no LIFO|do NOT hand-edit|until its notes are carried|replacing a `2\.memory\.md` bullet|ceiling|slot 1|the bullets of|--supersedes <bullet id>|no longer has a LIFO/i;

function mdFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...mdFiles(p));
    else if (name.endsWith('.md')) out.push(p);
  }
  return out;
}

export function writeLines(text: string): string[] {
  return text.split('\n').filter((l) => l.includes('2.memory') && WRITE.test(l) && !ALLOWED.test(l));
}

describe('V2 write homes (C11)', () => {
  it('no V2 agent or skill text sends a write to 2.memory.md', () => {
    const files = [
      ...mdFiles(join(REPO, 'agents')),
      ...readdirSync(REPO).filter((d) => d.startsWith('skill')).flatMap((d) => mdFiles(join(REPO, d))),
    ];
    const hits: string[] = [];
    for (const f of files) {
      for (const l of writeLines(readFileSync(f, 'utf-8'))) hits.push(`${relative(REPO, f)}: ${l.trim().slice(0, 160)}`);
    }
    expect(hits).toEqual([]);
  });

  it('the scan finds the old wording (it is not blind)', () => {
    expect(writeLines('write ONE Known Issues line per error in `2.memory.md`: the error, the fix').length).toBe(1);
    expect(writeLines('| Technical decision worth preserving | `2.memory.md` | Technical Decisions | two-observation |').length).toBe(1);
  });

  it('the V2 packet renderers name a record, never 2.memory.md, as the home', () => {
    const errors = renderRepeatedErrors([{ line: 'command not found: timeout', sessions: ['s1', 's2'], days: 2, since: '2026-12-01', known: false } as never]).join('\n');
    expect(errors).toMatch(/memory write/);
    expect(errors).not.toMatch(/Known Issues line/);
    const sup = renderSuperBlocks([], null, { v2: true }).join('\n');
    expect(sup).toMatch(/memory write --kind decision/);
    expect(sup).not.toMatch(/Technical Decisions/);
    const refl = formatReflection({ candidates: [{ term: 'x', sessionCount: 3, totalOccurrences: 4 }] } as never, { v2: true });
    expect(refl).not.toMatch(/2\.memory\.md/);
  });

  it('a V1 brain keeps its homes', () => {
    expect(renderSuperBlocks([], null).join('\n')).toMatch(/Technical Decisions/);
    expect(formatReflection({ candidates: [{ term: 'x', sessionCount: 3, totalOccurrences: 4 }] } as never)).toMatch(/2\.memory\.md/);
  });
});
