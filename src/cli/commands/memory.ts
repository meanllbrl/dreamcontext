import { AGENT_CHAT_ENV, FIRST_READ_ENV } from '../../lib/automations/types.js';
import { QUICK_RECALL_SCOPE, QUICK_RECALL_SCOPE_ENV, quickReadable } from '../../lib/whiteboards/quick-readable.js';
import { Command } from 'commander';
import { request as httpRequest } from 'node:http';
import { listVaults } from '../../lib/vaults.js';
import { appChatField } from '../../lib/apps/tools.js';
import { judgeFor, resolveRecallServerPort } from './hook.js';
import { agentJudgedRecall, type AgentJudged } from '../../lib/recall-agent-judged.js';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve as resolvePath } from 'node:path';
import chalk from 'chalk';
import { confirm, input } from '@inquirer/prompts';
import { ensureContextRoot } from '../../lib/context-path.js';
import { header, info, success, error } from '../../lib/format.js';
import { resolveAuthors } from '../../lib/people-resolve.js';
import {
  buildCorpus,
  bm25Search,
  docLevel,
  isFederated,
  CORPUS_TYPES,
  type CorpusDoc,
  type CorpusType,
  type RecallHit,
} from '../../lib/recall.js';
import {
  hybridSearch,
  hybridReady,
  hybridNotReadyReason,
  type FallbackReason,
  type HybridNotReadyReason,
  type RecallTiming,
} from '../../lib/embeddings/hybrid.js';
import { resolvePromptTier, type RecallTier } from '../../lib/recall-cloud-config.js';
import { buildCorpusCached } from '../../lib/recall-corpus-cache.js';
import { resolveRecallMode } from './sleep.js';
import {
  crossVaultRecall,
  currentVaultTarget,
  namespacedKey,
  resolveConnectedVaults,
  resolveAllShareableVaults,
  type CrossVaultTarget,
  type FederatedHit,
} from '../../lib/federation-recall.js';
import { loadProjectVocabulary, aliasGroups } from '../../lib/taxonomy.js';
import { readFrontmatter, writeFrontmatter, updateFrontmatterFields } from '../../lib/frontmatter.js';
import { today } from '../../lib/id.js';
import { mediaSearch, pictureLines, statusLabel, type PictureHit } from '../../lib/media/recall.js';
import { buildMemoryIndex } from '../../lib/memory-index.js';
import { MEMORY_TYPES, type MemoryRecord } from '../../lib/memory-record.js';
import { normalizePath, pathCovers, splitPaths, treeText } from '../../lib/memory-paths.js';
import { closedGateLine, personGate, projectOwnerSlug } from '../../lib/person-gate.js';
import { registerMemoryTag } from './memory-tag.js';
import { registerMemoryV2Command } from './memory-v2.js';
import { isMemoryV2 } from '../../lib/memory-version.js';
import { MEMORY_V1_REFUSAL } from '../../lib/memory-v1/dispatch.js';
import { homedir } from 'node:os';
import {
  RAISE_LEASE_MS, RECORD_KINDS, RecordsStoreError, appendRecordEvent, leaseHeld, loadFold, newEid, writeRecord,
  type LiveRecord, type RecordKind, type WriteOutcome,
} from '../../lib/records-store.js';
import { bumpMemoryIndexKey } from '../../lib/memory-index.js';
import { alertSurface, mayActOnAlert, placeRecord, recordScopeOf } from '../../lib/memory-place.js';
import { agentSessionId, inAgentSession } from '../../lib/session-id.js';
import { sleepCycleSource } from '../../lib/auto-sleep.js';
import { liveTranscriptPath } from '../../lib/transcript-locate.js';
import { isSafePersonSlug, readPeople } from '../../lib/people-store.js';

/** At most this many pictures beside a recall's documents. */
export const RECALL_PICTURES_TOP = 3;

/** The pictures a recall query is about (current first), unless `--types` leaves pictures out. */
export function recallPictures(contextRoot: string, query: string, typesRaw: string | undefined): PictureHit[] {
  if (typesRaw && !/(^|,)\s*(media|picture|pictures)\s*(,|$)/i.test(typesRaw)) return [];
  try { return mediaSearch(contextRoot, query, { topK: RECALL_PICTURES_TOP }); } catch { return []; }
}

/** Pictures as JSON rows (the `pictures` field of `memory recall --json`). */
export function picturesJson(pics: readonly PictureHit[]): Array<Record<string, unknown>> {
  return pics.map((h) => ({
    id: h.record.id, path: h.display, status: h.record.status, label: statusLabel(h),
    ...(h.current ? { current: h.current.display } : {}),
    subjects: h.record.subjects, caption: h.record.caption,
  }));
}

/** The text "Pictures" section after a recall's documents; nothing when there are none. */
export function printPictures(pics: readonly PictureHit[], plain: boolean | undefined): void {
  if (pics.length === 0) return;
  console.log(plain ? 'Pictures (current first):' : chalk.cyan('  Pictures (current first)'));
  for (const h of pics) console.log(pictureLines(h, plain ? '  ' : '    ').join('\n'));
  console.log('');
}

export const TYPE_LABELS: Record<CorpusType, string> = {
  knowledge: 'knowledge',
  feature: 'feature',
  task: 'task',
  memory: 'memory',
  changelog: 'changelog',
  objective: 'objective',
  insight: 'insight',
  thesis: 'thesis',
  automation: 'automation',
  agent: 'agent',
  whiteboard: 'whiteboard',
  core: 'core',
  app: 'app',
  skill: 'skill', // never produced by buildCorpus; present only to satisfy the Record type
  media: 'picture', // never produced by buildCorpus: pictures come back in their own list (media/recall.ts)
};

/**
 * Parse `--level <n>` into a minimum importance level (see DocLevel). Anything
 * outside 1–3 is ignored rather than clamped: `--level 9` most likely means the
 * caller misunderstood the scale, and silently treating it as `--level 3` would
 * return results they didn't ask for. Undefined = no level filter.
 */
export function parseLevel(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number.parseInt(value, 10);
  return n === 1 || n === 2 || n === 3 ? n : undefined;
}

/** `★★★` / `★★` / `★` badge for a doc's derived importance level. */
export function levelBadge(level: number): string {
  return '★'.repeat(Math.max(1, Math.min(3, level)));
}

/** Commander accumulator for a repeatable `--vault <name>` option. */
function collectVault(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function parseTypes(value: string | undefined): CorpusType[] | undefined {
  if (!value) return undefined;
  const valid = CORPUS_TYPES;
  const parts = value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean) as CorpusType[];
  const filtered = parts.filter((p) => valid.includes(p));
  return filtered.length > 0 ? filtered : undefined;
}

/** The raw BM25 score a peer hit needs before it may push one of this vault's own hits out (the hook's gate). */
export const PEER_DISPLACE_MIN_SCORE = 2.0;

/**
 * This vault's own hits (in their order) followed by peer hits, at most `topK` in all. Peers take at most
 * half of `topK`, and that is a CAP, not a floor: a peer hit fills a slot the own vault left empty, or
 * pushes out the last own hit only when its raw BM25 score is at least {@link PEER_DISPLACE_MIN_SCORE}
 * and beats that hit's raw score (both raw scores are flat BM25; the hybrid rank score is not comparable).
 * The old rule gave peers half the list on every query: 30 peer slots in 15 test queries, 2 relevant (MM-7).
 */
export function mergePeerHits(own: FederatedHit[], peers: FederatedHit[], topK: number): FederatedHit[] {
  const cap = Math.floor(topK / 2);
  let kept = Math.min(own.length, topK);
  const taken: FederatedHit[] = [];
  for (const p of peers) {
    if (taken.length >= cap) break;
    if (kept + taken.length < topK) { taken.push(p); continue; }
    const displaced = own[kept - 1];
    if (kept > 0 && p.score >= PEER_DISPLACE_MIN_SCORE && p.score > displaced.score) {
      kept--;
      taken.push(p);
    }
  }
  return [...own.slice(0, kept), ...taken];
}

/**
 * Cross-vault recall output (P1.2/P1.3). Builds the target vault set from the
 * flags — current vault always included — then renders vault-tagged hits in
 * plain / JSON / pretty form, with a trailing dim note for any stale-skipped
 * peers. Kept out of the action closure for readability; the no-flag path never
 * reaches here.
 */
