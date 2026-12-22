#!/usr/bin/env node
/**
 * render.mjs: the prompt-load size ledger (talimat-yuku K7). Reads compose-turn render dirs and
 * writes each part's size by section, before and after, plus the whole turn kinds.
 *
 *   node scripts/prompt-load/render.mjs <before-dir> [<after-dir>] [--json eval/prompt-load/ledger.json] [--md <file>]
 *
 * Tokens are an estimate: chars / 3.3 (the ratio the 10 Dec audit measured on Opus 5.5 transcripts
 * of this prompt mix); a size counts the hook output where the turn kind says so.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export const CHARS_PER_TOKEN = 3.3;
const tok = (c) => Math.round(c / CHARS_PER_TOKEN);

/** Whole turn kinds: the parts Claude reads on that turn (the hook output included, said in the name). */
export const TURN_KINDS = [
  ['Main Super event turn (server note + hook)', ['events/done-silent', 'hook/finished-super']],
  ['Main Super event turn, awaited result (note + hook)', ['events/done-awaited', 'hook/finished-super']],
  ['Main Super event turn, mixed batch (note + hook)', ['events/mixed-batch', 'hook/finished-super']],
  ['Member Super event turn (note + hook)', ['events/member-done-silent', 'hook/finished-super']],
  ['Super owner turn, Mac (hook)', ['hook/owner-super']],
  ['Super owner turn, phone-bound, first of session (hook + telegram-turn block)', ['hook/owner-super-phone', 'events/telegram-turn']],
  ['Large recap, 220 children (note)', ['events/recap-220']],
  ['Normal / Develop owner turn (hook)', ['hook/owner-develop']],
  ['Task notification (hook)', ['hook/finished-notification']],
  ['Session start (hook)', ['hook/session-start']],
  ['Super system prompt (surface + Super)', ['sys/surface', 'sys/super']],
  ['Develop system prompt (surface + Develop)', ['sys/surface', 'sys/develop']],
];

function readDir(dir) {
  const out = new Map();
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n.endsWith('.txt')) out.set(relative(dir, p).slice(0, -4), readFileSync(p, 'utf-8'));
    }
  };
  walk(dir);
  return out;
}

/** A part's sections: markdown headings for system prompts, line kinds for notes, blocks for hooks. */
export function sections(name, text) {
  const out = new Map();
  const add = (k, n) => out.set(k, (out.get(k) ?? 0) + n);
  if (name.startsWith('sys/')) {
    let cur = '(head)';
    for (const line of text.split('\n')) {
      const h = /^(#{1,3}) (.+)$/.exec(line);
      if (h) cur = h[2].slice(0, 60);
      add(cur, line.length + 1);
    }
  } else if (name.startsWith('events/')) {
    for (const line of text.split('\n')) {
      const k = /^\[super /.test(line) ? '(header)'
        : /^(- (item|child|owed|note)=|<untrusted-project-output|\s)/.test(line) ? '(item lines)'
          : line.slice(0, 50);
      add(k, line.length + 1);
    }
  } else {
    for (const block of text.split(/\n\s*\n/)) {
      const first = block.trim().split('\n')[0] ?? '';
      add(first.slice(0, 60) || '(blank)', block.length + 2);
    }
  }
  return out;
}

function turnSize(parts, names) {
  return names.reduce((n, p) => n + (parts.get(p)?.length ?? 0), 0);
}

function main(argv) {
  const pos = [];
  let json = null; let md = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') json = argv[++i];
    else if (argv[i] === '--md') md = argv[++i];
    else pos.push(argv[i]);
  }
  if (pos.length < 1 || !existsSync(pos[0])) { console.error('usage: render.mjs <before-dir> [<after-dir>] [--json f] [--md f]'); return 2; }
  const before = readDir(resolve(pos[0]));
  const after = pos[1] ? readDir(resolve(pos[1])) : null;
  const ledger = { charsPerToken: CHARS_PER_TOKEN, turns: [], parts: {} };
  const rows = ['| turn kind | before chars | before ~tok | after chars | after ~tok | delta |', '|---|---:|---:|---:|---:|---:|'];
  for (const [kind, names] of TURN_KINDS) {
    const b = turnSize(before, names);
    const a = after ? turnSize(after, names) : null;
    ledger.turns.push({ kind, parts: names, before: b, after: a });
    rows.push(`| ${kind} | ${b} | ${tok(b)} | ${a ?? ''} | ${a === null ? '' : tok(a)} | ${a === null ? '' : `${a - b > 0 ? '+' : ''}${Math.round(((a - b) / Math.max(1, b)) * 100)}%`} |`);
  }
  for (const name of [...new Set([...before.keys(), ...(after?.keys() ?? [])])].sort()) {
    const bs = sections(name, before.get(name) ?? '');
    const as = after ? sections(name, after.get(name) ?? '') : new Map();
    const keys = [...new Set([...bs.keys(), ...as.keys()])];
    ledger.parts[name] = {
      before: before.get(name)?.length ?? 0,
      after: after ? after.get(name)?.length ?? 0 : null,
      sections: Object.fromEntries(keys.map((k) => [k, { before: bs.get(k) ?? 0, after: after ? as.get(k) ?? 0 : null }])),
    };
  }
  console.log(rows.join('\n'));
  if (json) writeFileSync(json, `${JSON.stringify(ledger, null, 2)}\n`);
  if (md) writeFileSync(md, `${rows.join('\n')}\n`);
  return 0;
}

process.exit(main(process.argv.slice(2)));
