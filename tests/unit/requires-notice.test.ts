/**
 * Plan hafiza-v2-ayar D9/C9: the team warning block an older CLI shows, written once after the
 * mark, stripped by this CLI. Fictional soul.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REQUIRES_CLOSE, REQUIRES_LINE, REQUIRES_OPEN, hasRequiresNotice, requiresBlock, setRequiresNotice, stripRequiresNotice, withRequiresNotice,
} from '../../src/lib/requires-notice.js';
import { auditCoreFileSizes, stripOldCliNotices, stripUpdateNotice } from '../../src/lib/core-index.js';

const SOUL = `---
name: "fixture"
type: soul
---

## Project Identity

A fictional project.
`;

let dir: string;
let root: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-requires-'));
  root = join(dir, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the block', () => {
  it('sits right after the frontmatter and names 0.50.6', () => {
    const out = withRequiresNotice(SOUL);
    expect(out.startsWith(`---\nname: "fixture"\ntype: soul\n---\n${REQUIRES_OPEN}`)).toBe(true);
    expect(REQUIRES_LINE).toContain('0.50.6');
    expect(REQUIRES_LINE).not.toContain('—');
    expect(hasRequiresNotice(out)).toBe(true);
  });

  it('is stripped back to the soul byte for byte', () => {
    expect(stripRequiresNotice(withRequiresNotice(SOUL))).toBe(SOUL);
    expect(stripRequiresNotice(SOUL)).toBe(SOUL);
  });

  it('is replaced, never doubled, on a second write', () => {
    const once = withRequiresNotice(SOUL, '0.50.6');
    const again = withRequiresNotice(once, '0.51.0');
    expect(again.split(REQUIRES_OPEN).length).toBe(2);
    expect(again).toContain('0.51.0');
    expect(withRequiresNotice(once, '0.50.6')).toBe(once);
  });

  it('goes on top of a soul with no frontmatter', () => {
    expect(withRequiresNotice('# Soul\n')).toBe(`${requiresBlock()}\n# Soul\n`);
  });

  it('is not the update-notice marker any released CLI strips', () => {
    const out = withRequiresNotice(SOUL);
    expect(stripUpdateNotice(out)).toBe(out);
    expect(REQUIRES_OPEN).not.toContain('update-notice');
    expect(REQUIRES_CLOSE).toBe('<!-- /dc:requires -->');
  });

  it('is excluded from the core size audit, like the update notice', () => {
    const big = withRequiresNotice(SOUL);
    expect(stripOldCliNotices(big)).toBe(SOUL);
    writeFileSync(join(root, 'core', '0.soul.md'), big);
    const audit = auditCoreFileSizes(root).find((a) => a.relPath.endsWith('0.soul.md'));
    expect(audit?.chars).toBe(SOUL.length);
  });
});

describe('setRequiresNotice', () => {
  it('writes once, then reports unchanged', () => {
    writeFileSync(join(root, 'core', '0.soul.md'), SOUL);
    expect(setRequiresNotice(root)).toBe('written');
    const text = readFileSync(join(root, 'core', '0.soul.md'), 'utf-8');
    expect(hasRequiresNotice(text)).toBe(true);
    expect(setRequiresNotice(root)).toBe('unchanged');
    expect(readFileSync(join(root, 'core', '0.soul.md'), 'utf-8')).toBe(text);
  });

  it('never writes through a linked soul', () => {
    const elsewhere = join(dir, 'soul-elsewhere.md');
    writeFileSync(elsewhere, SOUL);
    symlinkSync(elsewhere, join(root, 'core', '0.soul.md'));
    expect(setRequiresNotice(root)).toBe('refused');
    expect(readFileSync(elsewhere, 'utf-8')).toBe(SOUL);
  });

  it('reports a missing soul', () => {
    expect(setRequiresNotice(root)).toBe('missing');
  });
});
