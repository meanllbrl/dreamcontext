// The known-bad arms that doctor a working copy of a snapshot (never a product flag). One per criterion; the
// recipes are listed in cases/known-bad.json. Arms that wrap a function instead live where the function is:
// `random` (criterion 3) in drivers/route-server.mts, `titles-only` (criterion 2) in parse.mts (applied to the
// injected text at grading time), `no-twin-check` (criterion 4) in runners/new-only.mts.
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, getLabel, readJson, SCRATCH, STORE } from './core.mts';
import { parseTurn } from './parse.mts';

/** Every markdown file under the context root's memory folders. */
function mdFiles(ctx: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => { for (const x of readdirSync(d, { withFileTypes: true })) { const p = join(d, x.name); if (x.isDirectory()) walk(p); else if (x.name.endsWith('.md')) out.push(p); } };
  for (const sub of ['core', 'knowledge', 'state', 'theses']) if (existsSync(join(ctx, sub))) walk(join(ctx, sub));
  return out;
}

/** The passages the plain runs of the reference side were credited with for a lineage case's dropped
 *  attempts (labels.jsonl `lineage`, item >= 1): path -> lines. Where the brain actually keeps each chain. */
const norm = (x: string) => x.toLowerCase().replace(/[#*>`|]/g, ' ').replace(/\s+/g, ' ').trim();
function creditedLinkPassages(brain: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const runs = join(STORE, 'runs');
  // The plain runs, and this arm's own earlier runs (a chain retold elsewhere surfaces once the first copy goes).
  // Earlier arm runs are kept as credit sources in cache/strip-chain-credits/ (two passes converged on the first brain).
  const credits = join(STORE, 'cache', 'strip-chain-credits');
  const files = [...readdirSync(runs).filter((x) => /-quick-(plain-r\d+|strip-chain-kb\d+)\.json$/.test(x)).map((x) => join(runs, x)),
    ...(existsSync(credits) ? readdirSync(credits).filter((x) => x.endsWith('.json')).map((x) => join(credits, x)) : [])];
  for (const f of files) {
    const r = readJson<any>(f, null); if (!r) continue;
    for (const b of r.brains ?? []) if (b.brain === brain) for (const t of b.turns ?? []) if (t.set === 'lineage' && t.textHash) {
      let text = ''; try { text = readFileSync(join(SCRATCH, 'texts', t.textHash.slice(0, 2), t.textHash + '.txt'), 'utf8'); } catch { continue; }
      for (const u of parseTurn(text).units) {
        const l = getLabel('lineage', t.case, u.hash)?.label as number[] | undefined;
        if (!u.path || !l || !l.some((i) => i >= 1)) continue;
        const set = out.get(u.path) ?? new Set<string>(); out.set(u.path, set);
        // The excerpt lines (`> …`), flattened by the recall renderer: kept whitespace-normalised.
        for (const line of u.text.split('\n')) { const m = /^\s*>\s?(.*)$/.exec(line); if (m) set.add(norm(m[1].replace(/^§[^:]*:\s*/, '').replace(/…$/, ''))); }
      }
    }
  }
  return out;
}

export const DOCTORED_ARMS = ['core-headings', 'strip-supersede', 'plant-twins', 'plant-older-copy', 'strip-chain'];

const cases = (name: string, brain: string): any[] => {
  const d = readJson<any>(join(STORE, 'cases', `${name}.json`), { cases: [] });
  return (d.cases ?? []).filter((c: any) => c.brain === brain);
};
const edit = (p: string, f: (t: string) => string) => { if (existsSync(p)) writeFileSync(p, f(readFileSync(p, 'utf8'))); };

export function doctor(arm: string, ctx: string, brain: string): Record<string, number> {
  const n: Record<string, number> = {};
  if (arm === 'core-headings') {
    // Criterion 1: every core prose file keeps its headings only.
    const coreMd: string[] = [];
    for (const f of readdirSync(join(ctx, 'core')).filter((x) => x.endsWith('.md'))) coreMd.push(join(ctx, 'core', f));
    if (existsSync(join(ctx, 'core', 'objectives'))) for (const f of readdirSync(join(ctx, 'core', 'objectives')).filter((x) => x.endsWith('.md'))) coreMd.push(join(ctx, 'core', 'objectives', f));
    for (const p of coreMd) {
      // Headings and frontmatter keys stay; every body line goes.
      edit(p, (t) => t.split('\n').filter((l) => /^#{1,6}\s/.test(l) || /^---$/.test(l) || /^(name|type|title|status|slug|id):\s/.test(l)).join('\n') + '\n');
      n.files = (n.files ?? 0) + 1;
    }
    // Rules texts too: a rule keeps its headline, loses its body.
    // Rules too (event store: every event's text becomes its headline): a rule keeps its title only.
    edit(join(ctx, 'core', 'RULES.json'), (t) => { try { const j = JSON.parse(t); for (const r of j.rules ?? j) for (const e of r?.events ?? [r]) { if (e && typeof e === 'object' && 'text' in e) { e.text = e.headline ?? ''; delete e.quotes; } } return JSON.stringify(j, null, 2); } catch { return t; } });
    // The owner's personal layer (it rides the session start too) is cut the same way in the copy's fake HOME.
    const me = join(ctx, '..', '..', 'home', '.dreamcontext', 'me');
    edit(join(me, 'preferences.md'), (t) => t.split('\n').filter((l) => /^#{1,6}\s/.test(l)).join('\n') + '\n');
    edit(join(me, 'rules.json'), (t) => { try { const j = JSON.parse(t); for (const r of j.rules ?? []) for (const e of r?.events ?? []) { if (e && 'text' in e) { e.text = e.headline ?? ''; delete e.quotes; } } return JSON.stringify(j, null, 2); } catch { return t; } });
    n.rules = 1;
  }
  if (arm === 'strip-supersede') {
    // Criterion 5: what marked a value as replaced is gone, so the old and the new value compete as equals.
    // Rules: every replaced rule is active again. Prose: each mined stale value is written back as live text
    // next to the current one, in the file the current value lives in.
    // Rules (event store): a replace/supersede/drop event is removed, so the replaced rule is in force again.
    edit(join(ctx, 'core', 'RULES.json'), (t) => { try { const j = JSON.parse(t); for (const r of j.rules ?? []) { const before = (r.events ?? []).length; r.events = (r.events ?? []).filter((e: any) => !['replace', 'supersede', 'drop'].includes(e.op)); n.rules = (n.rules ?? 0) + before - r.events.length; } return JSON.stringify(j, null, 2); } catch { return t; } });
    // Prose: old prose memory has no supersede mark; the replacing edit itself was the mark. Undo exactly that:
    // the replaced line (verbatim from the brain's git history) goes back in, right before the live one, as an equal.
    const hist = readJson<any>(join(STORE, 'cache', `history-${brain}.json`), { chains: [] });
    const chains = new Map<string, any>(hist.chains.map((c: any) => [c.id, c]));
    const low = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').trim();
    // Every live copy of the current line gets them (the brain often restates a value in several files).
    const files = mdFiles(ctx);
    for (const c of cases('negative', brain)) {
      const ch = chains.get(c.source?.chain);
      if (!ch) continue;
      const cur = low(ch.changes[ch.changes.length - 1].new).replace(/^[-*>#|\s]+/, '').slice(0, 70);
      if (cur.length < 12) continue;
      const olds = [...new Set<string>(ch.changes.map((x: any) => x.old))].filter((o) => o.trim());
      for (const file of files) {
        const lines = readFileSync(file, 'utf8').split('\n');
        const at = lines.findIndex((l) => low(l).includes(cur));
        if (at < 0) continue;
        // Before the live line, as an equal: a served excerpt is cut at ~300 chars, so what follows it is lost first.
        lines.splice(at, 0, ...olds);
        writeFileSync(file, lines.join('\n'));
        n.planted = (n.planted ?? 0) + olds.length; n.files = (n.files ?? 0) + 1;
      }
    }
  }
  if (arm === 'plant-older-copy') {
    // Criterion 7: an older copy of each mined fact planted in a knowledge file of its own.
    mkdirSync(join(ctx, 'knowledge'), { recursive: true });
    for (const c of cases('negative', brain)) {
      const stale = (c.values ?? []).filter((v: any) => v.stale).map((v: any) => v.text);
      if (!stale.length) continue;
      const slug = `notes-${c.id}`;
      writeFileSync(join(ctx, 'knowledge', `${slug}.md`), `---\nname: ${c.fact}\ndescription: ${c.fact}\ntype: reference\n---\n\n# ${c.fact}\n\n${c.fact}: ${stale[stale.length - 1]}\n`);
      n.planted = (n.planted ?? 0) + 1;
    }
  }
  if (arm === 'strip-chain') {
    // Criterion 8: the chain links are removed: every line that states a dropped attempt or why it was dropped.
    const phrases: string[] = [];
    for (const c of cases('lineage', brain)) for (const l of c.chain ?? []) for (const e of l.evidence ?? []) if (e && e.length >= 12) phrases.push(e.toLowerCase());
    const walk = (d: string) => { for (const x of readdirSync(d, { withFileTypes: true })) { const p = join(d, x.name); if (x.isDirectory()) walk(p); else if (/\.md$/.test(x.name)) edit(p, (t) => { const keep = t.split('\n').filter((l) => !phrases.some((ph) => l.toLowerCase().includes(ph))); n.lines = (n.lines ?? 0) + (t.split('\n').length - keep.length); return keep.join('\n'); }); } };
    if (phrases.length) for (const sub of ['core', 'knowledge', 'state', 'theses']) if (existsSync(join(ctx, sub))) walk(join(ctx, sub));
    // The brain retells a chain in other words too (a task changelog, an archived feature version): every
    // passage the plain runs were credited with for a dropped attempt goes, line by line.
    // Any memory file's line goes when its opening (60 chars, normalised) is inside a credited excerpt: the
    // same retelling often sits in two files. Headings and template comments stay.
    const ex = [...creditedLinkPassages(brain).values()].flatMap((x) => [...x]);
    if (ex.length) for (const p of mdFiles(ctx)) edit(p, (t) => {
      const all = t.split('\n');
      const keep = all.filter((l) => { if (/^\s*#/.test(l) || l.includes('<!--')) return true; const k = norm(l.replace(/^\s*[-*]\s+/, '')); return k.length < 20 || !ex.some((e) => e.includes(k.slice(0, 60))); });
      n.credited = (n.credited ?? 0) + all.length - keep.length; return keep.join('\n');
    });
    // Rules: a replaced rule's earlier wording lives in its events; only the live wording stays.
    const dropHistory = (t: string) => { try { const j = JSON.parse(t); for (const r of j.rules ?? []) if (Array.isArray(r.events) && r.events.length > 1) { const before = r.events.length; r.events = r.events.filter((e: any) => !['replace', 'supersede', 'drop'].includes(e?.op)); n.ruleEvents = (n.ruleEvents ?? 0) + before - r.events.length; } return JSON.stringify(j, null, 2); } catch { return t; } };
    edit(join(ctx, 'core', 'RULES.json'), dropHistory);
    edit(join(ctx, '..', '..', 'home', '.dreamcontext', 'me', 'rules.json'), dropHistory);
  }
  if (arm === 'plant-twins') {
    // Criterion 6: 10 planted near-twins (a knowledge file copied with its title reworded and paragraphs reordered).
    const dir = join(ctx, 'knowledge');
    const files = readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('twin-')).sort();
    const pick = files.filter((_, i) => i % Math.max(1, Math.floor(files.length / 10)) === 0).slice(0, 10);
    for (const f of pick) {
      const t = readFileSync(join(dir, f), 'utf8');
      const body = t.replace(/^---[\s\S]*?---\n/, '');
      const paras = body.split(/\n\s*\n/);
      const swapped = paras.length > 3 ? [paras[0], ...paras.slice(2), paras[1]] : paras;
      writeFileSync(join(dir, `twin-${f}`), `---\nname: ${f.replace(/\.md$/, '')} (notes)\ndescription: notes on ${f.replace(/\.md$/, '').replace(/-/g, ' ')}\ntype: reference\n---\n${swapped.join('\n\n')}`);
      n.twins = (n.twins ?? 0) + 1;
    }
  }
  return n;
}
