/**
 * THE GLOBAL TEAM'S HOME (plan ekip-penceresi-v2 C5, SECURITY GATE): a hidden machine vault
 * `__global__` at `~/.dreamcontext/global-team/` where the owner talks to a GLOBAL member without a
 * project. Pins G1 (who may start there), G3 (what it serves, by method), G4 (readiness and the open
 * door that repairs it) and G5 (off reaches every place). The reserved-name resolvers are pinned in
 * `assistant-resolver-contract.test.ts` beside `__assistant__`.
 *
 * Scratch HOME (`pattern-test-isolation-injectable`), never the user's.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Readable } from 'node:stream';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

const HOME = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof import('node:os');
  const home = fs.realpathSync(fs.mkdtempSync(`${os.tmpdir()}/global-team-home-`));
  process.env.HOME = home;
  return home;
});

const homeLib = await import('../../src/lib/global-team/home.js');
const gt = await import('../../src/server/routes/global-team.js');
const { PRE_TOOL_USE_ENTRIES } = await import('../../src/cli/commands/install-skill.js');
const { createGlobalAgent, createAgent, setAgentCallEnabled } = await import('../../src/lib/agents/store.js');
const { addVault } = await import('../../src/lib/vaults.js');
const { resolveRequestVault, apiVaultGate } = await import('../../src/server/index.js');
const { stopGlobalMemberEverywhere } = await import('../../src/server/routes/super.js');
const { MEMBER_SUPER_DIR } = await import('../../src/lib/super/store.js');

const ROOT = homeLib.globalTeamProjectRoot(HOME);
const ACME = join(HOME, 'projects', 'acme-app');
const PROMPT = 'Plan the projects.\nWrite the plan as a list.';

/** The settings `setup` writes: every PreToolUse pair of the shipped table, as hook groups. */
function writeSettings(pairs = PRE_TOOL_USE_ENTRIES): void {
  mkdirSync(join(ROOT, '.claude'), { recursive: true });
  const groups = pairs.map((p) => ({ matcher: p.matcher, hooks: [{ type: 'command', command: p.command }] }));
  writeFileSync(join(ROOT, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: groups } }, null, 2));
}

/** A fake `dreamcontext init` + `setup` (the real runner spawns the CLI). */
const goodRunner: import('../../src/server/routes/global-team.js').GlobalHomeRunner = async (args, cwd) => {
  if (args[0] === 'init') mkdirSync(join(cwd, '_dream_context', 'state'), { recursive: true });
  if (args[0] === 'setup') writeSettings();
};

function req(opts: { method?: string; url: string; remote?: string; headers?: Record<string, string> }): IncomingMessage {
  return Object.assign(Readable.from([]), {
    method: opts.method ?? 'GET',
    url: opts.url,
    headers: { host: '127.0.0.1:4173', ...(opts.headers ?? {}) },
    socket: { remoteAddress: opts.remote ?? '127.0.0.1' },
  }) as unknown as IncomingMessage;
}
function makeRes() {
  let status = 0;
  const res = { writeHead(code: number) { status = code; }, setHeader() {}, end() {} } as unknown as ServerResponse;
  return { res, status: () => status };
}

let savedDesktop: string | undefined;
beforeAll(() => {
  savedDesktop = process.env.DREAMCONTEXT_DESKTOP;
  process.env.DREAMCONTEXT_DESKTOP = '1';
  mkdirSync(join(ACME, '_dream_context', 'state'), { recursive: true });
  addVault('acme-app', ACME, HOME);
  createGlobalAgent({ slug: 'mira', title: 'Mira', prompt: PROMPT }, { approve: { now: new Date() } });
  createGlobalAgent({ slug: 'wren', title: 'Wren', prompt: PROMPT });
  createAgent(join(ACME, '_dream_context'), { slug: 'gantt', title: 'Gantt', prompt: PROMPT }, { approve: { now: new Date() } });
});
afterAll(() => {
  if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop;
});

