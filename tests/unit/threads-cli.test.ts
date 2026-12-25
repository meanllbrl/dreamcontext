import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Command } from 'commander';
import { registerThreadsCommand, buildPostBody, buildReplyBody, refusalLine, type SuperCaller } from '../../src/cli/commands/threads.js';
import { threadsPostFields } from '../../src/cli/commands/automations.js';
import { createProgram } from '../../src/cli/program.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import { appendThreadEntry, readThread } from '../../src/lib/automations/threads.js';

/**
 * `dreamcontext threads post|reply|channels` (plan threads, C3, CLI side) and the Threads flags of
 * `automations post`. The CLI is a thin client: what is under test is the body it sends to the
 * Super verb, what it prints, and that a refused caller gets one line, exit 1 and nothing written.
 * Fixtures use invented projects (Lumen Atlas) and invented channels.
 */

interface Captured { code: number; out: string; err: string }

let realHome: string | undefined;
let fakeHome: string;

beforeEach(() => {
  realHome = process.env.HOME;
  fakeHome = mkdtempSync(join(tmpdir(), 'dc-threads-cli-home-'));
  process.env.HOME = fakeHome;
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME;
  else process.env.HOME = realHome;
  rmSync(fakeHome, { recursive: true, force: true });
});

async function drive(argv: string[], call?: SuperCaller, channels?: () => Array<{ id: string; name: string; purpose: string }>): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const so = vi.spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => { out.push(String(c)); return true; });
  const se = vi.spyOn(process.stderr, 'write').mockImplementation((c: string | Uint8Array) => { err.push(String(c)); return true; });
  process.exitCode = undefined;
  try {
    const program = new Command().exitOverride();
    registerThreadsCommand(program, { ...(call ? { call } : {}), ...(channels ? { channels } : {}) });
    await program.parseAsync(argv, { from: 'user' });
  } finally {
    so.mockRestore();
    se.mockRestore();
  }
  const code = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { code, out: out.join(''), err: err.join('') };
}

function fakeCall(answer: { status: number; body: Record<string, unknown> }) {
  const calls: Array<{ verb: string; body: Record<string, unknown> }> = [];
  const call: SuperCaller = async (verb, body) => { calls.push({ verb, body }); return answer; };
  return { call, calls };
}

const REF = 'lumen-atlas:_super:2026-12-06T09:30:00.000Z';

describe('threads post', () => {
  it('sends every flag in the thread-post body and prints the ref', async () => {
    const f = fakeCall({ status: 200, body: { ok: true, result: { ref: REF, channel: 'engineering' } } });
    const r = await drive([
      'threads', 'post', 'Release 2.4 shipped', '--body', '- new export\n- faster sync',
      '--file', 'docs/release-2.4.md', '--file', 'docs/notes.md',
      '--priority', '--kind', 'announcement', '--channel', 'engineering',
    ], f.call);
    expect(r.code).toBe(0);
    expect(f.calls).toEqual([{
      verb: 'thread-post',
      body: {
        title: 'Release 2.4 shipped',
        body: '- new export\n- faster sync',
        files: ['docs/release-2.4.md', 'docs/notes.md'],
        priority: 'priority',
        kind: 'announcement',
        channel: 'engineering',
      },
    }]);
    expect(r.out.trim()).toBe(REF);
    expect(r.err).toBe('');
  });

  it('sends only the title and a normal priority when nothing else is given', async () => {
    const f = fakeCall({ status: 200, body: { ref: REF, channel: null } });
    const r = await drive(['threads', 'post', 'Weekly numbers'], f.call);
    expect(r.code).toBe(0);
    expect(f.calls[0].body).toEqual({ title: 'Weekly numbers', priority: 'normal' });
    expect(r.out.trim()).toBe(REF);
  });

  it('prints the server notice on stderr (an unknown or archived channel lands in All)', async () => {
    const notice = 'No active channel "design"; posted to All. Channels: engineering';
    const f = fakeCall({ status: 200, body: { ok: true, result: { ref: REF, channel: null, notice } } });
    const r = await drive(['threads', 'post', 'Logo round 2', '--channel', 'design'], f.call);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(REF);
    expect(r.err.trim()).toBe(notice);
  });

  it('refuses an unknown --kind and an empty title before calling anything', async () => {
    const f = fakeCall({ status: 200, body: { ref: REF } });
    const bad = await drive(['threads', 'post', 'Numbers', '--kind', 'gossip'], f.call);
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/Unknown --kind "gossip"/);
    const empty = await drive(['threads', 'post', '   '], f.call);
    expect(empty.code).toBe(1);
    expect(f.calls).toHaveLength(0);
  });

  it('a refused caller gets one line and exit 1', async () => {
    const f = fakeCall({ status: 401, body: { error: 'not_a_chat', message: '`dreamcontext super` works only from the project\'s Super Agent chat', todo: 'you are in a conversation with the owner: ask him here.' } });
    const r = await drive(['threads', 'post', 'Weekly numbers'], f.call);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err.trim().split('\n')).toHaveLength(1);
    expect(r.err).toMatch(/works only from the project's Super Agent chat/);
  });

  it('refuses through the real callSuper outside a Super session (no window token)', async () => {
    const saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (k.startsWith('DREAMCONTEXT_')) delete process.env[k];
    try {
      const r = await drive(['threads', 'post', 'Weekly numbers']);
      expect(r.code).toBe(1);
      expect(r.out).toBe('');
      expect(r.err.trim().split('\n')).toHaveLength(1);
    } finally {
      for (const k of Object.keys(saved)) if (k.startsWith('DREAMCONTEXT_')) process.env[k] = saved[k];
    }
  });
});

