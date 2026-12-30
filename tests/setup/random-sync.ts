/**
 * One random story of two people: they write, rename, move and delete files, put another picture in place, and
 * a sync is cut now and then; sometimes an older version left a merge open. One rule: what somebody wrote and
 * did not take out is in a file, in a question or in a kept copy, and no sync goes on failing.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { prepareHeld } from '../../src/lib/git-sync/held-settle.js';
import { cli, ctx, fakeGit, git, keptTexts, openOldMerge, quiet, sync, temp, twoMacs, write, type Macs } from './two-macs.js';

const D = '_dream_context';
const lines = (n: number, of: (i: number) => string): string => Array.from({ length: n }, (_, i) => of(i)).join('\n');
/** With an id the app writes: a comment with any other is not read as one. */
const comment = (id: string, text: string): object => ({ id: `c00000${id.toLowerCase()}`, at: '2026-12-01T10:00:00.000Z', author: 'A', by: 'owner', x: 1, y: 1, text, replies: [], status: 'open' });

/** Each kind of file the sync joins by a rule of its own, and three it has none for. */
const START: Record<string, string> = {
  [`${D}/state/fiyat.md`]: `---\nid: t-1\nname: fiyat\ndescription: The price page\nstatus: in_progress\nupdated_at: "2026-12-20"\ntags: [domain]\n---\n\n## Why\n\nCustomers ask for the price first.\n\n## Acceptance Criteria\n\n- [ ] The price is on the page\n- [ ] It is right on a phone\n- [ ] The old page is gone\n- [ ] It has a test\n\n## Log\n\nfirst log\n\n## Technical Details\n\nThe page reads the price from one file.\n\n## Log\n\nsecond log\n\n## Changelog\n\n### 2026-12-20\n- Opened.\n`,
  [`${D}/knowledge/sub/n.md`]: `---\nname: n\ndescription: A note\ntags: [domain]\n---\n\n## One\n\n${lines(8, (i) => `- one ${i}`)}\n\n## Two\n\n${lines(8, (i) => `- two ${i}`)}\n`,
  [`${D}/knowledge/features/f.md`]: `---\nname: f\ntype: feature\ndescription: A feature\nstatus: active\ntags: [domain]\n---\n\n## Why\n\n${lines(8, (i) => `- why ${i}`)}\n\n## What\n\n${lines(6, (i) => `- what ${i}`)}\n`,
  [`${D}/whiteboards/plan/plan.comments.json`]: `${JSON.stringify({ comments: [1, 2, 3, 4, 5].map((n) => comment(`${n}`, `comment ${n}`)) }, null, 2)}\n`,
  [`${D}/lab/boards/l.md`]: `---\nid: l\ntitle: Board\n---\n\n${lines(10, (i) => `line ${i}`)}\n`,
  [`${D}/core/CHANGELOG.json`]: `${JSON.stringify([1, 2, 3].map((n) => ({ date: `2026-12-0${n}`, type: 'feature', scope: 'x', description: `entry ${n}` })), null, 2)}\n`,
  [`${D}/knowledge/data.json`]: `${JSON.stringify(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i])), null, 2)}\n`,
  'src/app.ts': `${lines(6, (i) => `const a${i} = ${i};`)}\nconst price = '10';\n${lines(6, (i) => `const b${i} = ${i};`)}\n`,
  'src/part/q.ts': `${lines(12, (i) => `const q${i} = ${i};`)}\n`,
  'src/pic.png': `PNG\0start\0${'x'.repeat(300)}`,
};
const tokens = (text: string): string[] => text.match(/\b[AB]\d+w\b|- \[x\] .+/g) ?? [];