function recallFederated(
  contextRoot: string,
  query: string,
  topK: number,
  types: CorpusType[] | undefined,
  minLevel: number | undefined,
  opts: { json?: boolean; plain?: boolean; vault?: string[]; connected?: boolean; allVaults?: boolean },
  localHits?: RecallHit[],
  pictures: readonly PictureHit[] = [],
): void {
  const projectRoot = dirname(contextRoot);
  const { target: currentTarget } = currentVaultTarget(projectRoot);

  // Compose the target set: current vault + (connected ∪ all-vaults ∪ explicit).
  const byName = new Map<string, CrossVaultTarget>();
  const add = (t: CrossVaultTarget): void => {
    // current always wins; otherwise first-seen wins (de-dupe by resolution key).
    const existing = byName.get(t.name);
    if (!existing || (t.current && !existing.current)) byName.set(t.name, t);
  };
  add(currentTarget);
  if (opts.connected) for (const t of resolveConnectedVaults(currentTarget, contextRoot)) add(t);
  if (opts.allVaults) for (const t of resolveAllShareableVaults(currentTarget)) add(t);
  for (const name of opts.vault ?? []) add({ name });

  // `localHits`: the current vault was already searched by its own recall mode (hybrid, which can
  // reach a doc BM25 never matched, e.g. across languages). Its hits lead in their own order; the
  // peers are BM25 and follow, under {@link mergePeerHits}: a cap, never a floor.
  // Without `localHits`, every vault (current included) is one BM25 merge.
  const currentLabel = currentTarget.label ?? currentTarget.name;
  const result = crossVaultRecall(query, {
    vaults: Array.from(byName.values()).filter((t) => localHits === undefined || !t.current),
    topK,
    types,
    minLevel,
    curatedPeers: true,
  });
  const skipped = result.skipped;
  const hits: FederatedHit[] = localHits === undefined ? result.hits : mergePeerHits(
    localHits
      // The same serving exclusion crossVaultRecall applies: ingested-from-peer copies stay home.
      .filter((h) => !isFederated(h.doc))
      .map((h) => ({ ...h, vault: currentLabel, key: namespacedKey(currentLabel, h.doc.type, h.doc.slug) })),
    result.hits,
    topK,
  );

  if (opts.json) {
    const payload = hits.map((h) => ({
      vault: h.vault,
      key: h.key,
      type: h.doc.type,
      slug: h.doc.slug,
      path: h.doc.relPath,
      title: h.doc.title,
      description: h.doc.description,
      tags: h.doc.tags,
      // Path-derived product (single source of truth): present for per-product
      // knowledge and features nested under features/<product>/; omitted otherwise.
      product: h.doc.product,
      // Derived importance 1-3 (see DocLevel) — what `--level` filters on.
      level: docLevel(h.doc),
      score: Number(h.score.toFixed(4)),
      snippet: h.snippet,
      // Other files of this task folded under this hit (its assets, an archived copy); absent when none.
      ...(h.family ? { moreFilesOfTask: h.family } : {}),
    }));
    console.log(JSON.stringify({
      query,
      hits: payload,
      skipped: skipped.map((s) => ({ vault: s.vault, reason: s.reason })),
      ...(pictures.length ? { pictures: picturesJson(pictures) } : {}),
    }, null, 2));
    return;
  }

  const staleNote = skipped.length > 0
    ? `(skipped ${skipped.length} stale vault${skipped.length === 1 ? '' : 's'}: ${skipped.map((s) => s.vault).join(', ')})`
    : '';

  if (opts.plain) {
    if (hits.length === 0) {
      console.log(`No hits for "${query}".`);
    }
    for (const h of hits) {
      console.log(`[${h.vault}::${TYPE_LABELS[h.doc.type]}] ${levelBadge(docLevel(h.doc))} ${h.doc.slug}  (score ${h.score.toFixed(3)})`);
      console.log(`  ${h.doc.relPath}${familyNote(h)}`);
      if (h.doc.description) console.log(`  ${h.doc.description}`);
      if (h.snippet) {
        for (const line of h.snippet.split('\n')) console.log(`    ${line}`);
      }
      console.log('');
    }
    printPictures(pictures, true);
    if (staleNote) console.log(staleNote);
    return;
  }

  console.log(header(`Federated recall: "${query}"`));
  if (hits.length === 0) {
    info(`No hits for "${query}".`);
  }
  for (const h of hits) {
    const vaultBadge = chalk.yellow(`${h.vault}::`);
    const typeBadge = chalk.cyan(`[${TYPE_LABELS[h.doc.type]}]`);
    const slug = chalk.magentaBright(h.doc.slug);
    const score = chalk.dim(`score ${h.score.toFixed(3)}`);
    const level = chalk.dim(levelBadge(docLevel(h.doc)));
    console.log(`  ${vaultBadge}${typeBadge} ${level} ${slug}  ${score}`);
    console.log(`    ${chalk.dim(h.doc.relPath + familyNote(h))}`);
    if (h.doc.description) console.log(`    ${h.doc.description}`);
    if (h.doc.tags.length > 0) {
      console.log(`    ${chalk.dim('tags: ' + h.doc.tags.join(', '))}`);
    }
    if (h.snippet) {
      const snipLines = h.snippet.split('\n').map((l) => `      ${chalk.gray('│')} ${l}`);
      console.log(snipLines.join('\n'));
    }
    console.log('');
  }
  printPictures(pictures, false);
  if (staleNote) console.log(chalk.dim(staleNote));
}

const NOT_READY_TEXT: Record<HybridNotReadyReason, (tier: RecallTier) => string> = {
  spawned_session: () => 'cloud recall is off inside a spawned session.',
  daily_cap: () => 'the daily cloud query cap is reached.',
  re_consent_required: () => 'cloud recall needs re-consent (the disclosure or eligible types changed): run `dreamcontext recall cloud status`.',
  no_key: () => 'cloud recall is consented but no recall key is set: run `dreamcontext recall cloud key set`.',
  no_index: (tier) => `${tier} recall is enabled but its index is not built yet: run \`dreamcontext recall cloud index\`.`,
  no_local_model: () => 'cloud-index recall needs the voyage-4-nano query model on disk, which is not downloaded yet.',
  not_warmed: () => '',
};

/**
 * Why a selected hybrid mode did not run hybrid, as one dim stderr line (never stdout, so `--json` /
 * `--plain` stay clean). A cloud tier says which prerequisite is missing; otherwise it is the local
 * warm-up hint.
 */
export function hybridNotReadyNote(
  root: string,
  resolved: { tier: RecallTier; downgraded: null | 'spawned_session' | 'daily_cap' | 'env_override' },
  home?: string,
): string {
  const localHint = 'hybrid recall selected but not warmed — using BM25. Run `dreamcontext embed refresh` to enable it.';
  const cloudReason = NOT_READY_TEXT[hybridNotReadyReason(root, resolved, home)](resolved.tier);
  return cloudReason ? `${cloudReason} ${localHint}` : localHint;
}

const FALLBACK_TEXT: Partial<Record<FallbackReason, string>> = {
  bm25_confident: 'BM25 was already confident, so the dense channel was skipped',
};

/**
 * After a hybrid search: say so whenever a fallback served the query: a cloud tier that could not
 * answer (or skipped dense), or the local tier landing on BM25. A recorded fallback is never silent.
 */
export function cloudFallbackNote(timing: RecallTiming): string | null {
  if (timing.fallback === 'none') return null;
  if (timing.tier === 'local' && timing.querySource !== 'none') return null;
  const served = timing.querySource === 'none' ? 'BM25' : timing.querySource === 'e5' ? 'local e5' : timing.querySource;
  const why = FALLBACK_TEXT[timing.fallback] ?? timing.fallback.replace(/_/g, ' ');
  return `${timing.tier} recall: ${why} — served by ${served}.`;
}

/**
 * The hybrid search `memory recall` runs for the current vault: BM25+dense over the cached corpus, with the
 * project's alias groups, at `tier` (hybridSearch caps it at what the vault consented to). The CLI runs it
 * in-process; the dashboard server runs the same function for it (POST /api/recall/prompt, `kind: 'query'`)
 * with the query model and the index already loaded.
 */
