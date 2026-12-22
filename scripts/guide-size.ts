// `dreamcontext guide` old vs new on a real brain (plan guide-daraltma D11): cheap and enough.
//
//   npx vite-node scripts/guide-size.ts -- <vault-dir> <path> [words...] [--expect <text>]... [--json]
//
// Old = the installed `dreamcontext` on PATH (text and --json). New = this checkout's `src`
// (`guideAnswer`, `guideLines`, `injectionText`) on the same vault, with HOME pointed at a fresh
// temp dir that holds only a copy of `~/.dreamcontext/me` (same person gate, no shared index cache,
// so a record the old CLI cached is never read). Prints chars and tokens (chars / 4), records shown,
// longer files a query hid, and the injection each side would add before a tool call. Asserts:
// every old record id is in the new answer when there are no words; every old rule-sized (whole)
// record id is in it with words; each `--expect` text is in the new output. Exit 1 on a failed assert.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { guideAnswer, guideLines, parseGuideArgs } from '../src/cli/commands/guide.js';
import { INJECT_MAX_CHARS, injectionText } from '../src/lib/memory-detectors.js';

interface OldRecord { id: string; type: string; layer: string; paths: string[]; body: string }

const argv = process.argv.slice(2).filter((a) => a !== '--');
const expects: string[] = [];
const rest: string[] = [];
let asJson = false;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--expect') { expects.push(argv[++i] ?? ''); continue; }
  if (argv[i] === '--json') { asJson = true; continue; }
  rest.push(argv[i]!);
}
const [vaultArg, ...guideArgs] = rest;
if (!vaultArg || guideArgs.length === 0) {
  console.error('usage: guide-size.ts <vault-dir> <path> [words...] [--expect <text>]... [--json]');
  process.exit(2);
}
const vault = resolve(vaultArg);
const ctx = join(vault, '_dream_context');
const { paths, words } = parseGuideArgs(guideArgs);

// ── Old: the installed CLI ───────────────────────────────────────────────────
// The old CLI knows no words (it refuses them as unknown paths): its answer to the paths alone.
const run = (extra: string[]): string => execFileSync('dreamcontext', ['guide', ...paths, ...extra], { cwd: vault, maxBuffer: 1 << 28, env: process.env }).toString();
const oldText = run([]);
const oldJson = JSON.parse(run(['--json'])) as { records: OldRecord[] };

/** The old injection, as 0.50's renderRecords built it: the first record whole, then whole records inside the room. */
function oldInjection(records: OldRecord[]): number {
  if (records.length === 0) return 0;
  const header = `Before this ${paths.join(', ')} work, his memory for it (\`dreamcontext guide ${paths.join(' ')}\`):`;
  const out: string[] = [header];
  let used = 0;
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    const block = `[${r.id}] ${r.type} · ${r.layer} · ${r.paths.join(', ')}${r.body ? `\n${r.body}` : ''}`;
    if (used + block.length + 2 > INJECT_MAX_CHARS && i > 0) { out.push(`- … ${records.length - i} more: \`dreamcontext guide ${paths.join(' ')}\``); break; }
    out.push(block);
    used += block.length + 2;
  }
  return out.join('\n\n').length;
}

// ── New: this checkout's code, on a fresh HOME ───────────────────────────────
const home = mkdtempSync(join(tmpdir(), 'dc-guide-size-'));
const me = join(homedir(), '.dreamcontext', 'me');
if (existsSync(me)) cpSync(me, join(home, '.dreamcontext', 'me'), { recursive: true });
let failed = 0;
try {
  const a = guideAnswer(ctx, guideArgs, { home, env: {} });
  if ('error' in a) throw new Error(a.error);
  const newText = guideLines(a).join('\n');
  // The injection the hook adds for these paths: every record on them, no words (the hook has none).
  const all = words.length > 0 ? guideAnswer(ctx, paths, { home, env: {} }) : a;
  if ('error' in all) throw new Error(all.error);
  const inj = injectionText(all.records, paths) ?? '';
  const injShown = (inj.match(/^\[[^\]]+\] /gm) ?? []).length;

  const newIds = new Set(a.records.map((r) => r.id));
  const fails: string[] = [];
  const oldWhole = oldJson.records.filter((r) => !r.id.startsWith('file:'));
  for (const r of words.length > 0 ? oldWhole : oldJson.records) if (!newIds.has(r.id)) fails.push(`old record missing: ${r.id}`);
  for (const e of expects) if (!newText.includes(e)) fails.push(`expected text missing: ${e}`);
  if (inj.length > INJECT_MAX_CHARS) fails.push(`injection ${inj.length} > ${INJECT_MAX_CHARS}`);
  failed = fails.length;

  const row = {
    vault: vault.split('/').pop(), ask: guideArgs.join(' '),
    old: { chars: oldText.length, tokens: Math.round(oldText.length / 4), records: oldJson.records.length, injection: oldInjection(oldJson.records) },
    new: { chars: newText.length, tokens: Math.round(newText.length / 4), records: a.records.length, hiddenByQuery: a.hiddenByQuery, injection: inj.length, injectionRecords: injShown },
    rules: oldWhole.length, fails,
  };
  if (asJson) console.log(JSON.stringify(row));
  else {
    console.log(`${row.vault} · guide ${row.ask}: old ${row.old.chars} chars (~${row.old.tokens} tok, ${row.old.records} records, injection ${row.old.injection}) -> new ${row.new.chars} chars (~${row.new.tokens} tok, ${row.new.records} records, ${row.new.hiddenByQuery} hidden by words, injection ${row.new.injection} with ${row.new.injectionRecords} records); rule-sized records ${row.rules}; ${fails.length === 0 ? 'PASS' : `FAIL: ${fails.join('; ')}`}`);
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
process.exit(failed > 0 ? 1 : 0);
