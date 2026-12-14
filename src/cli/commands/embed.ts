import { Command, Option } from 'commander';
import { existsSync, lstatSync, readdirSync, rmSync, statSync, readFileSync, readSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import chalk from 'chalk';
import { ensureContextRoot } from '../../lib/context-path.js';
import { header, info, success, warn, error } from '../../lib/format.js';
import { buildCorpus, type CorpusType } from '../../lib/recall.js';
import { refreshEmbeddings, embeddingCacheUsable, embeddingCacheExists, embeddingCacheSummary, EmbeddingLockBusyError } from '../../lib/embeddings/store.js';
import { EMBED_MODEL, embeddingsAvailable } from '../../lib/embeddings/embedder.js';
import {
  dedupCandidate,
  DEDUP_MIN_THRESHOLD,
  DEDUP_MERGE_THRESHOLD,
  type DedupCandidate,
} from '../../lib/embeddings/dedup.js';
import { appendDedupLogEntry } from '../../lib/embeddings/dedup-log.js';
import { refreshClaimPath } from '../../lib/sleep-cycle-tools.js';

// Semantic-dedup candidates are things a user/agent might re-create by accident.
// `thesis` joins the list (a duplicate hypothesis is exactly the mistake
// `theses create` recall-dedups against). `automation` and `skill` stay OUT:
// automation slugs are already uniqueness-enforced by the store, and a run output
// is machine-generated — "this run resembles last run" is expected, not a dupe.
// `whiteboard` stays out too: a board is a layout over other docs, so it
// legitimately resembles the knowledge and tasks its cards point at. `core`
// neither: its files are fixed slots, never created through a dedup-gated flow.
const VALID_DEDUP_TYPES: readonly CorpusType[] = [
  'knowledge', 'feature', 'task', 'memory', 'changelog', 'objective', 'insight', 'thesis',
];

/**
 * Read all of stdin synchronously (candidate body piped in).
 *
 * CALLER MUST reject a TTY first: `readSync(0, …)` on a terminal BLOCKS until the
 * user hits Ctrl-D, which in an unattended sleep run is a silent infinite hang —
 * strictly worse than a clean failure. See the isTTY guard in the action.
 */
function readStdin(): string {
  const chunks: Buffer[] = [];
  const buf = Buffer.alloc(65536);
  try {
    for (;;) {
      const n = readSync(0, buf, 0, buf.length, null);
      if (n === 0) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
  } catch {
    // EOF on a non-pipe stdin surfaces as EAGAIN/EOF — return what we have.
  }
  return Buffer.concat(chunks).toString('utf-8');
}

/**
 * `dreamcontext embed` — manage the EXPERIMENTAL local embedding index that
 * backs hybrid recall (DREAMCONTEXT_RECALL_MODE=hybrid / `dreamcontext recall
 * hybrid`). Off by default; recall itself also refreshes lazily per query, so
 * these commands exist for eager/periodic freshness (cron, sleep, prewarm) and
 * visibility — not correctness.
 */
export function registerEmbedCommand(program: Command): void {
  const embed = program
    .command('embed')
    .description('EXPERIMENTAL: manage the local embedding index used by hybrid recall');

  embed
    .command('refresh')
    .description('Bring the embedding index up to date with the corpus (embeds only changed chunks)')
    .option('--force', 'Re-chunk every doc (content hash fully authoritative; catches same-mtime+size edits)')
    .option('--if-present', 'Exit quietly unless an embedding cache already exists (safe for cron/sleep: never triggers a first-time model download)')
    .addOption(new Option('--claim <path>', 'The catch-up claim this refresh holds (doctor and the hook start it); kept fresh, removed on exit').hideHelp())
    .action(async (opts: { force?: boolean; ifPresent?: boolean; claim?: string }) => {
      const root = ensureContextRoot();
      // The single-flight claim of a background catch-up (plan anlamca-arama-geri D13): only this vault's own.
      const claim = opts.claim && resolve(opts.claim) === refreshClaimPath(root) ? refreshClaimPath(root) : null;
      if (claim) {
        const touch = setInterval(() => { try { const t = new Date(); utimesSync(claim, t, t); } catch { /* gone */ } }, 60_000);
        touch.unref();
        process.once('exit', () => { clearInterval(touch); try { rmSync(claim, { force: true }); } catch { /* best effort */ } });
      }
      if (opts.ifPresent && !embeddingCacheUsable(root)) {
        info('No embedding cache in this vault — nothing to refresh (enable hybrid recall first).');
        return;
      }
      if (!(await embeddingsAvailable())) {
        warn(`Embedding model unavailable (${EMBED_MODEL}) — install optional deps / check network for the first download.`);
        process.exitCode = 1;
        return;
      }
      const t0 = performance.now();
      const corpus = buildCorpus(root);
      let res: Awaited<ReturnType<typeof refreshEmbeddings>>;
      try {
        res = await refreshEmbeddings(root, corpus, undefined, { force: opts.force ?? false, waitForLock: true });
      } catch (err) {
        if (!(err instanceof EmbeddingLockBusyError)) throw err;
        warn(err.message);
        process.exitCode = 1;
        return;
      }
      if (res === null) {
        warn('Refresh failed: embedding model unavailable.');
        process.exitCode = 1;
        return;
      }
      const ms = Math.round(performance.now() - t0);
      success(
        `Embedding index fresh: ${res.index.chunks.length} chunks over ${corpus.length} docs ` +
        `(embedded ${res.stats.embedded}, reused ${res.stats.reused}, evicted ${res.stats.evicted}) in ${ms}ms` +
        (opts.force ? ' [force]' : ''),
      );
    });

  embed
    .command('dedup')
    .description('Semantic near-duplicate check for a candidate knowledge/feature doc (sleep dedup: merge instead of duplicate)')
    .requiredOption('--title <title>', 'Candidate document title (recall/identity anchor)')
    .option('-d, --description <desc>', 'Candidate description / summary')
    .option('-c, --content <content>', 'Candidate body content (inline)')
    .option('--file <path>', 'Read candidate body from a file')
    .option('--stdin', 'Read candidate body from stdin')
    .option('--types <types>', 'Corpus types to check against (comma-separated)', 'knowledge,feature')
    .option('--top <n>', 'Number of nearest neighbors to show', '5')
    .option('--merge-threshold <n>', 'Cosine ≥ this → MERGE verdict (0.5–1; overrides DREAMCONTEXT_DEDUP_MERGE)')
    .option('--merge-margin <n>', 'MERGE also requires top1 − top2 ≥ this (0–1; overrides DREAMCONTEXT_DEDUP_MERGE_MARGIN)')
    .option('--review-threshold <n>', 'Cosine ≥ this and < merge → REVIEW verdict (0.5–1; overrides DREAMCONTEXT_DEDUP_REVIEW)')
    .option('--exclude <docKey>', 'Exclude a type/slug from neighbors (when re-checking an existing doc you are updating)')
    .option('--json', 'Machine-readable JSON output')
    .option('--no-log', 'Do not append the decision to .embeddings/dedup-log.jsonl')
    .option('--if-present', 'Exit quietly (verdict "unknown") unless an embedding cache already exists (safe for sleep: never triggers a first-time model download)')
    .action(async (opts: {
      title: string;
      description?: string;
      content?: string;
      file?: string;
      stdin?: boolean;
      types: string;
      top: string;
      mergeThreshold?: string;
      mergeMargin?: string;
      reviewThreshold?: string;
      exclude?: string;
      json?: boolean;
      log?: boolean;
      ifPresent?: boolean;
    }) => {
      const root = ensureContextRoot();

      if (opts.ifPresent && !embeddingCacheUsable(root)) {
        if (opts.json) {
          console.log(JSON.stringify({ verdict: 'unknown', reason: 'no-embedding-cache' }));
        } else {
          info('No embedding cache in this vault — semantic dedup skipped (enable hybrid recall first). Fall back to keyword recall.');
        }
        return;
      }

      if (opts.title.trim() === '') {
        error('--title must not be empty — it is the candidate\'s identity anchor.');
        process.exitCode = 1;
        return;
      }

      // Candidate body: --content wins, then --file, then --stdin, else empty.
      let body = opts.content ?? '';
      if (!opts.content && opts.file) {
        try {
          // Read directly and let the error surface: existsSync+read races, and a
          // directory / unreadable file passes existsSync but throws on read.
          body = readFileSync(opts.file, 'utf-8');
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          const why =
            code === 'ENOENT' ? 'not found'
            : code === 'EISDIR' ? 'is a directory, not a file'
            : code === 'EACCES' ? 'is not readable (permission denied)'
            : (err as Error).message;
          error(`Candidate --file ${why}: ${opts.file}`);
          process.exitCode = 1;
          return;
        }
      } else if (!opts.content && opts.stdin) {
        // A TTY never sends EOF on its own — readStdin would block forever, which
        // during an unattended sleep run is a silent hang with no diagnostics.
        if (process.stdin.isTTY) {
          error('--stdin was given but stdin is a TTY (nothing piped in) — pipe the body, or use --content/--file.');
          process.exitCode = 1;
          return;
        }
        body = readStdin();
      }

      const types = opts.types
        .split(',')
        .map((t) => t.trim())
        .filter((t): t is CorpusType => (VALID_DEDUP_TYPES as readonly string[]).includes(t));
      if (types.length === 0) {
        error(`No valid --types (got "${opts.types}"). Valid: ${VALID_DEDUP_TYPES.join(', ')}.`);
        process.exitCode = 1;
        return;
      }

      // Floor at DEDUP_MIN_THRESHOLD: a merge bar below it would auto-MERGE
      // everything (even unrelated docs sit at ~0.83+ on this model), silently
      // folding distinct docs together — never a real tuning choice.
      const parseThreshold = (
        v: string | undefined,
        label: string,
        min = DEDUP_MIN_THRESHOLD,
      ): number | undefined => {
        if (v === undefined) return undefined;
        const n = Number(v);
        if (!Number.isFinite(n) || n < min || n > 1) {
          warn(`Ignoring --${label} "${v}" (must be a number in ${min}–1).`);
          return undefined;
        }
        return n;
      };
      const mergeThreshold = parseThreshold(opts.mergeThreshold, 'merge-threshold');
      const mergeMargin = parseThreshold(opts.mergeMargin, 'merge-margin', 0);
      const reviewThreshold = parseThreshold(opts.reviewThreshold, 'review-threshold');
      const effMerge = mergeThreshold ?? DEDUP_MERGE_THRESHOLD;
      if (reviewThreshold !== undefined && reviewThreshold > effMerge) {
        warn(
          `--review-threshold ${reviewThreshold} is above the merge threshold ${effMerge} — ` +
          'clamping it to the merge threshold (the REVIEW band cannot sit above MERGE).',
        );
      }

      const topRaw = Number.parseInt(opts.top, 10);
      if (!Number.isFinite(topRaw) || topRaw < 1) {
        warn(`Ignoring --top "${opts.top}" (must be an integer ≥ 1) — using 5.`);
      }
      const topK = Number.isFinite(topRaw) && topRaw >= 1 ? topRaw : 5;

      if (!(await embeddingsAvailable())) {
        if (opts.json) {
          console.log(JSON.stringify({ verdict: 'unknown', reason: 'model-unavailable' }));
        } else {
          warn(`Embedding model unavailable (${EMBED_MODEL}) — semantic dedup skipped. Fall back to keyword recall.`);
        }
        process.exitCode = 1;
        return;
      }

      const candidate: DedupCandidate = {
        title: opts.title,
        description: opts.description,
        body,
      };
      const result = await dedupCandidate(root, candidate, {
        types,
        topK,
        mergeThreshold,
        mergeMargin,
        reviewThreshold,
        excludeDocKey: opts.exclude,
      });

      if (result === null) {
        if (opts.json) {
          console.log(JSON.stringify({ verdict: 'unknown', reason: 'model-unavailable' }));
        } else {
          warn('Semantic dedup unavailable (embedding model could not run) — fall back to keyword recall.');
        }
        process.exitCode = 1;
        return;
      }

      if (opts.log !== false) {
        appendDedupLogEntry(root, {
          title: candidate.title,
          verdict: result.verdict,
          source: 'embed-cli',
          topDocKey: result.top?.docKey ?? null,
          topSim: result.top ? Number(result.top.sim.toFixed(4)) : null,
          mergeThreshold: result.mergeThreshold,
          reviewThreshold: result.reviewThreshold,
          neighbors: result.neighbors.map((n) => ({ docKey: n.docKey, sim: Number(n.sim.toFixed(4)) })),
        });
      }

      if (opts.json) {
        // DedupResult holds only plain scalars/strings — no vectors ever reach here.
        console.log(JSON.stringify(result));
        return;
      }

      console.log(header(`Semantic dedup — "${opts.title}"`));
      if (result.neighbors.length === 0) {
        info(`No existing ${types.join('/')} docs to compare against — safe to CREATE.`);
      } else {
        console.log(chalk.dim(`  Nearest of ${result.corpusDocs} ${types.join('/')} doc(s), by cosine similarity:`));
        for (const n of result.neighbors) {
          const band =
            n.sim >= result.mergeThreshold ? chalk.red(' [≥merge]')
            : n.sim >= result.reviewThreshold ? chalk.yellow(' [≥review]')
            : '';
          console.log(`  ${chalk.cyan(n.sim.toFixed(3))}  ${chalk.magentaBright(n.docKey)}${band}`);
          console.log(`         ${chalk.dim(n.title)}`);
        }
      }
      console.log('');
      const t = result.top;
      const marginStr = result.margin === null ? 'only doc' : `+${result.margin.toFixed(3)} over #2`;
      if (result.verdict === 'merge' && t) {
        console.log(
          chalk.red.bold('  VERDICT: MERGE') +
          `  — fold into ${chalk.magentaBright(t.docKey)} ` +
          chalk.dim(`(cosine ${t.sim.toFixed(3)} ≥ ${result.mergeThreshold}, margin ${marginStr})`),
        );
        console.log(chalk.dim(`  Do NOT create a new file. Extend ${t.relPath} (or \`dreamcontext knowledge merge\`).`));
      } else if (result.verdict === 'review' && t) {
        console.log(
          chalk.yellow.bold('  VERDICT: REVIEW') +
          `  — closest is ${chalk.magentaBright(t.docKey)} ` +
          chalk.dim(`(cosine ${t.sim.toFixed(3)}; below ${result.mergeThreshold} merge, above ${result.reviewThreshold} review)`),
        );
        console.log(chalk.dim('  Judge create-vs-extend: same topic family → extend it; genuinely separate → create.'));
      } else {
        console.log(
          chalk.green.bold('  VERDICT: CREATE') +
          '  — no near-duplicate above the review threshold. Safe to create a new file.',
        );
      }
    });

  embed
    .command('status')
    .description('Show embedding cache presence, size, and model')
    .action(() => {
      const root = ensureContextRoot();
      console.log(header('Embedding Index'));
      if (!embeddingCacheExists(root)) {
        info('No embedding cache — hybrid recall has not been used in this vault.');
        info(`Enable: ${chalk.cyan('dreamcontext recall hybrid')} (or DREAMCONTEXT_RECALL_MODE=hybrid), then run ${chalk.cyan('dreamcontext embed refresh')} to prewarm.`);
        return;
      }
      const summary = embeddingCacheSummary(root);
      if (!summary) {
        warn('An embedding cache exists but does not match this build (or could not be read) — it will be rebuilt on the next refresh.');
        return;
      }
      // The shard store's files (manifest + buckets), or the old single cache.json until the first refresh imports it.
      const dir = join(root, '.embeddings', summary.source === 'e5' ? 'e5' : '');
      const files = summary.source === 'e5' ? readdirSync(dir).map((f) => join(dir, f)) : [join(root, '.embeddings', 'cache.json')];
      let size = 0;
      let updated = 0;
      for (const f of files) {
        try {
          const st = lstatSync(f);
          if (!st.isFile()) continue;
          size += st.size;
          updated = Math.max(updated, st.mtimeMs);
        } catch { /* swept meanwhile */ }
      }
      console.log(`  Model:   ${summary.model}`);
      console.log(`  Docs:    ${summary.docs}`);
      console.log(`  Vectors: ${summary.vectors}`);
      console.log(`  Size:    ${(size / 1024 / 1024).toFixed(1)} MB${summary.source === 'legacy' ? ' (old single file; the next refresh moves it to .embeddings/e5)' : ''}`);
      if (updated > 0) console.log(`  Updated: ${new Date(updated).toISOString()}`);
    });
}
