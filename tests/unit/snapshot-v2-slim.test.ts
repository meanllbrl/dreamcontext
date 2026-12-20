import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generateSnapshot } from '../../src/cli/commands/snapshot.js';
import { createInsight } from '../../src/lib/lab/store.js';
import { writePeople } from '../../src/lib/people-store.js';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';

/**
 * talimat-sadelestirme (2026-12-20): a memory V2 snapshot drops what a line restated (a task
 * override's long status list, a feature's derivable path, template demo insights by name, the
 * long tasks filter line, the owner's advice in the budget note) and keeps every key, kind, name
 * and command. A V1 brain renders exactly as before.
 */
let root: string;

function brain(): void {
  root = mkdtempSync(join(tmpdir(), 'dc-v2-slim-'));
  for (const d of ['core', 'knowledge/features', 'people', 'state', 'overrides']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'core', '0.soul.md'), '# Soul\n', 'utf-8');
  writeFileSync(join(root, 'core', '2.memory.md'), '# Memory\n', 'utf-8');
  writePeople(root, { ada: { name: 'Ada', emails: ['ada@slim.invalid'] } });
  writeFileSync(join(root, 'people', 'ada.md'), '---\nname: ada\ntype: person\n---\n\n# Person\n', 'utf-8');
  writeFileSync(join(root, 'overrides', 'task.md'), [
    '---', 'statuses:',
    '  - { name: Planned, key: planned, kind: open, parent: todo, order: 5 }',
    '  - { name: Cancelled, key: cancelled, kind: cancelled, parent: completed, order: 99 }',
    '---', '',
  ].join('\n'), 'utf-8');
  writeFileSync(join(root, 'knowledge', 'features', 'share-links.md'), '---\nname: share-links\ntype: feature\nstatus: active\n---\n\n# Share links\n', 'utf-8');
  createInsight(root, { slug: 'demo-mrr', title: 'Demo: MRR', unit: 'USD', group: 'Revenue' });
  createInsight(root, { slug: 'signups', title: 'Daily Signups', unit: 'users', group: 'Growth' });
}

beforeEach(brain);
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('memory V2 snapshot: one line where a line restated its pointer', () => {
  it('keeps every status key and kind of the override in two lines', () => {
    writeMemoryV2Mark(root, { by: 'test' });
    const s = generateSnapshot(root);
    for (const k of ['`todo`', '`planned`', '`in_progress`', '`in_review`', '`completed`', '`cancelled`']) expect(s).toContain(k);
    expect(s).toContain('Kinds: open = queued, not started');
    expect(s).toContain('cancelled = abandoned / superseded / obsoleted');
    expect(s).toContain('NOT to `in_review "confirm close"`');
    expect(s).not.toContain('- `planned` — Planned (kind: open');
  });

  it('names a feature with its status, the folder once in the footer', () => {
    writeMemoryV2Mark(root, { by: 'test' });
    const s = generateSnapshot(root);
    expect(s).toContain('- **share-links** (active)');
    expect(s).not.toContain('-> _dream_context/knowledge/features/share-links.md');
    expect(s).toContain('PRDs live in `_dream_context/knowledge/features/`');
  });

  it('counts template demos, still names a real stale insight', () => {
    writeMemoryV2Mark(root, { by: 'test' });
    const s = generateSnapshot(root);
    expect(s).toContain('1 template demo insight(s)');
    expect(s).not.toContain('`demo-mrr`');
    expect(s).toContain('`signups`');
  });

  it('a short tasks footer that still names the search and the browse command', () => {
    writeMemoryV2Mark(root, { by: 'test' });
    writeFileSync(join(root, 'state', 'fix-login.md'), '---\nname: Fix login\nstatus: in_progress\npriority: high\n---\n\n## Why\nx\n', 'utf-8');
    const s = generateSnapshot(root);
    expect(s).toContain('`dreamcontext memory recall "<q>" --types task`');
    expect(s).toContain('`dreamcontext tasks list [-s <status>]`, filters in `--help`');
  });

  it('a V1 brain keeps the long forms', () => {
    const s = generateSnapshot(root);
    expect(s).toContain('- `planned` — Planned (kind: open');
    expect(s).toContain('-> _dream_context/knowledge/features/share-links.md');
    expect(s).toContain('`demo-mrr`');
  });
});