export async function hybridVaultSearch(
  root: string,
  query: string,
  topK: number,
  types: CorpusType[] | undefined,
  minLevel: number | undefined,
  tier: RecallTier,
  home?: string,
): Promise<{ hits: RecallHit[]; corpusSize: number; timing: RecallTiming }> {
  const corpus = buildCorpusCached(root, {
    ...(types ? { types } : {}),
    ...(minLevel ? { minLevel } : {}),
  });
  const timing: RecallTiming = { tier: 'local', querySource: 'none', fallback: 'none' };
  const hits = await hybridSearch(query, corpus, root, topK, { collapseFamilies: true, aliasGroups: aliasGroups(loadProjectVocabulary(root)), tier, timing, ...(home ? { home } : {}) });
  return { hits, corpusSize: corpus.length, timing };
}

/** One `memory recall` hit as the server sends it: exactly what the CLI prints and filters on. */
export interface WireQueryHit {
  score: number;
  rankScore: number;
  snippet: string;
  /** Files of the same task folded under this hit (absent from an older server). */
  family?: number;
  doc: Pick<CorpusDoc, 'type' | 'path' | 'relPath' | 'slug' | 'title' | 'description' | 'tags' | 'product' | 'level' | 'federated'>;
}

/**
 * ` (+N more files of this task)` when recall folded a task's other matching files (its assets, an
 * archived copy) under this hit, so a match that lives only in a plan draft is never hidden without a
 * trace: the rest sit in the task's `state/assets/<slug>/` folder.
 */
export function familyNote(h: Pick<RecallHit, 'family'>): string {
  return h.family ? `  (+${h.family} more file${h.family === 1 ? '' : 's'} of this task)` : '';
}

export function toWireQueryHit(h: RecallHit): WireQueryHit {
  const d = h.doc;
  return {
    score: h.score,
    rankScore: h.rankScore,
    snippet: h.snippet,
    ...(h.family ? { family: h.family } : {}),
    doc: {
      type: d.type, path: d.path, relPath: d.relPath, slug: d.slug, title: d.title, description: d.description, tags: d.tags,
      ...(d.product !== undefined ? { product: d.product } : {}),
      ...(d.level !== undefined ? { level: d.level } : {}),
      ...(d.federated !== undefined ? { federated: d.federated } : {}),
    },
  };
}

function fromWireQueryHit(w: WireQueryHit): RecallHit {
  const doc = { ...w.doc, body: '', tokens: [], tokenSet: new Set<string>(), termFreq: new Map<string, number>() } as CorpusDoc;
  const hit: RecallHit = { doc, score: w.score, rankScore: w.rankScore, snippet: w.snippet };
  if (typeof w.family === 'number' && w.family > 0) hit.family = w.family;
  return hit;
}

/**
 * How long `memory recall` waits for the app's server. Its first query after a start loads the query
 * model (~1-2 s); a cloud tier may spend its 3.5 s stage budget. Past this the CLI searches itself.
 */
export const QUERY_VIA_SERVER_TIMEOUT_MS = 6000;

/**
 * Ask the running app's server to run {@link hybridVaultSearch} for this vault. Null on any miss (no server,
 * another vault, an older server without `kind: 'query'`, not ready there, a timeout, a malformed answer):
 * the caller then searches in-process, exactly as before. Never throws.
 */
export function queryViaServer(
  root: string,
  query: string,
  topK: number,
  types: CorpusType[] | undefined,
  minLevel: number | undefined,
  tier: RecallTier,
  opts: { port?: number; timeoutMs?: number; home?: string } = {},
): Promise<{ hits: RecallHit[]; corpusSize: number; timing: RecallTiming } | null> {
  const port = opts.port ?? resolveRecallServerPort(process.env, opts.home);
  const timeoutMs = opts.timeoutMs ?? QUERY_VIA_SERVER_TIMEOUT_MS;
  let vault: string | null = null;
  try {
    const projectRoot = resolvePath(dirname(root));
    vault = listVaults(opts.home).find((v) => resolvePath(v.path) === projectRoot)?.name ?? null;
  } catch { /* unregistered: the server's own vault must then be this one */ }
  const body = JSON.stringify({
    kind: 'query', prompt: query, root, tier, topK,
    ...(types ? { types } : {}),
    ...(minLevel ? { minLevel } : {}),
    ...appChatField(),
  });
  return new Promise((resolveQuery) => {
    let settled = false;
    const done = (v: { hits: RecallHit[]; corpusSize: number; timing: RecallTiming } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveQuery(v);
    };
    const timer = setTimeout(() => { req.destroy(); done(null); }, timeoutMs);
    const headers: Record<string, string | number> = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) };
    if (vault) headers['x-dreamcontext-vault'] = vault;
    const req = httpRequest({ host: '127.0.0.1', port, path: '/api/recall/prompt', method: 'POST', headers }, (res) => {
      let data = '';
      res.setEncoding('utf-8');
      res.on('data', (c: string) => { data += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return done(null);
        try {
          const parsed = JSON.parse(data) as { kind?: unknown; hits?: unknown; corpusSize?: unknown; timing?: unknown };
          // An older server answers this body as a prompt recall: no `kind` echo, so it is not ours.
          if (parsed.kind !== 'query' || !Array.isArray(parsed.hits) || typeof parsed.corpusSize !== 'number') return done(null);
          const timing = parsed.timing as RecallTiming | null;
          if (!timing || typeof timing.fallback !== 'string' || typeof timing.tier !== 'string') return done(null);
          done({ hits: (parsed.hits as WireQueryHit[]).map(fromWireQueryHit), corpusSize: parsed.corpusSize, timing });
        } catch {
          done(null);
        }
      });
      res.on('error', () => done(null));
    });
    req.on('error', () => done(null));
    req.end(body);
  });
}

const PICK_LABEL: Record<number, string> = { 2: 'must', 1: 'helps', 0.5: 'related' };

/**
 * `memory recall --judge`: this vault's candidates read by one Haiku judge, printed as the files that
 * answer the search with the judge's reason and the passage it read. Returns false (and prints nothing
 * on stdout) when no judgement came back or it picked nothing, so the caller prints the plain search.
 */
async function printJudgedRecall(
  root: string, query: string, types: CorpusType[] | undefined, minLevel: number | undefined,
  pictures: PictureHit[], opts: { json?: boolean; plain?: boolean },
): Promise<boolean> {
  const mode = resolveRecallMode(root);
  if (judgeFor(mode) === null) {
    console.error(chalk.dim(`  (--judge: no judge in this tool or recall mode "${mode}"; plain search below)`));
    return false;
  }
  const tier = mode === 'hybrid' ? resolvePromptTier(root).tier : 'local';
  const { whenLinesLookup } = await import('../../lib/when-lines.js');
  const r = await agentJudgedRecall(root, query, { tier, ...(types ? { types } : {}), ...(minLevel ? { minLevel } : {}), whenLines: whenLinesLookup(root) });
  if (r.outcome !== 'picked') {
    console.error(chalk.dim(`  (--judge: ${r.outcome.replace(/_/g, ' ')}${r.cause ? ` (${r.cause})` : ''}; plain search below)`));
    return false;
  }
  // A judge that picked nothing at "must" or "helps" is no answer: the ranked list had hits (the judge
  // only runs on candidates), so the agent gets that list, never an empty "nothing in memory".
  if (r.picks.length === 0) {
    console.error(chalk.dim(`  (--judge: nothing picked from ${r.candidates} candidates; plain search below)`));
    return false;
  }
  const where = r.channel === 'voyage' ? 'cloud index' : r.channel === 'e5' ? 'local search' : 'keyword search';
  const one = (h: AgentJudged['picks'][number]) => ({
    type: h.doc.type, slug: h.doc.slug, path: h.doc.relPath, title: h.doc.title, pick: PICK_LABEL[h.level],
    reason: h.reason, section: h.section,
  });
  if (opts.json) {
    console.log(JSON.stringify({
      query, judged: true, channel: r.channel, candidates: r.candidates,
      hits: r.picks.map(one), related: r.related.map(one),
      ...(pictures.length ? { pictures: picturesJson(pictures) } : {}),
    }, null, 2));
    return true;
  }
  const c = (f: (s: string) => string, s: string): string => (opts.plain ? s : f(s));
  console.log(c(header, `Recall (judged · Haiku · ${where}): "${query}"`) + c(chalk.dim, `  ${r.picks.length} of ${r.candidates} candidates`));
  for (const h of r.picks) {
    console.log(`  [${PICK_LABEL[h.level]}] ${c(chalk.magentaBright, h.doc.relPath)}  ${h.doc.title}`);
    if (h.reason) console.log(`    why: ${h.reason}`);
    const text = h.section.text.trim();
    if (text) console.log(`    ${c(chalk.dim, h.section.heading ? `§ ${h.section.heading}: ` : '§ ')}${text}`);
    console.log('');
  }
  if (r.related.length) {
    console.log(c(chalk.dim, '  Related, most likely not what you are after:'));
    for (const h of r.related) console.log(`    ${h.doc.relPath}  ${c(chalk.dim, h.doc.title)}`);
  }
  console.log(c(chalk.dim, '  (the ranked list: the same search without --judge)'));
  printPictures(pictures, opts.plain);
  return true;
}

