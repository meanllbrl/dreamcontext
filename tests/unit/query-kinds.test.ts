/**
 * The query → kind table (plan yeniden-indirme-kok C4, C7). A query the table forgets is
 * refreshed on any change (safe but wasteful); a kind it forgets is a stale screen. So:
 *  - every query key head in `dashboard/src` has an entry; the longest prefix wins;
 *  - every hub-bound entry's kinds include ALL the kinds the server table lists for its endpoint;
 *  - every kind named exists in its scope's constants; every `outside`/`dispatch` entry says why;
 *  - no query polls on an unconditional interval of ≤ 20 s outside the allow list.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUERY_KINDS, queryKindOf } from '../../dashboard/src/lib/queryKinds.js';
import { ENDPOINT_KINDS, endpointKinds } from '../../src/lib/live-data/endpoint-kinds.js';
import { GLOBAL_KINDS, VAULT_KINDS } from '../../src/lib/live-data/kinds.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SRC = join(ROOT, 'dashboard/src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}
const SOURCES = files(SRC).map((p) => ({ rel: relative(ROOT, p).split(sep).join('/'), text: readFileSync(p, 'utf-8') }));

/**
 * A named key constant's head as DEFINED in a file: `NAME = ['head'`, `NAME = 'head'`,
 * `NAME = (…) => ['head'`, `function NAME(…) { return ['head'`; or a reference to another
 * constant (`NAME = [...OTHER, …]`, `return [OTHER, …]`), kept as `@OTHER` and followed.
 */
