/**
 * `dreamcontext guide <path...> [words...]` (plan kural-yeri C7, decision 10; plan guide-daraltma):
 * what this project's memory says for an event, before the work. Every active, gate-passing record
 * on any of the paths (whole-segment prefix: `design` covers `design/ui`), in decision 10's order:
 * rules, bullets and rule-sized files in full; a longer knowledge or pattern file as one line (title,
 * one sentence, the file to read). Words after the paths narrow only those longer files: a file with
 * none of the words is left out (and counted), a matching one names its matching sections. Rules are
 * never filtered by words. Deterministic; never throws (a broken store or file is one `note:` line).
 */
import type { Command } from 'commander';
import { ensureContextRoot } from '../../lib/context-path.js';
import { recordsForPaths } from '../../lib/memory-index.js';
import { MEMORY_ROOTS, MEMORY_TREE, normalizePath, treeText } from '../../lib/memory-paths.js';
import type { MemoryRecord } from '../../lib/memory-record.js';
import { closedGateLine, personGate } from '../../lib/person-gate.js';
import { sessionMember } from '../../lib/agents/session-member.js';
import {
  forSessionMember, layerName, matchQuery, queryWords, recordForm, referenceList, renderRecord, todayActText,
  type QueryMatch,
} from '../../lib/memory-detectors.js';
import type { ActKind } from '../../lib/rules-delivery.js';

export interface GuideAnswer {
  paths: string[];
  /** The query words as given (empty: no query). */
  words: string[];
  records: MemoryRecord[];
  /** Query matches of the longer file records still listed, by record id. */
  matches: Record<string, QueryMatch>;
  /** Longer file records the words left out. */
  hiddenByQuery: number;
  /** root -> pattern files under it (the main pattern file's computed list; JSON only since guide-daraltma D12). */
  references: Record<string, string[]>;
  /**
   * Today's act text for the act kinds on these paths (release, outbound message): the untagged
   * `at: act` rules and `at: act` pattern sections the act gate opens. A guide run serves the path,
   * so it shows this too (plan kural-yeri C9: served means shown).
   */
  act: { kinds: ActKind[]; lines: string[] };
  notes: string[];
}

export type GuideResult = { error: string; unknown: string[] } | GuideAnswer;

/**
 * Splits a guide's arguments (D5): an argument with `/` must be a known path (else unknown); a bare
 * argument that is a root is a path; every other bare argument is a query word.
 */
export function parseGuideArgs(args: readonly string[]): { paths: string[]; words: string[]; unknown: string[] } {
  const paths: string[] = [];
  const words: string[] = [];
  const unknown: string[] = [];
  for (const raw of args) {
    const a = raw.trim();
    if (!a) continue;
    const n = normalizePath(a);
    if (n) { if (!paths.includes(n)) paths.push(n); continue; }
    if (a.includes('/')) unknown.push(a);
    else words.push(a);
  }
  return { paths, words, unknown };
}

/** The answer for `args` (paths, then optional words; unknown paths refused with the tree). Never throws. */
export function guideAnswer(contextRoot: string, args: readonly string[], opts: { home?: string; env?: NodeJS.ProcessEnv } = {}): GuideResult {
  const { paths: known, words, unknown } = parseGuideArgs(args);
  if (unknown.length > 0) return { error: `Unknown event path${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`, unknown };
  if (known.length === 0) return { error: `No event path given${words.length > 0 ? ` (words: ${words.join(' ')})` : ''}: name a path first, e.g. dreamcontext guide engineering/release beta`, unknown: [] };
  const notes: string[] = [];
  let gate: string | null = null;
  try { gate = personGate(contextRoot, opts.home); } catch { gate = null; }
  try { const line = closedGateLine(contextRoot, opts.home); if (line) notes.push(line); } catch { /* none */ }
  let sessionMem: ReturnType<typeof sessionMember> = null;
  try { sessionMem = sessionMember(opts.env ?? process.env, contextRoot, opts.home); } catch { sessionMem = null; }
  const member = sessionMem?.slug ?? null;
  let records: MemoryRecord[] = [];
  try {
    records = forSessionMember(recordsForPaths(contextRoot, known, { gate, ...(opts.home ? { home: opts.home } : {}) }), member);
  } catch (e) {
    notes.push(`the memory index could not be read (${(e as Error).message})`);
  }
  // D6: words narrow only the longer file records (pointers); every whole record stays, in place.
  const matches: Record<string, QueryMatch> = {};
  let hiddenByQuery = 0;
  if (queryWords(words).length > 0) {
    const kept: MemoryRecord[] = [];
    const hits: Array<{ r: MemoryRecord; m: QueryMatch; i: number }> = [];
    records.forEach((r, i) => {
      if (recordForm(r) === 'whole') { kept.push(r); return; }
      const m = matchQuery(r, words);
      if (m) hits.push({ r, m, i }); else hiddenByQuery++;
    });
    hits.sort((a, b) => b.m.score - a.m.score || a.i - b.i);
    for (const h of hits) { kept.push(h.r); matches[h.r.id] = h.m; }
    records = kept;
  }
  const references: Record<string, string[]> = {};
  const roots = [...new Set(known.map((p) => p.split('/')[0]!))];
  for (const root of roots) {
    try {
      const list = referenceList(root, forSessionMember(recordsForPaths(contextRoot, [root], { gate, ...(opts.home ? { home: opts.home } : {}) }), member));
      if (list.length > 0) references[root] = list;
    } catch (e) {
      notes.push(`the ${root} reference list could not be computed (${(e as Error).message})`);
    }
  }
  const act = todayActText(contextRoot, known, { ...(opts.home ? { home: opts.home } : {}), member: sessionMem });
  return { paths: known, words, records, matches, hiddenByQuery, references, act, notes };
}