/** What went wrong, and the story that led there. */
export async function randomSync(seed: number): Promise<{ bad: string[]; story: string[] }> {
  let s = seed >>> 0;
  const rnd = (): number => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <X>(l: readonly X[]): X => l[Math.floor(rnd() * l.length)]!;
  const story: string[] = [], bad: string[] = [], live = new Set<string>();
  let n = 0;

  const files = (repo: string, dir = ''): string[] => readdirSync(join(repo, dir), { withFileTypes: true }).flatMap((e) => {
    const p = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) return e.name === '.git' || p === `${D}/state/.brain-merge` || p === `${D}/tmp` ? [] : files(repo, p);
    return [p];
  });
  const text = (repo: string, p: string): string => readFileSync(join(repo, p), 'utf-8');
  const theirs = (repo: string): string[] => files(repo).filter((p) => /^(src\/|_dream_context\/(state\/[a-z-]+\.md|knowledge\/(sub|new|features)\/|knowledge\/data|whiteboards\/|lab\/boards\/|core\/CHANGELOG))/.test(p));

  const written = (p: string, was: string, w: string): string => {
    if (p.endsWith('.png')) return `PNG\0${w}\0${'x'.repeat(300)}`;
    if (p.endsWith('comments.json')) return `${JSON.stringify({ comments: [...(JSON.parse(was) as { comments: object[] }).comments, comment(w, `says ${w}`)] }, null, 2)}\n`;
    if (p.endsWith('CHANGELOG.json')) return `${JSON.stringify([{ date: '2026-12-21', type: 'fix', scope: 'y', description: `entry ${w}` }, ...(JSON.parse(was) as object[])], null, 2)}\n`;
    const same = rnd() < 0.4; // the line the other one changes too
    if (p.endsWith('.json')) return `${JSON.stringify({ ...(JSON.parse(was) as object), [same ? 'k3' : `k_${w}`]: w }, null, 2)}\n`;
    const l = was.split('\n');
    const title = p.endsWith('.md') ? l.findIndex((x) => /^(description|title):/.test(x)) : -1, how = rnd();
    if (title >= 0 && how < 0.15) { l[title] = `${l[title]!.split(':')[0]}: ${w}`; return l.join('\n'); }
    if (title >= 0 && how < 0.2) { l[title] = `- broken ${w}`; return l.join('\n'); } // a header no reader takes
    if (same) { const i = l.findIndex((x, n) => n > title && /price|(one|why|line) 3|q3/.test(x)); if (i >= 0) { l[i] = p.endsWith('.ts') ? `const price = '${w}';` : `- price ${w}`; return l.join('\n'); } }
    const from = p.endsWith('.md') ? l.indexOf('---', 1) + 3 : 0;
    const at = from + Math.floor(rnd() * Math.max(1, l.length - from));
    return [...l.slice(0, at), p.endsWith('.ts') ? `const ${w.toLowerCase()}x = '${w}';` : `- wrote ${w}`, ...l.slice(at)].join('\n');
  };
  const act = (who: 'A' | 'B', repo: string, meet: string[] = []): void => {
    const all = theirs(repo), i = Math.floor(rnd() * meet.length * 1.3);
    if (!all.length) return;
    const p = meet[i] && all.includes(meet[i]!) ? meet[i]! : pick(all), r = rnd(), was = text(repo, p);
    const dead = (list: readonly string[], now = ''): void => { for (const t of list) if (!tokens(now).includes(t)) live.delete(t); };
    const move = (to: string): void => { if (existsSync(join(repo, to))) return; mkdirSync(dirname(join(repo, to)), { recursive: true }); renameSync(join(repo, p), join(repo, to)); if (meet[i] === p) meet[i] = to; story.push(`${who} moves ${p} -> ${to}`); };
    if (r < 0.3 && was.includes('- [ ] ')) { // a tick has no word of its own
      const open = was.split('\n').filter((l) => l.startsWith('- [ ] ')), l = pick(open);
      write(repo, p, was.replace(l, l.replace('[ ]', '[x]'))); live.add(l.replace('[ ]', '[x]'));
      story.push(`${who} ticks "${l}" in ${p}`);
    } else if (r < 0.58) {
      const w = `${who}${++n}w`;
      let now: string;
      try { now = written(p, was, w); } catch { return; } // a joined text no parser reads: nobody edits it as such
      write(repo, p, now); dead(tokens(was), now); live.add(w);
      story.push(`${who} writes ${w} in ${p}`);
    } else if (r < 0.72) move(join(dirname(p), `${p.endsWith('comments.json') ? 'yeni.comments' : `yeni${who.toLowerCase()}`}.${p.split('.').pop()}`));
    else if (r < 0.84) move(p.startsWith('src/') ? `src/new${pick(['', who])}/${p.split('/').pop()}` : p.includes('/knowledge/') ? `${D}/knowledge/new/${p.split('/').pop()}` : join(dirname(p), `x-${p.split('/').pop()}`));
    else if (r < 0.9 && dirname(p) !== 'src' && p.startsWith('src/')) {
      const to = `src/dir${who}${++n}`;
      dirname(p).split('/').length === 2 && renameSync(join(repo, dirname(p)), join(repo, to)); story.push(`${who} moves the folder ${dirname(p)} -> ${to}`);
    } else { rmSync(join(repo, p)); dead(tokens(was)); story.push(`${who} deletes ${p}`); }
  };
  const say = async (who: string, repo: string): Promise<string> => {
    try { const r = await sync(repo); story.push(`  ${who} syncs: ${r.action} ${(r.note ?? '').slice(0, 160)}`); return r.action; } catch (e) { story.push(`  ${who} syncs: THREW ${(e as Error).message.slice(0, 300)}`); return 'THREW'; }
  };
  const lost = (m: Macs, when: string): void => {
    const at = [m.a, m.b].flatMap((r) => [...files(r).map((p) => text(r, p)), ...keptTexts(r)]).join('\n')
      + git(m.bare, 'ls-tree', '-r', '--name-only', '-z', 'main').split('\0').filter((p) => /^(src|_dream_context)\//.test(p)).map((p) => git(m.bare, 'show', `main:${p}`)).join('\n');
    // Nobody edits these two lines: they go only with their file.
    for (const p of [m.a, m.b].flatMap((r) => theirs(r).filter((f) => /state\//.test(f)).map((f) => text(r, f)))) if (p.includes('first log') !== p.includes('second log')) bad.push(`a log is gone (${when})`);
    for (const t of live) if (!at.includes(t)) { bad.push(`${t} is nowhere (${when})`); live.delete(t); }
  };

  // Few files, so the two meet in the same ones.
  const m = await twoMacs(Object.fromEntries(Object.entries(START).map((e) => [rnd(), e] as const).sort((a, b) => a[0] - b[0]).slice(0, 4).map(([, e]) => e)));
  for (let round = 0; round < 2; round++) {
    const both = theirs(m.a).filter((p) => theirs(m.b).includes(p)), meet = [pick(both), pick(both)].filter(Boolean);
    for (const [who, repo] of [['A', m.a], ['B', m.b]] as const) { const mine = [...meet]; for (let k = 2 + Math.floor(rnd() * 3); k > 0; k--) act(who, repo, mine); }
    await say('A', m.a);
    if (round === 0 && rnd() < 0.3) { story.push(`  an old merge of B's stays open: ${openOldMerge(m.b, { hours: 72 }).join(', ')}`); act('B', m.b); }
    if (rnd() < 0.5) {
      const count = join(temp('dc-count-'), 'n'), nth = 5 + Math.floor(rnd() * 90);
      const fake = fakeGit(`echo x >> "${count}"; if [ $(wc -l < "${count}") -eq ${nth} ]; then ${rnd() < 0.5 ? '/usr/bin/git "$@" > /dev/null 2>&1; ' : ''}kill -9 $PPID; exit 9; fi`);
      story.push(`  B's sync is killed at git call ${nth}: ${cli(m.b, ['brain', 'sync'], fake.env).signal ?? 'it ended before'}`);
      lost(m, `after the kill of round ${round}`);
    }
    await say('B', m.b); lost(m, `round ${round}`);
    if (rnd() < 0.6) { story.push(`  B sleeps: ${(await prepareHeld(ctx(m.b), { now: new Date(Date.now() + 3 * 3600_000) })).drafts.map((d) => d.path).join(', ') || 'nothing asked'}`); await say('B', m.b); lost(m, `sleep of round ${round}`); }
  }
  await say('A', m.a);
  for (const [who, repo] of [['A', m.a], ['B', m.b]] as const) {
    const last = [await say(who, repo), await say(who, repo)][1]!;
    if (!['pushed', 'noop', 'pulled'].includes(last)) bad.push(`${who} still ends with ${last}`);
    const q = quiet(repo);
    if (q.mergeHead || q.unmerged || q.lock || q.journal || q.side.length) bad.push(`${who} is left with ${JSON.stringify(q)}`);
  }
  lost(m, 'the end');
  return { bad, story };
}
