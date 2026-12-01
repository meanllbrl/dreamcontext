/**
 * The memory gate's PUBLIC slice (plan hafiza-en-iyi C8, D9, D10, D11; acceptance criterion 13).
 *
 * The branch's own built CLI (`dist/index.js hook user-prompt-submit`) runs every synthetic case of
 * tests/fixtures/memory-gate/cases.synthetic.json on a copy of the fictional acme-shop vault, with:
 *   - the environment from hookEnv() (scripts/memory-eval/bench/hook-env.ts), the one place it is
 *     defined: no version check, no upgrade, no live server, no brain sync, a scratch HOME, a
 *     bin-first PATH;
 *   - the stub `claude` (tests/fixtures/memory-gate/stub/claude.mjs) installed FIRST on PATH by
 *     installBin, and a second, failing `claude` further back on PATH that must never be reached;
 *   - the local tier and keyword candidates only: DREAMCONTEXT_RECALL_TIER=local, recall mode
 *     `haiku` (the default mode: free BM25 candidates, then the judge), and a scratch HOME with no
 *     embedding model, so the e5 channel is never ready and nothing is fetched;
 * then parses the output with parse-delivery.ts and asserts the judge-free invariants of D10 plus the
 * parsed record: a machine turn makes no model call and gets no recall block; no other vault's file
 * arrives on a turn that does not name the peer; for a judged build the must file is among the judge's
 * candidates and (where the turn has one) its topic is in the judge's input, read from what the stub
 * recorded. No model, no network.
 *
 * A case with `since: 'I0'|'I1'|'I2'|'I3'` is a kind the current branch does not deliver yet; it is
 * skipped until its W4 step sets `since` to null. MEMORY_GATE_ENABLE=I0,I1 runs those cases anyway
 * and MEMORY_GATE_CLI=<dist/index.js> runs another build's CLI: together they are the mutation proof
 * (criterion 23: the I0 cases fail on the W3 commit's dist and pass after I0).
 *
 * Skips with a message when dist/ is missing. POSIX only: a PATH stub named `claude` is not reachable
 * on Windows (tests/windows-skip.ts).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KIND_NAMES, isProblem, sealCase, validateCase, validateDelivered, type Case, type Delivered, type ShimRecord } from '../../scripts/memory-eval/bench/schema.js';
import { hookEnv, installBin, npmCalls } from '../../scripts/memory-eval/bench/hook-env.js';
import { parseDelivery } from '../../scripts/memory-eval/bench/parse-delivery.js';

const ROOT = join(__dirname, '..', '..');
const CLI = process.env.MEMORY_GATE_CLI || join(ROOT, 'dist', 'index.js');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'memory-gate');
const STUB = join(FIXTURE, 'stub', 'claude.mjs');
const HAVE_CLI = existsSync(CLI);
const ENABLED = new Set((process.env.MEMORY_GATE_ENABLE ?? '').split(',').map((s) => s.trim()).filter(Boolean));

interface Entry { since: 'I0' | 'I1' | 'I2' | 'I3' | null; topic: string | null; stubPick: string[]; stubFail?: boolean; case: Omit<Case, 'sha'> }
interface Fixture { vault: string; peer: string; notCovered: Record<string, string>; cases: Entry[] }

const fixture = JSON.parse(readFileSync(join(FIXTURE, 'cases.synthetic.json'), 'utf-8')) as Fixture;

if (!HAVE_CLI) {
  // eslint-disable-next-line no-console
  console.warn(`[memory-gate] ${CLI} is missing: build the CLI (npm run build:cli) to run the public memory gate slice.`);
}

let work: string;
let project: string;
let peerProject: string;
let failBin: string;
let failLog: string;

beforeAll(() => {
  if (!HAVE_CLI) return;
  work = realpathSync(mkdtempSync(join(tmpdir(), 'dc-memory-gate-')));
  project = join(work, fixture.vault);
  peerProject = join(work, fixture.peer);
  cpSync(join(FIXTURE, 'vault', fixture.vault), project, { recursive: true });
  cpSync(join(FIXTURE, 'vault', fixture.peer), peerProject, { recursive: true });
  // The repo ignores every `.claude/` folder: the project skills travel as `claude-skills/`.
  mkdirSync(join(project, '.claude'), { recursive: true });
  renameSync(join(project, 'claude-skills'), join(project, '.claude', 'skills'));
  // The failing `claude` behind the stub: reaching it is a failure of the slice (D11).
  failBin = join(work, 'fail-bin');
  failLog = join(failBin, 'reached.log');
  mkdirSync(failBin, { recursive: true });
  writeFileSync(join(failBin, 'claude'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${failLog}'\necho "memory gate: the real claude was reached" >&2\nexit 1\n`);
  chmodSync(join(failBin, 'claude'), 0o755);
});

afterAll(() => { if (work) rmSync(work, { recursive: true, force: true }); });

interface TurnRun { stdout: string; stderr: string; exit: number | null; ms: number; timedOut: boolean; records: ShimRecord[] }

function readRecords(path: string): ShimRecord[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as ShimRecord);
}

/** One scratch HOME and bin folder per case: the two vault copies registered, no model, no key. */
function scratch(id: string): { home: string; bin: string; stubLog: string } {
  const dir = join(work, 'runs', id);
  const home = join(dir, 'home');
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({
    vaults: [{ name: fixture.vault, path: project }, { name: fixture.peer, path: peerProject }],
  }, null, 2));
  const bin = join(dir, 'bin');
  installBin(bin, { claude: STUB, npmRecorder: true });
  return { home, bin, stubLog: join(dir, 'stub-calls.jsonl') };
}

