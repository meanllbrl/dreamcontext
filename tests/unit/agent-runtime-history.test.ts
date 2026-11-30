/**
 * The neutral history reader (plan gemini-esitlik D4, D15, S3) over fake adapters in a temp home:
 * id checks before any join, lstat + realpath containment, project scoping, the cwd fill and the
 * excluded count, Claude's folder-per-project layout, translation, and the two-step redaction
 * (credential shapes, then known values) with a 40-hex SHA surviving.
 *
 * Also the drift test for the contract's mirror of board-scope's credential lists (D18's
 * SHORT_READ_POLICY.readDeny).
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentAdapter, HistoryApi } from '../../src/lib/agent-runtime/contract.js';
import {
  CREDENTIAL_ANYWHERE_MIRROR,
  CREDENTIAL_HOME_DIRS_MIRROR,
  CREDENTIAL_HOME_FILES_MIRROR,
  SHORT_READ_POLICY,
  credentialReadDeny,
  shortReadPolicy,
} from '../../src/lib/agent-runtime/contract.js';
import {
  HISTORY_ID_RE,
  excludedNote,
  listSessions,
  projectSlug,
  readSession,
  recordedCwdOf,
  redactHistory,
} from '../../src/lib/agent-runtime/core/history.js';
import {
  CREDENTIAL_ANYWHERE,
  CREDENTIAL_HOME_DIRS,
  CREDENTIAL_HOME_FILES,
  credentialReadDenies,
} from '../../src/lib/automations/board-scope.js';
import { realPath } from '../../src/lib/real-path.js';

let home: string;
let project: string;
let other: string;
let linked: string;
beforeEach(() => {
  home = realPath(mkdtempSync(join(tmpdir(), 'dc-hist-home-')));
  project = realPath(mkdtempSync(join(tmpdir(), 'dc-hist-proj-')));
  other = realPath(mkdtempSync(join(tmpdir(), 'dc-hist-other-')));
  linked = realPath(mkdtempSync(join(tmpdir(), 'dc-hist-linked-')));
});
afterEach(() => { for (const d of [home, project, other, linked]) rmSync(d, { recursive: true, force: true }); });

function fakeAdapter(id: string, history: HistoryApi, storedIds: string[] = []): AgentAdapter {
  return {
    id, label: id, vendor: 'test', storedIds,
    capabilities: { capabilities: {}, surfaces: {} },
    accounts: async () => [], models: async () => [], familyOrder: ['f'],
    runHeadless: () => { throw new Error('not in this test'); },
    classify: () => ({ kind: 'success' }),
    history,
    permissions: { map: () => ({ refused: 'test' }) },
    text: (s) => s,
  };
}

const line = (o: Record<string, unknown>) => JSON.stringify(o);
function transcript(path: string, lines: Array<Record<string, unknown>>, mtime?: number): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, lines.map(line).join('\n') + '\n');
  if (mtime) utimesSync(path, mtime / 1000, mtime / 1000);
}
const turn = (id: string, cwd: string | undefined, text: string) => ({ type: 'user', sessionId: id, uuid: `${id}-u`, timestamp: '2026-11-30T10:00:00.000Z', ...(cwd ? { cwd } : {}), message: { role: 'user', content: text } });

/** Claude-shaped: one folder per project under `<home>/.claude/projects`. */
const claudeLike = () => fakeAdapter('alpha', { sources: (h) => [join(h, '.claude', 'projects')] });
/** Gemini-shaped: one flat folder; a transcript with no cwd gets it from a registry map. */
function flatLike(registry: Record<string, string> = {}) {
  return fakeAdapter('beta', {
    sources: (h) => [join(h, '.dreamcontext', 't3', 'transcripts')],
    cwdOf: (sid) => registry[sid] ?? null,
  }, ['beta-old']);
}
const flatDir = () => join(home, '.dreamcontext', 't3', 'transcripts');
const claudeDir = (root: string) => join(home, '.claude', 'projects', projectSlug(root));

