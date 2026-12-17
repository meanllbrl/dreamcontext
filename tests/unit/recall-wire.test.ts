/**
 * The shortlist wire of event-first retrieval (plan hafiza-yeni-yon C5): a candidate carries `confidence` and
 * `lastConfirmedAt` (and a record's chain), `shortlistFromWire` parses them and reads a missing or malformed
 * field as an older server; the hook sends its last guided event and core ids, and the server and worker read
 * them bounded. Fictional data; HOME is a temp dir.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shortlistViaDashboard } from '../../src/cli/commands/hook.js';
import { SCOPE_CORE_IDS_MAX, scopeArgsFromWire, shortlistFromWire, type Shortlist } from '../../src/lib/recall-judged.js';
import { memoryLine, pickPrompt, type JudgeCandidate } from '../../src/lib/recall-judge.js';

const NOW = new Date('2026-12-14T10:00:00Z');

const WITH_FIELDS: Shortlist = {
  keys: ['knowledge/record#r-1', 'knowledge/checkout-flow'],
  strong: ['knowledge/record#r-1'],
  channel: 'none',
  e5: 'off',
  ms: 4,
  scope: { paths: ['engineering/payments'], confidence: 0.8, scoped: true },
  docs: [
    ['knowledge/record#r-1', {
      type: 'knowledge', path: '/v/_dream_context/core/records.jsonl', relPath: 'core/records.jsonl', slug: 'record#r-1',
      title: 'Retry limit: 8 attempts', description: '', tags: [], bodyChars: 24,
      section: { heading: '', text: 'now: Retry limit: 8 attempts\nbefore: Retry limit: 5 attempts (dropped: the provider allows more)' },
      confidence: 0.84, lastConfirmedAt: '2026-12-10T09:00:00.000Z',
      chain: ['now: Retry limit: 8 attempts', 'before: Retry limit: 5 attempts (dropped: the provider allows more)'],
    }],
    ['knowledge/checkout-flow', {
      type: 'knowledge', path: '/v/_dream_context/knowledge/checkout-flow.md', relPath: 'knowledge/checkout-flow.md', slug: 'checkout-flow',
      title: 'checkout-flow', description: 'how the checkout pays', tags: [], bodyChars: 120,
      section: { heading: 'Flow', text: 'checkout flow payment provider webhook retries' },
    }],
  ],
};

describe('shortlistFromWire', () => {
  it('keeps confidence, last confirmed, the chain and the scope through JSON', () => {
    const parsed = shortlistFromWire(JSON.parse(JSON.stringify(WITH_FIELDS)));
    expect(parsed).toEqual(WITH_FIELDS);
  });

  it('an older server sends none of them: parsed, and absent', () => {
    const old = JSON.parse(JSON.stringify(WITH_FIELDS)) as Record<string, unknown>;
    delete old.scope;
    for (const [, d] of old.docs as [string, Record<string, unknown>][]) { delete d.confidence; delete d.lastConfirmedAt; delete d.chain; }
    const parsed = shortlistFromWire(old);
    expect(parsed).not.toBeNull();
    expect(parsed!.scope).toBeUndefined();
    for (const [, d] of parsed!.docs) {
      expect(d).not.toHaveProperty('confidence');
      expect(d).not.toHaveProperty('lastConfirmedAt');
      expect(d).not.toHaveProperty('chain');
    }
  });

  it('a malformed field reads as absent, never as a refusal of the whole list', () => {
    const bad = JSON.parse(JSON.stringify(WITH_FIELDS)) as Record<string, unknown>;
    bad.scope = { paths: 'design', confidence: 'high' };
    const d = (bad.docs as [string, Record<string, unknown>][])[0]![1];
    d.confidence = '0.9';
    d.lastConfirmedAt = 'yesterday';
    d.chain = [1, 2];
    const parsed = shortlistFromWire(bad);
    expect(parsed).not.toBeNull();
    expect(parsed!.scope).toBeUndefined();
    expect(parsed!.docs[0]![1]).not.toHaveProperty('confidence');
    expect(parsed!.docs[0]![1]).not.toHaveProperty('lastConfirmedAt');
    expect(parsed!.docs[0]![1]).not.toHaveProperty('chain');
  });
});

describe('the judge prompt fields', () => {
  it('memoryLine: one line for a live record, nothing for a file', () => {
    expect(memoryLine({})).toBe('');
    expect(memoryLine({ confidence: 0.836, lastConfirmedAt: '2026-12-10T09:00:00.000Z' })).toBe('memory: confidence 0.84, last confirmed 2026-12-10\n');
    expect(memoryLine({ confidence: 1.7 })).toBe('memory: confidence 1.00\n');
    expect(memoryLine({ lastConfirmedAt: 'not a date' })).toBe('');
  });

  it('a candidate without the fields is the measured block, byte for byte', () => {
    const c: JudgeCandidate = { key: 'knowledge/a', relPath: 'knowledge/a.md', title: 'A', description: 'about a', section: { heading: 'H', text: 'body' } };
    const p = pickPrompt({ text: 'turn' }, [c], () => ['when a']);
    expect(p.endsWith('Candidates:\n<candidate id="c0">\npath: knowledge/a.md\ntitle: A\ndescription: about a\nsection: H\nbody\nneeded when:\n- when a\n</candidate>')).toBe(true);
    const withFields = pickPrompt({ text: 'turn' }, [{ ...c, confidence: 0.6, lastConfirmedAt: '2026-12-14T10:00:00Z' }], () => ['when a']);
    expect(withFields.replace('memory: confidence 0.60, last confirmed 2026-12-14\n', '')).toBe(p);
  });
});

describe('scopeArgsFromWire', () => {
  it('reads a string event and string ids, bounded; anything else is absent', () => {
    expect(scopeArgsFromWire({})).toEqual({});
    expect(scopeArgsFromWire({ lastEvent: 'design/ui', coreIds: ['r-1', 'b-2'] })).toEqual({ lastEvent: 'design/ui', coreIds: new Set(['r-1', 'b-2']) });
    expect(scopeArgsFromWire({ lastEvent: 42, coreIds: 'r-1' })).toEqual({});
    expect(scopeArgsFromWire({ lastEvent: 'x'.repeat(500), coreIds: [1, '', 'r-3'] })).toEqual({ coreIds: new Set(['r-3']) });
    const many = Array.from({ length: SCOPE_CORE_IDS_MAX + 50 }, (_, i) => `r-${i}`);
    expect(scopeArgsFromWire({ coreIds: many }).coreIds!.size).toBe(SCOPE_CORE_IDS_MAX);
  });
});

describe('the hook sends its scope to the server', () => {
  let dir: string;
  let home: string;
  let server: Server;
  let port: number;
  let lastBody: Record<string, unknown> = {};

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dc-recall-wire-'));
    home = join(dir, 'home');
    mkdirSync(home, { recursive: true });
    server = createServer((req, res) => {
      let data = '';
      req.on('data', (c) => { data += c; });
      req.on('end', () => {
        lastBody = JSON.parse(data) as Record<string, unknown>;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ kind: 'shortlist', tier: 'local', shortlist: WITH_FIELDS }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  });

  it('with a last event and core ids, both ride the request and the fields come back', async () => {
    const got = await shortlistViaDashboard(
      { search: 'retry limit', prev: null, root: join(dir, 'proj', '_dream_context'), tier: 'local', now: NOW, lastEvent: 'engineering/payments', coreIds: new Set(['r-9']) },
      { port, home },
    );
    expect(lastBody.lastEvent).toBe('engineering/payments');
    expect(lastBody.coreIds).toEqual(['r-9']);
    expect(got?.shortlist.docs[0]![1].confidence).toBe(0.84);
    expect(got?.shortlist.scope).toEqual(WITH_FIELDS.scope);
  });

  it('without them, the request is the one an older hook sent', async () => {
    await shortlistViaDashboard({ search: 'retry limit', prev: null, root: join(dir, 'proj', '_dream_context'), tier: 'local', now: NOW }, { port, home });
    expect(lastBody).not.toHaveProperty('lastEvent');
    expect(lastBody).not.toHaveProperty('coreIds');
  });
});