/**
 * The current vault's own recall, in the vault's recall mode (the SAME source of truth the hook and
 * the dashboard read): hybrid BM25+dense fusion when it is selected AND already warm, else plain BM25.
 * `hybridReady` guarantees `memory recall` never blocks on a first-time download or index build. Every
 * hybrid shortfall (not ready, or a fallback inside the search) is one dim stderr line, so `--json` /
 * `--plain` stdout stays clean and BM25 is never served silently. With the app running, the hybrid search
 * runs in its server, which keeps the query model, the index and the corpus warm.
 */
async function currentVaultRecall(
  root: string,
  query: string,
  topK: number,
  types: CorpusType[] | undefined,
  minLevel: number | undefined,
): Promise<{ hits: RecallHit[]; corpusSize: number }> {
  const mode = resolveRecallMode(root);
  // The tier comes from the vault's own consent (spawned sessions and the daily cap downgrade it);
  // hybridSearch re-derives it, so this can only ever ask for less than consent allows.
  const resolved = resolvePromptTier(root);
  const useHybrid = hybridReady(root, mode, resolved.tier);
  if (mode === 'hybrid' && !useHybrid) {
    console.error(chalk.dim(`  (${hybridNotReadyNote(root, resolved)})`));
  }
  if (!useHybrid) {
    const corpus = buildCorpusCached(root, {
      ...(types ? { types } : {}),
      ...(minLevel ? { minLevel } : {}),
    });
    return { hits: bm25Search(query, corpus, topK, { collapseFamilies: true, aliasGroups: aliasGroups(loadProjectVocabulary(root)) }), corpusSize: corpus.length };
  }
  const remote = process.env.DREAMCONTEXT_RECALL_VIA_SERVER === '0'
    ? null
    : await queryViaServer(root, query, topK, types, minLevel, resolved.tier);
  const { hits, corpusSize, timing } = remote ?? await hybridVaultSearch(root, query, topK, types, minLevel, resolved.tier);
  const note = cloudFallbackNote(timing);
  if (note) console.error(chalk.dim(`  (${note})`));
  if (process.env.DREAMCONTEXT_RECALL_TIMING === '1') console.error(JSON.stringify({ ...timing, viaServer: remote !== null }));
  return { hits, corpusSize };
}

/**
 * `memory index`'s answer: the gated index, filtered. `--path` keeps records with a path on or
 * under it, `--untagged` records with no known path (an unknown leaf counts as untagged).
 */
export function runMemoryIndex(
  contextRoot: string,
  opts: { path?: string; type?: string; untagged?: boolean; home?: string; gate?: string | null },
): { records: MemoryRecord[]; notes: string[] } | { error: string } {
  let path: string | null = null;
  if (opts.path !== undefined) {
    path = normalizePath(opts.path);
    if (!path) return { error: `"${opts.path}" is not an event path this CLI knows. The tree:\n${treeText()}` };
  }
  if (opts.type !== undefined && !(MEMORY_TYPES as readonly string[]).includes(opts.type)) {
    return { error: `"${opts.type}" is not a record type: ${MEMORY_TYPES.join(', ')}` };
  }
  const gate = opts.gate !== undefined ? opts.gate : personGate(contextRoot, opts.home);
  const { records, notes } = buildMemoryIndex(contextRoot, { gate, ...(opts.home ? { home: opts.home } : {}) });
  const kept = records.filter((rec) => (!path || rec.paths.some((p) => pathCovers(path!, p)))
    && (!opts.type || rec.type === opts.type)
    && (!opts.untagged || rec.paths.length === 0));
  return { records: kept, notes };
}

/** One line per record: `id  type  scope  paths|untagged  title`. */
export function memoryIndexLines(records: readonly MemoryRecord[]): string[] {
  return records.map((r) => {
    const paths = r.paths.length > 0 ? r.paths.join(',') : r.unknownPaths.length > 0 ? `untagged (unknown: ${r.unknownPaths.join(',')})` : 'untagged';
    return `${r.id}  ${r.type}  ${r.scope}  ${paths}  ${r.title}`;
  });
}

// ─── The live write door (plan hafiza-yeni-yon D6, D11, D18, C6) ───────────

/** What the write, raise and resolve verbs read about where they run. Tests pass every field. */
export interface MemoryDoorCtx {
  root: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: Date;
  /** The answering turn (test seam); derived from the session's transcript when absent. */
  turn?: string | null;
  /** Whether a session has ended (test seam); derived from its transcript when absent. */
  sessionEnded?: (sid: string) => boolean | null;
  /** This Mac's session person (test seam); `personGate` when absent. */
  gate?: string | null;
}

export interface MemoryDoorResult {
  code: 0 | 1;
  /** The one line printed. */
  line: string;
  json: Record<string, unknown>;
}

export interface MemoryWriteOpts {
  kind?: string;
  paths?: string | string[];
  supersedes?: string;
  because?: string;
  every?: string;
  for?: string;
  source?: string;
}

/** A record's text is one line, at most this long. */
export const MEMORY_WRITE_MAX_CHARS = 600;
/** How far back from the end the turn finder reads a transcript. */
const TURN_SCAN_BYTES = 256 * 1024;

function refuse(why: string, extra: Record<string, unknown> = {}): MemoryDoorResult {
  return { code: 1, line: `REFUSED: ${why}`, json: { ok: false, error: why, ...extra } };
}

/**
 * The door is V2's (plan hafiza-v2-ayar C2): on a V1 brain write, raise and resolve refuse with one
 * line and touch nothing (no `core/records.jsonl`, no `core/memory.json`).
 */
function v1Refusal(root: string): MemoryDoorResult | null {
  if (isMemoryV2(root)) return null;
  return { code: 1, line: MEMORY_V1_REFUSAL, json: { ok: false, error: MEMORY_V1_REFUSAL, memoryVersion: 1 } };
}

function tail(file: string, bytes: number): string {
  let fd: number | null = null;
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) return '';
    const start = Math.max(0, st.size - bytes);
    const buf = Buffer.alloc(st.size - start);
    fd = openSync(file, 'r');
    const n = readSync(fd, buf, 0, buf.length, start);
    const text = buf.subarray(0, n).toString('utf-8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; } finally { if (fd !== null) { try { closeSync(fd); } catch { /* closed */ } } }
}

/** True for a user line the person typed (not a tool result, not a hook or meta line). */
function typedContent(content: unknown): boolean {
  if (typeof content === 'string') return content.trim().length > 0 && !content.startsWith('<command-');
  if (!Array.isArray(content)) return false;
  return content.some((c) => !!c && typeof c === 'object' && (c as { type?: string }).type === 'text');
}

/**
 * The last turn the person typed in a transcript's tail: a Claude line's `uuid`, a Codex rollout
 * user message's `u@<timestamp>`. Null when none is found. Pure over the text (the test seam).
 */
export function lastTypedTurn(text: string): string | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim();
    if (!l || !l.includes('user')) continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(l) as Record<string, unknown>; } catch { continue; }
    const uuid = o.uuid;
    if (o.type === 'user' && !o.isMeta && !o.isSidechain && typeof uuid === 'string') {
      const msg = o.message as { role?: string; content?: unknown } | undefined;
      if (msg?.role === 'user' && typedContent(msg.content)) return uuid;
      continue;
    }
    const p = o.payload as { type?: string; role?: string } | undefined;
    const ts = o.timestamp;
    if (o.type === 'response_item' && p?.type === 'message' && p.role === 'user' && typeof ts === 'string') return `u@${ts}`;
  }
  return null;
}

function transcriptOf(ctx: MemoryDoorCtx, sid: string): string | null {
  try { return liveTranscriptPath(ctx.root, sid, ctx.home ?? homedir()); } catch { return null; }
}

