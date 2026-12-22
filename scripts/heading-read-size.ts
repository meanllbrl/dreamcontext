/**
 * Memory chars per turn, old (whole-file reads) vs new (heading reads), plan baslik-okuma.
 *
 * Usage: npx tsx scripts/heading-read-size.ts <vault-root> <messages.txt> [topK=3]
 * Run with HOME set to a scratch folder and the vault an isolated copy: the recall caches go there.
 *
 * Per message: the same keyword recall both versions share (`memory recall --json`, BM25, no paid call), then
 *  - old = the recall block + every top-K hit file read whole (the old hook said "read it"; Read stops near
 *    100k chars, so a file counts at most that);
 *  - new = the recall block + a long file's heading list + only the section that holds the hit's passage
 *    (with its sub-headings); a short file still whole.
 * Reached: the hit's passage is inside what new loaded; loss = a query word (5+ letters) the old reads held
 * that the new reads do not.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSectionMap, isLongFile, renderHeadingList, sectionWithChildren, foldHeading } from '../src/lib/section-map.js';

const [root, msgsFile, kRaw] = process.argv.slice(2);
if (!root || !msgsFile) { console.error('usage: heading-read-size.ts <vault-root> <messages.txt> [topK]'); process.exit(2); }
const K = Number(kRaw ?? 3);
const READ_CAP = 100_000;
const cli = process.env.DC_CLI ?? 'dreamcontext';
const msgs = readFileSync(msgsFile, 'utf-8').split('\n').map((l) => l.trim()).filter(Boolean);

interface Hit { path: string; snippet?: string; title: string }
const words = (s: string): string[] => [...new Set(foldHeading(s).split(/[^a-z0-9ğüşöç]+/).filter((w) => w.length >= 5))];

let oldSum = 0; let newSum = 0; let reachedAll = 0; let hitsAll = 0; const losses: string[] = [];
for (const m of msgs) {
  let hits: Hit[] = [];
  try {
    const out = execFileSync(cli, ['memory', 'recall', m, '--json', '--top', String(K), '--types', 'knowledge,feature,task'], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
    hits = (JSON.parse(out) as { hits: Hit[] }).hits.slice(0, K);
  } catch { /* none */ }
  let oldC = 0; let newC = 0; let reached = 0;
  let oldText = ''; let newText = '';
  for (const h of hits) {
    const abs = join(root, '_dream_context', h.path);
    let text = '';
    try { text = readFileSync(abs, 'utf-8'); } catch { continue; }
    const line = `  [x] ${h.path}  (${Math.round(text.length / 1000)}k chars)\n    ${(h.snippet ?? '').slice(0, 200)}\n`;
    oldC += line.length + Math.min(text.length, READ_CAP);
    oldText += text.slice(0, READ_CAP);
    if (!h.path.endsWith('.md') || !isLongFile(text.length)) {
      newC += line.length + Math.min(text.length, READ_CAP); newText += text.slice(0, READ_CAP); reached += 1; continue;
    }
    const map = buildSectionMap(text);
    const list = renderHeadingList(map, { file: h.path }).join('\n');
    // The section holding the passage: the first line of the snippet located in the file.
    const probe = (h.snippet ?? '').split('\n').map((l) => l.replace(/^[>\s…]+|…$/g, '').trim()).find((l) => l.length >= 20) ?? '';
    const at = probe ? text.indexOf(probe.slice(0, 60)) : -1;
    const lineNo = at < 0 ? -1 : text.slice(0, at).split('\n').length;
    let idx = -1;
    for (let i = 0; i < map.sections.length; i++) if (map.sections[i]!.start <= lineNo) idx = i;
    // The agent picks the heading the list marks "← matched" (the passage's own heading), with its sub-headings.
    const span = idx >= 0 ? sectionWithChildren(map, idx) : { start: 1, end: Math.min(map.lines, map.introEnd || 60) };
    const loaded = text.split('\n').slice(span.start - 1, span.end).join('\n').slice(0, READ_CAP);
    newC += line.length + list.length + loaded.length;
    newText += `${list}\n${loaded}`;
    if (at >= 0 && lineNo >= span.start && lineNo <= span.end) reached += 1;
  }
  const lost = words(m).filter((w) => foldHeading(oldText).includes(w) && !foldHeading(newText).includes(w));
  if (lost.length > 0) losses.push(`${m.slice(0, 60)} -> ${lost.join(', ')}`);
  oldSum += oldC; newSum += newC; reachedAll += reached; hitsAll += hits.length;
  console.log(`${String(oldC).padStart(8)} -> ${String(newC).padStart(7)}  reached ${reached}/${hits.length}  ${m.slice(0, 70)}`);
}
const n = msgs.length || 1;
console.log(`\navg per turn: ${Math.round(oldSum / n)} -> ${Math.round(newSum / n)} chars (${Math.round(100 - (100 * newSum) / Math.max(1, oldSum))}% less); passage reached ${reachedAll}/${hitsAll}`);
console.log(losses.length ? `query words the old reads held, the new did not:\n  ${losses.join('\n  ')}` : 'no query word lost');
