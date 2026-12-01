/**
 * The C2 contract suite's adapter-level half (plan gemini-esitlik C2): one describe block any
 * adapter runs through `runAdapterContract`, from its own `*.contract.test.ts`. Not a test file
 * itself (vitest collects `*.test.ts` only).
 *
 * Cases (names usable in `o.cases`):
 *  - `identity`: id, label, vendor, stored ids, family order; the registry answers to them.
 *  - `capabilities`: `capabilities.json` is well formed, every state valid, a reason where due.
 *  - `outcome`: a plain reply is success; the adapter's capacity and limit replies classify; a
 *    reply that QUOTES the refusal is success (D5's anchor rule).
 *  - `ladder`: core's ladder over the adapter's own family order picks effort down then up, then
 *    the next family; skips a marked model; never a family outside the order; stops after a tool.
 *  - `history`: the sources are readable; a neutral transcript written to one is found by
 *    `listSessions` and read by `readSession` with its cwd and tool, redacted, a SHA surviving.
 *  - `policy`: the adapter RECEIVES its policy (`permissions.map`) and computes none: the policy
 *    it is handed is frozen, and it answers with a mode or a refusal.
 *  - `text`: `text()` is a pure string map that leaves tool-neutral text alone.
 *  - `stop`: P1. A headless run has `child` and an idempotent `stop()`; a run refused before any
 *    process starts resolves `child` with null and a result that is never ok. (That a started
 *    run's whole group dies on `stop` is proven on a real process in `adapter-run-stop.test.ts`.)
 *
 * `mode: 'live'` runs the same cases against the real adapter in the installed app (C6); the
 * cases touch only a temp home, never the owner's state.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CAP_STATES,
  SHORT_READ_POLICY,
  capacityStep,
  defaultSentId,
  getAdapter,
  isCapabilitiesFile,
  isFallbackFrame,
  listAdapters,
  listSessions,
  markCapacity,
  nextOnCapacity,
  projectSlug,
  readSession,
  type AgentAdapter,
  type ModelInfo,
  type SurfacePolicy,
} from '../../src/lib/agent-runtime/index.js';

export const CONTRACT_CASES = ['identity', 'capabilities', 'outcome', 'ladder', 'history', 'policy', 'text', 'stop'] as const;
export type ContractCase = (typeof CONTRACT_CASES)[number];

export interface ContractOptions {
  /** Run only these cases (default: all). */
  cases?: string[];
  /** The adapter's own refusal replies (D5 fixtures). Absent = that classification is not checked. */
  fixtures?: {
    capacity?: { text: string; model: string };
    limit?: { text: string };
    /** A plain answer that is success (default `OK`). */
    ok?: string;
  };
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]);
    Object.freeze(v);
  }
  return v;
}

/** A synthetic ladder over the adapter's family order: two models per family, efforts low → high, plus a foreign model. */
export function syntheticModels(familyOrder: readonly string[]): ModelInfo[] {
  const out: ModelInfo[] = [];
  for (const fam of familyOrder) {
    for (const n of [1, 2]) {
      // An id the capacity file accepts whatever the family is called.
      out.push({ id: `m-${fam.replace(/[^A-Za-z0-9]/g, '-')}-${n}`, label: `${fam} ${n}`, family: fam, efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] });
    }
  }
  // A model the tool also lists but that is not its own family: never a fallback.
  out.splice(1, 0, { id: 'foreign-x', label: 'Foreign', family: 'not-in-order', efforts: [{ id: 'high' }] });
  return out;
}

