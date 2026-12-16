// The 76 -> 68 replay diff: which recall candidates entered after the memory-record migration, and why.
//
// Source: the earlier measurement's two runs of the same 40 cases on the first brain (read-only),
//   runs/fix-kontrol     installed eccab55e, before the migration (Super useful share 76.1%)
//   runs/fix-uyku-oncesi 7eb934545, after `memory-trial.mjs` tagged 392 records (68.2%)
// graded with the same hindsight cache (judge/grades.jsonl: 0 useless, 1 helped, 2 needed).
// Per kind and case: entered = delivered after, not before; left = the reverse. Every file is typed by
// folder, and an entered task file is a "sibling" when the same turn also got another task file
// (before or after) that shares a slug word: the same topic's next wave, not a new subject.
// Writes results/diff7668.json; prints the five-line summary RESULTS.md quotes.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, OLCUM, readJson, writeJson, STORE, BRAINS } from './core.mts';

const BEFORE = 'fix-kontrol';
const AFTER = 'fix-uyku-oncesi';

function typeOf(f: string): string {
  if (f.includes('.dreamcontext/me/') || f.startsWith('~/') || f.startsWith('/')) return 'personal (me/rules.json)';
  if (f.startsWith('state/assets/')) return 'task asset';
  if (f.startsWith('state/')) return 'task';
  if (f.startsWith('knowledge/features/')) return 'feature';
  if (f.startsWith('knowledge/')) return 'knowledge';
  if (f.startsWith('core/')) return f.includes('ROADMAP') || f.includes('roadmap') ? 'roadmap' : 'core';
  if (f.startsWith('whiteboards/') || f.endsWith('.excalidraw.md')) return 'whiteboard';
  return f.split('/')[0];
}

const words = (f: string) => new Set((f.split('/').pop() ?? '').replace(/\.md$/, '').split('-').filter((w) => w.length > 3));