describe('G4: the home is ready only when it is ours and carries every gate', () => {
  beforeEach(() => { rmSync(ROOT, { recursive: true, force: true }); });

  it('the shipped table has PreToolUse gates and the reference is a filter over it', () => {
    expect(PRE_TOOL_USE_ENTRIES.length).toBeGreaterThan(0);
    expect(PRE_TOOL_USE_ENTRIES.every((p) => typeof p.command === 'string' && p.command)).toBe(true);
  });

  it('prepareGlobalHome makes a private ready home; init runs once, setup every time it is not ready', async () => {
    const calls: string[] = [];
    await gt.prepareGlobalHome(HOME, async (a, c) => { calls.push(a[0]); await goodRunner(a, c); });
    expect(calls).toEqual(['init', 'setup']);
    expect(gt.globalHomeIsReady(HOME)).toBe(true);
    expect(existsSync(homeLib.globalHomeMarkerPath(HOME))).toBe(true);
    // Ready: nothing runs again.
    await gt.prepareGlobalHome(HOME, async (a) => { calls.push(a[0]); });
    expect(calls).toEqual(['init', 'setup']);
  });

  it('a setup killed after init leaves it NOT ready (no marker), and the next open repairs it', async () => {
    await expect(gt.prepareGlobalHome(HOME, async (a, c) => {
      if (a[0] === 'init') return goodRunner(a, c);
      throw new Error('killed');
    })).rejects.toThrow(/killed/);
    expect(existsSync(homeLib.globalHomeMarkerPath(HOME))).toBe(false);
    expect(gt.globalHomeIsReady(HOME)).toBe(false);
    const calls: string[] = [];
    await gt.prepareGlobalHome(HOME, async (a, c) => { calls.push(a[0]); await goodRunner(a, c); });
    expect(calls).toEqual(['setup']);
    expect(gt.globalHomeIsReady(HOME)).toBe(true);
  });

  it('one matcher removed from its settings = not ready; the next open puts it back', async () => {
    await gt.prepareGlobalHome(HOME, goodRunner);
    writeSettings(PRE_TOOL_USE_ENTRIES.slice(1));
    expect(gt.globalHomeIsReady(HOME)).toBe(false);
    await gt.prepareGlobalHome(HOME, goodRunner);
    expect(gt.globalHomeIsReady(HOME)).toBe(true);
  });

  it('a setup that leaves a gate out is refused loudly and the home stays not ready', async () => {
    await expect(gt.prepareGlobalHome(HOME, async (a, c) => {
      if (a[0] === 'init') return goodRunner(a, c);
      writeSettings(PRE_TOOL_USE_ENTRIES.slice(1));
    })).rejects.toThrow(/safety hooks/);
    expect(gt.globalHomeIsReady(HOME)).toBe(false);
  });

  it('no marker, an open mode, a symlinked home, or no table injected = not ready', async () => {
    await gt.prepareGlobalHome(HOME, goodRunner);
    expect(homeLib.globalHomeReady(HOME, [])).toBe(false);
    rmSync(homeLib.globalHomeMarkerPath(HOME));
    expect(gt.globalHomeIsReady(HOME)).toBe(false);
    homeLib.writeGlobalHomeMarker(HOME);
    chmodSync(ROOT, 0o755);
    expect(gt.globalHomeIsReady(HOME)).toBe(false);
    chmodSync(ROOT, 0o700);
    expect(gt.globalHomeIsReady(HOME)).toBe(true);
    // A symlink where the home should be is never a home, and the open door will not build through it.
    const elsewhere = join(HOME, 'elsewhere');
    rmSync(ROOT, { recursive: true, force: true });
    mkdirSync(elsewhere, { recursive: true, mode: 0o700 });
    symlinkSync(elsewhere, ROOT);
    expect(gt.globalHomeIsReady(HOME)).toBe(false);
    await expect(gt.prepareGlobalHome(HOME, goodRunner)).rejects.toThrow(/private folder/);
    expect(readdirSync(elsewhere)).toEqual([]);
    rmSync(ROOT, { force: true });
  });

  it('the open route answers only the desktop app on this computer', async () => {
    const off = (r: IncomingMessage) => { const x = makeRes(); return gt.handleGlobalTeamOpen(r, x.res).then(() => x.status()); };
    // Off loopback, and a website the owner visits (foreign Origin): refused before any work.
    expect(await off(req({ method: 'POST', url: '/api/global-team/open', remote: '100.64.1.2', headers: { origin: 'http://127.0.0.1:4173' } }))).toBe(403);
    expect(await off(req({ method: 'POST', url: '/api/global-team/open', headers: { origin: 'https://evil.example' } }))).toBe(403);
    process.env.DREAMCONTEXT_DESKTOP = '0';
    try {
      expect(await off(req({ method: 'POST', url: '/api/global-team/open', headers: { origin: 'http://127.0.0.1:4173' } }))).toBe(403);
    } finally { process.env.DREAMCONTEXT_DESKTOP = '1'; }
    expect(existsSync(ROOT)).toBe(false);
  });
});

