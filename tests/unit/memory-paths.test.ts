import { describe, it, expect } from 'vitest';
import {
  MEMORY_ROOTS, MEMORY_TREE, isKnownPath, isPersonRoot, loadWhenFor, normalizePath, pathCovers, splitPaths, treeText,
} from '../../src/lib/memory-paths.js';

describe('memory-paths: the event tree (C2)', () => {
  it('has the five roots and the leaves of decision 2', () => {
    expect([...MEMORY_ROOTS]).toEqual(['design', 'engineering', 'writing', 'communication', 'presentation']);
    expect(Object.keys(MEMORY_TREE.design!)).toEqual(['ux', 'ui', 'creative', 'video']);
    expect(Object.keys(MEMORY_TREE.engineering!)).toEqual(['code', 'test', 'release', 'security', 'agents', 'payments']);
    expect(Object.keys(MEMORY_TREE.writing!)).toEqual(['email', 'copy', 'docs']);
    expect(Object.keys(MEMORY_TREE.communication!)).toEqual(['owner', 'team', 'question']);
    expect(Object.keys(MEMORY_TREE.presentation!)).toEqual(['report', 'plan', 'board', 'mockup']);
    for (const leaves of Object.values(MEMORY_TREE)) for (const d of Object.values(leaves)) expect(d.length).toBeGreaterThan(5);
  });

  it('normalizes case and slashes, refuses unknown and deeper paths', () => {
    expect(normalizePath(' /Design/UI/ ')).toBe('design/ui');
    expect(normalizePath('engineering')).toBe('engineering');
    expect(normalizePath('design/nope')).toBeNull();
    expect(normalizePath('design/ui/extra')).toBeNull();
    expect(normalizePath('')).toBeNull();
    expect(normalizePath('constructor')).toBeNull();
    expect(normalizePath('design/toString')).toBeNull();
    expect(isKnownPath('writing/docs')).toBe(true);
    expect(isKnownPath('writing/doc')).toBe(false);
  });

  it('covers by whole segment only', () => {
    expect(pathCovers('design', 'design/ui')).toBe(true);
    expect(pathCovers('design/ui', 'design/ui')).toBe(true);
    expect(pathCovers('design/u', 'design/ui')).toBe(false);
    expect(pathCovers('design/ui', 'design')).toBe(false);
    expect(pathCovers('engineering', 'design/ui')).toBe(false);
  });

  it('splits known (normalized, deduped, ordered) from unknown (verbatim)', () => {
    expect(splitPaths(['Design/UI', 'design/ui', 'design/nope', 'engineering'])).toEqual({ known: ['design/ui', 'engineering'], unknown: ['design/nope'] });
    expect(splitPaths(undefined)).toEqual({ known: [], unknown: [] });
    expect(splitPaths(null)).toEqual({ known: [], unknown: [] });
  });

  it('prints the tree, derives loadWhen and names the person roots', () => {
    const t = treeText();
    expect(t.split('\n')).toHaveLength(5);
    expect(t).toContain('engineering/ code, test, release, security, agents, payments');
    expect(loadWhenFor(['design/ui'])).toBe(MEMORY_TREE.design!.ui);
    expect(loadWhenFor(['design/ui', 'design/ui', 'bogus'])).toBe(MEMORY_TREE.design!.ui);
    expect(loadWhenFor(['writing']).split('; ')).toHaveLength(3);
    expect(isPersonRoot('communication/owner')).toBe(true);
    expect(isPersonRoot('presentation')).toBe(true);
    expect(isPersonRoot('engineering/code')).toBe(false);
    expect(isPersonRoot('communication/nope')).toBe(false);
    // Messages to other people (the product's users, the team) are the project's, never his taste.
    expect(isPersonRoot('communication/question')).toBe(true);
    expect(isPersonRoot('presentation/mockup')).toBe(true);
    expect(isPersonRoot('communication/team')).toBe(false);
    expect(isPersonRoot('communication')).toBe(false);
  });
});