function runTurn(c: Case, prompt: string, at: string, s: { home: string; bin: string; stubLog: string }, pick: string[], fail = false): TurnRun {
  const env = hookEnv({
    scratchHome: s.home,
    binDir: s.bin,
    at,
    extra: {
      DREAMCONTEXT_RECALL_MODE: 'haiku',
      DREAMCONTEXT_RECALL_TIER: 'local',
      DREAMCONTEXT_PROMPT_ONCE: '0',
      MEMORY_GATE_STUB_LOG: s.stubLog,
      MEMORY_GATE_STUB_PICK: JSON.stringify(pick),
      ...(fail ? { MEMORY_GATE_STUB_FAIL: '1' } : {}),
    },
  });
  // Appended AFTER hookEnv (which puts the stub first): a judge that walked past the stub would land here.
  env.PATH = `${env.PATH}:${failBin}`;
  const before = readRecords(s.stubLog).length;
  const args = [CLI, 'hook', 'user-prompt-submit', ...(c.host === 'codex' ? ['--format', 'codex'] : [])];
  const t0 = Date.now();
  const r = spawnSync(process.execPath, args, {
    cwd: project,
    env,
    input: JSON.stringify({ session_id: c.session, prompt, cwd: project, hook_event_name: 'UserPromptSubmit' }),
    encoding: 'utf-8',
    timeout: 90_000,
  });
  const ms = Date.now() - t0;
  return {
    stdout: r.stdout ?? '', stderr: r.stderr ?? '', exit: r.status, ms,
    timedOut: r.error !== undefined && /ETIMEDOUT/.test(String((r.error as NodeJS.ErrnoException).code ?? r.error)),
    records: readRecords(s.stubLog).slice(before),
  };
}

function parsed(c: Case, run: TurnRun, topic: string | null): Delivered {
  const d = parseDelivery(run.stdout, run.records, {
    exit: run.exit, ms: run.ms, timedOut: run.timedOut, shape: c.host === 'codex' ? 'codex' : 'claude',
    vault: c.vault, stderr: run.stderr, topic,
  });
  if (isProblem(d)) throw new Error(`${c.id}: ${d.problem}\n--- stdout ---\n${run.stdout}\n--- stderr ---\n${run.stderr}`);
  return validateDelivered(d);
}

describe('memory gate public slice: the fixture', () => {
  it('every case is a valid C1 case once sealed, and every C2 kind is covered or named as not covered', () => {
    const covered = new Set<string>();
    for (const e of fixture.cases) {
      const c = validateCase(sealCase(e.case));
      for (const k of c.kinds) covered.add(k);
      expect(c.half, c.id).toBe('train');
      expect(['I0', 'I1', 'I2', 'I3', null], c.id).toContain(e.since);
    }
    const missing = KIND_NAMES.filter((k) => !covered.has(k) && !(k in fixture.notCovered));
    expect(missing, 'kinds with no case and no reason').toEqual([]);
    for (const [k, why] of Object.entries(fixture.notCovered)) {
      expect(KIND_NAMES as readonly string[], k).toContain(k);
      expect(why.length, k).toBeGreaterThan(10);
    }
    expect(new Set(fixture.cases.map((e) => e.case.id)).size).toBe(fixture.cases.length);
  });

  it('the fixture names only the fictional cast', () => {
    const text = readFileSync(join(FIXTURE, 'cases.synthetic.json'), 'utf-8');
    // A Turkish mobile number in any form would be owner data (SG1); the fixture carries none.
    expect(text).not.toMatch(/(?:\+90|0090|\b0)[\s.-]?5\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}\b/);
  });
});

