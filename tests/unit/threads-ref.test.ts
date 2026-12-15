/**
 * Threads refs (plan threads C2): `<vault>:<author>:<postId>`, parsed strictly against the
 * registered vaults. Invented projects only.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { formatRef, parseRef, resolvePostRef, splitRef } from '../../src/lib/threads/ref.js';
import { appendPostEntry, appendThreadEntry } from '../../src/lib/automations/threads.js';

let tmp: string;
let home: string;
let project: string;
let root: string;
const prevHome = process.env.HOME;
const STAMP = '2026-12-01T10:00:00.000Z';

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-threads-ref-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orbit-garden');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'automations'), { recursive: true });
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  process.env.HOME = home;
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'Orbit Garden', path: project }] }));
});

afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

describe('splitRef / formatRef', () => {
  it('splits at the first two colons; the ISO stamp keeps its own', () => {
    expect(splitRef(`Orbit Garden:_super:${STAMP}`)).toEqual({ vault: 'Orbit Garden', author: '_super', postId: STAMP });
    expect(formatRef('Orbit Garden', 'scribe-zeta', STAMP)).toBe(`Orbit Garden:scribe-zeta:${STAMP}`);
  });

  it('refuses every malformed shape', () => {
    for (const bad of [
      '', 'Orbit Garden', `:_super:${STAMP}`, `Orbit Garden::${STAMP}`, 'Orbit Garden:_super:2026-12-01',
      'Orbit Garden:_super:2026-12-01T10:00:00Z', `Orbit Garden:Bad_Author:${STAMP}`, `Orbit Garden:../x:${STAMP}`,
      `Orbit Garden:super:${STAMP}\n`, `Orbit Garden:_super:${STAMP}:extra`, 42, null,
    ]) {
      expect(splitRef(bad)).toBeNull();
    }
  });
});

describe('parseRef', () => {
  it('accepts a registered vault only', () => {
    expect(parseRef(`Orbit Garden:_super:${STAMP}`, home)).not.toBeNull();
    expect(parseRef(`Nowhere Corp:_super:${STAMP}`, home)).toBeNull();
    expect(parseRef(`__global__:_super:${STAMP}`, home)).toBeNull();
  });
});

describe('resolvePostRef', () => {
  it('a post record resolves to source post', () => {
    const e = appendPostEntry(root, '_super', { title: 'Hello', text: '', now: new Date(STAMP), home });
    expect(resolvePostRef(`Orbit Garden:_super:${e.runId}`, home)).toMatchObject({ root, author: '_super', postId: STAMP, source: 'post', vault: 'Orbit Garden' });
  });

  it('a legacy run resolves to source run, even with an overlay record of the same id', () => {
    const runId = '2026-12-02T09:00:00.000Z';
    appendThreadEntry(root, 'daily-brief', { runId, kind: 'agent', text: 'news', via: 'cli', now: new Date(runId) });
    appendPostEntry(root, 'daily-brief', { postId: runId, role: 'user', text: 'thanks', home });
    expect(resolvePostRef(`Orbit Garden:daily-brief:${runId}`, home)).toMatchObject({ author: 'daily-brief', postId: runId, source: 'run' });
  });

  it('null for nothing there or an unregistered vault', () => {
    expect(resolvePostRef(`Orbit Garden:_super:${STAMP}`, home)).toBeNull();
    expect(resolvePostRef(`Nowhere Corp:_super:${STAMP}`, home)).toBeNull();
  });
});