describe('history ids (S3 step 1)', () => {
  it('accepts session ids and refuses anything that could be a path', () => {
    for (const ok of ['3f2a9c1e-1234-4abc-9def-0123456789ab', 'thread_01', 'A']) expect([ok, HISTORY_ID_RE.test(ok)]).toEqual([ok, true]);
    for (const bad of ['', '../x', 'a/b', '.hidden', '-x', 'x.jsonl', 'a b', 'x'.repeat(129)]) expect([bad, HISTORY_ID_RE.test(bad)]).toEqual([bad, false]);
  });

  it('readSession refuses a malformed id before looking anywhere', () => {
    const a = fakeAdapter('alpha', { sources: () => { throw new Error('sources must not be asked'); } });
    expect(readSession('../etc/passwd', { projectRoot: project, home, adapters: [a] })).toBeNull();
  });
});

describe('listSessions and readSession', () => {
  it('reads Claude\'s folder-per-project layout by slug, scoped to this project', () => {
    const a = claudeLike();
    transcript(join(claudeDir(project), 's1.jsonl'), [turn('s1', project, 'hello')]);
    transcript(join(claudeDir(other), 's2.jsonl'), [turn('s2', other, 'not yours')]);
    const list = listSessions({ projectRoot: project, home, adapters: [a] });
    expect(list.sessions.map((s) => [s.id, s.tool, s.cwd, s.cwdFrom])).toEqual([['s1', 'alpha', project, 'file']]);
    expect(readSession('s2', { projectRoot: project, home, adapters: [a] })).toBeNull();
    expect(readSession('s1', { projectRoot: project, home, adapters: [a] })?.text).toContain('hello');
  });

  it('finds a project folder by its recorded cwd when the slug misses', () => {
    const a = claudeLike();
    transcript(join(home, '.claude', 'projects', 'renamed-folder', 's3.jsonl'), [turn('s3', project, 'found by cwd')]);
    expect(listSessions({ projectRoot: project, home, adapters: [a] }).sessions.map((s) => s.id)).toEqual(['s3']);
  });

  it('serves a linked repo\'s session and a subfolder of the project, never another project', () => {
    const a = flatLike();
    transcript(join(flatDir(), 'l1.jsonl'), [turn('l1', linked, 'in the linked repo')]);
    transcript(join(flatDir(), 'p1.jsonl'), [turn('p1', join(project, 'src'), 'in a subfolder')]);
    transcript(join(flatDir(), 'o1.jsonl'), [turn('o1', other, 'elsewhere')]);
    transcript(join(flatDir(), 'x1.jsonl'), [turn('x1', `${project}-sibling`, 'a sibling with the same prefix')]);
    const ids = listSessions({ projectRoot: project, linkedRoots: [linked], home, adapters: [a] }).sessions.map((s) => s.id).sort();
    expect(ids).toEqual(['l1', 'p1']);
  });

  it('fills a missing cwd from the adapter (D4), and excludes and counts one it cannot place', () => {
    const a = flatLike({ old1: project });
    transcript(join(flatDir(), 'old1.jsonl'), [turn('old1', undefined, 'before cwd was written')]);
    transcript(join(flatDir(), 'old2.jsonl'), [turn('old2', undefined, 'no registry entry')]);
    const list = listSessions({ projectRoot: project, home, adapters: [a] });
    expect(list.sessions.map((s) => [s.id, s.cwdFrom])).toEqual([['old1', 'adapter']]);
    expect(list.excluded).toBe(1);
    expect(list.excludedByTool).toEqual({ beta: 1 });
    expect(excludedNote(list, () => 'Gemini')).toEqual(['yerini bilmediğim 1 Gemini oturumu']);
    // Every line read back carries the filled cwd and the tool.
    const read = readSession('old1', { projectRoot: project, home, adapters: [a] })!;
    expect(read.cwd).toBe(project);
    expect(JSON.parse(read.text.trim())).toMatchObject({ cwd: project, tool: 'beta' });
    expect(readSession('old2', { projectRoot: project, home, adapters: [a] })).toBeNull();
  });

  it('refuses a symlinked transcript and one whose real path leaves its source (S3 step 2)', () => {
    const a = flatLike();
    const outside = join(other, 'evil.jsonl');
    transcript(outside, [turn('evil', project, 'planted')]);
    mkdirSync(flatDir(), { recursive: true });
    symlinkSync(outside, join(flatDir(), 'evil.jsonl'));
    expect(readSession('evil', { projectRoot: project, home, adapters: [a] })).toBeNull();
    expect(listSessions({ projectRoot: project, home, adapters: [a] }).sessions).toEqual([]);
  });

  it('does not follow a symlinked project folder out of a folder-per-project source', () => {
    const a = claudeLike();
    transcript(join(other, 'stash', 's9.jsonl'), [turn('s9', project, 'behind a link')]);
    mkdirSync(join(home, '.claude', 'projects'), { recursive: true });
    symlinkSync(join(other, 'stash'), claudeDir(project));
    expect(readSession('s9', { projectRoot: project, home, adapters: [a] })).toBeNull();
  });

  it('keeps the newer copy of one id, filters by tool (stored id too) and since, newest first', () => {
    // Two account folders of one tool (an account sandbox with its own `projects/`).
    const a = fakeAdapter('alpha', { sources: (h) => [join(h, '.claude', 'projects'), join(h, 'acct2', 'projects')] });
    const b = flatLike();
    const t = Date.now();
    transcript(join(claudeDir(project), 'dup.jsonl'), [turn('dup', project, 'old copy')], t - 60_000);
    transcript(join(home, 'acct2', 'projects', projectSlug(project), 'dup.jsonl'), [turn('dup', project, 'new copy')], t - 1_000);
    transcript(join(flatDir(), 'g1.jsonl'), [turn('g1', project, 'gemini')], t - 30_000);
    const all = listSessions({ projectRoot: project, home, adapters: [a, b] });
    expect(all.sessions.map((s) => s.id)).toEqual(['dup', 'g1']);
    expect(readSession('dup', { projectRoot: project, home, adapters: [a, b] })!.text).toContain('new copy');
    expect(listSessions({ projectRoot: project, home, adapters: [a, b], tool: 'beta-old' }).sessions.map((s) => s.id)).toEqual(['g1']);
    expect(listSessions({ projectRoot: project, home, adapters: [a, b], tool: 'nope' }).sessions).toEqual([]);
    expect(listSessions({ projectRoot: project, home, adapters: [a, b], since: t - 10_000 }).sessions.map((s) => s.id)).toEqual(['dup']);
  });

  it('keeps the last N records with tail', () => {
    const a = flatLike();
    transcript(join(flatDir(), 't1.jsonl'), [1, 2, 3, 4].map((n) => turn('t1', project, `msg ${n}`)));
    const r = readSession('t1', { projectRoot: project, home, adapters: [a], tail: 2 })!;
    expect(r.lines).toBe(2);
    expect(r.text).toContain('msg 3');
    expect(r.text).not.toContain('msg 2');
  });

  it('reads a translated store through its adapter (Codex keeps its read-time translation)', () => {
    const a = fakeAdapter('gamma', {
      sources: (h) => [join(h, '.gamma')],
      translate: (raw) => raw.split('\n').filter(Boolean).map((l) => {
        const o = JSON.parse(l) as { dir: string; said: string };
        return line({ type: 'user', sessionId: 'c1', cwd: o.dir, message: { role: 'user', content: o.said } });
      }).join('\n'),
    });
    mkdirSync(join(home, '.gamma'), { recursive: true });
    writeFileSync(join(home, '.gamma', 'c1.jsonl'), line({ dir: project, said: 'translated' }) + '\n');
    expect(listSessions({ projectRoot: project, home, adapters: [a] }).sessions.map((s) => s.id)).toEqual(['c1']);
    expect(readSession('c1', { projectRoot: project, home, adapters: [a] })!.text).toContain('translated');
  });

  it('reads a nested layout the adapter lists itself, still checking ids and containment', () => {
    const src = join(home, '.nested', 'sessions');
    const deep = join(src, '2026', '11', '30', 'rollout-2026-11-30-n1.jsonl');
    transcript(deep, [turn('n1', project, 'deep inside')]);
    const outside = join(other, 'rollout-x.jsonl');
    transcript(outside, [turn('n2', project, 'outside the source')]);
    const a = fakeAdapter('zeta', {
      sources: () => [src],
      list: () => [{ id: 'n1', path: deep }, { id: 'n2', path: outside }, { id: '../bad', path: deep }],
    });
    expect(listSessions({ projectRoot: project, home, adapters: [a] }).sessions.map((s) => s.id)).toEqual(['n1']);
    expect(readSession('n1', { projectRoot: project, home, adapters: [a] })!.text).toContain('deep inside');
    expect(readSession('n2', { projectRoot: project, home, adapters: [a] })).toBeNull();
  });

  it('a source that throws or does not exist reads as no sessions', () => {
    const broken = fakeAdapter('delta', { sources: () => { throw new Error('boom'); } });
    const missing = fakeAdapter('eps', { sources: (h) => [join(h, 'nowhere')] });
    expect(listSessions({ projectRoot: project, home, adapters: [broken, missing] })).toEqual({ sessions: [], excluded: 0, excludedByTool: {} });
  });

  it('redacts what it returns: credential shapes and the session\'s own values', () => {
    const a = flatLike();
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const token = 'ghp_' + 'Z'.repeat(36);
    transcript(join(flatDir(), 'r1.jsonl'), [turn('r1', project, `commit ${sha} pushed with ${token}; window token winTok-1234567890`)]);
    const r = readSession('r1', { projectRoot: project, home, adapters: [a], secrets: ['winTok-1234567890'] })!;
    expect(r.text).toContain(sha);
    expect(r.text).not.toContain(token);
    expect(r.text).not.toContain('winTok-1234567890');
  });
});

