/**
 * Agents see every app's tools on this Mac (apps-tek-yer C7, D6; criterion 5), and an app's own
 * assistant keeps its own project's (C6, G3; criterion 4):
 *  - the hook, recall and the brain MCP, from a project with no apps and from a code repo whose
 *    `_dream_context` links to a brain, list every app of every project, the same set;
 *  - a catalog entry whose repo is an app this Mac already has (installed from it, or published
 *    to it) is not offered as "not installed";
 *  - a duplicate slug carries `--project <vault>` and a distinct doc id;
 *  - with `DREAMCONTEXT_AGENT_CHAT=app-<slug>` (or the server's `withAppChat` for hybrid recall
 *    through the dashboard), only its own project's apps; its bash gate denies `--project`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macAppTools, withAppChat, appArgs, toolDocId } from '../../src/lib/apps/tools.js';
import { appToolDocs, appToolsBlock } from '../../src/lib/apps/tool-index.js';
import { buildCorpus } from '../../src/lib/recall.js';
import { callBrainTool } from '../../src/lib/brain-mcp/server.js';
import { updateAppShare } from '../../src/lib/apps/registry.js';
import { catalogEntryFor, upsertCatalogEntry } from '../../src/lib/apps/catalog.js';
import { parseManifest } from '../../src/lib/apps/manifest.js';
import { classifyBash } from '../../src/lib/apps/bash-gate.js';
import { addDuplicate, makeApp, makeProject } from '../helpers/mac-apps.js';

const TOOLS = { backend: { command: 'node s.mjs', health: '/health' }, actions: [{ id: 'snapshot', title: 'Freight snapshot', method: 'GET', path: '/api/yuk', does: 'Reads the freight load' }] };
const RAKIP = { backend: { command: 'node s.mjs', health: '/health' }, actions: [{ id: 'ads', title: 'Competitor ads', method: 'GET', path: '/api/ads', does: 'Lists competitor ads' }] };

let home: string;
let a: string; let b: string; let c: string;
const savedHome = process.env.HOME;
const savedChat = process.env.DREAMCONTEXT_AGENT_CHAT;
const ctx = (p: string) => join(p, '_dream_context');
const ids = (l: ReturnType<typeof macAppTools>) => l.installed.map((x) => `${x.project}:${x.slug}`).sort();

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-tools-mac-')));
  process.env.HOME = home;
  delete process.env.DREAMCONTEXT_AGENT_CHAT;
  a = makeProject(home, 'alpha');
  b = makeProject(home, 'beta');
  c = makeProject(home, 'gamma'); // no apps of its own
  makeApp(home, a, 'alpha', 'yuk', TOOLS);
  makeApp(home, b, 'beta', 'rakip', RAKIP);
});
afterEach(() => {
  process.env.HOME = savedHome;
  if (savedChat === undefined) delete process.env.DREAMCONTEXT_AGENT_CHAT; else process.env.DREAMCONTEXT_AGENT_CHAT = savedChat;
  rmSync(home, { recursive: true, force: true });
});

describe('every app on this Mac (criterion 5)', () => {
  it('from a project with no apps, and from a code repo linked to a brain', () => {
    expect(ids(macAppTools(home, ctx(c), {}))).toEqual(['alpha:yuk', 'beta:rakip']);
    const code = join(home, 'code-repo');
    mkdirSync(code, { recursive: true });
    symlinkSync(ctx(c), join(code, '_dream_context'));
    expect(ids(macAppTools(home, join(code, '_dream_context'), {}))).toEqual(['alpha:yuk', 'beta:rakip']);
  });

  it('the hook block names another project\'s tool with its command', () => {
    const block = appToolsBlock('what is the freight snapshot today', ctx(c), home) ?? '';
    expect(block).toContain('dreamcontext apps do yuk snapshot --json');
  });

  it('the hook, recall and the brain MCP list the same apps', async () => {
    const hook = new Set(appToolDocs(home, ctx(c)).map((d) => d.doc.slug));
    const recall = new Set(buildCorpus(ctx(c), { types: ['app'] }).map((d) => d.slug));
    expect([...recall].sort()).toEqual([...hook].sort());
    expect([...hook].sort()).toEqual(['rakip/ads', 'yuk/snapshot']);
    const ran: string[][] = [];
    const run = async (args: readonly string[]) => { ran.push([...args]); return { code: 0, output: '{}' }; };
    for (const [slug, tool] of [['yuk', 'snapshot'], ['rakip', 'ads']]) {
      const r = await callBrainTool('app', { slug, tool }, { project: c, vault: ctx(c) }, run, {}, home) as { isError?: boolean };
      expect(r.isError).toBeUndefined();
    }
    expect(ran).toEqual([['apps', 'do', 'yuk', 'snapshot', '--json'], ['apps', 'do', 'rakip', 'ads', '--json']]);
  });

  it('a catalog entry this Mac already has (by its repo) is not "not installed"', () => {
    const entry = (slug: string, repo: string) => {
      const m = parseManifest(JSON.stringify({ slug, name: slug, ...TOOLS }), null);
      if (!m.ok) throw new Error('manifest');
      upsertCatalogEntry(ctx(c), catalogEntryFor(m.manifest, { repo, visibility: 'private', publishedBy: null }));
    };
    entry('yuk-izleme', 'acme/yuk');
    entry('other', 'acme/other');
    expect(macAppTools(home, ctx(c), {}).notInstalled.map((x) => x.slug).sort()).toEqual(['other', 'yuk-izleme']);
    // alpha's own app is published to acme/yuk: the same app, under another slug.
    updateAppShare(home, a, 'yuk', { publish: { host: 'github', fullName: 'Acme/Yuk', repoId: '1', public: false, lastSha: '', at: new Date().toISOString() } });
    expect(macAppTools(home, ctx(c), {}).notInstalled.map((x) => x.slug)).toEqual(['other']);
  });

  it('a duplicate slug names its project in the command and the doc id', async () => {
    const yuk = macAppTools(home, ctx(a), {}).installed.find((x) => x.slug === 'yuk')!;
    const reg = (await import('../../src/lib/apps/registry.js')).listApps(home, a)[0];
    addDuplicate(home, reg, b, 'beta', TOOLS);
    const both = macAppTools(home, ctx(c), {}).installed.filter((x) => x.slug === 'yuk');
    expect(both.map((x) => appArgs(x)).sort()).toEqual(['yuk --project alpha', 'yuk --project beta']);
    expect(both.map((x) => toolDocId(x, 'snapshot')).sort()).toEqual(['alpha/yuk/snapshot', 'beta/yuk/snapshot']);
    expect(appArgs(yuk)).toBe('yuk');
    const hook = appToolDocs(home, ctx(c)).map((d) => d.doc.slug).sort();
    const recall = buildCorpus(ctx(c), { types: ['app'] }).map((d) => d.slug).sort();
    expect(recall).toEqual(hook);
    // The brain MCP: two candidates without a project; the project picks one.
    const ran: string[][] = [];
    const run = async (args: readonly string[]) => { ran.push([...args]); return { code: 0, output: '{}' }; };
    const amb = await callBrainTool('app', { slug: 'yuk', tool: 'snapshot' }, { project: c, vault: ctx(c) }, run, {}, home) as { isError?: boolean; content: Array<{ text: string }> };
    expect(amb.isError).toBe(true);
    expect(amb.content[0].text).toContain('alpha, beta');
    await callBrainTool('app', { slug: 'yuk', tool: 'snapshot', project: 'beta' }, { project: c, vault: ctx(c) }, run, {}, home);
    expect(ran).toEqual([['apps', 'do', 'yuk', 'snapshot', '--project', 'beta', '--json']]);
  });
});

describe("an app's own assistant keeps its own project (criterion 4)", () => {
  const env = { DREAMCONTEXT_AGENT_CHAT: 'app-yuk' };

  it('apps tools, the hook and recall list only its own project\'s apps', () => {
    expect(ids(macAppTools(home, ctx(a), env))).toEqual(['alpha:yuk']);
    process.env.DREAMCONTEXT_AGENT_CHAT = 'app-yuk';
    expect(appToolDocs(home, ctx(a)).map((d) => d.doc.slug)).toEqual(['yuk/snapshot']);
    expect(appToolsBlock('competitor ads list', ctx(a), home)).toBeNull();
    expect(buildCorpus(ctx(a), { types: ['app'] }).map((d) => d.slug)).toEqual(['yuk/snapshot']);
  });

  it('hybrid recall through the dashboard: the server answers inside withAppChat', () => {
    // The server process carries no chat marker of its own: the request's appChat scopes it.
    expect(buildCorpus(ctx(a), { types: ['app'] }).map((d) => d.slug).sort()).toEqual(['rakip/ads', 'yuk/snapshot']);
    expect(withAppChat('app-yuk', () => buildCorpus(ctx(a), { types: ['app'] }).map((d) => d.slug))).toEqual(['yuk/snapshot']);
    // Not an app chat: unscoped.
    expect(withAppChat('ua-manager', () => buildCorpus(ctx(a), { types: ['app'] }).length)).toBe(2);
    // Two answers in flight do not lend each other their scope.
    const inner = withAppChat('app-yuk', () => macAppTools(home, ctx(a), {}).installed.length);
    expect(inner).toBe(1);
    expect(macAppTools(home, ctx(a), {}).installed.length).toBe(2);
  });

  it('its bash gate denies --project on every own-slug verb', () => {
    const g = { slug: 'yuk', appRoot: join(`${a}-apps`, 'yuk'), dataDir: join(ctx(a), 'apps', 'yuk'), actions: ['snapshot'], projectRoot: a, home };
    for (const cmd of ['dreamcontext apps do yuk snapshot --project beta', 'dreamcontext apps status yuk --project beta', 'dreamcontext apps logs yuk --project beta']) {
      expect(classifyBash(cmd, g).decision, cmd).toBe('deny');
    }
    expect(classifyBash('dreamcontext apps do yuk snapshot', g).decision).toBe('pass');
    expect(classifyBash('dreamcontext apps tools --project beta', g).decision).not.toBe('pass');
  });
});