export function diff7668() {
  const doc = Object.entries(BRAINS).find(([, b]) => b.docRuns)?.[0] ?? Object.keys(OLCUM)[0];
  const dir = OLCUM[doc];
  const load = (label: string) => JSON.parse(readFileSync(join(dir, 'runs', label, 'deliveries.json'), 'utf8')).deliveries as any[];
  if (!existsSync(join(dir, 'runs', BEFORE))) throw new Error(`the earlier measurement's runs not found under ${dir}`);
  const grades = new Map<string, number>();
  for (const l of readFileSync(join(dir, 'judge', 'grades.jsonl'), 'utf8').split('\n')) {
    if (!l.trim()) continue; const g = JSON.parse(l); grades.set(`${g.case}\u0000${g.file}`, g.grade);
  }
  const before = load(BEFORE); const after = load(AFTER);
  const out: any = { source: { dir, before: `${BEFORE} (eccab55e, pre-migration)`, after: `${AFTER} (7eb934545, post-migration)` }, kinds: {} };
  for (const kind of ['super', 'child']) {
    const byCase = (rows: any[]) => new Map(rows.filter((x) => x.kind === kind).map((x) => [x.case, x.files as string[]]));
    const b = byCase(before); const a = byCase(after);
    const share = (m: Map<string, string[]>) => {
      let n = 0, useful = 0;
      for (const [c, fs] of m) for (const f of fs) { const g = grades.get(`${c}\u0000${f}`); if (g === undefined) continue; n++; if (g >= 1) useful++; }
      return { graded: n, useful, share: n ? Math.round(1000 * useful / n) / 10 : null };
    };
    const entered: any[] = []; const left: any[] = [];
    for (const c of new Set([...b.keys(), ...a.keys()])) {
      const fb = new Set(b.get(c) ?? []); const fa = new Set(a.get(c) ?? []);
      const tasks = [...fb, ...fa].filter((f) => typeOf(f) === 'task');
      for (const f of fa) if (!fb.has(f)) {
        const w = words(f);
        const sibling = typeOf(f) === 'task' && tasks.some((t) => t !== f && [...words(t)].some((x) => w.has(x)));
        entered.push({ case: c, file: f, type: typeOf(f), grade: grades.get(`${c}\u0000${f}`) ?? null, sibling });
      }
      for (const f of fb) if (!fa.has(f)) left.push({ case: c, file: f, type: typeOf(f), grade: grades.get(`${c}\u0000${f}`) ?? null });
    }
    const count = (xs: any[], k: string) => xs.reduce((m: any, x) => { m[x[k]] = (m[x[k]] ?? 0) + 1; return m; }, {});
    const filesPerMsg = (m: Map<string, string[]>) => Math.round(10 * [...m.values()].reduce((s, f) => s + f.length, 0) / Math.max(1, m.size)) / 10;
    const zero = entered.filter((e) => e.grade === 0);
    out.kinds[kind] = {
      before: { ...share(b), filesPerMessage: filesPerMsg(b) }, after: { ...share(a), filesPerMessage: filesPerMsg(a) },
      entered: { n: entered.length, byType: count(entered, 'type'), byGrade: count(entered, 'grade'), siblingTasks: entered.filter((e) => e.sibling).length,
        siblingTasksGrade0: entered.filter((e) => e.sibling && e.grade === 0).length },
      left: { n: left.length, byType: count(left, 'type'), byGrade: count(left, 'grade') },
      enteredGrade0: { n: zero.length, byType: count(zero, 'type'), files: count(zero, 'file') },
      rows: { entered, left },
    };
  }
  const s = out.kinds.super; const ch = out.kinds.child;
  const top = (o: any, n = 4) => Object.entries(o).sort((x: any, y: any) => y[1] - x[1]).slice(0, n).map(([k, v]) => `${k} ${v}`).join(', ');
  out.why = [
    'The migration turns on recall.ts applyMemoryLayer (gated on the first tagged record): the soul is indexed per bullet, the generated rule views leave the corpus, and every active non-always rule, including the personal store (~/.dreamcontext/me/rules.json), becomes a doc of its own.',
    'That reshapes the whole-brain BM25 statistics (document count, IDF, length norms) with no event scope on the candidates, so more same-topic task files clear the shortlist and the Haiku judge, shown more siblings, keeps more of them.',
    'Root (plan D5): candidates are chosen from the whole brain by words, not scoped to the turn\'s event (the task or file being worked on). A scoped shortlist would drop the sibling waves and the personal rules file before the judge.',
  ];
  out.summary = [
    `Useful share (grade 1-2, the earlier measurement's cache): Super ${s.before.share}% -> ${s.after.share}%, child ${ch.before.share}% -> ${ch.after.share}%; files per message Super ${s.before.filesPerMessage} -> ${s.after.filesPerMessage}.`,
    `Entered after the migration (Super): ${s.entered.n} files (${top(s.entered.byType)}); grades ${JSON.stringify(s.entered.byGrade)}; ${s.entered.siblingTasks} are sibling task files of a topic the turn already had (${s.entered.siblingTasksGrade0} graded useless).`,
    `Left (Super): ${s.left.n} (${top(s.left.byType)}), grades ${JSON.stringify(s.left.byGrade)}; child entered ${ch.entered.n} (grades ${JSON.stringify(ch.entered.byGrade)}), left ${ch.left.n} (grades ${JSON.stringify(ch.left.byGrade)}).`,
    `Useless entries are mostly: ${top(s.enteredGrade0.byType, 5)}; repeat offenders ${Object.entries(s.enteredGrade0.files).filter(([, v]: any) => v >= 2).map(([k, v]) => `${k.split('/').pop()} x${v}`).slice(0, 4).join(', ') || 'none'}.`,
    'Why: the migration\'s memory layer (rule records incl. personal me/rules.json as docs, soul per bullet) changes whole-brain BM25 with no event scope, so the judge sees more same-topic siblings and keeps them (plan D5: scope the shortlist to the turn\'s event).',
  ];
  writeJson(join(STORE, 'results', 'diff7668.json'), out);
  for (const l of out.summary) console.log(l);
  return out;
}

export const readDiff7668 = () => readJson<any>(join(STORE, 'results', 'diff7668.json'), null);
