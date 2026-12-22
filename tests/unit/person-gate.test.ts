import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closedGateLine, personGate, personRulesRel, personRulesViewRel, projectOwnerSlug } from '../../src/lib/person-gate.js';
import { ensureMeFile } from '../../src/lib/rules-store.js';

/**
 * The person gate (plan kural-yeri C5, decision 5). Fictional people: Ayla (owner) and Kerem (teammate).
 * The active person is pinned through DREAMCONTEXT_PERSON so no machine git identity leaks in.
 */

let tmp: string;
let home: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-person-gate-'));
  home = join(tmp, 'home');
  root = join(tmp, 'orchard', '_dream_context');
  mkdirSync(join(root, 'people'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, 'people', 'people.json'), JSON.stringify({
    version: 1,
    people: {
      'ayla-test': { name: 'Ayla Test', emails: ['ayla@orchard.test'], role: 'owner' },
      'kerem-test': { name: 'Kerem Test', emails: ['kerem@orchard.test'] },
    },
  }));
});
afterEach(() => { delete process.env.DREAMCONTEXT_PERSON; rmSync(tmp, { recursive: true, force: true }); });

describe('personGate', () => {
  it('opens for the active person whose roster email is in me.json', () => {
    ensureMeFile(home, 'ayla@orchard.test');
    process.env.DREAMCONTEXT_PERSON = 'ayla-test';
    expect(personGate(root, home)).toBe('ayla-test');
  });

  it('is closed for an active person whose email is not this machine\'s', () => {
    ensureMeFile(home, 'ayla@orchard.test');
    process.env.DREAMCONTEXT_PERSON = 'kerem-test';
    expect(personGate(root, home)).toBeNull();
  });

  it('is closed with no me.json, a me.json naming no email, or no roster', () => {
    process.env.DREAMCONTEXT_PERSON = 'ayla-test';
    expect(personGate(root, home)).toBeNull();
    ensureMeFile(home, null);
    expect(personGate(root, home)).toBeNull();
    rmSync(join(root, 'people'), { recursive: true });
    expect(personGate(root, home)).toBeNull();
  });

  it('never throws on a corrupt roster or a linked me dir', () => {
    ensureMeFile(home, 'ayla@orchard.test');
    process.env.DREAMCONTEXT_PERSON = 'ayla-test';
    writeFileSync(join(root, 'people', 'people.json'), '{"people": [');
    expect(personGate(root, home)).toBeNull();
    const other = join(tmp, 'home2');
    mkdirSync(other, { recursive: true });
    const outside = mkdtempSync(join(tmpdir(), 'dc-person-gate-out-'));
    writeFileSync(join(outside, 'me.json'), JSON.stringify({ emails: ['ayla@orchard.test'] }));
    mkdirSync(join(other, '.dreamcontext'), { recursive: true });
    symlinkSync(outside, join(other, '.dreamcontext', 'me'));
    expect(personGate(root, other)).toBeNull();
    rmSync(outside, { recursive: true, force: true });
  });
});

describe('paths and the closed-gate line', () => {
  it('builds person paths only for safe slugs', () => {
    expect(personRulesRel('ayla-test')).toBe('people/ayla-test/rules.json');
    expect(personRulesViewRel('ayla-test')).toBe('people/ayla-test/rules.md');
    expect(() => personRulesRel('../x')).toThrow();
  });

  it('names whoami --set when a person store exists and the gate is closed', () => {
    mkdirSync(join(root, 'people', 'ayla-test'), { recursive: true });
    writeFileSync(join(root, 'people', 'ayla-test', 'rules.json'), JSON.stringify({ version: 1, rules: [] }));
    process.env.DREAMCONTEXT_PERSON = 'kerem-test';
    ensureMeFile(home, 'kerem-other@orchard.test');
    const line = closedGateLine(root, home);
    expect(line).toContain('people/ayla-test/rules.json');
    expect(line).toContain('dreamcontext people whoami --set');
    expect(line).not.toContain(String.fromCharCode(0x2014));
  });

  it('is silent when the gate is open or no store exists', () => {
    ensureMeFile(home, 'ayla@orchard.test');
    process.env.DREAMCONTEXT_PERSON = 'ayla-test';
    expect(closedGateLine(root, home)).toBeNull();
    process.env.DREAMCONTEXT_PERSON = 'kerem-test';
    expect(closedGateLine(root, home)).toBeNull();
  });

  it('knows the project owner from a solo roster or the owner role', () => {
    expect(projectOwnerSlug(root)).toBe('ayla-test');
  });
});