describe('recordedCwdOf', () => {
  it('finds the cwd on a parsed line, and on a line the head cut short', () => {
    expect(recordedCwdOf(`${line({ type: 'summary' })}\n${line({ cwd: '/p/x' })}\n`)).toBe('/p/x');
    expect(recordedCwdOf(`{"type":"user","cwd":"/p/y","message":{"content":"cut he`)).toBe('/p/y');
    expect(recordedCwdOf('nothing here')).toBe('');
  });
});

describe('redactHistory (S3)', () => {
  const cases: Array<[string, string]> = [
    ['github classic', 'ghp_' + 'a'.repeat(36)],
    ['github oauth', 'gho_' + 'B'.repeat(36)],
    ['github fine-grained', 'github_pat_' + '1'.repeat(22) + '_' + 'x'.repeat(40)],
    ['aws', 'AKIA' + 'ABCDEFGHIJKLMNOP'],
    ['google', 'AIza' + 'S'.repeat(35)],
    ['slack', 'xoxb-1234567890-abcdefghij'],
    ['anthropic', 'sk-ant-api03-' + 'k'.repeat(40)],
    ['stripe', 'sk_live_' + 'q'.repeat(24)],
    ['openai', 'sk-proj-' + 'p'.repeat(40)],
    ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'],
  ];
  for (const [name, secret] of cases) {
    it(`redacts a ${name} token`, () => {
      const out = redactHistory(`before ${secret} after`);
      expect(out).not.toContain(secret);
      expect(out).toContain('before ');
      expect(out).toContain(' after');
    });
  }

  it('redacts a PEM private key block, raw and JSON-escaped', () => {
    const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----';
    expect(redactHistory(`key: ${pem} done`)).toBe('key: *** done');
    expect(redactHistory(JSON.stringify({ c: pem }))).toBe('{"c":"***"}');
  });

  it('redacts a Bearer value and keeps the word', () => {
    expect(redactHistory('Authorization: Bearer abc.def-123456789')).toBe('Authorization: Bearer ***');
  });

  it('redacts quoted password, secret, token and api_key values, raw and inside JSON', () => {
    expect(redactHistory(`password = "hunter2pass"`)).toBe(`password = "***"`);
    expect(redactHistory(`{"api_key": "abcd1234efgh"}`)).toBe(`{"api_key": "***"}`);
    expect(redactHistory(JSON.stringify({ content: '{"access_token":"tok_live_9876543"}' }))).toBe(JSON.stringify({ content: '{"access_token":"***"}' }));
    // Counts and plain words are not values: nothing is lost.
    expect(redactHistory(`{"input_tokens": 1200, "max_tokens": 4000}`)).toBe(`{"input_tokens": 1200, "max_tokens": 4000}`);
  });

  it('redacts an unquoted KEY=value when the key names a secret (a `cat .env` result)', () => {
    const env = 'SECRET_KEY=abc123def456\nDATABASE_PASSWORD=pa55word!\nGITHUB_TOKEN=tok-xyz-123\nAPP_NAME=demo\n';
    expect(redactHistory(env)).toBe('SECRET_KEY=***\nDATABASE_PASSWORD=***\nGITHUB_TOKEN=***\nAPP_NAME=demo\n');
    // The same output inside a JSONL line: newlines escaped, the key after `\n` still caught.
    expect(redactHistory(JSON.stringify({ content: env }))).toBe(JSON.stringify({ content: 'SECRET_KEY=***\nDATABASE_PASSWORD=***\nGITHUB_TOKEN=***\nAPP_NAME=demo\n' }));
  });

  it('redacts KEY: value for every secret word, and leaves look-alike keys alone', () => {
    for (const key of ['password', 'passwd', 'secret', 'token', 'api_key', 'apikey', 'access_key', 'private_key', 'client_secret', 'auth', 'x-api-key', 'AWS_SECRET_ACCESS_KEY', 'AUTH_TOKEN']) {
      expect([key, redactHistory(`${key}: s3cretValue9`)]).toEqual([key, `${key}: ***`]);
    }
    for (const plain of ['author: Ada Lovelace', 'max_tokens: 4000', 'tokens: many', 'passwords: none here', 'token: 1200']) {
      expect(redactHistory(plain)).toBe(plain);
    }
  });

  it('redacts the password of a URL with credentials, keeping user and host', () => {
    expect(redactHistory('DATABASE_URL=postgres://app:hunter2pass@db.example.invalid:5432/main')).toBe('DATABASE_URL=postgres://app:***@db.example.invalid:5432/main');
    expect(redactHistory('clone https://me:ghx-secret-1@git.example.invalid/r.git')).toBe('clone https://me:***@git.example.invalid/r.git');
    expect(redactHistory('see https://example.invalid/a:b and http://host:8080/x')).toBe('see https://example.invalid/a:b and http://host:8080/x');
  });

  it('keeps a 40-hex commit SHA next to a secret-named key\'s neighbours', () => {
    const sha = '9fceb02d0ae598e95dc970b74767f19372d61af8';
    expect(redactHistory(`commit ${sha}\ncommit: ${sha}\nSECRET=topsecret1`)).toBe(`commit ${sha}\ncommit: ${sha}\nSECRET=***`);
  });

  it('keeps a 40-hex commit SHA, a UUID and a long base64-ish hash', () => {
    const keep = '9fceb02d0ae598e95dc970b74767f19372d61af8 3f2a9c1e-1234-4abc-9def-0123456789ab sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=';
    expect(redactHistory(keep)).toBe(keep);
  });

  it('then redacts known values with lab/credentials redactSecrets, ignoring short ones', () => {
    expect(redactHistory('value s3cr3t-window-token here', ['s3cr3t-window-token'])).toBe('value *** here');
    expect(redactHistory('the cat sat', ['cat'])).toBe('the cat sat');
  });
});