describe.skipIf(!HAVE_CLI)('memory gate public slice: the branch\'s own hook', () => {
  for (const e of fixture.cases) {
    const runIt = e.since === null || ENABLED.has(e.since);
    const name = `${e.case.id} [${e.case.kinds.filter((k) => k !== 'all').join(', ')}]${e.since ? ` (since ${e.since})` : ''}`;
    (runIt ? it : it.skip)(name, () => {
      const c = validateCase(sealCase(e.case));
      const s = scratch(c.id);
      const turns: Delivered[] = [];
      // The session as it ran: each earlier prompt through the same build, same session, same HOME.
      for (const p of c.prior) turns.push(parsed(c, runTurn(c, p.text, p.at, s, e.stubPick, e.stubFail), null));
      const last = runTurn(c, c.raw, c.at, s, e.stubPick, e.stubFail);
      const d = parsed(c, last, e.topic);
      turns.push(d);

      // D11: the stub is the only `claude` reached, and nothing was installed.
      expect(existsSync(failLog), 'the failing claude behind the stub was reached').toBe(false);
      expect(npmCalls(s.bin), 'npm was called').toEqual([]);
      // Every model call went through the stub with the product's containment flags.
      for (const r of last.records) expect(r.containment, `${c.id}: judge call containment`).toEqual(expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence', '--tools']));

      // Machine turn (and a Codex turn, which has no judge): no model call, no recall block.
      if (c.expect.never.modelCall) {
        expect(d.modelCalls, `${c.id}: model calls`).toBe(0);
        expect(last.records, `${c.id}: stub records`).toEqual([]);
        expect(d.judged).toBe('absent');
        expect(d.candidates).toBeNull();
      }
      if (c.surface === 'machine') {
        expect(d.recallHeader, `${c.id}: recall block on a machine turn`).toBeNull();
        expect(d.files).toEqual([]);
        expect(d.patterns).toEqual([]);
      }

      // No other vault's file on a turn that does not name the peer.
      if (c.expect.never.peerFiles) expect(d.peerFiles, `${c.id}: peer files`).toEqual([]);

      const own = c.expect.files.filter((f) => f.grade === 2 && f.vault === c.vault);
      const peer = c.expect.files.filter((f) => f.grade === 2 && f.vault !== c.vault);
      const allFiles = turns.flatMap((t) => t.files.map((f) => f.rel));
      const allCandidates = turns.flatMap((t) => t.candidates ?? []);
      const judged = turns.some((t) => t.judged !== 'absent');

      // A judged build (every Claude owner turn with an own-vault must): the must file is among the
      // judge's candidates (judge-free, from the stub's record), on the turn or earlier in the run.
      if (c.host === 'claude' && c.surface !== 'machine' && own.length > 0) {
        expect(judged, `${c.id}: no judge call on a judged build`).toBe(true);
        for (const f of own) expect(allCandidates, `${c.id}: ${f.rel} among the judge's candidates`).toContain(f.rel);
      }
      // The topic of an About/Reply/card/task header reaches the judge's input.
      if (e.topic && c.host === 'claude') expect(d.judgeInputHasTopic, `${c.id}: topic in the judge's input`).toBe(true);

      // The parsed record: every own must file arrived, whether the stub judge picked it or the build's
      // own rule must deliver it (a judge that picks nothing, a turn with no judge). Keyed on `since`
      // this switched off the moment a W4 step turned its case on.
      for (const f of own) expect(allFiles, `${c.id}: ${f.rel} delivered`).toContain(f.rel);
      for (const f of peer) expect(d.peerFiles, `${c.id}: peer file`).toContainEqual({ vault: f.vault, rel: f.rel });
      for (const sk of c.expect.skills) expect(d.skills, `${c.id}: → SKILL line`).toContain(sk.name);
      for (const r of c.expect.rules) expect(d.rules, `${c.id}: rule line`).toContain(r.id);
      if (c.expect.silence) expect(d.files, `${c.id}: files on a silence turn`).toEqual([]);
    }, 240_000);
  }
});