describe('the reserved name reaches the home only while it is ready, only from this desktop', () => {
  beforeAll(async () => { rmSync(ROOT, { recursive: true, force: true }); await gt.prepareGlobalHome(HOME, goodRunner); });

  it('a loopback desktop request resolves to the home brain, never a project', () => {
    expect(resolveRequestVault(req({ url: '/api/tasks', headers: { 'x-dreamcontext-vault': '__global__' } }))).toBe(homeLib.globalTeamContextRoot(HOME));
  });
  it('a remote peer or a non-desktop server is refused', () => {
    expect(resolveRequestVault(req({ url: '/api/tasks', remote: '100.64.1.2', headers: { 'x-dreamcontext-vault': '__global__' } }))).toBe('FORBIDDEN');
    process.env.DREAMCONTEXT_DESKTOP = '0';
    try { expect(resolveRequestVault(req({ url: '/x', headers: { 'x-dreamcontext-vault': '__global__' } }))).toBe('FORBIDDEN'); }
    finally { process.env.DREAMCONTEXT_DESKTOP = '1'; }
  });
  it('a home that is not ready is an unknown vault', () => {
    rmSync(homeLib.globalHomeMarkerPath(HOME));
    try { expect(resolveRequestVault(req({ url: '/x', headers: { 'x-dreamcontext-vault': '__global__' } }))).toBe('INVALID'); }
    finally { homeLib.writeGlobalHomeMarker(HOME); }
  });
});

