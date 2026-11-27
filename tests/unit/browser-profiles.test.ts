/**
 * Each member's, and the project's, own browser profile (plan uye-kendi-tarayicisi C1, G1, G2).
 * AC2: profiles live only under ~/.dreamcontext/browsers, 0700, and a symlink anywhere on the way
 * is a refusal (no profile), never a path followed. AC5: list, off, held, no symlink followed.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ON_MARKER, OFF_MARKER, browsersRoot, dirBytes, ensureProfile, heldBy, identityOfMember, isOn, listProfiles, lockPid, mergedPrefs,
  prefsLocked, profileDir, removeProfile, setOn, type BrowserIdentity,
} from '../../src/lib/browser-profiles.js';
import { projectKey } from '../../src/lib/local-store.js';

let home: string;
let project: string;
let outside: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bp-home-'));
  project = mkdtempSync(join(tmpdir(), 'bp-proj-'));
  outside = mkdtempSync(join(tmpdir(), 'bp-out-'));
});
afterEach(() => {
  for (const d of [home, project, outside]) rmSync(d, { recursive: true, force: true });
});

const AYSE: BrowserIdentity = { kind: 'member', slug: 'ayse', scope: 'project' };
const GLOBAL_BOB: BrowserIdentity = { kind: 'member', slug: 'bob', scope: 'global' };
const PROJECT: BrowserIdentity = { kind: 'project' };

const mode = (p: string): number => statSync(p).mode & 0o777;

describe('profileDir (D3)', () => {
  it('a global member, a project member and the project each have their own folder under browsers/', () => {
    const key = projectKey(project);
    expect(profileDir(GLOBAL_BOB, project, home)).toBe(join(home, '.dreamcontext', 'browsers', 'members', 'bob'));
    expect(profileDir(AYSE, project, home)).toBe(join(home, '.dreamcontext', 'browsers', 'projects', key, 'members', 'ayse'));
    expect(profileDir(PROJECT, project, home)).toBe(join(home, '.dreamcontext', 'browsers', 'projects', key, 'project'));
  });

  it('an unsafe slug never becomes a path', () => {
    for (const slug of ['../x', 'a/b', 'A', '-x', 'x-', 'a--b', '']) {
      expect(() => profileDir({ kind: 'member', slug, scope: 'global' }, project, home)).toThrow();
      expect(ensureProfile({ kind: 'member', slug, scope: 'project' }, project, home)).toBeNull();
    }
  });
});

describe('identityOfMember', () => {
  it('a project member, a global member, an unknown name', () => {
    mkdirSync(join(project, '_dream_context', 'agents'), { recursive: true });
    writeFileSync(join(project, '_dream_context', 'agents', 'ayse.md'), '---\nname: ayse\n---\n');
    mkdirSync(join(home, '.dreamcontext', 'agents'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'agents', 'bob.md'), '---\nname: bob\n---\n');
    expect(identityOfMember('ayse', project, home)).toEqual(AYSE);
    expect(identityOfMember('bob', project, home)).toEqual(GLOBAL_BOB);
    expect(identityOfMember('nobody', project, home)).toBeNull();
    expect(identityOfMember('../ayse', project, home)).toBeNull();
  });
});

describe('ensureProfile (AC2, G1)', () => {
  it('creates every level 0700 and writes the five preferences 0600, keeping other keys', () => {
    const dir = ensureProfile(AYSE, project, home)!;
    expect(dir).toBe(profileDir(AYSE, project, home));
    for (let p = dir; p.startsWith(browsersRoot(home)); p = join(p, '..')) expect(mode(p)).toBe(0o700);
    const prefs = join(dir, 'Default', 'Preferences');
    expect(mode(prefs)).toBe(0o600);
    expect(prefsLocked(JSON.parse(readFileSync(prefs, 'utf-8')))).toBe(true);
    writeFileSync(prefs, JSON.stringify({ intl: { accept_languages: 'tr' }, signin: { allowed: true, other: 1 }, autofill: { profile_enabled: true } }));
    ensureProfile(AYSE, project, home);
    const after = JSON.parse(readFileSync(prefs, 'utf-8'));
    expect(prefsLocked(after)).toBe(true);
    expect(after.intl).toEqual({ accept_languages: 'tr' });
    expect(after.signin.other).toBe(1);
  });

  it('nothing is written in the project folder', () => {
    ensureProfile(AYSE, project, home);
    ensureProfile(PROJECT, project, home);
    setOn(PROJECT, project, true, home);
    expect(readdirSync(project)).toEqual([]);
  });

  it('a symlinked browsers/ folder is a refusal', () => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    symlinkSync(outside, browsersRoot(home));
    expect(ensureProfile(AYSE, project, home)).toBeNull();
    expect(ensureProfile(GLOBAL_BOB, project, home)).toBeNull();
    expect(readdirSync(outside)).toEqual([]);
  });

  it('a symlinked projects/<key>/ folder is a refusal, even one pointing inside browsers/', () => {
    const inside = ensureProfile(GLOBAL_BOB, project, home)!;
    mkdirSync(join(browsersRoot(home), 'projects'), { recursive: true });
    symlinkSync(join(inside, '..'), join(browsersRoot(home), 'projects', projectKey(project)));
    expect(ensureProfile(PROJECT, project, home)).toBeNull();
    expect(ensureProfile(AYSE, project, home)).toBeNull();
  });

  // The mutation check of AC2: the target is ANOTHER identity's profile inside browsers/, so the
  // realpath containment alone would pass it; only the lstat check refuses it.
  it("a member folder linked to another identity's profile is a refusal", () => {
    const bob = ensureProfile(GLOBAL_BOB, project, home)!;
    writeFileSync(join(bob, 'Cookies'), 'bob-logins');
    const members = join(browsersRoot(home), 'projects', projectKey(project), 'members');
    mkdirSync(members, { recursive: true });
    symlinkSync(bob, join(members, 'ayse'));
    expect(ensureProfile(AYSE, project, home)).toBeNull();
    expect(isOn(AYSE, project, home)).toBe(false);
    expect(setOn(AYSE, project, true, home)).toBe(false);
    expect(existsSync(join(bob, ON_MARKER))).toBe(false);
    expect(removeProfile(AYSE, project, home).ok).toBe(false);
    expect(readFileSync(join(bob, 'Cookies'), 'utf-8')).toBe('bob-logins');
  });

  it('a symlinked Preferences file is never written through', () => {
    const dir = ensureProfile(AYSE, project, home)!;
    const prefs = join(dir, 'Default', 'Preferences');
    rmSync(prefs);
    writeFileSync(join(outside, 'p.json'), '{}');
    symlinkSync(join(outside, 'p.json'), prefs);
    ensureProfile(AYSE, project, home);
    expect(readFileSync(join(outside, 'p.json'), 'utf-8')).toBe('{}');
  });

  it('a held profile keeps its preferences file as Chrome has it', () => {
    const dir = ensureProfile(AYSE, project, home)!;
    const prefs = join(dir, 'Default', 'Preferences');
    writeFileSync(prefs, '{"x":1}');
    symlinkSync(`host-${process.pid}`, join(dir, 'SingletonLock'));
    ensureProfile(AYSE, project, home);
    expect(readFileSync(prefs, 'utf-8')).toBe('{"x":1}');
  });
});

describe('mergedPrefs', () => {
  it('an unreadable body becomes the keys alone', () => {
    expect(prefsLocked(mergedPrefs('not json'))).toBe(true);
    expect(prefsLocked(mergedPrefs(null))).toBe(true);
    expect(prefsLocked({ signin: { allowed: false } })).toBe(false);
  });
});

describe('the switch (D4)', () => {
  it('ON by default (owner 2026-11-28: logins kept unless he says off); off and on move only the markers', () => {
    // No profile yet, or a lazily made one: ON.
    expect(isOn(AYSE, project, home)).toBe(true);
    expect(isOn(PROJECT, project, home)).toBe(true);
    ensureProfile(AYSE, project, home);
    expect(isOn(AYSE, project, home)).toBe(true);
    // Off makes the profile if needed and keeps the owner's "no" in it.
    expect(setOn(PROJECT, project, false, home)).toBe(true);
    expect(isOn(PROJECT, project, home)).toBe(false);
    expect(existsSync(join(profileDir(PROJECT, project, home), OFF_MARKER))).toBe(true);
    expect(setOn(AYSE, project, false, home)).toBe(true);
    expect(isOn(AYSE, project, home)).toBe(false);
    expect(setOn(AYSE, project, true, home)).toBe(true);
    expect(isOn(AYSE, project, home)).toBe(true);
    expect(existsSync(join(profileDir(AYSE, project, home), OFF_MARKER))).toBe(false);
    expect(existsSync(profileDir(AYSE, project, home))).toBe(true);
  });
});

describe('heldBy', () => {
  it("reads Chrome's SingletonLock link: a live pid holds, a dead one does not", () => {
    const dir = ensureProfile(AYSE, project, home)!;
    expect(heldBy(AYSE, project, home)).toBeNull();
    symlinkSync(`my-mac.local-${process.pid}`, join(dir, 'SingletonLock'));
    expect(heldBy(AYSE, project, home)).toEqual({ pid: process.pid });
    rmSync(join(dir, 'SingletonLock'));
    symlinkSync('my-mac.local-999999', join(dir, 'SingletonLock'));
    expect(heldBy(AYSE, project, home)).toBeNull();
    expect(lockPid('host-12')).toBe(12);
    expect(lockPid('host')).toBeNull();
  });
});

describe('listProfiles and removeProfile (AC5, G2)', () => {
  it('names every profile with its project, switch, size and holder', () => {
    const a = ensureProfile(AYSE, project, home)!;
    setOn(AYSE, project, false, home);
    setOn(PROJECT, project, true, home);
    ensureProfile(GLOBAL_BOB, project, home);
    writeFileSync(join(a, 'Cookies'), 'x'.repeat(5000));
    symlinkSync(`h-${process.pid}`, join(a, 'SingletonLock'));
    const rows = listProfiles(home);
    const byWho = Object.fromEntries(rows.map((r) => [r.identity.kind === 'member' ? r.identity.slug : 'project', r]));
    expect(Object.keys(byWho).sort()).toEqual(['ayse', 'bob', 'project']);
    expect(byWho.ayse).toMatchObject({ on: false, projectKey: projectKey(project), projectRoot: project, heldBy: { pid: process.pid } });
    expect(byWho.ayse.bytes).toBeGreaterThanOrEqual(5000);
    expect(byWho.project).toMatchObject({ on: true, heldBy: null });
    expect(byWho.bob.identity).toEqual(GLOBAL_BOB);
    expect(byWho.bob.projectKey).toBeUndefined();
  });

  it('the size walk and the removal never follow a symlink', () => {
    const dir = ensureProfile(AYSE, project, home)!;
    writeFileSync(join(outside, 'big'), 'y'.repeat(100_000));
    symlinkSync(outside, join(dir, 'escape'));
    expect(dirBytes(dir)).toBeLessThan(100_000);
    expect(removeProfile(AYSE, project, home)).toEqual({ ok: true, existed: true });
    expect(existsSync(dir)).toBe(false);
    expect(readFileSync(join(outside, 'big'), 'utf-8')).toHaveLength(100_000);
  });

  it('removes the profile and its switch together; refuses while a live Chrome holds it, naming it', () => {
    const dir = ensureProfile(AYSE, project, home)!;
    setOn(AYSE, project, true, home);
    symlinkSync(`h-${process.pid}`, join(dir, 'SingletonLock'));
    const r = removeProfile(AYSE, project, home);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toContain(String(process.pid));
    rmSync(join(dir, 'SingletonLock'));
    expect(removeProfile(AYSE, project, home)).toEqual({ ok: true, existed: true });
    // Removed is no profile, which is ON by default: `browser off` writes the off marker after it.
    expect(existsSync(dir)).toBe(false);
    expect(removeProfile(AYSE, project, home)).toEqual({ ok: true, existed: false });
    expect(lstatSync(browsersRoot(home)).isDirectory()).toBe(true);
  });
});
