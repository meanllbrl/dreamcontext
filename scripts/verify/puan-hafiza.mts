/**
 * Owner ratings in the memory (plan puan-hafiza, M2 and M4), on this Mac's REAL scorecards, read-only.
 *
 *   dreamcontext builder heavy -- env HOME=<fake home under the temp dir> PUAN_REAL_HOME=$HOME \
 *     node_modules/.bin/vite-node scripts/verify/puan-hafiza.mts
 *
 * M2: every rating of each project's scorecard, before (the old rule: only an active lesson of that
 * run reached its own subject) and after (rendered for real): the rated subject's block (V1 and V2,
 * the prompt path is version-free), the Super block's audiences (ownerSubjectFor: Super child and an
 * ordinary chat), the sleep packet's ratings block, and on a V2 COPY of the brain (a `git clone
 * --shared` moved to V2 in the fake HOME, the scorecard copied under the copy's projectKey) the
 * memory index's `example` record.
 * M4: on that V2 copy, `recordsForPaths` on an index cache hit (fresh process memo each call, as
 * the PreToolUse hook is a fresh process) with the scorecard present; the change's only added work
 * on a hit is one stat of the scorecard file, timed on its own. Pass: its p95 < 5 ms.
 *
 * Inputs (env): PUAN_REAL_HOME (required, read only), PUAN_BRAINS (default
 * ~/projects/dreamcontext-brain:~/projects/tilki_dreamcontext of the real home), PUAN_DIR (default
 * $TMPDIR/puan-hafiza). Writes PUAN_DIR/result.json. Exit 0 = targets met, 1 = a miss (printed).
 */
import '../../src/migrations/index.js';
import { activateMemoryV2 } from '../../src/lib/memory-v2-activate.js';
import { readCardNoWrite, projectScorecardPath } from '../../src/lib/agents/scorecard-peek.js';
import { renderOwnerBlock, ownerSubjectFor } from '../../src/lib/agents/owner-block.js';
import { ratedItems } from '../../src/lib/agents/rating-items.js';
import { ratingsPacketBlock } from '../../src/lib/sleep-ratings.js';
import { buildMemoryIndex, corpusGate, recordsForPaths, resetMemoryIndexMemo } from '../../src/lib/memory-index.js';
import type { MemberCard } from '../../src/lib/agents/scorecard.js';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

const env = process.env;
const HOME = homedir();
const TMP = tmpdir().replace(/\/$/, '');
if (!(HOME.startsWith(TMP) || HOME.startsWith('/tmp/') || HOME.startsWith('/private/'))) {
  console.error('Run with HOME set to a fake home under the temp dir.');
  process.exit(2);
}
const REAL = env.PUAN_REAL_HOME;
if (!REAL || REAL === HOME) { console.error('PUAN_REAL_HOME (the real home, read only) is required.'); process.exit(2); }
const BRAINS = (env.PUAN_BRAINS ?? `${REAL}/projects/dreamcontext-brain:${REAL}/projects/tilki_dreamcontext`).split(':');
const DIR = env.PUAN_DIR ?? join(TMP, 'puan-hafiza');
rmSync(DIR, { recursive: true, force: true });
mkdirSync(DIR, { recursive: true });

const misses: string[] = [];
const check = (ok: boolean, what: string): void => { console.log(`${ok ? 'ok  ' : 'MISS'} ${what}`); if (!ok) misses.push(what); };

/** The card holding only this rating and its own lessons, no criteria: its block is this rating's reach. */
function only(card: MemberCard, runKey: string): MemberCard {
  return { ...card, criteria: [], ratings: { [runKey]: card.ratings[runKey] }, lessons: card.lessons.filter((l) => l.run === runKey) };
}

const p95 = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]; };

const SUPER_AUD = {
  super: ownerSubjectFor({ card: null, member: null, agent: false, app: false, cardChat: false, sleep: false, assistant: false }),
  assistant: ownerSubjectFor({ card: null, member: null, agent: false, app: false, cardChat: false, sleep: false, assistant: true }),
  sleep: ownerSubjectFor({ card: null, member: null, agent: false, app: false, cardChat: false, sleep: true, assistant: false }),
};
// A Super child and an ordinary chat are both "not a member, not an agent": the same subject.
check(SUPER_AUD.super === 'super', 'a Super child and an ordinary chat carry the Super block');
check(SUPER_AUD.assistant === null && SUPER_AUD.sleep === null, 'the Assistant and a sleep child carry none');

const rows: Array<Record<string, unknown>> = [];
const m4: Array<Record<string, unknown>> = [];
let total = 0; let before = 0; let afterOwn = 0; let sleepN = 0; let v2N = 0;

