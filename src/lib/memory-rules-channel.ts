/**
 * The rule stores as memory records (plan kural-yeri C1, C5): the only function the memory index
 * calls for rules. It reads the gated layers and nothing else:
 *
 *   project        `core/RULES.json`
 *   person:<gate>  `people/<gate>/rules.json`, only for {@link personGate}'s own slug
 *   person-global  `~/.dreamcontext/me/rules.json` (stored scope `me`), where this vault shows it
 *   member         the member stores on this Mac (each record's member is in `source.file`)
 *
 * Every active or superseded rule becomes one record of type `rule`; a moved-away copy, a proposal, an
 * undone or invalid rule is no record. Written tags win; the rest is derived (decision 1, 8). Never throws:
 * a store that cannot be read gives no records.
 */
import { homedir } from 'node:os';
import { splitPaths, loadWhenFor } from './memory-paths.js';
import { slugKey, type MemoryLink, type MemoryRecord, type MemoryScope } from './memory-record.js';
import {
  deriveAll, memberStoreRefs, personStoreRef, personalRulesVisible, personalStoreRef, projectStoreRef, readStore, ruleSeverity,
  type RuleView, type StoreRef,
} from './rules-store.js';

/** Re-exported: severity is derived in the store ({@link deriveRule}), never here. */
export { ruleSeverity };

/** Who taught a rule (decision 1): written `learnedBy` wins, else the person who said it, else agent or sleep. */
export function ruleLearnedBy(v: RuleView): string {
  if (v.learnedBy) return v.learnedBy;
  if (v.created.person) return `person:${v.created.person}`;
  return v.created.by === 'sleep' ? 'sleep' : 'agent';
}

/** One rule view as a memory record. Pure. */
export function ruleToRecord(v: RuleView, scope: MemoryScope, store: string): MemoryRecord {
  const { known, unknown } = splitPaths(v.paths);
  const links: MemoryLink[] = [...v.links];
  for (const old of [v.replaces, ...v.also_replaces]) {
    if (old && !links.some((l) => l.kind === 'supersedes' && l.id === old)) links.push({ kind: 'supersedes', id: old });
  }
  const said = [...v.sayings].reverse().find((s) => s.text);
  return {
    id: v.id,
    title: v.headline,
    key: v.key || slugKey(v.headline),
    paths: known,
    unknownPaths: unknown,
    loadWhen: v.loadWhen || (known.length > 0 ? loadWhenFor(known) : ''),
    type: 'rule',
    scope,
    learnedBy: ruleLearnedBy(v),
    // The view's own severity (written, else derived in deriveRule): the same value delivery reads.
    severity: v.severity ?? ruleSeverity(v),
    always: v.always,
    links,
    source: {
      file: store,
      anchor: v.id,
      ...(said ? { quote: said.text } : {}),
      at: said?.at ?? v.created.at,
    },
    status: v.status === 'superseded' ? 'superseded' : 'active',
    text: v.text || v.headline,
    eventLoaded: known.length > 0,
  };
}

function viewsOf(ref: StoreRef): RuleView[] {
  try { return deriveAll(readStore(ref)); } catch { return []; }
}

const kept = (v: RuleView): boolean => !v.moved_to && (v.status === 'active' || v.status === 'superseded');

/** Every rule of the gated layers as MemoryRecord (type 'rule'). Never throws. */
export function readRuleRecords(contextRoot: string, gate: string | null, home: string = homedir()): MemoryRecord[] {
  const out: MemoryRecord[] = [];
  const push = (ref: StoreRef, scope: MemoryScope, store: string): void => {
    for (const v of viewsOf(ref)) if (kept(v)) out.push(ruleToRecord(v, scope, store));
  };
  try { push(projectStoreRef(contextRoot, home), 'project', 'core/RULES.json'); } catch { /* none */ }
  if (gate) {
    try { push(personStoreRef(contextRoot, gate, home), `person:${gate}`, `people/${gate}/rules.json`); } catch { /* not on the roster */ }
  }
  try {
    if (personalRulesVisible(contextRoot, home).visible) push(personalStoreRef(home), 'person-global', '~/.dreamcontext/me/rules.json');
  } catch { /* none */ }
  try {
    for (const ref of memberStoreRefs(contextRoot, home)) push(ref, 'member', `member:${ref.member.slug}`);
  } catch { /* none */ }
  return out;
}