describe('G3: what the home serves, by method', () => {
  beforeAll(async () => { if (!gt.globalHomeIsReady(HOME)) await gt.prepareGlobalHome(HOME, goodRunner); });
  const gate = (method: string, url: string) => apiVaultGate(req({ method, url, headers: { 'x-dreamcontext-vault': '__global__' } }), new URL(url, 'http://x').pathname, null);

  it('every GET is served against the home (tasks, automations, feeds, super state)', () => {
    for (const url of ['/api/tasks', '/api/automations', '/api/agent/feed', '/api/super/state?superId=m:mira', '/api/team-draft']) {
      expect(gate('GET', url), url).toMatchObject({ ok: true });
    }
  });
  it('the member chat\'s own writes are served', () => {
    for (const url of ['/api/super/member', '/api/super/seen', '/api/agent/super-answer', '/api/team-draft', '/api/agent/sessions', '/api/agents', '/api/agents/mira/update', '/api/agents/mira/approve', '/api/agents/mira/scorecard/rate',
      // The member panel's Profile About line and its Learned tab's rule Edit (plan uye-profil A).
      '/api/agents/mira/summary', '/api/learned/k7m2q6xw4b/edit',
      // The cards a member posts in its general chat: a learned rule's taps, a named file's Allow.
      '/api/learned/k7m2q6xw4b/undo', '/api/learned/k7m2q6xw4b/keep', '/api/learned/k7m2q6xw4b/drop', '/api/agent/grant']) {
      expect(gate('POST', url), url).toMatchObject({ ok: true });
    }
  });
  it('a project\'s write family is refused with 404', () => {
    for (const url of ['/api/tasks', '/api/tasks/x/status', '/api/automations/x/approve', '/api/automations', '/api/git/commit', '/api/grants', '/api/super/enable', '/api/super/disable', '/api/super/first-read', '/api/knowledge', '/api/whiteboards',
      // The brain sync is a project's (the Global list never draws it); a learned id that is not one.
      '/api/agents/sync/confirm', '/api/agents/inbox/x1', '/api/learned/../undo', '/api/learned/k7m2q6xw4b/approve']) {
      expect(gate('POST', url), url).toMatchObject({ ok: false, status: 404 });
    }
    expect(gate('DELETE', '/api/tasks/x')).toMatchObject({ ok: false, status: 404 });
  });
  it('a manifest write is served for a GLOBAL slug only; a project slug or a project verb is 404', () => {
    expect(gate('POST', '/api/agents/gantt/update')).toMatchObject({ ok: false, status: 404 });
    expect(gate('POST', '/api/agents/nobody/update')).toMatchObject({ ok: false, status: 404 });
    expect(gate('POST', '/api/agents/gantt/summary')).toMatchObject({ ok: false, status: 404 });
    for (const verb of ['place', 'board-scope', 'bring-here', 'permissions']) {
      expect(gate('POST', `/api/agents/mira/${verb}`), verb).toMatchObject({ ok: false, status: 404 });
    }
  });
  it('a project vault is untouched by the gate', () => {
    expect(apiVaultGate(req({ method: 'POST', url: '/api/tasks', headers: { 'x-dreamcontext-vault': 'acme-app' } }), '/api/tasks', null)).toMatchObject({ ok: true });
  });
  it('a GET on the home writes only under the home: every project\'s state/.super stays as it was', async () => {
    const before = existsSync(join(ACME, '_dream_context', 'state', '.super')) ? readdirSync(join(ACME, '_dream_context', 'state', '.super')) : null;
    const { handleSuperStateGet } = await import('../../src/server/routes/super.js');
    const r = makeRes();
    await handleSuperStateGet(req({ url: '/api/super/state', headers: { 'x-dreamcontext-vault': '__global__' } }), r.res, {}, homeLib.globalTeamContextRoot(HOME));
    const after = existsSync(join(ACME, '_dream_context', 'state', '.super')) ? readdirSync(join(ACME, '_dream_context', 'state', '.super')) : null;
    expect(after).toEqual(before);
  });
});