for (const brain of BRAINS) {
  const name = basename(brain);
  const file = readCardNoWrite(brain, REAL);
  if (!file) { console.log(`-- ${name}: no scorecard on this Mac`); continue; }
  const ctx = join(brain, '_dream_context');
  const sleep = ratingsPacketBlock(ctx, { since: null, home: REAL });
  const sleepRefs = new Set((sleep?.items ?? []).map((i) => i.ref));

  // The V2 copy: a shared clone, the scorecard under the copy's key, moved to V2 in the fake HOME.
  const copy = join(DIR, name);
  execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', brain, copy]);
  execFileSync('git', ['-C', copy, 'checkout', '-q', 'HEAD']);
  execFileSync('git', ['-C', copy, 'remote', 'remove', 'origin']);
  const copyCard = projectScorecardPath(copy, HOME);
  mkdirSync(dirname(copyCard), { recursive: true });
  copyFileSync(projectScorecardPath(brain, REAL), copyCard);
  const copyCtx = join(copy, '_dream_context');
  const act = await activateMemoryV2(copyCtx, { by: 'person:fixture-owner', home: HOME });
  check(act.ok, `${name}: the copy moves to V2`);
  const gate = corpusGate(copyCtx);
  const index = buildMemoryIndex(copyCtx, { gate, home: HOME });
  const examples = index.records.filter((r) => r.type === 'example');

  for (const [subject, card] of Object.entries(file.members)) {
    for (const runKey of Object.keys(card.ratings)) {
      total++;
      const r = card.ratings[runKey];
      const wasLesson = card.lessons.some((l) => l.run === runKey && l.status === 'active' && l.text.trim());
      const block = renderOwnerBlock(only(card, runKey), null, subject === 'super', subject);
      const items = ratedItems(only(card, runKey));
      const inSleep = sleepRefs.has(`${subject}::${runKey}`);
      const rec = examples.find((e) => e.source.anchor === runKey && (subject === 'super' ? e.source.file === 'scorecard:super' : e.source.file === `member:${subject}`));
      if (wasLesson) before++;
      if (block) afterOwn++;
      if (inSleep) sleepN++;
      if (rec) v2N++;
      const row = {
        brain: name, subject, stars: r.stars, title: r.title, states: items.map((i) => i.state + (i.why ? `:${i.why}` : '')).join(','),
        before: wasLesson ? `reaches ${subject}` : 'reaches nobody',
        after: block ? (subject === 'super' ? 'Super, its children, ordinary chats' : subject) : 'nobody',
        sleep: inSleep, v2Record: rec ? `${rec.id} ${rec.scope} paths=${rec.paths.join('|') || '-'}` : null,
      };
      rows.push(row);
      console.log(`  ${name} · ${subject} · ${r.stars}★ · ${String(r.title).slice(0, 50)} | before: ${row.before} | after: ${row.after} | sleep: ${inSleep ? 'yes' : 'no'} | V2: ${rec ? 'yes' : 'no'}`);
      check(!!block, `${name} ${subject} ${runKey}: reaches its subject's block`);
      check(inSleep, `${name} ${subject} ${runKey}: in the sleep packet`);
      check(!!rec, `${name} ${subject} ${runKey}: an example record in the V2 index`);
    }
  }

  // M4 on the copy: cache hits, a fresh memo each call (the hook is a fresh process).
  const paths = ['engineering/agents'];
  recordsForPaths(copyCtx, paths, { gate, home: HOME }); // builds the cache once
  const hit: number[] = []; const stat: number[] = [];
  for (let i = 0; i < 300; i++) {
    resetMemoryIndexMemo();
    const t0 = performance.now(); recordsForPaths(copyCtx, paths, { gate, home: HOME }); hit.push(performance.now() - t0);
    const t1 = performance.now(); try { statSync(copyCard); } catch { /* absent */ } stat.push(performance.now() - t1);
  }
  const res = { brain: name, cacheHitP95Ms: +p95(hit).toFixed(3), addedStatP95Ms: +p95(stat).toFixed(4) };
  m4.push(res);
  console.log(`  M4 ${name}: cache-hit p95 ${res.cacheHitP95Ms} ms, the added scorecard stat p95 ${res.addedStatP95Ms} ms`);
  check(res.addedStatP95Ms < 5, `${name}: the added work on a cache hit p95 < 5 ms`);
}

console.log(`\nM2: ${total} ratings · before ${before}/${total} reach an agent · after ${afterOwn}/${total} · sleep ${sleepN}/${total} · V2 records ${v2N}/${total}`);
writeFileSync(join(DIR, 'result.json'), JSON.stringify({ total, before, afterOwn, sleep: sleepN, v2: v2N, rows, m4, superAudience: SUPER_AUD, misses }, null, 2));
console.log(`result: ${join(DIR, 'result.json')}`);
if (existsSync(DIR) && misses.length) { console.log(`\n${misses.length} miss(es)`); process.exit(1); }
process.exit(0);