function turnOf(ctx: MemoryDoorCtx, sid: string | null): string | undefined {
  if (ctx.turn !== undefined) return ctx.turn ?? undefined;
  if (!sid) return undefined;
  const file = transcriptOf(ctx, sid);
  return (file && lastTypedTurn(tail(file, TURN_SCAN_BYTES))) || undefined;
}

/** A session on this Mac has ended when its transcript went quiet for the lease time; another Mac's: unknown. */
function sessionEndedOf(ctx: MemoryDoorCtx): (sid: string) => boolean | null {
  if (ctx.sessionEnded) return ctx.sessionEnded;
  const now = (ctx.now ?? new Date()).getTime();
  return (sid) => {
    const file = transcriptOf(ctx, sid);
    if (!file) return null;
    try { return now - statSync(file).mtimeMs > RAISE_LEASE_MS; } catch { return null; }
  };
}

function gateOf(ctx: MemoryDoorCtx): string | null {
  if (ctx.gate !== undefined) return ctx.gate;
  try { return personGate(ctx.root, ctx.home ?? homedir()); } catch { return null; }
}

function hasRoster(root: string): boolean {
  try { return Object.keys(readPeople(root)).length > 0; } catch { return false; }
}

/** Who writes: an agent session, else the person at his own shell. */
function writerOf(ctx: MemoryDoorCtx, env: NodeJS.ProcessEnv): string {
  if (inAgentSession(env)) return 'agent';
  const gate = gateOf(ctx);
  return `person:${gate ?? projectOwnerSlug(ctx.root) ?? 'owner'}`;
}

function listArg(v: string | string[] | undefined): string[] {
  const raw = Array.isArray(v) ? v : v ? [v] : [];
  return raw.flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean);
}

const EVERY_RE = /^(?:each|[1-9]\d{0,2}[hdw])$/;
const SOURCE_RE = /^(?:file|commit):\S+$/;

/**
 * `memory write` (C6): one record through the store's write door. A near-twin of a live record
 * confirms it; a near-twin of a replaced one supersedes the current value; the same subject with a
 * new value supersedes the old; the same source retried changes nothing.
 */
export function runMemoryWrite(rawText: string, opts: MemoryWriteOpts, ctx: MemoryDoorCtx): MemoryDoorResult {
  const onV1 = v1Refusal(ctx.root);
  if (onV1) return onV1;
  const env = ctx.env ?? process.env;
  const home = ctx.home ?? homedir();
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (!text) return refuse('the record is empty: say it in one line');
  if (text.length > MEMORY_WRITE_MAX_CHARS) return refuse(`keep it to one line of at most ${MEMORY_WRITE_MAX_CHARS} characters`);
  const kind = (opts.kind ?? '').trim() as RecordKind;
  if (!kind) return refuse(`--kind is required: ${RECORD_KINDS.join(', ')}`);
  if (!(RECORD_KINDS as readonly string[]).includes(kind)) return refuse(`--kind must be one of ${RECORD_KINDS.join(', ')}`);

  const { known, unknown } = splitPaths(listArg(opts.paths));
  if (unknown.length > 0) return refuse(`unknown event path${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}: use one of ${treeText().split('\n').join('; ')}`);

  if (opts.every !== undefined && kind !== 'check') return refuse('--every is for a check (--kind check)');
  const every = kind === 'check' ? (opts.every?.trim() || 'each') : undefined;
  if (every !== undefined && !EVERY_RE.test(every)) return refuse('--every takes a period like 3d, 12h, 2w, or each');

  if (opts.for !== undefined && kind !== 'alert') return refuse('--for is for an alert (--kind alert)');
  let alertFor: string | undefined;
  if (kind === 'alert') {
    alertFor = (opts.for ?? 'agents').trim();
    const ok = alertFor === 'agents' || (alertFor.startsWith('person:') && isSafePersonSlug(alertFor.slice('person:'.length)));
    if (!ok) return refuse('--for takes agents or person:<slug>');
  }

  const source = opts.source?.trim();
  if (source !== undefined && source !== '' && !SOURCE_RE.test(source)) return refuse('--source takes file:<path> or commit:<sha> (the session and turn are found by themselves)');

  const supersedes = opts.supersedes?.trim();
  const because = opts.because?.replace(/\s+/g, ' ').trim();
  let targetText: string | undefined;
  if (supersedes) {
    if (!because) return refuse('a changed value says why: add --because "<why>"');
    const { fold } = loadFold(ctx.root);
    if (!fold.records.has(supersedes)) {
      const bullet = proseBullet(ctx.root, supersedes, gateOf(ctx));
      if (bullet === null) return refuse(`no record ${supersedes} here: copy the id shown beside it (\`dreamcontext memory index\`)`);
      // The bullet's text binds the supersede to this bullet, not to its id (a rewritten bullet reusing the id stays live).
      targetText = bullet;
    }
  }

  const sid = agentSessionId(env);
  const turn = turnOf(ctx, sid);
  const gate = gateOf(ctx);
  // A sleep's write carries its cycle's source, the same on a rerun of a killed cycle, so the rerun
  // writing the same thing again is a no-op and never a second confirmation (end review).
  let cycleSource: string | null = null;
  if (!source) { try { cycleSource = sleepCycleSource(ctx.root, loadFold(ctx.root).fold, env); } catch { cycleSource = null; } }
  // Checks and alerts are the project's; a fact, decision or value is placed like any record.
  const scope = kind === 'check' || kind === 'alert'
    ? 'project'
    : recordScopeOf(placeRecord({ paths: known, speaker: inAgentSession(env) ? 'agent' : 'owner', text }, []).scope, gate);

  let out: WriteOutcome;
  try {
    out = writeRecord(ctx.root, {
      text, kind, by: writerOf(ctx, env), scope,
      ...(known.length > 0 ? { paths: known } : {}),
      ...(supersedes ? { supersedes } : {}),
      ...(targetText ? { targetText } : {}),
      ...(because ? { because } : {}),
      ...(every ? { every } : {}),
      ...(alertFor ? { alert: { for: alertFor } } : {}),
      ...(sid ? { session: sid } : {}),
      ...(turn ? { turn } : {}),
      ...(source ? { source } : cycleSource ? { source: cycleSource } : {}),
    }, { home, ...(ctx.now ? { now: ctx.now } : {}) });
  } catch (e) {
    return refuse(e instanceof RecordsStoreError ? e.message : `the record was not written (${(e as Error).message})`);
  }
  if (out.action !== 'noop') bumpMemoryIndexKey(ctx.root, home);
  const line = out.action === 'confirm' ? `${out.line}: nothing new written` : out.line;
  return { code: 0, line, json: { ok: true, action: out.action, id: out.id, ...(out.target ? { target: out.target } : {}), scope, line } };
}

/** True when `id` is a bullet of a core prose file the index knows (a value written before the store). */
/** The text of the prose bullet with this id, or null when the index has no such bullet. */
function proseBullet(root: string, id: string, gate: string | null): string | null {
  if (!id.startsWith('b-')) return null;
  try { return buildMemoryIndex(root, { gate }).records.find((r) => r.id === id)?.text ?? null; } catch { return null; }
}

/** The alert `id` names, or the refusal. */
function alertRecord(root: string, id: string): { rec: LiveRecord } | { err: MemoryDoorResult } {
  const { fold } = loadFold(root);
  const rec = fold.records.get(id.trim());
  if (!rec) return { err: refuse(`no record ${id} here`) };
  if (rec.kind !== 'alert') return { err: refuse(`${id} is a ${rec.kind}, not an alert`) };
  return { rec };
}

function gateCtx(ctx: MemoryDoorCtx) {
  const home = ctx.home ?? homedir();
  const gate = gateOf(ctx);
  let hint: string | null = null;
  if (!gate) { try { hint = closedGateLine(ctx.root, home); } catch { hint = null; } }
  return { roster: hasRoster(ctx.root), gate, ownerSlug: projectOwnerSlug(ctx.root), closedHint: hint };
}

/**
 * `memory raise` (D11): this chat takes the alert to ask him now. A lease, not an answer: it only keeps
 * a second live chat of the same person from asking the same thing, and lapses when this one ends.
 */