describe('threads reply', () => {
  it('sends ref, text and files as thread-reply and prints the closed job', async () => {
    const f = fakeCall({ status: 200, body: { ok: true, result: { ref: 'lumen-atlas:scout:2026-12-06T10:00:00.000Z', closed: 'h_abc123' } } });
    const r = await drive(['threads', 'reply', REF, 'Done: the export is fixed.', '--file', 'docs/fix.md'], f.call);
    expect(r.code).toBe(0);
    expect(f.calls).toEqual([{ verb: 'thread-reply', body: { ref: REF, text: 'Done: the export is fixed.', files: ['docs/fix.md'] } }]);
    expect(r.out).toContain('lumen-atlas:scout:2026-12-06T10:00:00.000Z');
    expect(r.out).toContain('closed h_abc123');
  });

  it('a refusal is one line, exit 1', async () => {
    const f = fakeCall({ status: 403, body: { error: 'not_yours', message: 'Not your post and no open job on it.' } });
    const r = await drive(['threads', 'reply', REF, 'Hi'], f.call);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('Not your post and no open job on it.');
  });

  it('refuses empty text before calling anything', async () => {
    const f = fakeCall({ status: 200, body: {} });
    const r = await drive(['threads', 'reply', REF, '  '], f.call);
    expect(r.code).toBe(1);
    expect(f.calls).toHaveLength(0);
  });
});