const DEF = /(?:const|let)\s+(\w+)\s*=\s*(?:\([^)]*\)\s*=>\s*)?\[?\s*(?:'([^']+)'|(?:\.\.\.)?([A-Za-z_]\w*))/g;
const FN_DEF = /function\s+(\w+)\s*\([^)]*\)[^{]*\{\s*return\s*\[\s*(?:'([^']+)'|(?:\.\.\.)?([A-Za-z_]\w*))/g;
const defsIn = (text: string) => new Map([...text.matchAll(DEF), ...text.matchAll(FN_DEF)]
  .map((m) => [m[1]!, m[2] !== undefined ? m[2] : `@${m[3]!}`] as const));
const ALL_DEFS = new Map<string, Set<string>>();
for (const { text } of SOURCES) for (const [n, h] of defsIn(text)) { if (!ALL_DEFS.has(n)) ALL_DEFS.set(n, new Set()); ALL_DEFS.get(n)!.add(h); }

/** A constant used in a key: the file's own definition, else the one definition of that name elsewhere. */
function resolveConst(name: string, fileText: string, depth = 0): string | null {
  const own = defsIn(fileText).get(name);
  const all = ALL_DEFS.get(name);
  const def = own ?? (all && all.size === 1 ? [...all][0]! : null);
  if (def === null || !def.startsWith('@')) return def;
  return depth < 4 ? resolveConst(def.slice(1), fileText, depth + 1) : null;
}

/** Every query key HEAD the dashboard uses: literal heads, `const key = [...]` heads and named constants. */
function keyHeads(): { heads: Map<string, string>; unresolved: string[] } {
  const heads = new Map<string, string>();
  const unresolved: string[] = [];
  for (const { rel, text } of SOURCES) {
    for (const m of text.matchAll(/queryKey:\s*\[\s*'([^']+)'/g)) heads.set(m[1]!, rel);
    for (const m of text.matchAll(/const key = \[\s*'([^']+)'/g)) heads.set(m[1]!, rel);
    const named = [
      ...[...text.matchAll(/queryKey:\s*\[\s*\.\.\.(\w+)/g)].map((m) => m[1]!),
      ...[...text.matchAll(/queryKey:\s*\[\s*([A-Z_]+_KEY)\b/g)].map((m) => m[1]!),
      ...[...text.matchAll(/queryKey:\s*([A-Za-z_]+(?:Key|KEY))\b/g)].map((m) => m[1]!),
    ];
    for (const n of named) {
      const head = resolveConst(n, text);
      if (head) heads.set(head, rel); else unresolved.push(`${n} (${rel})`);
    }
  }
  return { heads, unresolved };
}

describe('query kinds table', () => {
  it('every query key head in dashboard/src has an entry', () => {
    const { heads } = keyHeads();
    expect(heads.size).toBeGreaterThan(80);
    const missing = [...heads].filter(([head]) => !QUERY_KINDS.some((e) => e.key[0] === head)).map(([h, f]) => `${h} (${f})`);
    expect(missing).toEqual([]);
  });

  it('every named key constant used in a query key resolves to one head', () => {
    // `w.refresh` (toolRules) and the like are keys handed in at run time, not query owners.
    expect(keyHeads().unresolved.filter((u) => !/^(key|w) /.test(u))).toEqual([]);
  });

  it('the longest prefix wins; an exact entry matches only its own length', () => {
    expect(queryKindOf(['knowledge'])).toMatchObject({ endpoint: '/knowledge' });
    expect(queryKindOf(['knowledge', 'a-page'])).toMatchObject({ outside: 'open document' });
    expect(queryKindOf(['theses', 'summary'])).toMatchObject({ endpoint: '/theses/summary' });
    expect(queryKindOf(['theses'])).toMatchObject({ endpoint: '/theses' });
    expect(queryKindOf(['releases', 'names'])).toMatchObject({ endpoint: '/releases/names' });
    expect(queryKindOf(['design', 'v', 'page', 'b', 'c', 'r1'])).toMatchObject({ outside: 'design rev' });
    expect(queryKindOf(['design', 'v', 'state'])).toMatchObject({ endpoint: '/design' });
    expect(queryKindOf(['super-member-summaries', 'v'])).toMatchObject({ dispatch: true });
    expect(queryKindOf(['no-such-key'])).toBeNull();
  });

  it('threads-widget T6: the Widgets board re-reads on a new post and on an agent face change', () => {
    expect(endpointKinds('/widgets')).toMatchObject({ global: expect.arrayContaining(['threads', 'agents', 'widgets']) });
    expect(queryKindOf(['phone-widgets'])).toMatchObject({ endpoint: '/widgets' });
  });

  it("each hub-bound entry's kinds include every kind the server table lists for its endpoint", () => {
    const short: string[] = [];
    for (const e of QUERY_KINDS) {
      if (!('endpoint' in e)) continue;
      const server = endpointKinds(e.endpoint);
      expect(server, `${e.key.join('/')} → ${e.endpoint} has no server entry`).not.toBeNull();
      for (const k of server!.vault ?? []) if (!(e.kinds.vault ?? []).includes(k)) short.push(`${e.key.join('/')} lacks vault:${k}`);
      for (const k of server!.global ?? []) if (!(e.kinds.global ?? []).includes(k)) short.push(`${e.key.join('/')} lacks global:${k}`);
    }
    expect(short).toEqual([]);
  });

  it('every kind named in either table exists in its scope', () => {
    const bad: string[] = [];
    const check = (where: string, set: { vault?: readonly string[]; global?: readonly string[] }) => {
      for (const k of set.vault ?? []) if (!(VAULT_KINDS as readonly string[]).includes(k)) bad.push(`${where} vault:${k}`);
      for (const k of set.global ?? []) if (!(GLOBAL_KINDS as readonly string[]).includes(k)) bad.push(`${where} global:${k}`);
    };
    for (const [p, set] of Object.entries(ENDPOINT_KINDS)) check(p, set);
    for (const e of QUERY_KINDS) if ('endpoint' in e) check(e.key.join('/'), e.kinds);
    expect(bad).toEqual([]);
  });

  it('every outside and dispatch entry gives a reason', () => {
    for (const e of QUERY_KINDS) {
      if ('endpoint' in e) continue;
      expect(e.reason.trim().length, e.key.join('/')).toBeGreaterThan(10);
    }
  });

  it('no query polls on an unconditional interval of 20 s or less, outside the allow list', () => {
    // A literal number, or a function that is only `pollMs(<n>)`, is unconditional.
    const ALLOWED: Record<string, string> = {
      'dashboard/src/components/sleepy/super/useMemberSummaries.ts': "dispatch: starts a cold member's waiting work (C4)",
      'dashboard/src/api/access.ts': 'access cards follow a remote approval while the sheet is open',
      'dashboard/src/api/slack.ts': 'Slack link status follows a remote sign-in',
      'dashboard/src/hooks/useMemoryView.ts': "Core's Used in this chat follows the chat he keeps writing in, only while Core is open on a V2 brain (core-tek-ekran)",
      'dashboard/src/hooks/useAutomations.ts': 'the queue view (5 s) is mounted only while its panel is open',
      'dashboard/src/components/appLink/InboxWindow.tsx': 'the notification inbox window, open only while shown',
      'dashboard/src/components/shares/ShareSheet.tsx': "a guest's round on a shared board, followed only while the share sheet is open (enabled)",
    };
    const found: string[] = [];
    for (const { rel, text } of SOURCES) {
      for (const m of text.matchAll(/refetchInterval:\s*(?:\(\)\s*=>\s*)?(?:pollMs\()?\s*([0-9_]+)\s*\)?\s*,/g)) {
        const ms = Number(m[1]!.replace(/_/g, ''));
        if (ms <= 20_000 && !ALLOWED[rel]) found.push(`${rel}: ${m[0].trim()}`);
      }
    }
    expect(found).toEqual([]);
  });
});