export function runAdapterContract(
  name: string,
  factory: () => AgentAdapter | Promise<AgentAdapter>,
  mode: 'fake' | 'live',
  o: ContractOptions = {},
): void {
  const on = (c: ContractCase): boolean => !o.cases || o.cases.includes(c);
  const its = (c: ContractCase) => (on(c) ? describe : describe.skip);

  describe(`agent adapter contract: ${name} (${mode})`, () => {
    let a: AgentAdapter;
    let home: string;
    beforeAll(async () => {
      a = await factory();
      home = mkdtempSync(join(tmpdir(), 'dc-contract-'));
    });
    afterAll(() => { rmSync(home, { recursive: true, force: true }); });

    its('identity')('identity', () => {
      it('has an id, a label, a vendor, stored ids and a family order', () => {
        expect(a.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
        expect(a.label.trim().length).toBeGreaterThan(0);
        expect(a.vendor.trim().length).toBeGreaterThan(0);
        expect(Array.isArray(a.storedIds)).toBe(true);
        expect(a.storedIds).not.toContain(a.id);
        expect(a.familyOrder.length).toBeGreaterThan(0);
        expect(new Set(a.familyOrder).size).toBe(a.familyOrder.length);
      });
      it('is found by the registry under its id and every stored id, when registered', () => {
        if (!listAdapters().some((x) => x.id === a.id)) return;
        expect(getAdapter(a.id)?.id).toBe(a.id);
        for (const s of a.storedIds) expect([s, getAdapter(s)?.id]).toEqual([s, a.id]);
      });
    });

    its('capabilities')('capabilities.json', () => {
      it('is well formed', () => {
        expect(isCapabilitiesFile(a.capabilities)).toBe(true);
      });
      it('holds only known states, each `no`/`partial` with its reason and each `emulated` with its how', () => {
        const bad: string[] = [];
        for (const [section, map] of Object.entries({ capabilities: a.capabilities.capabilities, surfaces: a.capabilities.surfaces })) {
          for (const [k, v] of Object.entries(map)) {
            if (!(CAP_STATES as readonly string[]).includes(v.state)) bad.push(`${section}.${k}: state`);
            if ((v.state === 'no' || v.state === 'partial') && !('why' in v && v.why.trim())) bad.push(`${section}.${k}: why`);
            if (v.state === 'emulated' && !('how' in v && v.how.trim())) bad.push(`${section}.${k}: how`);
          }
        }
        expect(bad).toEqual([]);
      });
    });

    its('outcome')('classification (D5)', () => {
      it('reads a plain answer as success', () => {
        expect(a.classify({ text: o.fixtures?.ok ?? 'OK', exitCode: 0 }).kind).toBe('success');
      });
      it('reads its capacity reply as capacity, and a reply quoting it as success', () => {
        const f = o.fixtures?.capacity;
        if (!f) return;
        const got = a.classify({ text: f.text, exitCode: 0, model: f.model });
        expect(got.kind).toBe('capacity');
        const quoting = `I checked the log you sent. The server line reads: "${f.text}". That was yesterday, and today's turns all answered, so nothing needs a retry; here is the summary you asked for.`;
        expect(a.classify({ text: quoting, exitCode: 0, model: f.model }).kind).toBe('success');
      });
      it('reads its limit reply as limit, and a reply quoting it as success', () => {
        const f = o.fixtures?.limit;
        if (!f) return;
        expect(a.classify({ text: f.text, exitCode: 0 }).kind).toBe('limit');
        const quoting = `Earlier the account said "${f.text}", but that has passed and this answer is the real work you asked for, written out in full below.`;
        expect(a.classify({ text: quoting, exitCode: 0 }).kind).toBe('success');
      });
    });

    its('ladder')('the D6 ladder over this adapter', () => {
      const ladder = () => {
        const models = syntheticModels(a.familyOrder);
        return { tool: a.id, account: 'acct-test', models, familyOrder: a.familyOrder, home };
      };
      it('tries the same model one effort down first, then up', () => {
        const l = ladder();
        const first = l.models.find((m) => m.family === a.familyOrder[0])!;
        expect(nextOnCapacity({ ...l, model: first.id, effort: 'medium' })).toEqual({ model: first.id, effort: 'low' });
        expect(nextOnCapacity({ ...l, model: first.id, effort: 'low' })).toEqual({ model: first.id, effort: 'medium' });
      });
      it('moves to the next model when the efforts are spent, never to a family outside the order', () => {
        const l = ladder();
        const now = Date.now();
        const own = l.models.filter((m) => m.family !== 'not-in-order');
        const first = own[0]!;
        const marked = l.models.map((m) => (m.id === first.id ? { ...m, efforts: m.efforts.map((e) => ({ ...e, capacityUntil: now + 60_000 })) } : m));
        const next = nextOnCapacity({ ...l, models: marked, model: first.id, effort: 'high', now });
        expect(next?.model).toBe(own[1]!.id);
        expect(next?.effort).toBe('high');
        // Every own model marked: out of rungs, and the foreign model is never the answer.
        const allMarked = l.models.map((m) => ({ ...m, efforts: m.efforts.map((e) => ({ ...e, capacityUntil: now + 60_000 })) }));
        expect(nextOnCapacity({ ...l, models: allMarked.map((m) => (m.family === 'not-in-order' ? l.models.find((x) => x.id === m.id)! : m)), model: first.id, effort: 'high', now })).toBeNull();
      });
      it('skips a model carrying a mark in the capacity file', () => {
        const l = ladder();
        const first = l.models.find((m) => m.family === a.familyOrder[0])!;
        expect(markCapacity(a.id, 'acct-test', defaultSentId(first.id, 'low'), { home })).not.toBeNull();
        const next = nextOnCapacity({ ...l, model: first.id, effort: 'medium' });
        expect(next).toEqual({ model: first.id, effort: 'high' });
      });
      it('never retries a refused turn that ran a tool, and its frame says what ran', () => {
        const l = ladder();
        const first = l.models.find((m) => m.family === a.familyOrder[0])!;
        const step = capacityStep({ ...l, model: first.id, effort: 'high', ranTools: ['Bash'] });
        expect(step.next).toBeNull();
        expect(isFallbackFrame(step.frame)).toBe(true);
        expect(step.frame.to).toBeNull();
        expect(step.frame.ranTools).toEqual(['Bash']);
        const retry = capacityStep({ ...l, model: first.id, effort: 'high', ranTools: [] });
        expect(retry.frame.to?.account).toBe('acct-test');
      });
    });

    its('history')('history (D4, S3)', () => {
      it('names absolute source folders and does not throw on an empty home', () => {
        const s = a.history.sources(home);
        expect(Array.isArray(s)).toBe(true);
        for (const p of s) expect([p, isAbsolute(p)]).toEqual([p, true]);
      });
      it('a neutral transcript in its source is listed and read with cwd and tool, redacted', () => {
        const sources = a.history.sources(home);
        // A translated or self-listed store has its own shape: its adapter's own test writes one.
        if (!sources.length || a.history.translate || a.history.list) return;
        const project = mkdtempSync(join(tmpdir(), 'dc-contract-proj-'));
        try {
          const dir = join(sources[0]!, projectSlug(project));
          mkdirSync(dir, { recursive: true });
          const id = 'contract-session-1';
          const sha = 'a'.repeat(8) + '0123456789abcdef0123456789abcdef';
          const token = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
          writeFileSync(join(dir, `${id}.jsonl`), [
            JSON.stringify({ type: 'user', sessionId: id, uuid: 'u1', timestamp: '2026-11-30T10:00:00.000Z', cwd: project, message: { role: 'user', content: `commit ${sha} with ${token}` } }),
            JSON.stringify({ type: 'assistant', sessionId: id, uuid: 'u2', timestamp: '2026-11-30T10:00:01.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } }),
          ].join('\n') + '\n');
          const list = listSessions({ projectRoot: project, home, adapters: [a] });
          expect(list.sessions.map((s) => [s.id, s.tool])).toContainEqual([id, a.id]);
          const read = readSession(id, { projectRoot: project, home, adapters: [a] });
          expect(read).not.toBeNull();
          expect(read!.cwd).toBe(project);
          expect(read!.text).toContain(sha);
          expect(read!.text).not.toContain(token);
          expect(read!.text).toContain('"tool_use"');
          for (const line of read!.text.trim().split('\n')) {
            const obj = JSON.parse(line) as { tool?: string; cwd?: string };
            expect([obj.tool, obj.cwd]).toEqual([a.id, project]);
          }
          // Another project never sees it; a bad id joins no path.
          const other = mkdtempSync(join(tmpdir(), 'dc-contract-other-'));
          try {
            expect(readSession(id, { projectRoot: other, home, adapters: [a] })).toBeNull();
          } finally { rmSync(other, { recursive: true, force: true }); }
          expect(readSession(`../${id}`, { projectRoot: project, home, adapters: [a] })).toBeNull();
        } finally {
          rmSync(project, { recursive: true, force: true });
        }
      });
    });

    its('policy')('policy received, not computed (C1 row 10)', () => {
      it('maps a frozen policy it is handed to a mode or a refusal', () => {
        const policy: SurfacePolicy = deepFreeze(JSON.parse(JSON.stringify(SHORT_READ_POLICY)) as SurfacePolicy);
        const before = JSON.stringify(policy);
        const got = a.permissions.map(policy);
        expect(JSON.stringify(policy)).toBe(before);
        if ('refused' in got) expect(got.refused.trim().length).toBeGreaterThan(0);
        else expect(got.mode.trim().length).toBeGreaterThan(0);
      });
      it('answers the same for the same policy (no hidden state)', () => {
        const policy = deepFreeze(JSON.parse(JSON.stringify(SHORT_READ_POLICY)) as SurfacePolicy);
        expect(a.permissions.map(policy)).toEqual(a.permissions.map(policy));
      });
    });

    its('stop')('a headless run can be stopped (P1)', () => {
      it('a run refused before it starts: child null, stop idempotent, never ok', async () => {
        const run = a.runHeadless({ spec: { surface: 'not-a-surface', cwd: home, projectRoot: home }, prompt: 'x', cwd: home });
        expect(typeof run.stop).toBe('function');
        run.stop('test');
        run.stop('test again');
        expect(await run.child).toBeNull();
        const r = await run.result;
        expect(r.ok).toBe(false);
        expect(r.outcome.kind).not.toBe('success');
        await run.receipt.catch(() => undefined);
      });
    });

    its('text')('text()', () => {
      it('leaves tool-neutral text alone and is pure', () => {
        const neutral = 'Read the task file, then run the tests and report what failed.';
        expect(a.text(neutral)).toBe(neutral);
        expect(a.text('')).toBe('');
      });
    });
  });
}