describe('threads channels', () => {
  it('prints id, name and purpose of each active channel', async () => {
    const r = await drive(['threads', 'channels'], undefined, () => [
      { id: 'engineering', name: 'Engineering', purpose: 'Releases, builds and incidents' },
      { id: 'design', name: 'Design', purpose: '' },
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toBe('engineering\tEngineering\tReleases, builds and incidents\ndesign\tDesign\n');
  });

  it('with a temp HOME and no channels says the post goes to All', async () => {
    const r = await drive(['threads', 'channels']);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe('No channels yet: a post goes to All.');
  });

  it('reads the owner\'s channel file under HOME', async () => {
    const dir = join(fakeHome, '.dreamcontext', 'threads');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-01T09:00:00.000Z';
    writeFileSync(join(dir, 'channels.json'), JSON.stringify([
      { id: 'engineering', name: 'Engineering', purpose: 'Releases', archived: false, createdAt: at, updatedAt: at },
      { id: 'old', name: 'Old', purpose: 'Gone', archived: true, createdAt: at, updatedAt: at },
    ]));
    const r = await drive(['threads', 'channels']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('engineering\tEngineering\tReleases');
    expect(r.out).not.toContain('old\t');
  });
});

describe('body builders', () => {
  it('trims files and drops empty ones', () => {
    expect(buildPostBody('T', { file: [], kind: 'needs-yes' })).toEqual({ body: { title: 'T', priority: 'normal' } });
    expect(threadsPostFields({ title: 'T', kind: 'needs-yes' })).toEqual({ fields: { title: 'T' } });
    expect(buildPostBody('T', { file: [' a.md ', ''] })).toEqual({ body: { title: 'T', files: ['a.md'], priority: 'normal' } });
    expect(buildReplyBody(REF, 'x', [])).toEqual({ body: { ref: REF, text: 'x' } });
  });
  it('refusalLine keeps one line', () => {
    expect(refusalLine({ message: 'a\nb', todo: 'c' })).toBe('a b c');
    expect(refusalLine({ error: 'unreachable' })).toBe('unreachable');
  });
});

describe('automations post --title --kind --channel', () => {
  let cwd: string;
  let projectRoot: string;
  let contextRoot: string;
  const RUN_ID = '2026-12-06T18:00:00.000Z';

  async function run(argv: string[]): Promise<{ code: number; out: string }> {
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    process.exitCode = undefined;
    try {
      await createProgram().parseAsync(argv, { from: 'user' });
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
    const code = Number(process.exitCode ?? 0);
    process.exitCode = undefined;
    return { code, out: lines.join('\n') };
  }

  beforeEach(() => {
    cwd = process.cwd();
    projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-threads-cli-lumen-')));
    contextRoot = join(projectRoot, '_dream_context');
    mkdirSync(contextRoot, { recursive: true });
    createAutomation(contextRoot, { slug: 'digest', title: 'Lumen digest', days: 'daily', at: '18:00', prompt: 'Say hello.' });
    appendThreadEntry(contextRoot, 'digest', { runId: RUN_ID, kind: 'system', event: 'started', text: '', via: 'runner' });
    process.chdir(projectRoot);
    delete process.env.DREAMCONTEXT_AUTOMATION_RUN;
    delete process.env.DREAMCONTEXT_AUTOMATION_SLUG;
  });

  afterEach(() => {
    process.chdir(cwd);
    rmSync(projectRoot, { recursive: true, force: true });
  });

  function agentEntries() {
    return readThread(contextRoot, 'digest', { runId: RUN_ID }).filter((e) => e.kind === 'agent') as Array<Record<string, unknown>>;
  }

  it('writes title, postKind and an active channel on the run\'s first agent entry', async () => {
    const dir = join(fakeHome, '.dreamcontext', 'threads');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-01T09:00:00.000Z';
    writeFileSync(join(dir, 'channels.json'), JSON.stringify([
      { id: 'engineering', name: 'Engineering', purpose: 'Releases', archived: false, createdAt: at, updatedAt: at },
    ]));
    const r = await run(['automations', 'post', 'digest', '3 new signups', '--run', RUN_ID,
      '--title', 'Lumen digest, 6 Dec', '--kind', 'routine', '--channel', 'engineering']);
    expect(r.code).toBe(0);
    const [first] = agentEntries();
    expect(first.title).toBe('Lumen digest, 6 Dec');
    expect(first.postKind).toBe('routine');
    expect(first.channel).toBe('engineering');
  });

  it('an unknown channel posts without one and prints the notice', async () => {
    const r = await run(['automations', 'post', 'digest', '3 new signups', '--run', RUN_ID,
      '--title', 'Lumen digest', '--channel', 'nowhere']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/No active channel "nowhere"/);
    const [first] = agentEntries();
    expect(first.title).toBe('Lumen digest');
    expect(first.channel).toBeUndefined();
  });

  it('a follow-up post in the same run carries none of the fields', async () => {
    await run(['automations', 'post', 'digest', 'first', '--run', RUN_ID, '--title', 'Lumen digest']);
    const r = await run(['automations', 'post', 'digest', 'second', '--run', RUN_ID, '--title', 'Again']);
    expect(r.code).toBe(0);
    const entries = agentEntries();
    expect(entries).toHaveLength(2);
    expect(entries[1].title).toBeUndefined();
  });

  it('a follow-up is never refused for a --title or --kind it would drop anyway', async () => {
    await run(['automations', 'post', 'digest', 'first', '--run', RUN_ID, '--title', 'Lumen digest']);
    const r = await run(['automations', 'post', 'digest', 'second', '--run', RUN_ID, '--title', 'a'.repeat(141), '--kind', 'gossip']);
    expect(r.code).toBe(0);
    expect(agentEntries()).toHaveLength(2);
  });

  it('refuses an unknown --kind and an over-long --title, writing nothing', async () => {
    const bad = await run(['automations', 'post', 'digest', 'x', '--run', RUN_ID, '--kind', 'gossip']);
    expect(bad.code).toBe(1);
    const long = await run(['automations', 'post', 'digest', 'x', '--run', RUN_ID, '--title', 'a'.repeat(141)]);
    expect(long.code).toBe(1);
    expect(agentEntries()).toHaveLength(0);
  });

  it('without the flags the post is written as before', async () => {
    const r = await run(['automations', 'post', 'digest', 'plain', '--run', RUN_ID]);
    expect(r.code).toBe(0);
    const [first] = agentEntries();
    expect(first.text).toBe('plain');
    expect(first.title).toBeUndefined();
    expect(first.postKind).toBeUndefined();
    expect(first.channel).toBeUndefined();
  });
});
