import { planSection, waveMapSection } from './plan-ledger.js';

/**
 * Wave-map lint: the one mechanical check a plan review keeps finding by hand. A plan's
 * `## Wave map` names, per wave, the lanes and their files. Two mistakes are visible without
 * reading the code: a file claimed by two lanes of one wave (two builders edit it at once), and
 * a file the Contracts or Criteria name that no lane owns. Advisory: it prints, it never refuses
 * (a wrong guess about prose must not lock a plan; the lenses decide).
 */

const MAX_LINES = 8;
const FILE_RE = /^[\w@.\-/]+\.[a-z][a-z0-9]{0,5}$/i;
const LANE_RE = /\*\*\s*(L\d+)\b[^*]*\*\*/g;

function backticked(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1].replace(/^\.\//, '').replace(/[,;:)]+$/, '');
    if (FILE_RE.test(t) && !/^\d+(\.\d+)+$/.test(t)) out.push(t);
  }
  return out;
}

/** Two spellings of one file: equal, or one is a path suffix of the other (`src/lib.rs` vs `desktop/src-tauri/src/lib.rs`). */
function same(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/** A wave's lanes and their files; `loose` = files the wave names outside any lane mark (owned, never a clash). */
interface Wave { name: string; lanes: Map<string, string[]>; loose: string[] }

const waveLabel = (row: string): RegExpExecArray | null =>
  /^\|?\s*[*_]*\s*(W\d+)\b/i.exec(row) ?? /^[-*#\s]*[*_]*\s*(W\d+)\b/i.exec(row);

/**
 * A wave is its label line AND every line under it up to the next wave label: a map written
 * as `**W1 …**` with `- Files:` bullets beneath names its files on those lines, not on the label.
 */
function parseWaves(map: string): Wave[] {
  const blocks: Array<{ name: string; text: string }> = [];
  for (const raw of map.split('\n')) {
    const row = raw.trim();
    const label = waveLabel(row);
    if (label) blocks.push({ name: label[1].toUpperCase(), text: row });
    else if (blocks.length > 0 && row) blocks[blocks.length - 1].text += `\n${row}`;
  }
  return blocks.map(({ name, text }) => {
    const lanes = new Map<string, string[]>();
    const marks = [...text.matchAll(LANE_RE)];
    if (marks.length === 0) return { name, lanes: new Map([['L1', backticked(text)]]), loose: [] };
    const loose = backticked(text.slice(0, marks[0].index!));
    marks.forEach((m, i) => {
      const end = i + 1 < marks.length ? marks[i + 1].index! : text.length;
      const files = backticked(text.slice(m.index! + m[0].length, end));
      lanes.set(m[1].toUpperCase(), [...(lanes.get(m[1].toUpperCase()) ?? []), ...files]);
    });
    return { name, lanes, loose };
  });
}

/**
 * A whole-screen or regression gate tied to every wave: pixel or visual equality, an e2e suite,
 * a screenshot set, a cross-branch merge check or a reviewer "after each wave". Measured on
 * Tilki's calendar redesign (2026-12-06): briefs and plan asked for unit + e2e + a 0-pixel gate
 * + 390 px shots + a reviewer at the end of every wave; 52% of its 14.5 active hours went to
 * proving, and the W8 plan split into 9 sub-waves that each ran the 25-state gate. A wave closes
 * on its type-check and its own tests; these run once, at the end of the build.
 */
const PER_WAVE_RE = /\b(every|each|per)\s+(wave|sub-wave|part|dalga)\b|\bafter each\b|\bher (dalga|alt dalga|parça)|dalga (sonu|başına|sonunda)|\bwave[- ]end\b/i;
const GATE_RE = /\b(pixel|piksel|e2e|playwright|visual|görsel|screenshots?|görüntü|merge-tree|reviewer|eşitlik|equality|compare|karşılaştırma)/i;

export function lintPerWaveGates(planText: string): string[] {
  const out: string[] = [];
  for (const raw of planText.split('\n')) {
    const line = raw.trim();
    if (!PER_WAVE_RE.test(line) || !GATE_RE.test(line)) continue;
    if (/\b(never|not|no|once|bir kez|yalnız sonda|at the end)\b/i.test(line)) continue;
    out.push(`Per-wave gate: "${line.slice(0, 140)}${line.length > 140 ? '…' : ''}": a wave closes on its type-check and its own tests; pixel/e2e/screenshot/merge checks and the reviewer run ONCE, at the end of the build.`);
    if (out.length >= 3) break;
  }
  return out;
}

/** Lint lines for a plan.md; an empty array means nothing to say (including "no wave map to read"). */
export function lintWaveMap(planText: string): string[] {
  const gates = lintPerWaveGates(planText);
  const map = waveMapSection(planText);
  if (!map) return gates;
  const waves = parseWaves(map);
  if (waves.length === 0) return gates;
  const out: string[] = [...gates];

  for (const w of waves) {
    const entries = [...w.lanes.entries()];
    const seen = new Set<string>();
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        for (const a of entries[i][1]) {
          const hit = entries[j][1].find((b) => same(a, b));
          if (hit && !seen.has(a)) {
            seen.add(a);
            out.push(`${w.name}: \`${a}\` is in lane ${entries[i][0]} and lane ${entries[j][0]}: one lane per file (merge the lanes or move the file).`);
          }
        }
      }
    }
  }

  const owned = waves.flatMap((w) => [...[...w.lanes.values()].flat(), ...w.loose]);
  const named = new Set<string>();
  for (const title of ['Contracts', 'Acceptance criteria', 'Criteria']) {
    const sect = planSection(planText, title);
    if (sect) for (const f of backticked(sect)) if (f.includes('/') && !/^(tmp|assets|docs|dist|build|config)\//.test(f)) named.add(f);
  }
  for (const f of named) {
    if (!owned.some((o) => same(f, o))) out.push(`\`${f}\` is named in Contracts or criteria but no lane of the wave map owns it.`);
  }

  if (out.length > MAX_LINES) return [...out.slice(0, MAX_LINES), `(+${out.length - MAX_LINES} more)`];
  return out;
}
