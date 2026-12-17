// What a hook printed, cut into units the grader labels. Block shapes from the earlier measurement's parse.mts
// (tmp/olcum/kural-yeri/parse.mts), widened: every recall entry keeps its own injected text (path line, why,
// passage), so a label is about exactly the text the agent saw, never the whole file.
import { sha } from './core.mts';

const RULE_LINE = /^- .*?\[([a-z0-9]{10})(?:, [^\]]*)?\](?::.*)?$/;
const MORE_LINE = /^- … (\d+) more\b/;
const RECALL_HEADER = /^— Memory recall \((.+), top (\d+)\) —$/;
const ENTRY = /^ {2}\[([\w-]+)(?: · must)?\] (\S+)(?: — (.*?))?(?: {2}\([^)]*\))?$/;
const MUST = /^ {2}\[[\w-]+ · must\] /;

export interface Unit { kind: 'recall' | 'rules' | 'rest'; path: string | null; text: string; hash: string; must?: boolean }
export interface ParsedTurn { ruleIds: string[]; foldedRules: number; files: string[]; mustFiles: string[]; recallLabel: string | null; units: Unit[]; chars: number; tokens: number; recallChars: number; rulesChars: number }

export function parseTurn(text: string): ParsedTurn {
  const lines = text.split('\n');
  const ruleIds: string[] = []; const files: string[] = []; const mustFiles: string[] = [];
  const units: Unit[] = []; const ruleLines: string[] = []; const rest: string[] = [];
  let folded = 0; let label: string | null = null; let inRecall = false; let cur: { path: string; lines: string[]; must: boolean } | null = null;
  let recallChars = 0; let rulesChars = 0;
  const flush = () => { if (cur) { const t = cur.lines.join('\n'); units.push({ kind: 'recall', path: cur.path, text: t, hash: sha(cur.path + '\n' + t), must: cur.must }); cur = null; } };
  for (const l of lines) {
    const rh = RECALL_HEADER.exec(l);
    if (rh) { flush(); label = rh[1]; inRecall = true; recallChars += l.length + 1; continue; }
    if (inRecall) {
      if (l.trim() === '' || /^(— |⛔)/.test(l)) { flush(); inRecall = false; }
      else {
        recallChars += l.length + 1;
        const e = ENTRY.exec(l);
        if (e) { flush(); files.push(e[2]); const must = MUST.test(l); if (must) mustFiles.push(e[2]); cur = { path: e[2], lines: [l], must }; }
        else if (cur) cur.lines.push(l);
        continue;
      }
    }
    const rm = RULE_LINE.exec(l);
    if (rm) { if (!ruleIds.includes(rm[1])) ruleIds.push(rm[1]); ruleLines.push(l); rulesChars += l.length + 1; continue; }
    const mm = MORE_LINE.exec(l);
    if (mm) { folded += Number(mm[1]); ruleLines.push(l); rulesChars += l.length + 1; continue; }
    rest.push(l);
  }
  flush();
  if (ruleLines.length) { const t = ruleLines.join('\n'); units.push({ kind: 'rules', path: null, text: t, hash: sha('rules\n' + t) }); }
  const restText = rest.join('\n').trim();
  if (restText) units.push({ kind: 'rest', path: null, text: restText, hash: sha('rest\n' + restText) });
  return { ruleIds, foldedRules: folded, files, mustFiles, recallLabel: label, units, chars: text.length, tokens: Math.round(text.length / 4), recallChars, rulesChars };
}

/** Titles-only injection (known-bad arm of criterion 2): every recall entry keeps its path line only. */
export function titlesOnly(text: string): string {
  const out: string[] = []; let inRecall = false;
  for (const l of text.split('\n')) {
    if (RECALL_HEADER.test(l)) { inRecall = true; out.push(l); continue; }
    if (inRecall) {
      if (l.trim() === '' || /^(— |⛔)/.test(l)) { inRecall = false; out.push(l); continue; }
      if (ENTRY.test(l)) out.push(l);
      continue;
    }
    // A rule line keeps its headline and id, not its text.
    const rm = RULE_LINE.exec(l);
    out.push(rm ? l.replace(/(\[[a-z0-9]{10}(?:, [^\]]*)?\]):.*$/, '$1') : l);
  }
  return out.join('\n');
}