/** The printed answer, line by line. */
export function guideLines(a: GuideAnswer): string[] {
  const out: string[] = [];
  const cmd = `dreamcontext guide ${a.paths.join(' ')}`;
  if (a.records.length === 0 && a.act.lines.length === 0 && a.hiddenByQuery === 0) out.push(`No memory is tagged for ${a.paths.join(', ')} yet: work as today (soul, rules and patterns at session start).`);
  for (const r of a.records) {
    out.push(renderRecord(r, a.paths, { match: a.matches[r.id] ?? null }));
    out.push('');
  }
  if (a.act.lines.length > 0) {
    out.push(`Before ${a.act.kinds.join(', ')} (his act rules and patterns, as the act gate opens them):`);
    out.push(...a.act.lines);
    out.push('');
  }
  // D12: no "Pattern files under <root>" list: each is a record line above, or another leaf's file.
  if (a.hiddenByQuery > 0) {
    out.push(`${a.hiddenByQuery} longer reference${a.hiddenByQuery > 1 ? 's' : ''} on ${a.paths.join(', ')} ${a.hiddenByQuery > 1 ? 'do' : 'does'} not mention ${a.words.join(' ')}: ${cmd}`);
  }
  // D8: a root asked with no words names its leaves, so the next ask can be narrower.
  const askedRoots = a.paths.filter((p) => !p.includes('/') && (MEMORY_ROOTS as readonly string[]).includes(p));
  if (a.words.length === 0) {
    for (const root of askedRoots) {
      const leaves = Object.keys(MEMORY_TREE[root] ?? {});
      if (leaves.length > 0) out.push(`Narrow it: dreamcontext guide ${root}/<${leaves.join('|')}> or dreamcontext guide ${root} <words>`);
    }
  }
  for (const n of a.notes) out.push(`note: ${n}`);
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
}

/** The --json shape: every record with its header fields and the body the text form prints. */
export function guideJson(a: GuideAnswer): Record<string, unknown> {
  return {
    paths: a.paths,
    query: a.words.length > 0 ? a.words.join(' ') : null,
    records: a.records.map((r) => ({
      id: r.id, type: r.type, layer: layerName(r), paths: r.paths, title: r.title, severity: r.severity,
      always: r.always, source: r.source, form: recordForm(r), summary: r.summary ?? null,
      sections: a.matches[r.id]?.sections ?? [],
      body: renderRecord(r, a.paths, { match: a.matches[r.id] ?? null }).split('\n').slice(1).join('\n'),
    })),
    hiddenByQuery: a.hiddenByQuery,
    references: a.references,
    act: a.act,
    notes: a.notes,
  };
}

export function registerGuideCommand(program: Command): void {
  program
    .command('guide')
    .description('What the memory says for an event path, before the work: rules in full, longer files as one line; words after the path narrow the longer files (e.g. guide design/ui, guide engineering/release beta)')
    .argument('[args...]', 'Event paths, a root (design) or root/leaf (design/ui), then optional words; none prints the tree')
    .option('--json', 'Machine-readable: {paths, query, records, hiddenByQuery, references, act, notes}')
    .action((args: string[] | undefined, opts: { json?: boolean }) => {
      const list = (args ?? []).filter((p) => p.trim());
      if (list.length === 0) {
        if (opts.json) console.log(JSON.stringify({ tree: treeText().split('\n') }, null, 2));
        else console.log(['Event paths (dreamcontext guide <path> [words]):', treeText()].join('\n'));
        return;
      }
      let root: string;
      try { root = ensureContextRoot(); } catch (e) {
        console.log(`note: ${(e as Error).message}`);
        process.exitCode = 1;
        return;
      }
      const r = guideAnswer(root, list);
      if ('error' in r) {
        if (opts.json) console.log(JSON.stringify({ error: r.error, unknown: r.unknown, tree: treeText().split('\n') }, null, 2));
        else console.log([r.error, '', 'Event paths:', treeText()].join('\n'));
        process.exitCode = 1;
        return;
      }
      if (opts.json) console.log(JSON.stringify(guideJson(r), null, 2));
      else console.log(guideLines(r).join('\n'));
    });
}
