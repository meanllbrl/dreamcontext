#!/usr/bin/env node
/**
 * One-time rewrite of the owner's raw words already stored (owner 2026-12-17, rule v3s7civbqy: his
 * words are never stored verbatim; the store keeps a short distilled "what he asked" and the pointer).
 *
 *   node scripts/distill-owner-quotes.mjs apply <map.json> <texts.json> <file>...   backup, then rewrite
 *   node scripts/distill-owner-quotes.mjs undo <backup-dir>                          put every file back
 *
 * <texts.json> is the list [{id, text}] the map's ids name; <map.json> maps id -> distilled text.
 * <file> is a rules store (`rules.json`, `core/RULES.json`), an `agent-scorecards.json` or an
 * `agent-amendments.json` (its `quote`, and the copy glued onto `why`). A rules
 * store's rendered view (`RULES.md` beside `core/RULES.json`, `rules.md` beside a `rules.json`) is
 * backed up with it and re-rendered by the next `dreamcontext learn` write; the rule text, its
 * headline and every other field stay untouched: only the stored quotes (and his own rating notes)
 * change. The pointers (`turn`, `quoteTurn`) stay as they were.
 */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const MAX = 200;
const [cmd, ...args] = process.argv.slice(2);

function viewOf(file) {
  if (file.endsWith('/core/RULES.json')) return join(dirname(file), 'RULES.md');
  if (file.endsWith('/rules.json')) return join(dirname(file), 'rules.md');
  return null;
}

function writeAtomic(file, text) {
  const tmp = `${file}.distill-tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

function clip(s) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length <= MAX ? t : `${t.slice(0, MAX - 1).replace(/\s+\S*$/, '')}…`;
}

if (cmd === 'apply') {
  const [mapFile, textsFile, ...files] = args;
  const map = JSON.parse(readFileSync(mapFile, 'utf-8'));
  const byText = new Map(JSON.parse(readFileSync(textsFile, 'utf-8')).map((x) => [x.text, map[x.id]]));
  const missing = [...byText].filter(([, v]) => typeof v !== 'string' || !v.trim());
  if (missing.length) { console.error(`map is missing ${missing.length} texts; nothing written`); process.exit(1); }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(homedir(), '.dreamcontext', 'backups', `distill-owner-quotes-${stamp}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const manifest = [];
  let changed = 0;
  const swap = (s) => { const d = byText.get(s); if (d === undefined) return s; const c = clip(d); if (c !== s) changed += 1; return c; };
  for (const file of files) {
    if (lstatSync(file).isSymbolicLink()) { console.error(`${file} is a link: refused`); process.exit(1); }
    const n = manifest.length;
    copyFileSync(file, join(dir, `${n}.json`));
    const view = viewOf(file);
    const entry = { file, copy: `${n}.json` };
    if (view && existsSync(view)) { copyFileSync(view, join(dir, `${n}.view`)); entry.view = view; entry.viewCopy = `${n}.view`; }
    manifest.push(entry);
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    const j = JSON.parse(readFileSync(file, 'utf-8'));
    const before = changed;
    if (Array.isArray(j.rules)) {
      for (const r of j.rules) for (const e of r.events ?? []) for (const q of e.quotes ?? []) if (q.text) q.text = swap(q.text);
    } else if (j.members && Object.values(j.members).every(Array.isArray)) {
      // An amendment log: his words in `quote` and glued onto the reason line as ` · “<quote>”`.
      for (const list of Object.values(j.members)) for (const a of list) {
        if (!a || !a.quote) continue;
        const old = a.quote;
        const d = swap(old);
        if (typeof a.why === 'string') a.why = a.why.split(` · “${old}”`).join('');
        a.quote = d;
      }
    } else if (j.members) {
      for (const card of Object.values(j.members)) for (const r of Object.values(card.ratings ?? {})) {
        if (r.quote) r.quote = swap(r.quote);
        if (r.noteQuote) r.noteQuote = swap(r.noteQuote);
        if (r.note && r.noteBy !== 'agent') { const d = swap(r.note); if (d !== r.note) { r.note = d; r.noteFold = d.toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim(); } }
        for (const c of r.corrections ?? []) {
          if (c.noteQuote) c.noteQuote = swap(c.noteQuote);
          if (c.note && c.noteBy !== 'agent') { const d = swap(c.note); if (d !== c.note) { c.note = d; c.noteFold = d.toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim(); } }
        }
      }
    } else { console.error(`${file}: not a rules store or a scorecard file; skipped`); continue; }
    writeAtomic(file, `${JSON.stringify(j, null, 2)}\n`);
    console.log(`${basename(dirname(file))}/${basename(file)}: ${changed - before} rewritten`);
  }
  console.log(`total rewritten: ${changed}`);
  console.log(`backup: ${dir}`);
  console.log(`undo:   node scripts/distill-owner-quotes.mjs undo ${dir}`);
} else if (cmd === 'undo') {
  const [dir] = args;
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf-8'));
  for (const e of manifest) {
    copyFileSync(join(dir, e.copy), e.file);
    if (e.view && e.viewCopy) copyFileSync(join(dir, e.viewCopy), e.view);
    console.log(`restored ${e.file}`);
  }
} else {
  console.error('usage: apply <map.json> <texts.json> <file>... | undo <backup-dir>');
  process.exit(2);
}
