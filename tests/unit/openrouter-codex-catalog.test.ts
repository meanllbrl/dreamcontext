/**
 * The model list an OpenRouter run hands Codex, so the model runs at its real window
 * (`src/lib/openrouter/codex-catalog.ts`).
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CODEX_BASE_INSTRUCTIONS } from '../../src/lib/openrouter/codex-base-instructions.js';
import { codexCatalogFor, codexTakesCatalog, writeRunCatalog } from '../../src/lib/openrouter/codex-catalog.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dc-or-cat-')); mkdirSync(join(dir, '.dreamcontext')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('the row', () => {
  it('carries the model\'s own size as both the window and its cap, and Codex\'s own base instructions', () => {
    const [row] = codexCatalogFor('a/b', 200_000).models;
    expect(row).toMatchObject({ slug: 'a/b', context_window: 200_000, max_context_window: 200_000, effective_context_window_percent: 95 });
    // An own compaction limit would override the 90% Codex derives from the window.
    expect(row).not.toHaveProperty('auto_compact_token_limit');
    expect(row!.model_messages).toEqual({ instructions_template: CODEX_BASE_INSTRUCTIONS });
  });
  it('the instructions are Codex\'s prompt.md byte for byte (rust-v0.177.4)', () => {
    expect(createHash('sha256').update(CODEX_BASE_INSTRUCTIONS).digest('hex')).toBe('ac8ae107a0d72fe3476b430afb161ea4e67da2e446d778aefc44828160559807');
  });
  it('a model whose size nobody knows gets no list', () => {
    expect(writeRunCatalog(dir, 'a/b', null)).toBeNull();
    expect(writeRunCatalog(dir, 'a/b', 0)).toBeNull();
    const file = writeRunCatalog(dir, 'a/b', 32_000)!;
    expect(JSON.parse(readFileSync(file, 'utf-8')).models).toHaveLength(1);
  });
});

describe.skipIf(process.platform === 'win32')('codexTakesCatalog', () => {
  /** A stand-in Codex: notes each call, then exits as told. */
  const fake = (exit: number, says = ''): string => {
    const bin = join(dir, 'codex');
    writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${join(dir, 'calls')}"\necho "${says}" >&2\nexit ${exit}\n`);
    chmodSync(bin, 0o755);
    return bin;
  };
  const ask = (bin: string): boolean => codexTakesCatalog({ bin, file: join(dir, 'm.json'), env: { PATH: process.env.PATH }, cwd: dir, home: dir });
  const calls = (): number => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf-8').trim().split('\n').length : 0);

  it('asks an installed Codex once, and again after it is replaced', () => {
    const bin = fake(0);
    expect(ask(bin)).toBe(true);
    expect(ask(bin)).toBe(true);
    expect(calls()).toBe(1);
    fake(1, 'Error: failed to parse model_catalog_json path m.json as JSON: missing field x');
    expect(ask(bin)).toBe(false);
    expect(ask(bin)).toBe(false);
    expect(calls()).toBe(2);
  });
  it('a failure that is not about the list (a typo in config.toml) is not remembered', () => {
    const bin = fake(1, 'Error: config.toml:1:11: invalid basic string');
    expect(ask(bin)).toBe(false);
    expect(ask(bin)).toBe(false);
    expect(calls()).toBe(2);
    expect(existsSync(join(dir, '.dreamcontext', 'codex-catalog-check.json'))).toBe(false);
  });
  it('a Codex that did not answer is no verdict: nothing is remembered', () => {
    expect(ask(join(dir, 'missing'))).toBe(false);
    expect(existsSync(join(dir, '.dreamcontext', 'codex-catalog-check.json'))).toBe(false);
  });
});
