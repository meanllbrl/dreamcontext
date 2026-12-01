import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HEADLESS_ENVELOPES } from '../../src/lib/t3-bridge/headless-envelope.js';
import { listAdapters } from '../../src/lib/agent-runtime/index.js';

const ROOT = join(__dirname, '..', '..');

describe('docs/tool-parity.md', () => {
  it('is what the generator writes', () => {
    expect(() => execFileSync(process.execPath, [join(ROOT, 'scripts', 'gen-tool-parity.mjs'), '--check'])).not.toThrow();
  });

  it('has a row for every headless surface', () => {
    const doc = readFileSync(join(ROOT, 'docs', 'tool-parity.md'), 'utf-8');
    for (const s of Object.keys(HEADLESS_ENVELOPES)) expect(doc).toContain(`| ${s} |`);
  });

  it('records the Codex sleep run as works or experimental', () => {
    const doc = readFileSync(join(ROOT, 'docs', 'tool-parity.md'), 'utf-8');
    expect(doc).toMatch(/\| Sleep \| works \| (works|experimental) \|/);
  });

  it('has one surface column per registered tool, under its label from the parity file', () => {
    const doc = readFileSync(join(ROOT, 'docs', 'tool-parity.md'), 'utf-8');
    const tools = (JSON.parse(readFileSync(join(ROOT, 'docs', 'tool-parity.json'), 'utf-8')) as { tools: Array<{ id: string; label: string }> }).tools;
    for (const a of listAdapters()) {
      const t = tools.find((x) => x.id === a.id);
      expect([a.id, !!t]).toEqual([a.id, true]);
      expect(doc).toContain(`On ${t!.label}`);
    }
  });

  it('reads surface states from the adapters, never from TypeScript', () => {
    const gen = readFileSync(join(ROOT, 'scripts', 'gen-tool-parity.mjs'), 'utf-8');
    expect(gen).not.toMatch(/headless-envelope\.ts|\.ts['"]/);
    expect(gen).toContain('capabilities.json');
  });
});