export function runMemoryRaise(id: string, ctx: MemoryDoorCtx): MemoryDoorResult {
  const onV1 = v1Refusal(ctx.root);
  if (onV1) return onV1;
  const env = ctx.env ?? process.env;
  const found = alertRecord(ctx.root, id);
  if ('err' in found) return found.err;
  const { rec } = found;
  if (rec.status === 'resolved') return { code: 0, line: `unchanged: ${rec.id} is already answered`, json: { ok: true, action: 'noop', id: rec.id } };
  const target = rec.alert?.for ?? 'agents';
  if (target === 'agents') return { code: 0, line: `unchanged: ${rec.id} is for any agent; resolve it when it is done`, json: { ok: true, action: 'noop', id: rec.id } };
  const may = mayActOnAlert(target, alertSurface(env), gateCtx(ctx));
  if (!may.ok) return refuse(may.why, { id: rec.id });
  const sid = agentSessionId(env);
  if (!sid) return refuse('raise belongs to a chat session: ask him in your chat');
  const now = ctx.now ?? new Date();
  if (rec.raised?.session === sid) return { code: 0, line: `unchanged: ${rec.id} is already raised in this chat`, json: { ok: true, action: 'noop', id: rec.id } };
  if (rec.raised && leaseHeld(rec, now, sessionEndedOf(ctx))) {
    return refuse(`${rec.id} is already being asked in another open chat (since ${rec.raised.at})`, { id: rec.id });
  }
  const turn = turnOf(ctx, sid);
  try {
    appendRecordEvent(ctx.root, {
      eid: newEid(), id: rec.id, ev: 'raise', at: now.toISOString(), by: target, session: sid, ...(turn ? { turn } : {}),
    }, { home: ctx.home ?? homedir() });
  } catch (e) {
    return refuse(e instanceof RecordsStoreError ? e.message : `not raised (${(e as Error).message})`);
  }
  const line = `raised ${rec.id}: ask him now, then \`dreamcontext memory resolve ${rec.id}\` with his answer: ${rec.text}`;
  return { code: 0, line, json: { ok: true, action: 'raise', id: rec.id, text: rec.text, line } };
}

/** `memory resolve` (D11): the alert is answered; the event carries the answering turn. */
export function runMemoryResolve(id: string, ctx: MemoryDoorCtx): MemoryDoorResult {
  const onV1 = v1Refusal(ctx.root);
  if (onV1) return onV1;
  const env = ctx.env ?? process.env;
  const found = alertRecord(ctx.root, id);
  if ('err' in found) return found.err;
  const { rec } = found;
  if (rec.status === 'resolved') return { code: 0, line: `unchanged: ${rec.id} is already answered`, json: { ok: true, action: 'noop', id: rec.id } };
  const target = rec.alert?.for ?? 'agents';
  const may = mayActOnAlert(target, alertSurface(env), gateCtx(ctx));
  if (!may.ok) return refuse(may.why, { id: rec.id });
  const sid = agentSessionId(env);
  const turn = turnOf(ctx, sid);
  const by = target === 'agents' ? (inAgentSession(env) ? 'agent' : writerOf(ctx, env)) : target;
  try {
    appendRecordEvent(ctx.root, {
      eid: newEid(), id: rec.id, ev: 'resolve', at: (ctx.now ?? new Date()).toISOString(), by,
      ...(sid ? { session: sid } : {}), ...(turn ? { turn } : {}),
    }, { home: ctx.home ?? homedir() });
  } catch (e) {
    return refuse(e instanceof RecordsStoreError ? e.message : `not resolved (${(e as Error).message})`);
  }
  bumpMemoryIndexKey(ctx.root, ctx.home ?? homedir());
  const line = `resolved ${rec.id}`;
  return { code: 0, line, json: { ok: true, action: 'resolve', id: rec.id, ...(turn ? { turn } : {}), line } };
}

function printDoor(r: MemoryDoorResult, json: boolean | undefined): void {
  if (json) console.log(JSON.stringify(r.json));
  else if (r.code === 0) console.log(r.line);
  else console.error(r.line);
  if (r.code !== 0) process.exitCode = 1;
}

