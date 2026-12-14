#!/usr/bin/env node
/**
 * Try this checkout's memory v5 on a COPY of a project, with nothing installed globally.
 *
 *   node scripts/memory-trial.mjs <copied project folder>
 *
 * 1. The copy's `.claude/settings.json` hook commands (`dreamcontext hook <x>`, `npx dreamcontext hook <x>`
 *    or a path to the `dreamcontext` bin) become `node "<this checkout>/dist/index.js" hook <x>`, so
 *    sessions opened in the copy run this branch's hooks. The first rewrite keeps `settings.json.pre-trial`.
 * 2. `memory migrate` runs in the copy with this checkout's CLI (the first tagging pass, one run id).
 * 3. Prints the run id, the undo command and how to run any other command with this branch.
 *
 * The script itself writes only inside the copy folder. The CLI it runs keeps its run log and locks under
 * ~/.dreamcontext as every command does. Migrate also tags his general rules in ~/.dreamcontext/me/rules.json,
 * which the copy shares with the original (tags only: event paths and the agents each rule is for; the
 * store is copied aside once as rules.json.pre-migrate, and the printed undo reverses it). Run the CLI under
 * a scratch HOME to keep it off. Override the CLI with DREAMCONTEXT_TRIAL_DIST (tests).
 */
import { copyFileSync, existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(process.env.DREAMCONTEXT_TRIAL_DIST || join(here, '..', 'dist', 'index.js'));

function fail(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

const arg = process.argv[2];
if (!arg) fail('Usage: node scripts/memory-trial.mjs <copied project folder>', 2);
const folder = resolve(arg);
const ctx = join(folder, '_dream_context');
if (!existsSync(ctx) || isLink(ctx) || isLink(folder)) fail(`${folder} has no _dream_context/ folder (or it is a link): refused. Copy a project first, then point this at the copy.`);
if (resolve(here, '..') === folder) fail('This is the dreamcontext checkout itself: point the script at a copied project.');
if (!existsSync(dist)) fail(`${dist} does not exist: build this checkout first (npm run build).`);

/** A hook command rewritten to this checkout's CLI; unchanged when it runs no `dreamcontext hook`. */
function rewriteHookCommand(command, distPath) {
  return command.replace(/(?:npx\s+(?:-y\s+|--yes\s+)?)?(?:"[^"]*\/)?(?:[^\s"';&|()]*\/)?dreamcontext"?(?=\s+hook\b)/g, `node "${distPath}"`);
}

function rewriteAll(value, distPath) {
  if (typeof value === 'string') return rewriteHookCommand(value, distPath);
  if (Array.isArray(value)) return value.map((v) => rewriteAll(v, distPath));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = k === 'command' || typeof v === 'object' ? rewriteAll(v, distPath) : v;
    return out;
  }
  return value;
}

// (a) Hooks in the copy run this branch.
const settings = join(folder, '.claude', 'settings.json');
let hooksLine = 'No .claude/settings.json in the copy: sessions there use whatever dreamcontext is installed.';
if (existsSync(settings)) {
  if (isLink(settings) || isLink(join(folder, '.claude'))) fail(`${settings} is a link: refused.`);
  const text = readFileSync(settings, 'utf-8');
  let json;
  try { json = JSON.parse(text); } catch (e) { fail(`${settings} does not parse: ${e.message}`); }
  const next = { ...json, ...(json.hooks ? { hooks: rewriteAll(json.hooks, dist) } : {}) };
  const out = `${JSON.stringify(next, null, 2)}\n`;
  if (out !== text && JSON.stringify(next) !== JSON.stringify(json)) {
    const backup = `${settings}.pre-trial`;
    if (!existsSync(backup)) copyFileSync(settings, backup);
    const tmp = `${settings}.${process.pid}.tmp`;
    writeFileSync(tmp, out, 'utf-8');
    renameSync(tmp, settings);
    hooksLine = `Hooks in ${settings} now run node "${dist}" (backup: settings.json.pre-trial).`;
  } else {
    hooksLine = `Hooks in ${settings} already run this checkout (or run no dreamcontext hook).`;
  }
}
console.log(hooksLine);

// (b) The first tagging pass in the copy.
const r = spawnSync(process.execPath, [dist, 'memory', 'migrate', '--json'], { cwd: folder, encoding: 'utf-8', env: process.env });
let run = null;
try { run = JSON.parse(r.stdout).run ?? null; } catch { /* printed raw below */ }
if (r.stdout) process.stdout.write(r.stdout.endsWith('\n') ? r.stdout : `${r.stdout}\n`);
if (r.stderr) process.stderr.write(r.stderr);

// (c) What next.
console.log(run ? `Run: ${run}` : 'Run: (memory migrate printed no run id; see its output above)');
if (run) console.log(`Undo: (cd "${folder}" && node "${dist}" memory undo ${run})`);
console.log(`Any other command with this branch: (cd "${folder}" && node "${dist}" <command>)`);
process.exit(r.status ?? 1);
