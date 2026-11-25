import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { slugPath } from '../../dashboard/src/lib/knowledgeUrl';

// The server matches `*slug` on url.pathname and runs ONE decodeURIComponent on it
// (src/server/router.ts); this mirrors that path through a real URL.
function serverSlug(slug: string, suffix = ''): string {
  const url = new URL(`http://x/api/knowledge/${slugPath(slug)}${suffix}`);
  const raw = url.pathname.slice('/api/knowledge/'.length, suffix ? -suffix.length : undefined);
  return decodeURIComponent(raw);
}

describe('slugPath: a knowledge slug in a request path', () => {
  const shapes = ['c#-notes', 'faq?', '100%-done', 'a%2Fb', 'with space', 'design/DESIGN', 'archive/2.memory-2026-h2', 'diagrams/system/recall/recall.excalidraw', 'research/q?#%'];
  for (const s of shapes) {
    it(`${s} reaches the server unchanged`, () => {
      expect(serverSlug(s)).toBe(s);
      expect(serverSlug(s, '/body')).toBe(s);
    });
  }
  it('keeps / as the separator', () => {
    expect(slugPath('features/bank-sync')).toBe('features/bank-sync');
  });
});

describe('every knowledge request path goes through slugPath', () => {
  const files = ['dashboard/src/hooks/useKnowledge.ts', 'dashboard/src/pages/knowledge/useAutosave.ts', 'dashboard/src/components/sleepy/DocContent.tsx'];
  for (const f of files) {
    it(`${f} builds no raw /knowledge/\${…} path`, () => {
      const src = readFileSync(join(process.cwd(), f), 'utf-8');
      const raw = src.match(/`\/knowledge(?:-assets)?\/\$\{(?!slugPath\()/g) ?? [];
      expect(raw).toEqual([]);
    });
  }
});