describe('SHORT_READ_POLICY (D18) and its credential mirror', () => {
  it('mirrors board-scope\'s lists exactly', () => {
    expect([...CREDENTIAL_HOME_DIRS_MIRROR]).toEqual([...CREDENTIAL_HOME_DIRS]);
    expect([...CREDENTIAL_HOME_FILES_MIRROR]).toEqual([...CREDENTIAL_HOME_FILES]);
    expect([...CREDENTIAL_ANYWHERE_MIRROR]).toEqual([...CREDENTIAL_ANYWHERE]);
  });

  it('sorts credentialReadDenies into home folders and home files, and CREDENTIAL_ANYWHERE into anywhere', () => {
    const h = home;
    const deny = credentialReadDeny(h, 'darwin');
    const rules = credentialReadDenies(h, 'darwin');
    const asRules = [...deny.homeDirs.map((d) => `Read(/${d}/**)`), ...deny.homeFiles.map((f) => `Read(/${f})`)];
    expect(asRules).toEqual(rules);
    expect(deny.anywhere).toEqual([...CREDENTIAL_ANYWHERE]);
  });

  it('holds the owner\'s pick: read the working folder only, nothing else', () => {
    const p = shortReadPolicy(home);
    expect({ ...p, readDeny: null }).toEqual({
      surface: 'ask', run: 'headless', read: 'cwd', readDeny: null,
      write: { scope: 'none', allow: [] }, extraRoots: [], shell: { base: 'none', allow: [] },
      network: false, mcp: false, subagents: false, denied: [], unlisted: 'deny',
    });
    expect(p.readDeny!.homeDirs).toContain(join(home, '.ssh'));
    expect(p.readDeny!.homeDirs).toContain(join(home, '.dreamcontext'));
    expect(SHORT_READ_POLICY.readDeny).not.toBeNull();
  });
});
