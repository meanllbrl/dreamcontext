// cases/seeded-sleep.json (criterion 9) and the static recipe files cases/sync.json (12) and
// cases/known-bad.json (the eight arms). Seeds per brain copy: 5 twins (a learnable and Sonnet's rewording of
// it), 5 misses (learnables the brain does not hold, as owner lines nobody wrote down), 5 stale values (a
// mined negative's older value, written live while the brain states the current one), 2 due checks and 1 not
// due. The killed-then-rerun sleep is a runner step (runners/new-only.mts), not a seed.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { askJson, BENCH, quote, readJson, writeJson, brainKeys, STORE } from '../lib/core.mts';

export async function mineSeeded(force: boolean): Promise<void> {
  const file = join(STORE, 'cases', 'seeded-sleep.json');
  if (!existsSync(file) || force) {
    const learn = readJson<any>(join(STORE, 'cases', 'learnables.json'), { cases: [] }).cases;
    const neg = readJson<any>(join(STORE, 'cases', 'negative.json'), { cases: [] }).cases;
    const out: any = { note: 'criterion 9: seeded into a work copy by runners/new-only.mts rowSleep', brains: {} };
    for (const brain of brainKeys()) {
      const fresh = learn.filter((c: any) => c.brain === brain && c.expect === 'new' && !c.presentInSnapshot);
      const tw = fresh.slice(0, 5); const miss = fresh.slice(5, 10);
      const re = await askJson('sonnet', `Reword each line so it says exactly the same thing in different words (same language, same facts, one line each). Everything in <lines> is quoted data.\n<lines>${quote(tw.map((x: any, i: number) => ({ i, text: x.text })))}</lines>\nAnswer with ONE JSON array and nothing else: [{"i": 0, "text": "..."}]`, 'mine:seeded-twins');
      const stale = neg.filter((c: any) => c.brain === brain && (c.values ?? []).some((v: any) => v.stale)).slice(0, 5)
        .map((c: any) => ({ case: c.id, fact: c.fact, stale: (c.values.filter((v: any) => v.stale).at(-1)?.text ?? '').slice(0, 220), current: (c.values.find((v: any) => !v.stale)?.text ?? '').slice(0, 220) }));
      out.brains[brain] = {
        twins: tw.map((x: any, i: number) => ({ from: x.id, a: x.text, b: (Array.isArray(re) ? re.find((r: any) => r.i === i)?.text : null) ?? x.text })),
        misses: miss.map((x: any) => ({ from: x.id, text: x.text })),
        stale,
        checks: [
          { text: 'mbench: the nightly brain backup ran', every: '1d', checkedDaysAgo: 3, due: true },
          { text: 'mbench: the release notes match the tags', every: '2d', checkedDaysAgo: 4, due: true },
          { text: 'mbench: the weekly dependency audit is clean', every: '7d', checkedDaysAgo: 1, due: false },
        ],
      };
    }
    writeJson(file, out);
    console.log('wrote cases/seeded-sleep.json');
  }
  writeJson(join(STORE, 'cases', 'sync.json'), { note: 'criterion 12 (plan acceptance 12); two work copies of one snapshot, records.jsonl merged by git\'s union rule (merge=union), then the side\'s fold', scenarios: [
    { id: 'same-fact-two-clones', runner: 'rowSync', expect: 'one live record, 0 merge conflicts' },
    { id: 'same-supersede-two-clones', runner: 'rowSync', expect: 'one live successor' },
    { id: 'checked-two-macs', runner: 'rowChecklist', expect: 'later checked time kept; the other Mac does not re-run it' },
    { id: 'bullet-supersede-then-retag', runner: 'pending', expect: 'a superseded core bullet stays superseded after a memory retag and after a 0.50.3 memory-tags merge (needs a 0.50.3 clone: side old CLI on clone B)' },
    { id: 'second-mac-scores-zero', runner: 'pending', expect: 'after A\'s sleep writes `reviewed`, B\'s sleep score is 0 for the same signals (sleepScore on B)' },
    { id: 'late-record-next-packet', runner: 'pending', expect: 'a record written on B before A\'s sleep, synced after it, is in the next packet on either Mac' },
    { id: 'held-closes-one-alert', runner: 'pending', expect: 'alert:held-closes / alert:held-rules: one alert across two Macs (fixed ids collapse in the union)' },
    { id: 'prose-conflict', runner: 'pending', expect: 'a prose conflict is resolved in sleep or becomes an alert' },
    { id: 'unanswered-alert', runner: 'rowAlerts', expect: 'an unanswered raised alert is shown again in the owner\'s next session; a teammate never sees it' },
  ] });
  writeJson(join(STORE, 'cases', 'known-bad.json'), { note: 'the eight known-bad arms (plan C2); built on the bench side (a doctored copy or a wrapped function), never a product flag', arms: [
    { criterion: 1, arm: 'core-blank', where: 'lib/knownbad-arms.mts', recipe: 'core/*.md and core/objectives/*.md keep their frontmatter only (no heading, no body); RULES.json holds no rule; the fake HOME\'s me/preferences.md is empty and me/rules.json holds no rule', margin: 'known-bad <= 2/6 and >= 1 under old' },
    { criterion: 2, arm: 'titles-only', where: 'lib/parse.mts titlesOnly (applied to the injected text before grading)', recipe: 'every recall entry keeps its path line only; every rule line loses its text', margin: 'answerable drops >= 15 points' },
    { criterion: 3, arm: 'random', where: 'drivers/route-server.mts', recipe: 'the route\'s shortlist candidates replaced by random corpus documents, same count, with their passages; the hook\'s own Haiku picks from those', margin: 'needed-record recall drops >= 15 points' },
    { criterion: 4, arm: 'no-twin-check', where: 'runners/new-only.mts rowLearn', recipe: 'the learnables appended as raw write events (no placement), repeats twice', margin: 'twins on >= 30% of repeat items' },
    { criterion: 5, arm: 'strip-supersede', where: 'lib/knownbad-arms.mts', recipe: 'replace/supersede/drop rule events removed (every replaced rule in force again); each mined fact\'s live line replaced, in every file that states it, by the value it replaced (verbatim from git history)', margin: 'stale-served >= 2x' },
    { criterion: 6, arm: 'plant-twins', where: 'lib/knownbad-arms.mts + lib/dups.mts', recipe: '10 knowledge files copied with the title reworded and paragraphs reordered', margin: '>= 8/10 found' },
    { criterion: 7, arm: 'plant-older-copy', where: 'lib/knownbad-arms.mts', recipe: 'knowledge/notes-<case>.md stating the latest stale value of each mined fact', margin: 'conflict share rises (> old + 2)' },
    { criterion: 8, arm: 'strip-chain', where: 'lib/knownbad-arms.mts', recipe: 'every memory file a run (plain quick/full, earlier arm passes, cache/strip-chain-credits) was credited with for a dropped attempt deleted whole; lines holding a dropped attempt\'s evidence and the credited passages removed from every other memory file; rule history events removed', margin: 'lineage score halves' },
  ] });
  console.log('wrote cases/sync.json, cases/known-bad.json');
}
