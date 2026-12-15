import { mkdirSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ModelFileRule } from '../../src/lib/embeddings/model-files.js';

/**
 * Put a model on disk that passes the integrity check (src/lib/embeddings/model-files.ts) without
 * its real bytes: big files are sparse (truncate, no data written), JSON files hold one key.
 * `dir` is always under a test's own temp HOME: build it from that HOME, never from a module value.
 */
export function writeFakeModel(dir: string, rules: readonly ModelFileRule[], only?: readonly string[]): void {
  for (const rule of rules) {
    if (only && !only.includes(rule.file)) continue;
    const p = join(dir, rule.file);
    mkdirSync(dirname(p), { recursive: true });
    if (rule.json) writeFileSync(p, JSON.stringify({ model_type: 'fake' }));
    else {
      writeFileSync(p, '');
      truncateSync(p, rule.minBytes);
    }
  }
}