describe('G1: only an approved, enabled global member\'s own chat starts in the home', () => {
  beforeAll(async () => { if (!gt.globalHomeIsReady(HOME)) await gt.prepareGlobalHome(HOME, goodRunner); });

  it('admits the member Super of an approved global member (and its respawns, same opts)', () => {
    expect(gt.globalHomeAdmits({ mode: 'super', agent: 'mira' }, HOME)).toEqual({ ok: true });
  });
  it('refuses every other kind, each with its reason', () => {
    const cases: Array<[string, import('../../src/server/routes/global-team.js').GlobalAdmitOpts, RegExp]> = [
      ['a headless wake (wakeSuperHeadless sets cause)', { mode: 'super', agent: 'mira', cause: 'wake' }, /wake/],
      ['a plain chat', { mode: 'develop' }, /own chat/],
      ['the main Super', { mode: 'super' }, /main Super/],
      ['a card chat', { mode: 'super', agent: 'mira', card: { id: 'c' } }, /own chat/],
      ['a bridge-tool chat', { mode: 'super', agent: 'mira', tool: 'codex' }, /own chat/],
      ['a first read', { mode: 'super', agent: 'mira', firstRead: true }, /own chat/],
      ['a crew child (lean)', { mode: 'super', agent: 'mira', leanMcp: true }, /helpers/],
      ['a member crew child', { mode: 'super', agent: 'mira', memberCrew: 'mira' }, /helpers/],
      ['a project member', { mode: 'super', agent: 'gantt' }, /not a global member/],
      ['an unapproved global member', { mode: 'super', agent: 'wren' }, /approval/],
    ];
    for (const [name, opts, why] of cases) {
      const got = gt.globalHomeAdmits(opts, HOME);
      expect(got.ok, name).toBe(false);
      if (!got.ok) expect(got.reason, name).toMatch(why);
    }
  });
  it('a global member turned off is refused at its next start', () => {

    setAgentCallEnabled(homeLib.globalTeamContextRoot(HOME), 'mira', false);
    try { expect(gt.globalHomeAdmits({ mode: 'super', agent: 'mira' }, HOME)).toMatchObject({ ok: false, reason: expect.stringMatching(/turned off/) }); }
    finally { setAgentCallEnabled(homeLib.globalTeamContextRoot(HOME), 'mira', true); }
  });
  it('the one predicate sits in the one spawn function, before the process; a wake says so', () => {
    const chat = readFileSync(join(process.cwd(), 'src/server/routes/agent-chat.ts'), 'utf-8');
    const start = chat.indexOf('export function startChatSession(');
    const gateAt = chat.indexOf('globalHomeAdmits(requested)', start);
    const spawnAt = chat.indexOf('spawn(', gateAt);
    expect(start).toBeGreaterThan(0);
    expect(gateAt).toBeGreaterThan(start);
    expect(spawnAt).toBeGreaterThan(gateAt);
    expect(readFileSync(join(process.cwd(), 'src/server/headless-super.ts'), 'utf-8')).toMatch(/cause: 'wake'/);
    // Every server-started door goes through startChatSession, so it meets the predicate.
    expect(readFileSync(join(process.cwd(), 'src/server/headless-child.ts'), 'utf-8')).toMatch(/startChatSession\b/);
  });
});

describe('G5: off in one project stops its general chat too', () => {
  it('stops its member Super in every root holding a record: each project and the home', async () => {
    const homeCtx = homeLib.globalTeamContextRoot(HOME);
    for (const ctx of [join(ACME, '_dream_context'), homeCtx]) {
      mkdirSync(join(ctx, MEMBER_SUPER_DIR), { recursive: true });
      writeFileSync(join(ctx, MEMBER_SUPER_DIR, 'mira.json'), JSON.stringify({ enabled: true, children: {}, queue: [], containers: [] }));
    }
    const stopped = await stopGlobalMemberEverywhere('mira', HOME);
    expect(stopped.sort()).toEqual([join(ACME, '_dream_context'), homeCtx].sort());
    expect(JSON.parse(readFileSync(join(homeCtx, MEMBER_SUPER_DIR, 'mira.json'), 'utf-8')).enabled).toBe(false);
  });
  it('the switch route calls it for a global member', () => {
    const agents = readFileSync(join(process.cwd(), 'src/server/routes/agents.ts'), 'utf-8');
    expect(agents).toMatch(/isGlobalHere\(contextRoot, params\.slug\)\) \{\s*const \{ stopGlobalMemberEverywhere \}/);
  });
});

describe('what the general chat is told', () => {
  it('its briefing says it has no project and starts no helpers', () => {
    expect(homeLib.GLOBAL_HOME_BRIEFING).toMatch(/without a project/);
    expect(homeLib.GLOBAL_HOME_BRIEFING).toMatch(/never write a project's brain/);
    expect(homeLib.GLOBAL_HOME_BRIEFING).toMatch(/cannot start helpers/);
    expect(homeLib.GLOBAL_HOME_BRIEFING).not.toMatch(/—/);
  });
});
