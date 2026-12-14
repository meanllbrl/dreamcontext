/**
 * `dreamcontext guide <path...>` (plan kural-yeri C7, decision 10): what this project's memory says
 * for an event, before the work. Every active, gate-passing record on any of the paths (whole-segment
 * prefix: `design` covers `design/ui`), in decision 10's order: rules and bullets in full, patterns
 * cut to their sections for the path, references as title + file; last, each root's main pattern file's
 * computed reference list. Deterministic; never throws (a broken store or file is one `note:` line).
 */
import type { Command } from 'commander';
import { ensureContextRoot } from '../../lib/context-path.js';
import { recordsForPaths } from '../../lib/memory-index.js';
import { normalizePath, treeText } from '../../lib/memory-paths.js';
import type { MemoryRecord } from '../../lib/memory-record.js';
import { closedGateLine, personGate } from '../../lib/person-gate.js';
import { sessionMember } from '../../lib/agents/session-member.js';
import { forSessionMember, layerName, referenceList, renderRecord, todayActText } from '../../lib/memory-detectors.js';
import type { ActKind } from '../../lib/rules-delivery.js';

export interface GuideAnswer {
  paths: string[];
  records: MemoryRecord[];
  /** root -> pattern files under it (the main pattern file's computed list). */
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

/** The answer for `paths` (unknown ones refused with the tree). Never throws. */
export function guideAnswer(contextRoot: string, paths: readonly string[], opts: { home?: string; env?: NodeJS.ProcessEnv } = {}): GuideResult {
  const known: string[] = [];
  const unknown: string[] = [];
  for (const p of paths) {
    const n = normalizePath(p);
    if (n) { if (!known.includes(n)) known.push(n); } else unknown.push(p);
  }
  if (unknown.length > 0) return { error: `Unknown event path${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`, unknown };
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
  return { paths: known, records, references, act, notes };
}

/** The printed answer, line by line. */
export function guideLines(a: GuideAnswer): string[] {
  const out: string[] = [];
  if (a.records.length === 0 && a.act.lines.length === 0) out.push(`No memory is tagged for ${a.paths.join(', ')} yet: work as today (soul, rules and patterns at session start).`);
  for (const r of a.records) {
    out.push(renderRecord(r, a.paths));
    out.push('');
  }
  if (a.act.lines.length > 0) {
    out.push(`Before ${a.act.kinds.join(', ')} (his act rules and patterns, as the act gate opens them):`);
    out.push(...a.act.lines);
    out.push('');
  }
  for (const [root, files] of Object.entries(a.references)) {
    out.push(`Pattern files under ${root} (knowledge/patterns/${root}.md):`);
    for (const f of files) out.push(`- ${f}`);
    out.push('');
  }
  for (const n of a.notes) out.push(`note: ${n}`);
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out;
}

/** The --json shape: every record with its header fields and the body the text form prints. */
export function guideJson(a: GuideAnswer): Record<string, unknown> {
  return {
    paths: a.paths,
    records: a.records.map((r) => ({
      id: r.id, type: r.type, layer: layerName(r), paths: r.paths, title: r.title, severity: r.severity,
      always: r.always, source: r.source, body: renderRecord(r, a.paths).split('\n').slice(1).join('\n'),
    })),
    references: a.references,
    act: a.act,
    notes: a.notes,
  };
}

export function registerGuideCommand(program: Command): void {
  program
    .command('guide')
    .description('What the memory says for an event path, before the work (e.g. guide design/ui, guide engineering/release)')
    .argument('[paths...]', 'Event paths: a root (design) or root/leaf (design/ui); none prints the tree')
    .option('--json', 'Machine-readable: {paths, records, references, notes}')
    .action((paths: string[] | undefined, opts: { json?: boolean }) => {
      const list = (paths ?? []).filter((p) => p.trim());
      if (list.length === 0) {
        if (opts.json) console.log(JSON.stringify({ tree: treeText().split('\n') }, null, 2));
        else console.log(['Event paths (dreamcontext guide <path>):', treeText()].join('\n'));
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
