// Value-change chains mined from a brain's git history (read-only: git log -p). A "change" is a removed line and
// an added line in one hunk that state the same thing with a different value (same lead label / first words,
// similar but not equal). Changes of one (file, key) form a chain; plus the rules stores' replace/supersede
// events. Output: cache/history-<brain>.json, the raw material negative.json and lineage.json are written from.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { BENCH, BRAINS, readJson, writeJson, brainKeys, STORE } from '../lib/core.mts';

export interface Change { file: string; key: string; old: string; new: string; commit: string; at: string; subject: string; context: string[] }
export interface Chain { id: string; brain: string; file: string; key: string; changes: Change[] }

const norm = (s: string) => s.toLowerCase().replace(/[*_`#>\-\[\]()"'“”]/g, ' ').replace(/\s+/g, ' ').trim();
function keyOf(line: string): string | null {
  const t = line.trim();
  const label = /^[-*]?\s*\*\*([^*]{3,60})\*\*\s*[:—-]/.exec(t) ?? /^[-*]?\s*([^:]{3,50}):\s+\S/.exec(t) ?? /^\|\s*([^|]{3,50})\|/.exec(t);
  if (label) return norm(label[1]);
  const w = norm(t).split(' ').filter((x) => x.length > 1);
  return w.length >= 6 ? w.slice(0, 4).join(' ') : null;
}
function sim(a: string, b: string): number {
  const A = new Set(norm(a).split(' ')); const B = new Set(norm(b).split(' '));
  let i = 0; for (const x of A) if (B.has(x)) i++;
  return i / Math.max(1, Math.min(A.size, B.size));
}
const boring = (s: string) => s.trim().length < 25 || /^(updated|last_updated|date|version|---|```)/i.test(s.trim()) || /^\s*[|:\- ]+$/.test(s);

export function mineChains(brain: string, sinceDays = 120): Chain[] {
  const proj = BRAINS[brain].project;
  const log = spawnSync('git', ['-C', proj, 'log', `--since=${sinceDays} days ago`, '--format=@@@%H|%aI|%s', '-p', '--unified=1', '--no-renames', '--',
    '_dream_context/core/*.md', '_dream_context/knowledge', '_dream_context/core/RELEASES.json', '_dream_context/core/objectives'],
  { encoding: 'utf8', maxBuffer: 1 << 30 }).stdout;
  const changes: Change[] = [];
  let commit = ''; let at = ''; let subject = ''; let file = '';
  let removed: string[] = []; let added: string[] = []; let ctx: string[] = [];
  const flushHunk = () => {
    if (removed.length && added.length && removed.length <= 12 && added.length <= 12) {
      const used = new Set<number>();
      for (const r of removed) {
        if (boring(r)) continue;
        const kr = keyOf(r); if (!kr) continue;
        let best = -1; let bs = 0;
        added.forEach((a, i) => { if (used.has(i) || boring(a)) return; const ka = keyOf(a); if (ka !== kr) return; const s = sim(r, a); if (s > bs) { bs = s; best = i; } });
        if (best >= 0 && bs >= 0.35 && norm(removed[removed.indexOf(r)]) !== norm(added[best])) {
          used.add(best);
          changes.push({ file, key: kr, old: r.trim().slice(0, 400), new: added[best].trim().slice(0, 400), commit, at, subject, context: ctx.slice(0, 3) });
        }
      }
    }
    removed = []; added = []; ctx = [];
  };
  for (const line of log.split('\n')) {
    if (line.startsWith('@@@')) { flushHunk(); [commit, at, subject] = line.slice(3).split('|'); continue; }
    if (line.startsWith('diff --git')) { flushHunk(); continue; }
    if (line.startsWith('+++ b/')) { file = line.slice(6).replace(/^_dream_context\//, ''); continue; }
    if (line.startsWith('--- ') || line.startsWith('+++ ')) continue;
    if (line.startsWith('@@')) { flushHunk(); continue; }
    if (line.startsWith('-')) removed.push(line.slice(1));
    else if (line.startsWith('+')) added.push(line.slice(1));
    else if (line.startsWith(' ')) ctx.push(line.slice(1).trim());
  }
  flushHunk();
  // Chains: one (file, key), oldest change first; a later change must continue from the earlier new value.
  const by = new Map<string, Change[]>();
  for (const c of changes) { const k = `${c.file}\u0000${c.key}`; if (!by.has(k)) by.set(k, []); by.get(k)!.push(c); }
  const chains: Chain[] = [];
  for (const [k, cs] of by) {
    cs.sort((a, b) => a.at.localeCompare(b.at));
    // Drop pure re-wordings that came back (old == a later new): keep distinct values.
    const distinct = cs.filter((c, i) => i === 0 || norm(c.new) !== norm(cs[i - 1].new));
    const [f, key] = k.split('\u0000');
    chains.push({ id: `${brain}-h${chains.length + 1}`, brain, file: f, key, changes: distinct });
  }
  return chains.sort((a, b) => b.changes.length - a.changes.length);
}

/** The rules stores: a rule that was replaced or superseded, with the rule that replaced it. */
export function ruleChains(brain: string): Array<{ id: string; brain: string; from: any; to: any; op: string; at: string; why: string }> {
  const out: any[] = [];
  const stores = [join(BRAINS[brain].project, '_dream_context', 'core', 'RULES.json')];
  for (const p of stores) {
    const d = readJson<any>(p, { rules: [] });
    const rules = d.rules ?? [];
    const byId = new Map(rules.map((r: any) => [r.id, r]));
    const view = (r: any) => { const ev = [...(r.events ?? [])].reverse().find((e: any) => e.text || e.headline); return { id: r.id, headline: ev?.headline ?? '', text: ev?.text ?? '' }; };
    for (const r of rules) for (const e of r.events ?? []) {
      if (e.op !== 'replace' && e.op !== 'supersede') continue;
      const other = e.ref ? byId.get(e.ref) : null;
      out.push({ id: `${brain}-r${out.length + 1}`, brain, op: e.op, at: e.at, from: other ? view(other) : (e.prev ?? null), to: view(r), why: e.why ?? e.reason ?? '', raw: { ...e, quotes: undefined } });
    }
  }
  return out;
}

export async function mineHistory(): Promise<void> {
  for (const brain of brainKeys()) {
    const chains = mineChains(brain);
    const rules = ruleChains(brain);
    const multi = chains.filter((c) => c.changes.length >= 2);
    writeJson(join(STORE, 'cache', `history-${brain}.json`), { brain, minedAt: new Date().toISOString(), chains: chains.filter((c) => c.changes.length >= 1).slice(0, 600), rules });
    console.log(`history ${brain}: ${chains.length} chains, ${multi.length} with >=2 changes, ${rules.length} rule replace/supersede events`);
  }
}
