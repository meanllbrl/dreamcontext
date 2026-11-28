/**
 * A member's one-line summary (plan uye-profil A, owner 28 Nov): the panel's head line, read from
 * the frontmatter key `summary`, never derived from the prompt; written without re-approval; the
 * route answers the summary row and refuses a page that is not the owner's.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setGlobalGitHubLogin } from '../../src/lib/git-sync/auth-store.js';
import { createAgent, getAgent, updateAgent } from '../../src/lib/agents/store.js';
import { getRunTarget } from '../../src/lib/automations/store.js';
import { checkApproval } from '../../src/lib/automations/registry.js';
import { normalizeSummary, readMemberSummary, setMemberSummary, SUMMARY_MAX_CHARS } from '../../src/lib/agents/member-oneline.js';
import { handleAgentsSummary, handleAgentsList } from '../../src/server/routes/agents.js';
import { OWNER_PAGE_HEADERS } from '../helpers/owner-page.js';

function makeRes(): { res: ServerResponse; status: () => number; body: () => Record<string, unknown> } {
  let statusCode = 0;
  let responseBody: unknown = null;
  const res = {
    writeHead(code: number) { statusCode = code; },
    end(data: string) { try { responseBody = JSON.parse(data); } catch { responseBody = data; } },
    setHeader() {},
  } as unknown as ServerResponse;
  return { res, status: () => statusCode, body: () => responseBody as Record<string, unknown> };
}

function post(body: unknown, owner = true): IncomingMessage {
  const readable = Readable.from([Buffer.from(JSON.stringify(body), 'utf-8')]);
  return Object.assign(readable, { method: 'POST', headers: owner ? { ...OWNER_PAGE_HEADERS } : {} }) as unknown as IncomingMessage;
}

const NOW = new Date('2026-11-28T09:00:00.000Z');
let projectRoot: string;
let contextRoot: string;
let realHome: string | undefined;
let home: string;

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-summary-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'automations'), { recursive: true });
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  realHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), 'dc-summary-home-'));
  process.env.HOME = home;
  setGlobalGitHubLogin('bob', home);
  createAgent(contextRoot, { slug: 'meta', title: 'Meta · The UA Manager', prompt: 'Sen **Meta**\'sın, Tilki\'nin UA Manager\'ı.' }, { approve: { now: NOW } });
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(home, { recursive: true, force: true });
  rmSync(projectRoot, { recursive: true, force: true });
});

describe('member summary', () => {
  it('normalizes to one line and caps it', () => {
    expect(normalizeSummary('  Runs\n the  ads. ')).toBe('Runs the ads.');
    expect(normalizeSummary('')).toBeNull();
    expect(normalizeSummary(42)).toBeNull();
    expect(normalizeSummary('x'.repeat(500))!.length).toBe(SUMMARY_MAX_CHARS);
  });

  it('is none until written, never the prompt; set and removed without touching the approval', () => {
    const path = getAgent(contextRoot, 'meta')!.path;
    expect(readMemberSummary(path)).toBeNull();
    expect(setMemberSummary(contextRoot, 'meta', 'Runs paid acquisition on Meta Ads.')).toBe('Runs paid acquisition on Meta Ads.');
    expect(readFileSync(path, 'utf-8')).toMatch(/^summary: Runs paid acquisition on Meta Ads\.$/m);
    // Unhashed: the member keeps running on its approval.
    expect(checkApproval(projectRoot, getRunTarget(contextRoot, 'meta', 'agent')!, undefined, 'run').approved).toBe(true);
    // An identity edit keeps it.
    updateAgent(contextRoot, 'meta', { title: 'Meta · The UA Lead' });
    expect(readMemberSummary(path)).toBe('Runs paid acquisition on Meta Ads.');
    expect(setMemberSummary(contextRoot, 'meta', null)).toBeNull();
    expect(readFileSync(path, 'utf-8')).not.toMatch(/^summary:/m);
  });

  it('refuses a summary over one line\'s length', () => {
    expect(() => setMemberSummary(contextRoot, 'meta', 'x'.repeat(SUMMARY_MAX_CHARS + 1))).toThrow(/at most/);
  });

  it('the route writes it from the owner page, answers the row, and the list carries it', async () => {
    const r = makeRes();
    await handleAgentsSummary(post({ summary: 'Runs the ads.' }), r.res, { slug: 'meta' }, contextRoot);
    expect(r.status()).toBe(200);
    const list = makeRes();
    await handleAgentsList({ method: 'GET', headers: {}, url: '/api/agents' } as unknown as IncomingMessage, list.res, {}, contextRoot);
    const rows = (list.body().agents ?? list.body()) as Array<{ slug: string; summary: string | null }>;
    expect(rows.find((a) => a.slug === 'meta')?.summary).toBe('Runs the ads.');
    const refused = makeRes();
    await handleAgentsSummary(post({ summary: 'x' }, false), refused.res, { slug: 'meta' }, contextRoot);
    expect(refused.status()).toBe(403);
    const bad = makeRes();
    await handleAgentsSummary(post({ summary: 3 }), bad.res, { slug: 'meta' }, contextRoot);
    expect(bad.status()).toBe(400);
  });
});