export function registerMemoryCommand(program: Command): void {
  const memory = program
    .command('memory')
    .description('Search and explore the project corpus (knowledge, features, tasks, memory); write what you learn as live records');

  // recall
  memory
    .command('recall')
    .argument('<query...>', 'Search query (multiple words OK)')
    .description('Search every corpus channel: knowledge, features, tasks, memory, changelog, objectives, insights, theses, automations')
    .option('-t, --top <n>', 'Number of hits to return', '10')
    .option('--types <types>', `Comma-separated subset: ${CORPUS_TYPES.join(',')},media (media = the Pictures list)`)
    .option('--level <n>', 'Only hits at importance level n or above (1=all, 2=curated, 3=starred/pinned/high-priority)')
    .option('--json', 'Emit JSON for piping into other tools')
    .option('--plain', 'Plain text output without colors')
    .option('--vault <name>', 'Also search this vault (repeatable; registered name or path)', collectVault, [])
    .option('--connected', 'Span the current vault + its out/both connections')
    .option('--all-vaults', 'Span the current vault + every registered vault')
    .option('--judge', "One Haiku call reads this vault's candidates and returns only the files that answer the search, each with its reason and passage (~10-20 s, ~$0.005)")
    .action(
      async (
        queryParts: string[],
        opts: {
          judge?: boolean;
          top?: string;
          types?: string;
          level?: string;
          json?: boolean;
          plain?: boolean;
          vault?: string[];
          connected?: boolean;
          allVaults?: boolean;
        },
      ) => {
        const root = ensureContextRoot();
        const query = queryParts.join(' ');
        const topK = Math.max(1, Math.min(50, Number.parseInt(opts.top ?? '10', 10) || 10));
        const types = parseTypes(opts.types);
        const minLevel = parseLevel(opts.level);
        // Pictures come back in their own list beside the documents (media/recall.ts), current first.
        const pictures = recallPictures(root, query, opts.types);
        if (opts.types && types === undefined && /(media|picture)/i.test(opts.types)) {
          // `--types media` alone: pictures only.
          if (opts.json) console.log(JSON.stringify({ query, hits: [], pictures: picturesJson(pictures) }, null, 2));
          else if (pictures.length === 0) console.log(`No picture for "${query}".`);
          else printPictures(pictures, opts.plain);
          return;
        }

        // ── Federation branch (P1.2/P1.3) ──────────────────────────────────────
        // ANY of --vault / --connected / --all-vaults routes through cross-vault
        // recall.
        // A whiteboard quick edit's run (quick-readable.ts): this vault only, whatever flag it
        // passed, and only the brain's shared pages.
        // A project's first read (FIRST_READ_ENV) too: its own brain only, flags and the default
        // span alike, so a hostile folder's text cannot copy the owner's other brains into the one
        // it ships with.
        // The quick edit also keeps to the shared pages; the first read sees its whole brain.
        const quickEdit = process.env[QUICK_RECALL_SCOPE_ENV] === QUICK_RECALL_SCOPE;
        const thisVaultOnly = quickEdit || process.env[FIRST_READ_ENV] === '1';
        if (thisVaultOnly) { opts.vault = []; opts.connected = false; opts.allVaults = false; }
        const explicitVaults = opts.vault ?? [];
        // --judge reads this vault's own candidates; a federated search, and a quick edit's scoped run,
        // keep the ranked list.
        const federated = explicitVaults.length > 0 || !!opts.connected || !!opts.allVaults;
        if (opts.judge && (federated || thisVaultOnly)) console.error(chalk.dim('  (--judge reads this vault only; the ranked list below)'));
        else if (opts.judge && await printJudgedRecall(root, query, types, minLevel, pictures, opts)) return;
        // A hybrid vault answers for itself first (see recallFederated's `localHits`); a BM25 vault
        // stays inside the one BM25 merge, byte-identical to before.
        const ownHits = async (): Promise<RecallHit[] | undefined> =>
          resolveRecallMode(root) === 'hybrid' ? (await currentVaultRecall(root, query, topK, types, minLevel)).hits : undefined;
        if (explicitVaults.length > 0 || opts.connected || opts.allVaults) {
          recallFederated(root, query, topK, types, minLevel, opts, await ownHits(), pictures);
          return;
        }

        // ── DEFAULT-SPAN (cross-project read by default) ───────────────────────
        // With NO federation flag, the interactive `memory recall` CLI spans the
        // current vault's eligible peers BY DEFAULT — same target set as
        // `--connected` (out/both, non-stale peers). This is the
        // explicit agent/Explore path; the always-on hook does NOT come through
        // here (it calls bm25Search on a local-only corpus directly), so the
        // SessionStart/generateSnapshot hot-path stays local-only (P1.6 LOCKED).
        //
        // GATE: only span when at least one eligible peer exists. With no
        // eligible connections `resolveConnectedVaults` returns just the current
        // vault, and we fall through to the byte-identical legacy local-only
        // recall below (regression-guarded). Provenance stays visible because
        // recallFederated namespaces every hit `<vault>::<type>/<slug>`.
        const projectRoot = dirname(root);
        const { target: currentTarget } = currentVaultTarget(projectRoot);
        const connectedTargets = resolveConnectedVaults(currentTarget, root);
        // An app's chat stays in this project: its listed verb runs with no card, and reaching a
        // peer's brain is what `--connected` raises one for.
        if (connectedTargets.length > 1 && !thisVaultOnly && !(process.env[AGENT_CHAT_ENV] ?? '').startsWith('app-')) {
          recallFederated(root, query, topK, types, minLevel, { ...opts, connected: true }, await ownHits(), pictures);
          return;
        }

        const found = await currentVaultRecall(root, query, topK, types, minLevel);
        const corpusSize = found.corpusSize;
        const hits = quickEdit ? found.hits.filter((h) => quickReadable(h.doc.relPath)) : found.hits;

        if (opts.json) {
          const payload = hits.map((h) => ({
            type: h.doc.type,
            slug: h.doc.slug,
            path: h.doc.relPath,
            title: h.doc.title,
            description: h.doc.description,
            tags: h.doc.tags,
            // Path-derived product (single source of truth); omitted when unscoped.
            product: h.doc.product,
            // Derived importance 1-3 (see DocLevel) — what `--level` filters on.
            level: docLevel(h.doc),
            score: Number(h.score.toFixed(4)),
            snippet: h.snippet,
            ...(h.family ? { moreFilesOfTask: h.family } : {}),
          }));
          console.log(JSON.stringify({ query, corpusSize, hits: payload, ...(pictures.length ? { pictures: picturesJson(pictures) } : {}) }, null, 2));
          return;
        }

        if (hits.length === 0) {
          const msg = `No hits for "${query}" (searched ${corpusSize} docs).`;
          if (opts.plain) console.log(msg);
          else info(msg);
          printPictures(pictures, opts.plain);
          return;
        }

        if (opts.plain) {
          for (const h of hits) {
            console.log(`[${TYPE_LABELS[h.doc.type]}] ${levelBadge(docLevel(h.doc))} ${h.doc.slug}  (score ${h.score.toFixed(3)})`);
            console.log(`  ${h.doc.relPath}${familyNote(h)}`);
            if (h.doc.description) console.log(`  ${h.doc.description}`);
            if (h.snippet) {
              for (const line of h.snippet.split('\n')) console.log(`    ${line}`);
            }
            console.log('');
          }
          printPictures(pictures, true);
          return;
        }

        const scope = minLevel ? chalk.dim(` · level >= ${minLevel}`) : '';
        console.log(header(`Recall: "${query}"  ${chalk.dim(`(${corpusSize} docs scanned)`)}${scope}`));
        for (const h of hits) {
          const typeBadge = chalk.cyan(`[${TYPE_LABELS[h.doc.type]}]`);
          const slug = chalk.magentaBright(h.doc.slug);
          const score = chalk.dim(`score ${h.score.toFixed(3)}`);
          const level = chalk.dim(levelBadge(docLevel(h.doc)));
          console.log(`  ${typeBadge} ${level} ${slug}  ${score}`);
          console.log(`    ${chalk.dim(h.doc.relPath + familyNote(h))}`);
          if (h.doc.description) console.log(`    ${h.doc.description}`);
          if (h.doc.tags.length > 0) {
            console.log(`    ${chalk.dim('tags: ' + h.doc.tags.join(', '))}`);
          }
          if (h.snippet) {
            const snipLines = h.snippet.split('\n').map((l) => `      ${chalk.gray('│')} ${l}`);
            console.log(snipLines.join('\n'));
          }
          console.log('');
        }
        printPictures(pictures, false);
      },
    );

  // remember — quick CHANGELOG entry capture (post-Option-E, 2026-05-23).
  // Previously appended a LIFO entry to 2.memory.md; that section is gone.
  // Ship events now live exclusively in CHANGELOG.json — `memory remember`
  // is a fast path to that file with sensible defaults.
  memory
    .command('remember')
    .argument('<text...>', 'The memory text to record (multiple words OK)')
    .option('--summary <summary>', 'Optional ≤200 char one-liner (defaults to first 200 chars of text)')
    .option('--type <type>', 'Changelog type (default: note)', 'note')
    .option('--scope <scope>', 'Changelog scope (default: quick)', 'quick')
    .option('--references <refs>', 'Optional comma-separated references (commit:<sha>, file:<path>, knowledge:<slug>, feature:<slug>, task:<slug>, url:<href>)')
    .option('--person <list>', 'Comma-separated people to attribute this memory to (e.g. "kerem,ada") — defaults to the active person')
    .description('Quick-append a CHANGELOG entry. Fast path; for full control use `dreamcontext core changelog add`.')
    .action(async (
      textParts: string[],
      opts: { summary?: string; type?: string; scope?: string; references?: string; person?: string },
    ) => {
      const root = ensureContextRoot();
      const text = textParts.join(' ').trim();
      if (!text) {
        error('Cannot remember empty text.');
        return;
      }
      const summary = opts.summary
        ?? (text.length > 200 ? text.slice(0, 197) + '...' : text);
      const references = opts.references
        ? opts.references.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      // Person attribution uses the UNIFIED `authors` carrier (the same field as
      // `core changelog add --authors`), NOT references. recall.ts indexes
      // `authors` into the doc tags so the person name is searchable.
      // An explicit --person wins verbatim; otherwise the active person is
      // stamped, and a vault with no people/people.json stamps nothing (D18).
      const explicitPeople = opts.person
        ? opts.person.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      const authors = resolveAuthors(root, explicitPeople);
      const changelogPath = join(root, 'core', 'CHANGELOG.json');
      const entry: Record<string, unknown> = {
        date: today(),
        type: opts.type ?? 'note',
        scope: opts.scope ?? 'quick',
        summary,
        description: text,
        breaking: false,
      };
      if (references && references.length > 0) entry.references = references;
      if (authors && authors.length > 0) entry.authors = authors;
      // insertToJsonArray is the canonical writer (LIFO via top-insert).
      const { insertToJsonArray } = await import('../../lib/json-file.js');
      insertToJsonArray(changelogPath, entry);
      success(`Remembered (CHANGELOG): ${summary}`);
    });

  // write, raise, resolve — the live record door (plan hafiza-yeni-yon C6, D11)
  memory
    .command('write')
    .argument('<text...>', 'The record, in one line')
    .requiredOption('--kind <kind>', `What it is: ${RECORD_KINDS.join(', ')}`)
    .option('--paths <paths...>', 'Event path(s) it belongs to (e.g. engineering/release)')
    .option('--supersedes <id>', 'The record (or core bullet) this new value replaces')
    .option('--because <why>', 'Why the value changed (with --supersedes)')
    .option('--every <period>', 'A check\'s period: 3d, 12h, 2w, or each sleep')
    .option('--for <who>', 'An alert\'s reader: agents, or person:<slug>')
    .option('--source <ref>', 'Where it came from, when not this chat: file:<path> or commit:<sha>')
    .option('--json', 'Machine-readable: {action, id, target?, line}')
    .description('Write what you just learned (a fact, a decision, a changed value) as a live record, now')
    .action((textParts: string[], opts: MemoryWriteOpts & { json?: boolean }) => {
      printDoor(runMemoryWrite(textParts.join(' '), opts, { root: ensureContextRoot() }), opts.json);
    });

  memory
    .command('raise')
    .argument('<id>', 'The alert to ask about in this chat')
    .option('--json', 'Machine-readable')
    .description('Take an alert left for you to ask about it in this chat (held while this chat is open)')
    .action((id: string, opts: { json?: boolean }) => {
      printDoor(runMemoryRaise(id, { root: ensureContextRoot() }), opts.json);
    });

  memory
    .command('resolve')
    .argument('<id>', 'The alert that is answered or done')
    .option('--json', 'Machine-readable')
    .description('Close an alert: answered by its person, or done by an agent')
    .action((id: string, opts: { json?: boolean }) => {
      printDoor(runMemoryResolve(id, { root: ensureContextRoot() }), opts.json);
    });

  // update — edit a knowledge file's frontmatter or body
  memory
    .command('update')
    .argument('<slug>', 'Knowledge file slug (without .md)')
    .option('-d, --description <desc>', 'New description (replaces existing)')
    .option('-t, --tags <tags>', 'New tags (comma-separated, replaces existing)')
    .option('-c, --content <content>', 'New body content (replaces existing)')
    .option('--append <text>', 'Append text to body (preserves existing content)')
    .option('--pin', 'Set pinned: true')
    .option('--unpin', 'Set pinned: false')
    .description('Update a knowledge file (frontmatter and/or body)')
    .action(
      async (
        slug: string,
        opts: {
          description?: string;
          tags?: string;
          content?: string;
          append?: string;
          pin?: boolean;
          unpin?: boolean;
        },
      ) => {
        const root = ensureContextRoot();
        const filePath = join(root, 'knowledge', `${slug}.md`);
        if (!existsSync(filePath)) {
          error(`Knowledge file not found: ${slug}.md`);
          return;
        }
        const { data, content } = readFrontmatter(filePath);
        const updates: Record<string, unknown> = { ...data };
        let nextContent = content;
        let changed = false;

        if (opts.description !== undefined) {
          updates.description = opts.description;
          changed = true;
        }
        if (opts.tags !== undefined) {
          updates.tags = opts.tags.split(',').map((s) => s.trim()).filter(Boolean);
          changed = true;
        }
        if (opts.pin) {
          updates.pinned = true;
          changed = true;
        }
        if (opts.unpin) {
          updates.pinned = false;
          changed = true;
        }
        if (opts.content !== undefined) {
          nextContent = `\n${opts.content}\n`;
          changed = true;
        } else if (opts.append !== undefined) {
          nextContent = `${content.trimEnd()}\n\n${opts.append}\n`;
          changed = true;
        }

        if (!changed) {
          info('No update flags provided. Use --description, --tags, --content, --append, --pin, or --unpin.');
          return;
        }

        updates.updated = today();
        writeFrontmatter(filePath, updates, nextContent);
        success(`Updated: knowledge/${slug}.md`);
      },
    );

  // delete — remove a knowledge file (with confirmation)
  memory
    .command('delete')
    .argument('<slug>', 'Knowledge file slug to delete (without .md)')
    .option('-f, --force', 'Skip confirmation prompt')
    .description('Delete a knowledge file (irreversible; use git to recover)')
    .action(async (slug: string, opts: { force?: boolean }) => {
      const root = ensureContextRoot();
      const filePath = join(root, 'knowledge', `${slug}.md`);
      if (!existsSync(filePath)) {
        error(`Knowledge file not found: ${slug}.md`);
        return;
      }
      if (!opts.force) {
        const ok = await confirm({
          message: `Delete knowledge/${slug}.md? (use git to recover if mistaken)`,
          default: false,
        });
        if (!ok) {
          info('Cancelled.');
          return;
        }
      }
      unlinkSync(filePath);
      success(`Deleted: knowledge/${slug}.md`);
    });

  // index — the memory v5 record index (plan decision 4)
  memory
    .command('index')
    .description('List every memory as one record (bullets, rules, files) with its event paths, type and scope')
    .option('--path <path>', 'Only records on this event path or under it (e.g. design, engineering/release)')
    .option('--type <type>', `Only records of this type: ${MEMORY_TYPES.join(', ')}`)
    .option('--untagged', 'Only records with no event path this CLI knows (delivered as today)')
    .option('--json', 'Machine-readable: {records, notes}')
    .action((opts: { path?: string; type?: string; untagged?: boolean; json?: boolean }) => {
      const root = ensureContextRoot();
      const r = runMemoryIndex(root, opts);
      if ('error' in r) {
        if (opts.json) console.log(JSON.stringify({ error: r.error }, null, 2));
        else error(r.error);
        process.exitCode = 1;
        return;
      }
      if (opts.json) {
        console.log(JSON.stringify({ records: r.records, notes: r.notes }, null, 2));
        return;
      }
      for (const line of memoryIndexLines(r.records)) console.log(line);
      for (const n of r.notes) console.log(chalk.yellow(`note: ${n}`));
      console.log(chalk.dim(`${r.records.length} record${r.records.length === 1 ? '' : 's'}`));
    });

  // tag, dedupe, undo, migrate: sleep's tagging pass (plan kural-yeri decisions 15, 16)
  registerMemoryTag(memory);
  registerMemoryV2Command(memory);

  // list — list all corpus docs, optionally filtered
  memory
    .command('list')
    .description('List all docs in the memory corpus (every channel, or a --types subset)')
    .option('--types <types>', `Comma-separated subset: ${CORPUS_TYPES.join(',')}`)
    .option('--level <n>', 'Only docs at importance level n or above (1-3)')
    .option('--plain', 'Plain text (no colors)')
    .action((opts: { types?: string; level?: string; plain?: boolean }) => {
      const root = ensureContextRoot();
      const types = parseTypes(opts.types);
      const minLevel = parseLevel(opts.level);
      const corpus = buildCorpus(root, { ...(types ? { types } : {}), ...(minLevel ? { minLevel } : {}) });
      if (corpus.length === 0) {
        const msg = 'No docs in corpus.';
        if (opts.plain) console.log(msg);
        else info(msg);
        return;
      }

      if (opts.plain) {
        for (const doc of corpus) {
          console.log(`[${TYPE_LABELS[doc.type]}] ${levelBadge(docLevel(doc))} ${doc.slug}  ${doc.relPath}`);
        }
        return;
      }

      // Grouped from CORPUS_TYPES rather than a hand-written Record: a new
      // channel then appears here automatically instead of being silently
      // omitted from the listing.
      const byType = new Map<CorpusType, typeof corpus>();
      for (const doc of corpus) {
        const bucket = byType.get(doc.type);
        if (bucket) bucket.push(doc);
        else byType.set(doc.type, [doc]);
      }
      console.log(header(`Memory Corpus (${corpus.length} docs)`));
      for (const t of CORPUS_TYPES) {
        const docs = byType.get(t);
        if (!docs || docs.length === 0) continue;
        console.log(`\n  ${chalk.cyan(TYPE_LABELS[t])} (${docs.length}):`);
        for (const doc of docs) {
          const desc = doc.description ? `  ${chalk.dim('— ' + doc.description)}` : '';
          console.log(`    ${chalk.dim(levelBadge(docLevel(doc)))} ${chalk.magentaBright(doc.slug)}${desc}`);
        }
      }
    });

  // status
  memory
    .command('status')
    .description('Show corpus size and breakdown by type and importance level')
    .action(() => {
      const root = ensureContextRoot();
      const corpus = buildCorpus(root);
      const counts = new Map<CorpusType, number>();
      const levels = new Map<number, number>();
      let totalTokens = 0;
      for (const doc of corpus) {
        counts.set(doc.type, (counts.get(doc.type) ?? 0) + 1);
        const lvl = docLevel(doc);
        levels.set(lvl, (levels.get(lvl) ?? 0) + 1);
        totalTokens += doc.tokens.length;
      }
      // Unit noun per channel — cosmetic, and defaulting keeps a new channel from
      // needing an entry here before it can be counted.
      const UNITS: Partial<Record<CorpusType, string>> = {
        knowledge: 'files', feature: 'PRDs', task: 'task files',
        memory: 'LIFO entries', changelog: 'entries', objective: 'objectives',
        insight: 'insights', thesis: 'theses', automation: 'manifests + runs',
        whiteboard: 'boards', core: 'files',
      };
      const width = Math.max(...CORPUS_TYPES.map((t) => TYPE_LABELS[t].length));
      console.log(header('Memory Corpus'));
      for (const t of CORPUS_TYPES) {
        const label = TYPE_LABELS[t].padEnd(width);
        console.log(`  ${chalk.magentaBright(label)}  ${counts.get(t) ?? 0} ${UNITS[t] ?? 'docs'}`);
      }
      console.log('');
      const levelLine = [3, 2, 1]
        .map((l) => `${levelBadge(l)} ${levels.get(l) ?? 0}`)
        .join('   ');
      console.log(`  ${chalk.dim('importance:')} ${levelLine}   ${chalk.dim('(filter with --level <n>)')}`);
      console.log('');
      console.log(`  ${chalk.dim(`${corpus.length} docs · ${totalTokens.toLocaleString()} tokens indexed (in-memory, ephemeral)`)}`);
    });
}
